"""Module II Table 3.2 - 6-node cyclic LangGraph StateGraph.

    fetch_telemetry -> retriever -> reason_synthesize -> validate_guardrails
                          ^                                   |
                          |  retry:    score < 0.85 and retry_count < 2   (rewrite query, widen top_k)
                          +-----------------------------------+
                                                              |  pass:     score >= 0.85                  -> dispatch_router    -> END
                                                              |  escalate: score < 0.85 and retry_count >= 2 -> fallback_escalate -> END

`dispatch_router` and `fallback_escalate` are mutually exclusive terminal branches (never sequential).

Built with LangGraph when installed (engine="langgraph"), otherwise executed by an equivalent
built-in loop over the same node functions and routing function (engine="builtin").
"""
from __future__ import annotations

import importlib.util
from typing import Any, Iterator, TypedDict

from ..config import settings
from .dpr_qdrant import get_index, stem, tokenize
from .rag_synthesizer import groq_synthesize, grounding_score, synthesize

END = "END"

NODES = [
    {"id": "fetch_telemetry", "label": "1. fetch_telemetry", "description": "Classifies intent (hazmat, cargo, hours, seal, fleet, maintenance, routing), sets the domain filter + initial top_k, and snapshots Gold-layer corridor telemetry."},
    {"id": "retriever", "label": "2. retriever", "description": "768-D query embedding -> Qdrant HNSW search (M=16, ef_construct=200, ef_search=128), then lexical-blend rerank."},
    {"id": "reason_synthesize", "label": "3. reason_synthesize", "description": "Multi-document cited answer (Groq llama-3.3-70b when GROQ_API_KEY is set, else local extractive citations)."},
    {"id": "validate_guardrails", "label": "4. validate_guardrails", "description": "Token-level grounding_score = support x coverage; pass at >= 0.85, retry (max 2) otherwise."},
    {"id": "dispatch_router", "label": "5. dispatch_router", "description": "Pass branch: emits the grounded, cited answer for automated dispatch."},
    {"id": "fallback_escalate", "label": "6. fallback_escalate", "description": "Escalate branch: grounding still < 0.85 after 2 retries; hands the best-effort answer to a human dispatcher."},
]
EDGES = [
    {"source": "fetch_telemetry", "target": "retriever", "label": ""},
    {"source": "retriever", "target": "reason_synthesize", "label": ""},
    {"source": "reason_synthesize", "target": "validate_guardrails", "label": ""},
    {"source": "validate_guardrails", "target": "dispatch_router", "label": "pass: score >= 0.85"},
    {"source": "validate_guardrails", "target": "retriever", "label": "retry: score < 0.85 & retry_count < 2"},
    {"source": "validate_guardrails", "target": "fallback_escalate", "label": "escalate: score < 0.85 & retry_count >= 2"},
    {"source": "dispatch_router", "target": END, "label": ""},
    {"source": "fallback_escalate", "target": END, "label": ""},
]

INTENTS = {
    "hazmat": ("placard hazardous hazmat class flammable liquid tanker explosive spill emergency shipping", {"placard", "hazmat", "hazardous", "flammable", "explosive", "class", "tanker", "spill", "leak", "shipping"}),
    "cargo": ("cargo securement tiedown pallet loading strap", {"cargo", "secure", "securement", "pallet", "load", "loading", "strap", "tiedown", "shift"}),
    "hours": ("driving hours-of-service off duty break", {"hour", "driving", "driver", "rest", "break", "duty", "fatigue"}),
    "seal": ("seal integrity dock bill lading", {"seal", "tamper", "dock", "bill"}),
    "fleet": ("fleet speed inspection report policy", {"speed", "speeding", "inspection", "dvir", "fleet", "corridor"}),
    "maintenance": ("brake tire thermal overheating maintenance repair out-of-service temperature", {"brake", "tire", "thermal", "overheat", "overheated", "temperature", "maintenance", "repair", "refrigeration", "reefer", "hot", "fade", "slack"}),
    "routing": ("reroute rerouting detour corridor closure route weather safe haven", {"reroute", "rerouting", "detour", "closure", "closed", "route", "routing", "weather", "tunnel", "bridge", "congestion", "haven"}),
}
# fetch_telemetry compares *stemmed* query tokens (dpr_qdrant.tokenize stems), so stem the keyword sets once.
INTENTS = {k: (expansion, {stem(w) for w in kw}) for k, (expansion, kw) in INTENTS.items()}


class AgentState(TypedDict, total=False):
    query: str
    current_query: str
    intent: str
    domain: str | None
    use_domain: bool
    top_k: int
    telemetry: dict | None
    retrieved: list[dict]
    reranked: list[dict]
    synth: dict
    grounding: dict
    grounding_score: float
    iteration: int      # number of validate_guardrails passes so far
    retry_count: int    # number of back-edges to `retriever` taken so far
    decision: str       # "pass" | "retry" | "escalate" (set by validate_guardrails)
    final_answer: str
    grounded: bool
    outcome: str        # "auto_resolved" | "escalated"


