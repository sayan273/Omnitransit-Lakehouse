"""Vision API: /api/v1/vision/*"""
from __future__ import annotations

import io

import pyarrow.compute as pc
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from PIL import Image

from ..config import settings
from ..module1_lakehouse import medallion_store as store
from ..module2_intelligence import yolo_perception as yp

router = APIRouter(prefix="/api/v1/vision", tags=["vision"])


@router.get("/samples")
def samples():
    names = yp.ensure_sample_frames()
    return {"frames": [{"name": n, "url": f"/static/frames/{n}"} for n in names]}


@router.post("/detect")
async def detect(file: UploadFile | None = File(None), sample: str | None = Form(None)):
    if file is not None:
        try:
            img = Image.open(io.BytesIO(await file.read())).convert("RGB")
        except Exception:
            raise HTTPException(400, "could not decode image")
        name = file.filename or "upload"
    elif sample:
        p = settings.frames_dir / sample
        if not p.is_file() or p.parent != settings.frames_dir:
            raise HTTPException(404, "unknown sample frame")
        img, name = Image.open(p).convert("RGB"), sample
    else:
        raise HTTPException(400, "provide `file` or `sample`")
    result = yp.run_inference(img, name)
    result["bronze_event_id"] = await yp.emit_bronze(result)
    return result


@router.get("/bronze-stream")
def bronze_stream(limit: int = Query(30, ge=1, le=200)):
    t = store.read("bronze_vision")
    if t is None or t.num_rows == 0:
        return {"events": []}
    t = t.sort_by([("ts", "descending")]).slice(0, limit)
    rows = [{k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in r.items()} for r in t.to_pylist()]
    return {"events": rows}
