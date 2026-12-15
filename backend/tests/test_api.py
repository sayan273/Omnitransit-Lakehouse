"""One-shot API verification (pytest-compatible, also runnable as `python tests/test_api.py`).

Uses FastAPI's in-process TestClient against a throw-away lake directory, so no server is left running.
"""
from __future__ import annotations

import atexit
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

# --- isolate the lake + keep optional heavy models off so the check is fast and offline ---------------------------
# The lake lives under the workspace (not %TEMP%): delta-rs renames fail with 'Access is denied' in some sandboxed temp dirs.
_TMP = tempfile.mkdtemp(prefix=".test_lake_", dir=str(Path(__file__).resolve().parents[1]))
atexit.register(shutil.rmtree, _TMP, ignore_errors=True)
os.environ["LAKE_URI"] = _TMP
os.environ.setdefault("USE_YOLO", "0")
os.environ.setdefault("USE_DPR", "0")
os.environ["QDRANT_URL"] = ""
os.environ["GROQ_API_KEY"] = ""
os.environ["SEED_ROWS"] = "10000"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402
try:
    import pytest
except ImportError:  # allow `python tests/test_api.py` without pytest installed
    class pytest:  # type: ignore[no-redef]
        class mark:
            @staticmethod
            def parametrize(names, values):
                def deco(f):
                    f._params = (names.split(","), values)
                    return f

                return deco

from fastapi.testclient import TestClient  # noqa: E402

from app.config import settings  # noqa: E402
from app.main import app  # noqa: E402
from app.module2_intelligence import langgraph_agent as agent, rag_synthesizer  # noqa: E402

_client: TestClient | None = None


def client() -> TestClient:
    global _client
    if _client is None:
        _client = TestClient(app)
        _client.__enter__()  # runs the lifespan => embeds SOPs + auto-seeds the lake
    return _client


def _walk(o):
    if isinstance(o, dict):
        for k, v in o.items():
            yield k, v
            yield from _walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from _walk(v)


# ------------------------------------------------------------------------------------------------ startup / seed
def test_health_and_autoseed():
    r = client().get("/health")
    assert r.status_code == 200
    j = r.json()
    assert j["status"] == "ok"
    assert j["auto_seed"]["seeded"] is True, j["auto_seed"]
    for k in ("deltalake", "qdrant", "ultralytics", "langgraph", "transformers"):
        assert k in j["deps"]


def test_lake_seeded_bronze_silver_gold():
    layers = client().get("/api/v1/lakehouse/status").json()["layers"]
    assert layers["bronze"]["rows"] >= 10_000 and layers["bronze"]["files"] >= 2  # many small files, ready to compact
    assert layers["silver"]["rows"] > 0
    assert layers["gold"]["rows"] > 0


def test_seed_is_idempotent():
    from app.module1_lakehouse import seeding

    assert seeding.seed_if_empty()["seeded"] is False  # lake already populated => no re-seed


def test_seed_sops_count_and_domains():
    sops = json.loads(settings.seed_sops.read_text(encoding="utf-8"))
    assert len(sops) >= 40
    assert len({s["id"] for s in sops}) == len(sops)
    cfr = [s for s in sops if s["source"] == "49 CFR"]
    assert len(cfr) >= 25
    doms = {s["domain"] for s in sops}
    assert {"hazmat", "maintenance", "seal", "routing"} <= doms
    blob = " ".join(s["text"].lower() for s in sops)
    for kw in ("brake", "thermal" if "thermal" in blob else "temperature", "tamper", "reroute"):
        assert kw in blob


# ------------------------------------------------------------------------------------------------ lakehouse
def test_lakehouse_flow():
    c = client()
    r = c.post("/api/v1/lakehouse/ingest?n=2000&batches=4")
    assert r.status_code == 200 and r.json()["files_written"] == 4
    r = c.post("/api/v1/lakehouse/etl")
    assert r.status_code == 200
    e = r.json()
    assert e["silver_rows"] > 0 and e["gold_rows"] > 0 and e["source"] == "live"
    r = c.post("/api/v1/lakehouse/compact?zorder=true")
    assert r.status_code == 200
    cp = r.json()
    assert cp["files_after"] < cp["files_before"]
    for layer in ("bronze", "silver", "gold"):
        log = c.get(f"/api/v1/lakehouse/delta-log/{layer}").json()
        assert log["entries"], layer
        pv = c.get(f"/api/v1/lakehouse/preview/{layer}?limit=5").json()
        assert pv["columns"] and 0 < len(pv["rows"]) <= 5
    assert c.get("/api/v1/lakehouse/delta-log/nope").status_code == 404
    assert c.get("/api/v1/lakehouse/preview/nope").status_code == 404


