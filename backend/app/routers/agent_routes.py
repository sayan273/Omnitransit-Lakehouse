"""Agent API: /api/v1/agent/*  (SSE streaming of the 6-node graph)"""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..module2_intelligence import langgraph_agent as agent

router = APIRouter(prefix="/api/v1/agent", tags=["agent"])


class RunRequest(BaseModel):
    query: str


@router.get("/graph")
def graph():
    return {"nodes": agent.NODES, "edges": agent.EDGES, "engine": agent.engine_name()}


@router.post("/run")
async def run(req: RunRequest):
    async def gen():
        it = agent.stream_events(req.query)
        sentinel = object()
        while True:
            ev = await asyncio.to_thread(next, it, sentinel)
            if ev is sentinel:
                break
            yield f"data: {json.dumps(ev, default=str)}\n\n"
            if ev["type"] != "final":
                await asyncio.sleep(0.45)  # pacing so the UI can animate node activity

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
