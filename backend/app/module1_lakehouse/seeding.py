"""Shared Bronze -> Silver -> Gold pipeline run + first-boot auto-seeding."""
from __future__ import annotations

import logging
import time

import pyarrow.compute as pc

from ..config import settings
from . import arrow_etl, medallion_store as store

log = logging.getLogger("omnitransit.seed")

# Last ETL run (HTTP-triggered or auto-seeded); surfaced by /benchmarks/summary as the `live` Arrow block.
LAST_ETL: dict = {}


def ingest(n: int, batches: int) -> dict:
    """Append `n` raw telemetry rows as `batches` micro-batches (=> many small Parquet files)."""
    per = max(n // batches, 1)
    version = -1
    rows = 0
    for _ in range(batches):
        version = store.write("bronze", arrow_etl.GENERATOR.batch(per))
        rows += per
    return {"rows": rows, "files_written": batches, "version": version}


def run_etl() -> dict:
    """Bronze -> Silver -> Gold. Raises ValueError when Bronze is empty."""
    bronze = store.read("bronze")
    if bronze is None or bronze.num_rows == 0:
        raise ValueError("Bronze is empty - call /ingest first")
    t0 = time.perf_counter()
    silver = arrow_etl.bronze_to_silver(bronze)
    gold = arrow_etl.silver_to_gold(silver)
    pipeline_ms = (time.perf_counter() - t0) * 1000
    store.write("silver", silver, mode="overwrite")
    store.write("gold", gold, mode="overwrite")
    cmp = arrow_etl.timed_arrow_vs_loop(bronze.filter(pc.less_equal(bronze["lat"], 90.0)))
    res = {
        "bronze_rows": bronze.num_rows,
        "silver_rows": silver.num_rows,
        "gold_rows": gold.num_rows,
        "dropped_rows": bronze.num_rows - silver.num_rows,
        "pipeline_ms": round(pipeline_ms, 2),
        "arrow_ms": cmp["arrow_ms"],
        "python_loop_ms": cmp["python_loop_ms"],
        "speedup": cmp["speedup"],
        "rows_compared": cmp["rows_compared"],
        "source": "live",
    }
    LAST_ETL.update(res)
    return res


def lake_is_empty() -> bool:
    return store.status("bronze")["rows"] == 0


def seed_if_empty() -> dict:
    """Seed Bronze -> Silver -> Gold when the lake has no Bronze rows. Never raises (startup must not fail)."""
    if not settings.auto_seed:
        return {"seeded": False, "reason": "AUTO_SEED disabled"}
    try:
        if not lake_is_empty():
            return {"seeded": False, "reason": "lake already populated"}
        t0 = time.perf_counter()
        ing = ingest(settings.seed_rows, max(settings.seed_batches, 1))
        etl = run_etl()
        out = {"seeded": True, "ingest": ing, "etl": etl, "seconds": round(time.perf_counter() - t0, 2)}
        log.info("auto-seeded lake: %s", out)
        return out
    except Exception as e:  # noqa: BLE001 - e.g. S3 unreachable; the API must still come up
        log.warning("auto-seed failed: %s", e)
        return {"seeded": False, "reason": f"error: {e}"}
