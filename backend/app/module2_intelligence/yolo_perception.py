"""YOLOv8s perception (conf >= 0.50) with an async Bronze emitter.

  * USE_YOLO=1 and `ultralytics` installed -> real yolov8s weights                      [live]
  * otherwise -> colour-segmentation detector tuned to the synthetic dock-frame palette  [fallback]
    (it only recognises the bundled sample scenes; it is NOT a general object detector)
"""
from __future__ import annotations

import asyncio
import base64
import importlib.util
import io
import time
import uuid
from collections import deque
from datetime import datetime, timezone

import numpy as np
import pyarrow as pa
from PIL import Image, ImageDraw, ImageFont

from ..config import settings
from ..module1_lakehouse import arrow_etl, medallion_store as store

PALETTE = {  # label -> RGB used by the sample frame generator
    "truck": (40, 90, 200),
    "cargo_pallet": (230, 120, 20),
    "seal": (220, 30, 40),
    "hazmat_placard": (250, 220, 0),
}
DRAW = {"truck": "#4f9dff", "cargo_pallet": "#ffb020", "seal": "#ff4d6d", "hazmat_placard": "#ffe600"}
FRAME_W, FRAME_H = 960, 540

VISION_SCHEMA = pa.schema(
    [("event_id", pa.string()), ("ts", pa.timestamp("us", tz="UTC")), ("frame_name", pa.string()), ("label", pa.string()),
     ("conf", pa.float64()), ("x1", pa.float64()), ("y1", pa.float64()), ("x2", pa.float64()), ("y2", pa.float64()),
     ("frame_w", pa.float64()), ("frame_h", pa.float64()), ("model", pa.string())]
)


# ----------------------------------------------------------------- sample frames
def _scene(name: str) -> Image.Image:
    img = Image.new("RGB", (FRAME_W, FRAME_H), (46, 52, 64))
    d = ImageDraw.Draw(img)
    for y in range(FRAME_H):
        g = 40 + int(30 * y / FRAME_H)
        d.line([(0, y), (FRAME_W, y)], fill=(g, g + 4, g + 14))
    d.rectangle([0, 400, FRAME_W, FRAME_H], fill=(58, 58, 62))  # dock apron
    for x in range(0, FRAME_W, 80):
        d.rectangle([x, 470, x + 40, 476], fill=(200, 200, 200))
    tr = PALETTE["truck"]
    if name == "dock_hazmat_truck":
        d.rectangle([120, 190, 640, 400], fill=tr)
        d.rectangle([640, 250, 780, 400], fill=tr)
        d.rectangle([660, 265, 740, 320], fill=(120, 160, 190))
        pc = PALETTE["hazmat_placard"]
        cx, cy = 380, 295
        d.polygon([(cx, cy - 55), (cx + 55, cy), (cx, cy + 55), (cx - 55, cy)], fill=pc)
        d.rectangle([118, 360, 130, 372], fill=PALETTE["seal"])
    elif name == "dock_cargo_seal":
        d.rectangle([60, 170, 560, 400], fill=tr)
        d.rectangle([560, 240, 700, 400], fill=tr)
        d.rectangle([535, 265, 555, 285], fill=PALETTE["seal"])
        for i, (x, y) in enumerate([(640, 330), (740, 330), (690, 255), (800, 330)]):
            d.rectangle([x, y, x + 80, y + 70], fill=PALETTE["cargo_pallet"])
    else:  # fleet_yard
        d.rectangle([80, 230, 400, 400], fill=tr)
        d.rectangle([400, 280, 480, 400], fill=tr)
        d.rectangle([560, 210, 900, 400], fill=tr)
        d.polygon([(240, 270), (280, 310), (240, 350), (200, 310)], fill=PALETTE["hazmat_placard"])
        d.rectangle([120, 90, 200, 150], fill=PALETTE["cargo_pallet"])
    for wx in ([200, 330, 700, 840] if name != "dock_hazmat_truck" else [200, 330, 700]):
        d.ellipse([wx - 34, 380, wx + 34, 448], fill=(18, 18, 20))
    return img


def ensure_sample_frames() -> list[str]:
    settings.frames_dir.mkdir(parents=True, exist_ok=True)
    names = ["dock_hazmat_truck", "dock_cargo_seal", "fleet_yard"]
    for n in names:
        p = settings.frames_dir / f"{n}.png"
        if not p.exists():
            _scene(n).save(p)
    return [f"{n}.png" for n in names]


# ----------------------------------------------------------------- detectors
_yolo = None
_yolo_tried = False


def _load_yolo():
    global _yolo, _yolo_tried
    if _yolo_tried:
        return _yolo
    _yolo_tried = True
    if settings.use_yolo and importlib.util.find_spec("ultralytics"):
        try:
            from ultralytics import YOLO

            _yolo = YOLO(settings.yolo_weights)
        except Exception:
            _yolo = None
    return _yolo