# ------------------------------------------------------------------------------------------------ vision
def test_vision():
    c = client()
    frames = c.get("/api/v1/vision/samples").json()["frames"]
    assert len(frames) >= 3
    assert c.get(frames[0]["url"]).status_code == 200  # static frame served
    r = c.post("/api/v1/vision/detect", data={"sample": frames[0]["name"]})
    assert r.status_code == 200
    j = r.json()
    assert j["detections"] and j["source"] in ("live", "fallback") and j["image_b64"]
    assert all(d["conf"] >= 0.5 for d in j["detections"])
    s = c.get("/api/v1/vision/bronze-stream?limit=10").json()
    assert s is not None


# ------------------------------------------------------------------------------------------------ agent (Module II Table 3.2)
TABLE_3_2_NODES = ["fetch_telemetry", "retriever", "reason_synthesize", "validate_guardrails", "dispatch_router", "fallback_escalate"]
TABLE_3_2_EDGES = {
    ("fetch_telemetry", "retriever"),
    ("retriever", "reason_synthesize"),
    ("reason_synthesize", "validate_guardrails"),
    ("validate_guardrails", "dispatch_router"),   # pass
    ("validate_guardrails", "retriever"),          # retry back-edge
    ("validate_guardrails", "fallback_escalate"),  # escalate
    ("dispatch_router", "END"),
    ("fallback_escalate", "END"),
}


def test_agent_graph_matches_table_3_2():
    g = client().get("/api/v1/agent/graph").json()
    assert [n["id"] for n in g["nodes"]] == TABLE_3_2_NODES
    assert {(e["source"], e["target"]) for e in g["edges"]} == TABLE_3_2_EDGES
    labels = {(e["source"], e["target"]): e["label"] for e in g["edges"]}
    assert labels[("validate_guardrails", "dispatch_router")].startswith("pass")
    assert "retry_count < 2" in labels[("validate_guardrails", "retriever")]
    assert "retry_count >= 2" in labels[("validate_guardrails", "fallback_escalate")]
    old = {"router", "reranker", "synthesizer", "grounding_checker", "responder"}
    assert not old & {n["id"] for n in g["nodes"]}


def test_decide_conditional_edges():
    assert settings.grounding_threshold == 0.85 and settings.max_retries == 2
    d = agent.decide
    assert d(0.85, 0) == "pass" and d(0.99, 2) == "pass"       # pass wins regardless of retry_count
    assert d(0.849, 0) == "retry" and d(0.0, 1) == "retry"      # score < 0.85 and retry_count < 2
    assert d(0.849, 2) == "escalate" and d(0.1, 3) == "escalate"  # score < 0.85 and retry_count >= 2


def test_agent_run_sse_pass_path():
    c = client()
    events = []
    with c.stream("POST", "/api/v1/agent/run", json={"query": "What placards are required on a tanker carrying flammable liquid?"}) as r:
        assert r.status_code == 200
        for line in r.iter_lines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:]))
    fin = events[-1]
    assert fin["type"] == "final"
    assert {e["node"] for e in events if e["type"] in ("node_start", "node_end")} <= set(TABLE_3_2_NODES)
    starts = [e["node"] for e in events if e["type"] == "node_start"]
    assert starts[0] == "fetch_telemetry" and starts[-1] == "dispatch_router" and "fallback_escalate" not in starts
    assert fin["node"] == "dispatch_router" and fin["outcome"] == "auto_resolved" and fin["grounded"] is True
    assert fin["grounding_score"] >= settings.grounding_threshold
    assert "Sources:" in fin["answer"]
    # every back-edge goes validate_guardrails -> retriever and is counted
    assert starts.count("retriever") == fin["retry_count"] + 1 and fin["retry_count"] <= settings.max_retries


