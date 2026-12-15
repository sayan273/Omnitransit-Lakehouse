"""Benchmarks API: /api/v1/benchmarks/*

`empirical_report` - figure taken verbatim from the three submitted B.Tech reports
`live`             - measured now on this server
`fallback`         - deterministic stand-in because an optional dependency is missing
"""
from __future__ import annotations

import json
import time

import pyarrow.compute as pc
from fastapi import APIRouter

from ..config import settings
from ..module1_lakehouse import arrow_etl
from ..module2_intelligence import yolo_perception as yp
from ..module2_intelligence.dpr_qdrant import get_index
from .lakehouse_routes import LAST_ETL

router = APIRouter(prefix="/api/v1/benchmarks", tags=["benchmarks"])


def _synthetic_probe_table(n: int = 20_000):
    from ..module1_lakehouse.arrow_etl import TelemetryGenerator

    t = TelemetryGenerator(seed=1).batch(n)
    return t.filter(pc.less_equal(t["lat"], 90.0))


@router.get("/summary")
def summary():
    data = json.loads(settings.reported_metrics.read_text(encoding="utf-8"))
    data.pop("_note", None)
    idx = get_index()
    recall = idx.recall_at_k()
    data["arrow"]["live"] = (
        {**{k: LAST_ETL[k] for k in ("arrow_ms", "python_loop_ms", "speedup", "rows_compared")}, "source": "live"}
        if LAST_ETL else None
    )
    data["hnsw"] = {
        "m": settings.hnsw_m,
        "ef_construct": settings.hnsw_ef_construct,
        "ef_search": settings.hnsw_ef_search,
        "dim": settings.embed_dim,
        "mode": idx.mode,
        "embedder": idx.embedder.model_name,
        "recall_at_10": recall,
        "source": "live" if recall is not None else "fallback",
        "note": None if recall is not None else "Embedded Qdrant uses an exact scan; set QDRANT_URL for a real HNSW index and a live recall figure.",
    }
    return data


@router.get("/latency")
def latency():
    tbl = _synthetic_probe_table()
    cmp = arrow_etl.timed_arrow_vs_loop(tbl, loop_cap=0 + 5000)
    idx = get_index()
    qd = idx.probe_latency_ms()
    frames = yp.ensure_sample_frames()
    from PIL import Image

    res = yp.run_inference(Image.open(settings.frames_dir / frames[0]).convert("RGB"), frames[0])
    return {
        "arrow_ms": cmp["arrow_ms"],
        "python_loop_ms": cmp["python_loop_ms"],
        "qdrant_ms": round(qd, 3),
        "yolo_ms": res["latency_ms"],
        "yolo_model": res["model"],
        "source": "live" if res["source"] == "live" and idx.embedder.source == "live" else "fallback",
    }
