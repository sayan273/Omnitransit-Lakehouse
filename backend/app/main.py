"""OmniTransit Lakehouse - FastAPI entry (Hugging Face Space, port 7860)."""
from __future__ import annotations

import asyncio
import importlib.util
import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from . import fleet_sim
from .config import settings
from .module1_lakehouse import medallion_store as store, seeding
from .module2_intelligence import langgraph_agent, yolo_perception
from .module2_intelligence.dpr_qdrant import get_index
from .routers import agent_routes, benchmarks_routes, lakehouse_routes, vision_routes

VERSION = "1.1.0"
log = logging.getLogger("omnitransit")
SEED_RESULT: dict = {"seeded": False, "reason": "not run"}


@asynccontextmanager
async def lifespan(app: FastAPI):
    global SEED_RESULT
    yolo_perception.ensure_sample_frames()
    await asyncio.to_thread(get_index)  # embeds + indexes seed SOPs (DPR / Qdrant Cloud when configured)
    SEED_RESULT = await asyncio.to_thread(seeding.seed_if_empty)  # Bronze -> Silver -> Gold on first boot
    yield


app = FastAPI(title="OmniTransit Lakehouse", version=VERSION, lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"])
settings.frames_dir.mkdir(parents=True, exist_ok=True)
app.mount("/static/frames", StaticFiles(directory=settings.frames_dir), name="frames")

for r in (lakehouse_routes, vision_routes, agent_routes, benchmarks_routes):
    app.include_router(r.router)


def _has(mod: str) -> bool:
    return importlib.util.find_spec(mod) is not None


@app.get("/health")
def health():
    idx = get_index()
    return {
        "status": "ok",
        "version": VERSION,
        "deps": {
            "deltalake": _has("deltalake"),
            "qdrant": _has("qdrant_client"),
            "ultralytics": _has("ultralytics") and settings.use_yolo,
            "langgraph": langgraph_agent.engine_name() == "langgraph",
            "transformers": idx.embedder.source == "live",
        },
        "qdrant_mode": idx.mode,
        "qdrant_note": idx.note,
        "embedder": idx.embedder.model_name,
        "llm": "groq:" + settings.groq_model if settings.groq_api_key else "local-extractive",
        "auto_seed": SEED_RESULT,
    }


_kpi_cache: dict = {"t": 0.0, "v": {}}


def _kpis() -> dict:
    now = time.time()
    if now - _kpi_cache["t"] > 5:
        _kpi_cache["v"] = {f"{l}_rows": store.status(l)["rows"] for l in ("bronze", "silver", "gold")}
        _kpi_cache["t"] = now
    return _kpi_cache["v"]


@app.websocket("/ws/live")
async def live(ws: WebSocket):
    await ws.accept()
    try:
        while True:
            t = time.time()
            vehicles = fleet_sim.live_snapshot(t)
            kpis = await asyncio.to_thread(_kpis)
            await ws.send_json({"ts": t, "vehicles": vehicles, "kpis": {"events_per_s": len(vehicles), **kpis}})
            await asyncio.sleep(1.0)
    except (WebSocketDisconnect, RuntimeError):
        return