def test_escalation_path_both_engines(monkeypatch):
    """score never reaches the gate => 3 passes through retriever, then fallback_escalate (never dispatch_router)."""
    monkeypatch.setattr(settings, "grounding_threshold", 1.01)
    real_build = agent.build_graph
    for engine, build in (("langgraph", real_build), ("builtin", lambda: None)):
        monkeypatch.setattr(agent, "build_graph", build)
        evs = list(agent.stream_events("What placards are required on a tanker carrying flammable liquid?"))
        starts = [e["node"] for e in evs if e["type"] == "node_start"]
        loop = ["retriever", "reason_synthesize", "validate_guardrails"]
        assert starts == ["fetch_telemetry"] + loop * 3 + ["fallback_escalate"], (engine, starts)
        fin = evs[-1]
        assert fin["node"] == "fallback_escalate" and fin["outcome"] == "escalated" and fin["grounded"] is False
        assert fin["retry_count"] == 2 and "Escalated to human dispatcher" in fin["answer"]
        decisions = [e["state"]["decision"] for e in evs if e["type"] == "node_end" and e["node"] == "validate_guardrails"]
        assert decisions == ["retry", "retry", "escalate"], (engine, decisions)


def test_pass_and_retry_paths_builtin_engine(monkeypatch):
    monkeypatch.setattr(agent, "build_graph", lambda: None)
    evs = list(agent.stream_events("What is the shipper certification requirement on the shipping paper?"))
    starts = [e["node"] for e in evs if e["type"] == "node_start"]
    assert starts[0] == "fetch_telemetry" and starts[-1] == "dispatch_router" and "fallback_escalate" not in starts
    assert evs[-1]["outcome"] == "auto_resolved"


@pytest.mark.parametrize(
    "query,domain",
    [
        ("What do I do if the container seal is broken or shows tampering?", "seal"),
        ("Brake drums are overheating on a long descent, what is the procedure?", "maintenance"),
        ("The corridor is closed by a crash, how should a hazmat load be rerouted?", "routing"),
        ("How many hours may a driver drive after 10 hours off duty?", "hours"),
    ],
)
def test_agent_domains_are_grounded(query, domain):
    evs = list(agent.stream_events(query))
    fin = evs[-1]
    assert fin["type"] == "final"
    routed = [e for e in evs if e["type"] == "node_end" and e["node"] == "fetch_telemetry"][0]["state"]["intent"]
    assert routed == domain, (routed, domain)
    assert fin["grounded"], (query, fin["grounding_score"])
    assert fin["node"] == "dispatch_router"


def test_fetch_telemetry_snapshots_gold_layer():
    evs = list(agent.stream_events("Which corridor has speeding problems?"))
    snap = [e for e in evs if e["type"] == "node_end" and e["node"] == "fetch_telemetry"][0]["state"]["telemetry"]
    assert snap and snap["source"] == "gold" and snap["corridors"] and {"corridor", "events", "avg_speed_kmh", "speeding_pct"} <= set(snap["corridors"][0])


# ------------------------------------------------------------------------------------------------ Groq: REST + local fallback
class _FakeResp:
    def __init__(self, content):
        self._c = content

    def raise_for_status(self):
        pass

    def json(self):
        return {"choices": [{"message": {"content": self._c}}]}


def test_groq_used_when_grounded_and_local_fallback_otherwise(monkeypatch):
    q = "What is the shipper certification requirement on the shipping paper?"
    monkeypatch.setattr(settings, "groq_api_key", "gsk_test")

    def good(url, **kw):
        assert kw["json"]["model"] == "llama-3.3-70b-versatile"
        assert kw["headers"]["Authorization"] == "Bearer gsk_test"
        return _FakeResp(
            "- The shipping paper must carry a certification that the material is offered in accordance with the applicable hazardous materials regulations. [1]\n"
            "- The certification must be signed by the shipper or an authorized representative. [1]"
        )

    monkeypatch.setattr(httpx, "post", good)
    fin = list(agent.stream_events(q))[-1]
    assert fin["generator"] == "groq:llama-3.3-70b-versatile", fin["generator"]

    def boom(url, **kw):
        raise httpx.ConnectError("no network")

    monkeypatch.setattr(httpx, "post", boom)
    fin = list(agent.stream_events(q))[-1]
    assert fin["generator"] == "local-extractive" and fin["answer"]

    monkeypatch.setattr(httpx, "post", lambda url, **kw: _FakeResp("- Totally invented regulation about dragons and moon cargo. [1]"))
    fin = list(agent.stream_events(q))[-1]
    assert fin["generator"] == "local-extractive"  # hallucinated LLM answer rejected by the grounding gate