def decide(score: float, retry_count: int) -> str:
    """Table 3.2 conditional edges out of validate_guardrails."""
    if score >= settings.grounding_threshold:
        return "pass"
    if retry_count < settings.max_retries:
        return "retry"
    return "escalate"


# ----------------------------------------------------------------- nodes
def _telemetry_snapshot() -> dict | None:
    """Per-corridor aggregate from the Gold layer (None when the lake is empty/unreachable)."""
    try:
        import pyarrow.compute as pc

        from ..module1_lakehouse import medallion_store as store

        gold = store.read("gold", columns=["corridor", "events", "avg_speed_kmh", "speeding_pct"])
        if gold is None or gold.num_rows == 0:
            return None
        agg = gold.group_by("corridor").aggregate([("events", "sum"), ("avg_speed_kmh", "mean"), ("speeding_pct", "mean")])
        agg = agg.take(pc.sort_indices(agg["events_sum"], sort_keys=[("events_sum", "descending")]))
        rows = [
            {"corridor": r["corridor"], "events": int(r["events_sum"]), "avg_speed_kmh": round(r["avg_speed_kmh_mean"], 1), "speeding_pct": round(r["speeding_pct_mean"], 2)}
            for r in agg.to_pylist()
        ]
        return {"source": "gold", "gold_rows": gold.num_rows, "corridors": rows[:5]}
    except Exception:  # noqa: BLE001 - telemetry is context, never a reason to fail the run
        return None


def fetch_telemetry(s: AgentState) -> dict:
    toks = set(tokenize(s["query"]))
    best = max(INTENTS, key=lambda k: len(toks & INTENTS[k][1]))
    intent = best if toks & INTENTS[best][1] else "general"
    domain = intent if intent != "general" else None
    return {"intent": intent, "domain": domain, "use_domain": domain is not None, "top_k": 3,
            "current_query": s["query"], "iteration": 0, "retry_count": 0, "telemetry": _telemetry_snapshot()}


def retriever(s: AgentState) -> dict:
    """HNSW search + lexical-blend rerank (kept as one node: Table 3.2 has no separate reranker)."""
    domain = s.get("domain") if s.get("use_domain") else None
    hits = get_index().search(s["current_query"], top_k=s["top_k"], domain=domain)
    q = set(tokenize(s["query"]))
    scored = []
    for p in hits:
        lex = len(q & set(tokenize(p["text"] + " " + p["title"]))) / max(len(q), 1)
        scored.append({**p, "rerank_score": round(0.6 * p["score"] + 0.4 * lex, 4)})
    scored.sort(key=lambda x: -x["rerank_score"])
    return {"retrieved": hits, "reranked": scored[: 3 + s.get("retry_count", 0)]}


def reason_synthesize(s: AgentState) -> dict:
    """Groq LLM answer when GROQ_API_KEY is set *and* its lines are faithful to the cited passages; otherwise local cited extraction."""
    docs = s["reranked"]
    local = synthesize(s["query"], docs, max_docs=len(docs))
    if not settings.groq_api_key:
        return {"synth": local}
    llm, why = groq_synthesize(s["query"], docs, max_docs=len(docs))
    if llm is not None:
        g = grounding_score(s["query"], llm, docs, max_docs=len(docs))
        if g["support"] >= settings.grounding_threshold:  # faithfulness gate; coverage is judged by validate_guardrails
            return {"synth": llm}
        why = f"groq answer support {g['support']:.2f} < {settings.grounding_threshold}"
    return {"synth": {**local, "generator": "local-extractive", "fallback_reason": why}}


def validate_guardrails(s: AgentState) -> dict:
    g = grounding_score(s["query"], s["synth"], s["reranked"], max_docs=len(s["reranked"]))
    rc = s.get("retry_count", 0)
    decision = decide(g["score"], rc)
    upd: dict[str, Any] = {"grounding": g, "grounding_score": g["score"], "iteration": s.get("iteration", 0) + 1, "decision": decision}
    if decision == "retry":
        expansion = INTENTS.get(s.get("intent", ""), ("", set()))[0]
        upd.update({"retry_count": rc + 1, "current_query": f"{s['query']} {expansion}".strip(), "use_domain": False, "top_k": s["top_k"] + 3})
    return upd


def _sources(s: AgentState) -> str:
    return "\n".join(f"[{c['n']}] {c['source']} {c['section']} - {c['title']}" for c in s["synth"]["citations"])


def _telemetry_line(s: AgentState) -> str:
    t = s.get("telemetry")
    if not t or not t.get("corridors"):
        return ""
    top = "; ".join(f"{c['corridor']}: {c['avg_speed_kmh']} km/h avg, {c['speeding_pct']}% speeding" for c in t["corridors"][:3])
    return f"\n\nCorridor telemetry context (Gold layer, not a citation): {top}"


def dispatch_router(s: AgentState) -> dict:
    """Pass branch (grounding_score >= 0.85): auto-resolved dispatch response."""
    return {"final_answer": f"{s['synth']['answer']}\n\nSources:\n{_sources(s)}{_telemetry_line(s)}", "grounded": True, "outcome": "auto_resolved"}


