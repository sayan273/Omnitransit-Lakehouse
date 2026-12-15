"""Lakehouse API: /api/v1/lakehouse/*"""
from __future__ import annotations

import pyarrow as pa
from fastapi import APIRouter, HTTPException, Query

from ..module1_lakehouse import compaction_zorder, medallion_store as store, seeding
from ..module1_lakehouse.seeding import LAST_ETL

router = APIRouter(prefix="/api/v1/lakehouse", tags=["lakehouse"])


def _json_rows(tbl: pa.Table) -> list[dict]:
    out = []
    for r in tbl.to_pylist():
        out.append({k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in r.items()})
    return out


@router.get("/status")
def status():
    return {"layers": {l: store.status(l) for l in ("bronze", "silver", "gold")}, "vision_events": store.status("bronze_vision")["rows"]}


@router.post("/ingest")
def ingest(n: int = Query(5000, ge=100, le=200_000), batches: int = Query(20, ge=1, le=200)):
    """Append `n` raw telemetry rows as `batches` micro-batches => many small Parquet files."""
    return seeding.ingest(n, batches)


@router.post("/etl")
def etl():
    try:
        return seeding.run_etl()
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/compact")
def compact(zorder: bool = True, layer: str = "bronze"):
    try:
        return compaction_zorder.compact(layer, zorder)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/delta-log/{layer}")
def delta_log(layer: str):
    if layer not in store.LAYERS:
        raise HTTPException(404, "unknown layer")
    return {"layer": layer, "entries": store.delta_log(layer)}


@router.get("/preview/{layer}")
def preview(layer: str, limit: int = Query(20, ge=1, le=200)):
    if layer not in store.LAYERS:
        raise HTTPException(404, "unknown layer")
    t = store.read(layer)
    if t is None:
        return {"columns": [], "rows": []}
    return {"columns": t.column_names, "rows": _json_rows(t.slice(0, limit))}


@router.post("/reset")
def reset():
    store.reset()
    LAST_ETL.clear()
    return {"ok": True}
