# OmniTransit Lakehouse — Persistent Architectural Rules

Agents (Claude / Antigravity) MUST follow these rules when editing this repo.

## Architecture
- **Module I (Priyanshi Saha)** — Delta Lake medallion lakehouse: Bronze (raw telemetry/detections) → Silver (Arrow-cleaned, derived features) → Gold (corridor aggregates). Real `_delta_log` via `deltalake` (delta-rs). Vectorised ETL with PyArrow only (no row loops). Small-file compaction + Morton Z-Order.
- **Module II (Sayan Bose)** — Intelligence: YOLOv8s perception (conf >= 0.50) → Bronze emitter; 768-D DPR embeddings + Qdrant HNSW (M=16, ef_search=128); multi-document RAG; 6-node cyclic LangGraph-style StateGraph with `grounding_score >= 0.85` exit gate.
- Backend: FastAPI, port **7860** (Hugging Face Spaces Docker). Frontend: Next.js 15 + Tailwind (Vercel), dark cyber-logistics theme.

## Rules
1. Never fake a measurement silently. Every endpoint that returns a model/benchmark number must include a `source` field: `"live"` (measured now on this server), `"fallback"` (deterministic stand-in because an optional dependency is missing) or `"empirical_report"` (figure taken verbatim from the three submitted B.Tech reports; see `backend/app/data/reported_metrics.json`). There are no placeholder values: do not add numbers to that file without a report to cite, and use `null` for figures the reports do not give.
2. Optional heavy deps (ultralytics, transformers, langgraph, tensorrt) must degrade gracefully to a deterministic fallback, flagged via `source: "fallback"`.
3. All paths/env come from `backend/app/config.py`. No hard-coded secrets.
4. Routers live under `/api/v1/<area>/`. WebSocket live stream at `/ws/live`.
5. `enterprise_cluster_reference/` scripts are reference-only (need Spark/Airflow/TensorRT cluster); never import them from the app.
6. Frontend reads backend URL from `NEXT_PUBLIC_API_URL` (default `http://localhost:7860`).

## API contract (frontend <-> backend)
All JSON. CORS open.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{status, version, deps:{deltalake,qdrant,ultralytics,langgraph,transformers}}` |
| WS | `/ws/live` | 1 msg/s: `{ts, vehicles:[{id,lat,lon,speed_kmh,heading,cargo,status}], kpis:{events_per_s,bronze_rows,silver_rows,gold_rows}}` |
| GET | `/api/v1/lakehouse/status` | `{layers:{bronze,silver,gold:{rows,files,version,size_bytes}}}` |
| POST | `/api/v1/lakehouse/ingest?n=5000` | synthetic telemetry → Bronze, many small files (`batches` param, default 20). Returns `{rows,files_written,version}` |
| POST | `/api/v1/lakehouse/etl` | Bronze→Silver→Gold. Returns `{silver_rows,gold_rows,arrow_ms,python_loop_ms,speedup,source}` |
| POST | `/api/v1/lakehouse/compact?zorder=true` | Returns `{layer,files_before,files_after,zorder_cols,scan_files_before,scan_files_after,skipping_ratio,duration_ms}` |
| GET | `/api/v1/lakehouse/delta-log/{layer}` | `{layer,entries:[{version,timestamp,operation,add_files,remove_files,metrics}]}` |
| GET | `/api/v1/lakehouse/preview/{layer}?limit=20` | `{columns:[...],rows:[{...}]}` |
| GET | `/api/v1/vision/samples` | `{frames:[{name,url}]}` (url served at `/static/frames/<name>`) |
| POST | `/api/v1/vision/detect` | multipart `file` or form `sample=<name>`. Returns `{detections:[{label,conf,bbox:[x1,y1,x2,y2],bbox_area,bbox_occupancy}],image_b64,latency_ms,model,source,bronze_event_id}` |
| GET | `/api/v1/vision/bronze-stream?limit=30` | latest detection events written to Bronze |
| GET | `/api/v1/agent/graph` | `{nodes:[{id,label,description}],edges:[{source,target,label}]}` (6 nodes, cyclic) |
| POST | `/api/v1/agent/run` | body `{query}`; **SSE** stream of events `{type:"node_start"|"node_end"|"final", node, state, grounding_score, iteration}` |
| GET | `/api/v1/benchmarks/summary` | `{zorder_compaction,arrow,lhbench,nurdin_cv,yolo,retrieval,rag,agent_latency}` each `{source:"empirical_report", module:"I"|"II"|"joint", ...}` plus `arrow.live` and `hnsw` (`source` live/fallback) |
| GET | `/api/v1/benchmarks/latency` | live probe: `{arrow_ms,qdrant_ms,yolo_ms,source}` |

### Startup, models and optional services
- On startup the lifespan embeds the SOPs and, if `bronze` has no rows, auto-seeds Bronze -> Silver -> Gold (`AUTO_SEED=0` disables; `SEED_ROWS` sizes it). `/health` reports the result under `auto_seed`.
- `USE_YOLO=1` (ultralytics) and `USE_DPR=1` (transformers + torch) switch to the real models; `QDRANT_URL` + `QDRANT_API_KEY` switch to Qdrant Cloud (HNSW M=16, ef_construct=200, ef_search=128), falling back to the embedded store if unreachable.
- `GROQ_API_KEY` enables Groq `llama-3.3-70b-versatile` answers (httpx REST). The answer is only used if its lines are token-supported by their cited passages; otherwise (or on any error) the local extractive cited answer is used. The final SSE event carries `generator`.
- The viva module switcher (`Joint | Module I | Module II`) is front-end only (`components/module-context.tsx`); benchmark sections carry `module` tags for it.
- Verify with `python backend/tests/test_api.py` (one-shot TestClient run, also collected by `pytest`) and `npm run build` in `frontend/`. Never leave `uvicorn --reload` / `npm run dev` running.

### The 6 LangGraph nodes (Module II Table 3.2)
`fetch_telemetry` -> `retriever` -> `reason_synthesize` -> `validate_guardrails`, then conditional edges out of `validate_guardrails`:
- **pass** (`grounding_score >= 0.85`) -> `dispatch_router` -> `END`
- **retry** (`grounding_score < 0.85` and `retry_count < 2`) -> back-edge to `retriever` (query rewrite, wider top_k)
- **escalate** (`grounding_score < 0.85` and `retry_count >= 2`) -> `fallback_escalate` -> `END`

`dispatch_router` and `fallback_escalate` are mutually exclusive terminal branches, never sequential. `/agent/graph` returns the 6 nodes plus edges to a virtual `END`; SSE events carry `retry_count`, and the `final` event carries `node` (the terminal branch taken) and `outcome` (`auto_resolved` | `escalated`). The report's single-pass 425.8 ms = 48.2 + 18.6 + 312.4 + 34.1 + 12.5 (pass path only).