def fallback_escalate(s: AgentState) -> dict:
    """Escalate branch (grounding_score < 0.85 after max_retries retries): human dispatcher takes over."""
    head = (f"**Escalated to human dispatcher** - grounding {s.get('grounding_score', 0):.2f} stayed below "
            f"{settings.grounding_threshold} after {s.get('retry_count', 0)} retries. Best-effort draft below; verify against the regulations.\n\n")
    return {"final_answer": f"{head}{s['synth']['answer']}\n\nSources:\n{_sources(s)}{_telemetry_line(s)}", "grounded": False, "outcome": "escalated"}


FUNCS = {
    "fetch_telemetry": fetch_telemetry,
    "retriever": retriever,
    "reason_synthesize": reason_synthesize,
    "validate_guardrails": validate_guardrails,
    "dispatch_router": dispatch_router,
    "fallback_escalate": fallback_escalate,
}
LINEAR_NEXT = {"fetch_telemetry": "retriever", "retriever": "reason_synthesize", "reason_synthesize": "validate_guardrails"}
TERMINALS = ("dispatch_router", "fallback_escalate")


def route_after_validation(s: AgentState) -> str:
    return {"pass": "dispatch_router", "retry": "retriever", "escalate": "fallback_escalate"}[s["decision"]]


def next_node(current: str, s: AgentState) -> str | None:
    if current == "validate_guardrails":
        return route_after_validation(s)
    return LINEAR_NEXT.get(current)  # terminals -> None (END)


# ----------------------------------------------------------------- execution
_HAS_LANGGRAPH = importlib.util.find_spec("langgraph") is not None
_compiled = None


def engine_name() -> str:
    return "langgraph" if _HAS_LANGGRAPH else "builtin"


def build_graph():
    global _compiled
    if _compiled is None and _HAS_LANGGRAPH:
        from langgraph.graph import END as LG_END, StateGraph

        g = StateGraph(AgentState)
        for n in NODES:
            g.add_node(n["id"], FUNCS[n["id"]])
        g.set_entry_point("fetch_telemetry")
        for a, b in LINEAR_NEXT.items():
            g.add_edge(a, b)
        g.add_conditional_edges(
            "validate_guardrails", route_after_validation,
            {"dispatch_router": "dispatch_router", "retriever": "retriever", "fallback_escalate": "fallback_escalate"},
        )
        g.add_edge("dispatch_router", LG_END)
        g.add_edge("fallback_escalate", LG_END)
        _compiled = g.compile()
    return _compiled


def _snapshot(s: AgentState) -> dict:
    return {
        "intent": s.get("intent"),
        "current_query": s.get("current_query"),
        "top_k": s.get("top_k"),
        "retry_count": s.get("retry_count"),
        "decision": s.get("decision"),
        "telemetry": s.get("telemetry"),
        "retrieved": [{"id": p["id"], "section": f"{p['source']} {p['section']}", "score": round(p["score"], 4)} for p in s.get("retrieved", [])],
        "reranked": [{"id": p["id"], "rerank_score": p["rerank_score"]} for p in s.get("reranked", [])],
        "answer": s.get("synth", {}).get("answer"),
        "generator": s.get("synth", {}).get("generator"),
        "fallback_reason": s.get("synth", {}).get("fallback_reason"),
        "grounding": s.get("grounding"),
    }


def _node_end(node: str, state: AgentState) -> dict:
    return {"type": "node_end", "node": node, "iteration": state.get("iteration", 0), "retry_count": state.get("retry_count", 0),
            "grounding_score": state.get("grounding_score"), "state": _snapshot(state)}


def stream_events(query: str) -> Iterator[dict]:
    """Yield node_start / node_end / final events (pacing is applied by the HTTP layer)."""
    state: AgentState = {"query": query}
    graph = build_graph()
    if graph is not None:
        yield {"type": "node_start", "node": "fetch_telemetry", "iteration": 0, "retry_count": 0}
        for chunk in graph.stream(state, stream_mode="updates"):
            for node, upd in chunk.items():
                state.update(upd or {})
                yield _node_end(node, state)
                nxt = next_node(node, state)
                if nxt:
                    yield {"type": "node_start", "node": nxt, "iteration": state.get("iteration", 0), "retry_count": state.get("retry_count", 0)}
    else:
        node: str | None = "fetch_telemetry"
        while node:
            yield {"type": "node_start", "node": node, "iteration": state.get("iteration", 0), "retry_count": state.get("retry_count", 0)}
            state.update(FUNCS[node](state))
            yield _node_end(node, state)
            node = next_node(node, state)
    terminal = "dispatch_router" if state.get("outcome") == "auto_resolved" else "fallback_escalate"
    yield {"type": "final", "node": terminal, "iteration": state.get("iteration", 0), "retry_count": state.get("retry_count", 0),
           "grounding_score": state.get("grounding_score"), "grounded": state.get("grounded"), "outcome": state.get("outcome"),
           "answer": state.get("final_answer"), "engine": engine_name(),
           "generator": state.get("synth", {}).get("generator"),
           "state": {**_snapshot(state), "answer": state.get("final_answer")}}
