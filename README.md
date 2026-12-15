# OmniTransit Lakehouse

Delta Lake medallion lakehouse (Module I, Priyanshi Saha) + vision / RAG intelligence (Module II, Sayan Bose) for hazmat & fleet logistics.
Architecture rules and the full API contract are in [CLAUDE.md](CLAUDE.md).

## Run locally (no Docker)

```powershell
# backend  -> http://localhost:7860/docs
cd backend
pip install -r requirements.txt
uvicorn app.main:app --port 7860

# frontend -> http://localhost:3000
cd frontend
npm install
npm run dev
```

Demo flow: **Lakehouse** page -> Ingest -> Run ETL -> Compact (Z-Order) -> watch `_delta_log` and file-skipping; **Vision** -> pick a sample frame; **Agent** -> ask a hazmat / hours-of-service question; **Benchmarks**.

## Full stack (MinIO + Qdrant + backend + frontend)

```
docker compose up --build
```

With `QDRANT_URL` set the vector store is a real Qdrant server (HNSW M=16, ef_construct=200, ef_search=128) and a live recall@10 is reported.

## First boot, real models, Qdrant Cloud, Groq

- **Auto-seed:** if the lake is empty the API seeds Bronze -> Silver -> Gold (default 20,000 rows) on startup, so every page has data immediately. `AUTO_SEED=0` disables it.
- **Real YOLOv8s / DPR:** `USE_YOLO=1` and `USE_DPR=1` (the Docker image ships CPU PyTorch, ultralytics and transformers and pre-fetches the weights). Without them the app falls back and labels results `source: "fallback"`.
- **Qdrant Cloud:** set `QDRANT_URL` and `QDRANT_API_KEY`. If the cluster is unreachable the app logs it (`/health` -> `qdrant_note`) and uses the embedded store.
- **Groq (optional):** set `GROQ_API_KEY` to have `llama-3.3-70b-versatile` write the answer from the retrieved passages (plain `httpx` REST call). Answers that are not supported by their cited passages, and any network/quota error, fall back to the local extractive cited answer. See `backend/.env.example`.

## Viva module switcher

The top navbar filters the whole UI: **Joint Platform** | **Module I: Priyanshi Saha (23013001614)** | **Module II: Sayan Bose (23013002155)**. The choice is remembered and trims the sidebar and the Benchmarks page to that module.

## Verify (bounded, nothing left running)

```powershell
cd backend;  python tests/test_api.py      # one-shot FastAPI TestClient run (or: pip install pytest; pytest)
cd frontend; npm run build                 # type-checks and builds
```

## Honesty notes

- Benchmark figures in `backend/app/data/reported_metrics.json` come from the three submitted B.Tech reports and are tagged `source: "empirical_report"`; a `null` means the report does not give that number. Figures measured on the running server are tagged `live`.
- The report figures (RTX 4090 TensorRT, 32 vCPU Spark cluster, 3 TB TPC-DS, ...) were measured on hardware this repo does not run on; the live probe on the Benchmarks page measures *this* server and is not comparable.
- Optional heavy deps degrade gracefully and are labelled `source: "fallback"`: YOLOv8s (`USE_YOLO=1`), DPR encoders (`USE_DPR=1`).
- The fallback detector is colour segmentation that only understands the bundled synthetic sample frames.
- `enterprise_cluster_reference/` holds Spark / Airflow / TensorRT scripts that need a cluster or GPU; they are reference only and never imported.
- Seed SOP passages (60+ items covering 49 CFR hazmat, brake / thermal maintenance, seal tampering and corridor rerouting) are paraphrased summaries for demo use, not legal text.

## Deploy

- Backend: Hugging Face Space (Docker SDK, port 7860, non-root uid 1000) from `backend/`; add `QDRANT_URL`, `QDRANT_API_KEY`, `GROQ_API_KEY` as Space secrets; `LAKE_URI` / `S3_*` for R2.
- Frontend: Vercel project rooted at `frontend/`, env `NEXT_PUBLIC_API_URL=<space url>`.
