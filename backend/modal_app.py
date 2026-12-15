"""Modal serverless deployment wrapper for OmniTransit Lakehouse FastAPI backend.

Deploy:
  1) modal token new
  2) modal secret create omnitransit-secrets GROQ_API_KEY=... GROQ_MODEL=qwen/qwen3.8-27b
  3) modal deploy modal_app.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import modal

ROOT = Path(__file__).resolve().parent

app = modal.App("omnitransit-lakehouse")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libgl1", "libglib2.0-0")
    .pip_install("torch", "torchvision", index_url="https://download.pytorch.org/whl/cpu")
    .pip_install_from_requirements(str(ROOT / "requirements.txt"))
    .env(
        {
            "USE_YOLO": "1",
            "USE_DPR": "1",
            "YOLO_WEIGHTS": "/root/models/yolov8s.pt",
            "HF_HOME": "/root/.cache/huggingface",
            "LAKE_URI": "/tmp/lake",
            "AUTO_SEED": "1",
            "CORS_ORIGINS": "*",
        }
    )
    .run_commands(
        "mkdir -p /root/models",
        "cd /root/models && python -c \"from ultralytics import YOLO; YOLO('yolov8s.pt')\"",
        (
            "python -c \"from transformers import AutoTokenizer, DPRContextEncoder, DPRQuestionEncoder; "
            "c='facebook/dpr-ctx_encoder-single-nq-base'; q='facebook/dpr-question_encoder-single-nq-base'; "
            "AutoTokenizer.from_pretrained(c); DPRContextEncoder.from_pretrained(c); "
            "AutoTokenizer.from_pretrained(q); DPRQuestionEncoder.from_pretrained(q)\""
        ),
    )
    .add_local_dir(ROOT / "app", remote_path="/code/app", ignore=["__pycache__", "*.pyc"])
)


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("omnitransit-secrets")],
    cpu=2.0,
    memory=4096,
    scaledown_window=300,
    timeout=300,
)
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def web():
    if "/code" not in sys.path:
        sys.path.insert(0, "/code")
    from app.main import app as fastapi_app

    return fastapi_app
