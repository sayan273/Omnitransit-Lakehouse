# OmniTransit backend - Hugging Face Space (Docker SDK). Listens on 7860, runs as uid 1000.
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# libgl1 / libglib2.0 are needed by OpenCV (pulled in by ultralytics)
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Hugging Face Spaces runs containers as uid 1000
RUN useradd -m -u 1000 user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH
WORKDIR /code

# 1) CPU-only PyTorch wheels (the default CUDA wheels are ~2 GB larger and useless on Space CPU hardware)
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision
# 2) everything else (requirements.txt also lists torch; it is already satisfied by the CPU wheel above)
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY --chown=user . /code
USER user

# Real models are ON by default in the image; set USE_YOLO=0 / USE_DPR=0 (Space variables) to fall back.
# Secrets (set in Space settings, never baked in): QDRANT_URL, QDRANT_API_KEY, GROQ_API_KEY
ENV USE_YOLO=1 \
    USE_DPR=1 \
    YOLO_WEIGHTS=/home/user/models/yolov8s.pt \
    HF_HOME=/home/user/.cache/huggingface \
    LAKE_URI=/tmp/lake \
    AUTO_SEED=1

# Bake the model weights into the image so the first request is not a multi-hundred-MB download.
# Tolerant on purpose: if the build has no network the app still starts and downloads (or falls back) at runtime.
RUN mkdir -p /home/user/models \
    && (cd /home/user/models && python -c "from ultralytics import YOLO; YOLO('yolov8s.pt')" \
        && python -c "from transformers import DPRContextEncoder, DPRQuestionEncoder; DPRContextEncoder.from_pretrained('facebook/dpr-ctx_encoder-single-nq-base'); DPRQuestionEncoder.from_pretrained('facebook/dpr-question_encoder-single-nq-base')") \
    || echo "model pre-fetch skipped; weights will be fetched on first use"

EXPOSE 7860
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]