def test_groq_key_absent_means_no_http_call(monkeypatch):
    monkeypatch.setattr(settings, "groq_api_key", "")
    monkeypatch.setattr(httpx, "post", lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not call Groq")))
    assert list(agent.stream_events("hazmat placard visibility"))[-1]["type"] == "final"
    assert rag_synthesizer.groq_synthesize("x", [], 1)[0] is None


# ------------------------------------------------------------------------------------------------ benchmarks (report numbers)
def test_benchmarks_summary_empirical_report_only():
    d = client().get("/api/v1/benchmarks/summary").json()
    assert "placeholder" not in json.dumps(d).lower()
    for key in ("zorder_compaction", "arrow", "lhbench", "nurdin_cv", "yolo", "retrieval", "rag", "agent_latency"):
        assert d[key]["source"] == "empirical_report", key
        assert d[key]["module"] in ("I", "II", "joint")
    assert d["hnsw"]["source"] in ("live", "fallback") and d["hnsw"]["ef_construct"] == 200

    z = {r["rate_ev_s"]: r for r in d["zorder_compaction"]["data"]}
    assert (z[5000]["query_before_s"], z[5000]["query_after_s"], z[5000]["latency_drop_pct"], z[5000]["speedup_x"], z[5000]["file_ratio"], z[5000]["cpu_pct"]) == (3.42, 0.28, 91.81, 12.21, "48:1", 14.2)
    assert (z[15000]["query_before_s"], z[15000]["query_after_s"], z[15000]["latency_drop_pct"], z[15000]["speedup_x"], z[15000]["file_ratio"], z[15000]["cpu_pct"]) == (8.19, 0.54, 93.41, 15.17, "112:1", 22.6)
    assert (z[30000]["query_before_s"], z[30000]["query_after_s"], z[30000]["latency_drop_pct"], z[30000]["speedup_x"], z[30000]["file_ratio"], z[30000]["cpu_pct"]) == (16.84, 0.89, 94.71, 18.92, "230:1", 34.1)
    assert (z[50000]["query_before_s"], z[50000]["query_after_s"], z[50000]["latency_drop_pct"], z[50000]["speedup_x"], z[50000]["file_ratio"], z[50000]["cpu_pct"], z[50000]["events_per_15min"]) == (29.70, 1.14, 96.16, 26.05, "395:1", 48.7, 45_000_000)
    assert d["zorder_compaction"]["target_block"].startswith("256 MB")

    a = d["arrow"]
    assert a["speedup"] == 5.79 and a["hardware"] == "32 vCPU / 128 GB RAM"
    assert a["pickle_udf"] == {"batch_ms": 184.2, "ms_per_img": 0.3684, "img_per_s": 2714.4, "speedup_x": 1.0}
    assert (a["arrow_pandas_udf"]["batch_ms"], a["arrow_pandas_udf"]["ms_per_img"], a["arrow_pandas_udf"]["img_per_s"], a["arrow_pandas_udf"]["reduction_pct"], a["arrow_pandas_udf"]["max_records_per_batch"]) == (31.8, 0.0636, 15723.3, 82.74, 500)

    lh = {r["format"]: r for r in d["lhbench"]["data"]}
    assert (lh["Delta Lake"]["read_s"], lh["Delta Lake"]["load_s"]) == (3500, 2308) and "7x-12x" in lh["Delta Lake"]["note"]
    assert (lh["Apache Iceberg"]["relative"], lh["Apache Iceberg"]["read_s"], lh["Apache Iceberg"]["load_s"]) == ("1.2x-1.7x", 5977, 2699)
    assert (lh["Apache Hudi"]["relative"], lh["Apache Hudi"]["read_s"], lh["Apache Hudi"]["load_s"]) == ("1.3x-2.1x", 4836, 20120)

    cv = {r["platform"]: (r["cv_sf10_pct"], r["cv_sf100_pct"], r["cv_sf1000_pct"]) for r in d["nurdin_cv"]["data"]}
    assert cv == {"AWS": (7.944, 6.212, 6.349), "Azure": (8.430, 9.069, 10.520), "GCP": (7.012, 8.319, 10.835), "Private cloud": (20.029, 29.560, 21.634)}
    assert d["nurdin_cv"]["private_cloud_p99_tail_cv_max_pct"] == 98.652

    y = {r["model"]: r for r in d["yolo"]["tensorrt_fp16_variants"]}
    assert (y["YOLOv8n"]["params_m"], y["YOLOv8n"]["latency_ms"], y["YOLOv8n"]["fps"], y["YOLOv8n"]["map50_pct"]) == (3.2, 1.8, 512, 82.4)
    assert (y["YOLOv8s"]["params_m"], y["YOLOv8s"]["latency_ms"], y["YOLOv8s"]["fps"], y["YOLOv8s"]["map50_pct"], y["YOLOv8s"]["map50_95_pct"]) == (11.2, 3.4, 284, 88.7, 69.8)
    assert (y["YOLOv8m"]["params_m"], y["YOLOv8m"]["latency_ms"], y["YOLOv8m"]["fps"], y["YOLOv8m"]["map50_pct"]) == (25.9, 6.8, 142, 92.1)
    pt = d["yolo"]["pytorch_vs_tensorrt"]
    assert pt["pytorch_fp32"] == {"fps": 118, "mean_ms": 8.47, "p95_ms": 10.12, "vram_gb": 2.45}
    assert pt["tensorrt_fp16"] == {"fps": 284, "mean_ms": 3.52, "p95_ms": 4.05, "vram_gb": 1.32} and pt["fps_speedup_x"] == 2.41

    rt = {r["method"]: r for r in d["retrieval"]["data"]}
    assert (rt["BM25"]["recall_at_5_pct"], rt["BM25"]["recall_at_10_pct"], rt["BM25"]["mrr_at_10"], rt["BM25"]["p95_ms"]) == (64.2, 73.8, 0.581, 24.8)
    bf = rt["DPR brute-force MIPS"]
    assert (bf["recall_at_5_pct"], bf["recall_at_10_pct"], bf["mrr_at_10"], bf["p95_ms"]) == (89.6, 94.4, 0.842, 94.2)
    e64 = rt["DPR + Qdrant HNSW (ef_search=64)"]
    assert (e64["recall_at_5_pct"], e64["recall_at_10_pct"], e64["p95_ms"]) == (87.8, 92.5, 7.3)
    e128 = rt["DPR + Qdrant HNSW (ef_search=128)"]
    assert (e128["recall_at_5_pct"], e128["recall_at_10_pct"], e128["mrr_at_10"], e128["p50_ms"], e128["p95_ms"]) == (89.3, 94.1, 0.839, 6.2, 9.8)
    assert d["retrieval"]["index"] == {"m": 16, "ef_construct": 200}
    assert d["retrieval"]["regulatory_top_k"] == {"passages": 8400, "ef_search": 128, "top1_pct": 74.2, "top5_pct": 89.6, "top20_pct": 95.8}

    reg = {r["system"]: r for r in d["rag"]["regulatory"]["data"]}
    assert d["rag"]["regulatory"]["queries"] == 1500 and d["rag"]["dispatch"]["scenarios"] == 500
    assert (reg["Parametric BART"]["faithfulness"], reg["Parametric BART"]["hallucination_pct"], reg["Parametric BART"]["latency_ms"]) == (0.412, 38.6, 112)
    assert (reg["RAG-Sequence"]["faithfulness"], reg["RAG-Sequence"]["hallucination_pct"], reg["RAG-Sequence"]["latency_ms"]) == (0.914, 4.2, 348)
    assert (reg["RAG-Token"]["faithfulness"], reg["RAG-Token"]["relevance"], reg["RAG-Token"]["hallucination_pct"], reg["RAG-Token"]["latency_ms"]) == (0.938, 0.902, 2.6, 482)
    dsp = {r["system"]: r for r in d["rag"]["dispatch"]["data"]}
    assert (dsp["Parametric BART"]["groundedness_pct"], dsp["Parametric BART"]["hallucination_pct"], dsp["Parametric BART"]["multi_doc_pct"]) == (54.6, 38.4, 41.2)
    assert (dsp["RAG-Sequence"]["groundedness_pct"], dsp["RAG-Sequence"]["hallucination_pct"], dsp["RAG-Sequence"]["multi_doc_pct"]) == (84.2, 11.6, 72.4)
    assert (dsp["RAG-Token"]["groundedness_pct"], dsp["RAG-Token"]["hallucination_pct"], dsp["RAG-Token"]["multi_doc_pct"], dsp["RAG-Token"]["rouge_l"]) == (93.8, 3.4, 89.6, 52.4)

    al = d["agent_latency"]
    assert {n["node"]: n["mean_ms"] for n in al["nodes"]} == {"fetch_telemetry": 48.2, "retriever": 18.6, "reason_synthesize": 312.4, "validate_guardrails": 34.1, "dispatch_router": 12.5, "fallback_escalate": 14.2}
    assert (al["first_pass_validation_pct"], al["auto_resolved_pct"], al["escalated_pct"], al["ungrounded_pct"]) == (91.4, 97.6, 2.4, 0.0)
    assert (al["single_pass_mean_ms"], al["single_pass_p95_ms"], al["joint_report_mean_ms"], al["joint_report_p95_ms"]) == (425.8, 598.4, 568.0, 980.7)
    # internal consistency of the report's single-pass total (all nodes except the 2.4% fallback path)
    assert round(sum(n["mean_ms"] for n in al["nodes"] if n["node"] != "fallback_escalate"), 1) == al["single_pass_mean_ms"]


def test_benchmarks_latency_probe():
    j = client().get("/api/v1/benchmarks/latency").json()
    assert j["source"] in ("live", "fallback") and j["qdrant_ms"] >= 0 and j["yolo_ms"] >= 0


def test_no_placeholder_anywhere_in_metrics_file():
    assert "placeholder" not in settings.reported_metrics.read_text(encoding="utf-8").lower()


# ------------------------------------------------------------------------------------------------ websocket
def test_ws_live():
    with client().websocket_connect("/ws/live") as ws:
        m = ws.receive_json()
    assert m["vehicles"] and {"events_per_s", "bronze_rows", "silver_rows", "gold_rows"} <= set(m["kpis"])


def test_reset_clears_lake():
    c = client()
    assert c.post("/api/v1/lakehouse/reset").json()["ok"] is True
    assert c.get("/api/v1/lakehouse/status").json()["layers"]["bronze"]["rows"] == 0


if __name__ == "__main__":  # one-shot runner without pytest
    import inspect
    import traceback

    class _MP:  # minimal monkeypatch
        def __init__(self):
            self._undo = []

        def setattr(self, obj, name, value):
            self._undo.append((obj, name, getattr(obj, name)))
            setattr(obj, name, value)

        def undo(self):
            for o, n, v in reversed(self._undo):
                setattr(o, n, v)

    failed = 0
    total = 0
    for name, fn in list(globals().items()):
        if not name.startswith("test_") or not callable(fn):
            continue
        cases = [dict()]
        if hasattr(fn, "_params"):
            keys, vals = fn._params
            cases = [dict(zip(keys, v)) for v in vals]
        for kw in cases:
            total += 1
            mp = _MP()
            if "monkeypatch" in inspect.signature(fn).parameters:
                kw = {**kw, "monkeypatch": mp}
            try:
                fn(**kw)
                print(f"PASS {name} {', '.join(str(v)[:40] for k, v in kw.items() if k != 'monkeypatch')}")
            except Exception:
                failed += 1
                print(f"FAIL {name}")
                traceback.print_exc()
            finally:
                mp.undo()
    if _client is not None:
        _client.__exit__(None, None, None)
    print(f"\n{total - failed}/{total} passed")
    sys.exit(1 if failed else 0)