def _components(mask: np.ndarray, min_cells: int = 6):
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    boxes = []
    for sy in range(h):
        for sx in range(w):
            if not mask[sy, sx] or seen[sy, sx]:
                continue
            q = deque([(sy, sx)])
            seen[sy, sx] = True
            x0 = x1 = sx
            y0 = y1 = sy
            n = 0
            while q:
                y, x = q.popleft()
                n += 1
                x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
                for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
            if n >= min_cells:
                boxes.append((x0, y0, x1 + 1, y1 + 1, n))
    return boxes


def _fallback_detect(img: Image.Image) -> list[dict]:
    step = 4
    small = np.asarray(img.convert("RGB").resize((img.width // step, img.height // step), Image.NEAREST)).astype(int)
    sx, sy = img.width / small.shape[1], img.height / small.shape[0]
    out = []
    for label, rgb in PALETTE.items():
        mask = np.abs(small - np.array(rgb)).sum(axis=2) < 70
        for x0, y0, x1, y1, n in _components(mask, min_cells=2 if label == "seal" else 8):
            fill = n / max((x1 - x0) * (y1 - y0), 1)
            out.append({"label": label, "conf": round(min(0.5 + 0.49 * fill, 0.99), 3),
                        "bbox": [round(x0 * sx, 1), round(y0 * sy, 1), round(x1 * sx, 1), round(y1 * sy, 1)]})
    return out


def detect(img: Image.Image) -> tuple[list[dict], str, str]:
    """Returns (detections, model_name, source)."""
    model = _load_yolo()
    if model is not None:
        res = model.predict(img, conf=settings.yolo_conf, verbose=False)[0]
        dets = [{"label": res.names[int(b.cls)], "conf": round(float(b.conf), 3), "bbox": [round(v, 1) for v in b.xyxy[0].tolist()]} for b in res.boxes]
        return dets, "yolov8s", "live"
    dets = _fallback_detect(img)
    return dets, "color-segmentation-fallback", "fallback"


def annotate(img: Image.Image, dets: list[dict]) -> str:
    im = img.convert("RGB").copy()
    d = ImageDraw.Draw(im)
    font = ImageFont.load_default()
    for det in dets:
        x1, y1, x2, y2 = det["bbox"]
        col = DRAW.get(det["label"], "#00e5ff")
        d.rectangle([x1, y1, x2, y2], outline=col, width=3)
        tag = f"{det['label']} {det['conf']:.2f}"
        d.rectangle([x1, max(y1 - 14, 0), x1 + 7 * len(tag) + 6, max(y1 - 14, 0) + 14], fill=col)
        d.text((x1 + 3, max(y1 - 13, 0)), tag, fill=(0, 0, 0), font=font)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


# ----------------------------------------------------------------- pipeline + async Bronze emitter
def run_inference(img: Image.Image, frame_name: str) -> dict:
    t0 = time.perf_counter()
    dets, model, source = detect(img)
    dets = [d for d in dets if d["conf"] >= settings.yolo_conf]
    latency = (time.perf_counter() - t0) * 1000
    w, h = img.size
    if dets:
        tbl = pa.table({
            "x1": [d["bbox"][0] for d in dets], "y1": [d["bbox"][1] for d in dets],
            "x2": [d["bbox"][2] for d in dets], "y2": [d["bbox"][3] for d in dets],
            "frame_w": [float(w)] * len(dets), "frame_h": [float(h)] * len(dets),
        })
        feats = arrow_etl.add_bbox_features(tbl)
        for d, a, o in zip(dets, feats["bbox_area"].to_pylist(), feats["bbox_occupancy"].to_pylist()):
            d["bbox_area"] = round(a, 1)
            d["bbox_occupancy"] = round(o, 5)
    return {"detections": dets, "image_b64": annotate(img, dets), "latency_ms": round(latency, 2),
            "model": model, "source": source, "frame_w": w, "frame_h": h, "frame_name": frame_name}


def _emit_bronze_sync(result: dict) -> str:
    ev = uuid.uuid4().hex[:16]
    now = datetime.now(timezone.utc)
    dets = result["detections"]
    if not dets:
        return ev
    tbl = pa.table({
        "event_id": [f"{ev}-{i}" for i in range(len(dets))],
        "ts": pa.array([now] * len(dets), pa.timestamp("us", tz="UTC")),
        "frame_name": [result["frame_name"]] * len(dets),
        "label": [d["label"] for d in dets],
        "conf": [d["conf"] for d in dets],
        "x1": [d["bbox"][0] for d in dets], "y1": [d["bbox"][1] for d in dets],
        "x2": [d["bbox"][2] for d in dets], "y2": [d["bbox"][3] for d in dets],
        "frame_w": [float(result["frame_w"])] * len(dets), "frame_h": [float(result["frame_h"])] * len(dets),
        "model": [result["model"]] * len(dets),
    }, schema=VISION_SCHEMA)
    store.write("bronze_vision", tbl)
    return ev


async def emit_bronze(result: dict) -> str:
    """Async Bronze emitter: the Delta commit runs in a worker thread so the event loop stays free."""
    return await asyncio.to_thread(_emit_bronze_sync, result)
