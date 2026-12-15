"""Central settings. Everything is overridable through environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"


def _bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(int(default))).lower() in ("1", "true", "yes", "on")


@dataclass
class Settings:
    # --- Lakehouse (local path, or s3://bucket/prefix for MinIO / Cloudflare R2) ---
    lake_uri: str = os.getenv("LAKE_URI", str(BASE_DIR.parent / "lake_data"))
    s3_endpoint: str = os.getenv("S3_ENDPOINT", "")
    s3_access_key: str = os.getenv("S3_ACCESS_KEY", "")
    s3_secret_key: str = os.getenv("S3_SECRET_KEY", "")
    s3_region: str = os.getenv("S3_REGION", "auto")

    # --- Qdrant (empty URL => embedded in-process store) ---
    qdrant_url: str = os.getenv("QDRANT_URL", "")
    qdrant_api_key: str = os.getenv("QDRANT_API_KEY", "")
    qdrant_collection: str = os.getenv("QDRANT_COLLECTION", "sop_passages")
    hnsw_m: int = 16
    hnsw_ef_construct: int = 200
    hnsw_ef_search: int = 128
    embed_dim: int = 768

    # --- Models ---
    yolo_weights: str = os.getenv("YOLO_WEIGHTS", "yolov8s.pt")
    yolo_conf: float = 0.50
    use_yolo: bool = _bool("USE_YOLO", False)  # real weights download on first use
    use_dpr: bool = _bool("USE_DPR", False)

    # --- Agent ---
    grounding_threshold: float = 0.85
    max_retries: int = 2  # validate_guardrails back-edges to `retriever` before escalating
    # Optional LLM synthesis (httpx REST call to Groq); empty key => local extractive citations only
    groq_api_key: str = os.getenv("GROQ_API_KEY", "")
    groq_model: str = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    groq_url: str = os.getenv("GROQ_URL", "https://api.groq.com/openai/v1/chat/completions")
    groq_timeout_s: float = float(os.getenv("GROQ_TIMEOUT_S", "20"))

    # --- Startup seeding (Bronze -> Silver -> Gold when the lake is empty) ---
    auto_seed: bool = _bool("AUTO_SEED", True)
    seed_rows: int = int(os.getenv("SEED_ROWS", "20000"))
    seed_batches: int = int(os.getenv("SEED_BATCHES", "20"))

    # --- Misc ---
    cors_origins: list[str] = field(default_factory=lambda: os.getenv("CORS_ORIGINS", "*").split(","))
    frames_dir: Path = DATA_DIR / "sample_dock_frames"
    seed_sops: Path = DATA_DIR / "seed_sops.json"
    reported_metrics: Path = DATA_DIR / "reported_metrics.json"

    @property
    def storage_options(self) -> dict | None:
        if not self.lake_uri.startswith("s3://"):
            return None
        opts = {
            "AWS_ACCESS_KEY_ID": self.s3_access_key,
            "AWS_SECRET_ACCESS_KEY": self.s3_secret_key,
            "AWS_REGION": self.s3_region,
            "AWS_S3_ALLOW_UNSAFE_RENAME": "true",
        }
        if self.s3_endpoint:
            opts["AWS_ENDPOINT_URL"] = self.s3_endpoint
            if self.s3_endpoint.startswith("http://"):
                opts["AWS_ALLOW_HTTP"] = "true"
        return opts


settings = Settings()
