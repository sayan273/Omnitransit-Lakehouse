"""
REFERENCE SCRIPT (GPU-only) - Module II: YOLOv8s -> ONNX -> TensorRT FP16 engine exporter
Author: Sayan Bose

Requires an NVIDIA GPU with CUDA + TensorRT (not available in the demo backend, which uses
`yolo_perception.py` with PyTorch weights or the labelled fallback detector).

Usage:  python module2_yolov8s_tensorrt_exporter.py --weights yolov8s.pt --imgsz 640 --data dock.yaml
"""
from __future__ import annotations

import argparse
import statistics
import time
from pathlib import Path

CONF_THRESHOLD = 0.50


def export_engine(weights: str, imgsz: int, half: bool, int8_data: str | None, workspace_gb: int) -> Path:
    from ultralytics import YOLO

    model = YOLO(weights)
    out = model.export(
        format="engine",        # TensorRT
        imgsz=imgsz,
        half=half and not int8_data,
        int8=bool(int8_data),
        data=int8_data,         # calibration set for INT8
        dynamic=False,
        simplify=True,
        workspace=workspace_gb,
        device=0,
        batch=1,
    )
    return Path(out)


def benchmark(path: str, source: str, runs: int = 200, warmup: int = 20) -> dict:
    from ultralytics import YOLO

    model = YOLO(path, task="detect")
    for _ in range(warmup):
        model.predict(source, conf=CONF_THRESHOLD, verbose=False)
    lat = []
    for _ in range(runs):
        t0 = time.perf_counter()
        model.predict(source, conf=CONF_THRESHOLD, verbose=False)
        lat.append((time.perf_counter() - t0) * 1000)
    lat.sort()
    return {
        "model": path,
        "p50_ms": round(statistics.median(lat), 2),
        "p95_ms": round(lat[int(0.95 * len(lat)) - 1], 2),
        "fps": round(1000 / statistics.mean(lat), 1),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", default="yolov8s.pt")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--int8-data", default=None, help="dataset yaml for INT8 calibration")
    ap.add_argument("--workspace-gb", type=int, default=4)
    ap.add_argument("--bench-image", default="sample.jpg")
    a = ap.parse_args()

    engine = export_engine(a.weights, a.imgsz, half=True, int8_data=a.int8_data, workspace_gb=a.workspace_gb)
    print("engine:", engine)
    if Path(a.bench_image).exists():
        print("PyTorch :", benchmark(a.weights, a.bench_image))
        print("TensorRT:", benchmark(str(engine), a.bench_image))


if __name__ == "__main__":
    main()
