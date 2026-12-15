"""Bronze / Silver / Gold Delta Lake store (real `_delta_log`, via delta-rs)."""
from __future__ import annotations

import json
import threading
from pathlib import Path

import pyarrow as pa
from deltalake import DeltaTable, write_deltalake

from ..config import settings

LAYERS = ("bronze", "silver", "gold", "bronze_vision")
LOCK = threading.RLock()  # delta-rs commits are serialised per process


def table_uri(layer: str) -> str:
    if layer not in LAYERS:
        raise KeyError(f"unknown layer {layer!r}")
    if settings.lake_uri.startswith("s3://"):
        return f"{settings.lake_uri.rstrip('/')}/{layer}"
    return str(Path(settings.lake_uri) / layer)


def exists(layer: str) -> bool:
    return DeltaTable.is_deltatable(table_uri(layer), storage_options=settings.storage_options)


def open_table(layer: str) -> DeltaTable | None:
    if not exists(layer):
        return None
    return DeltaTable(table_uri(layer), storage_options=settings.storage_options)


def to_arrow(obj) -> pa.Table:
    """Convert delta-rs / arro3 results to a pyarrow Table."""
    if isinstance(obj, pa.Table):
        return obj
    if isinstance(obj, pa.RecordBatch):
        return pa.Table.from_batches([obj])
    try:
        return pa.table(obj)
    except Exception:
        return pa.Table.from_batches([pa.record_batch(obj)])


def write(layer: str, table: pa.Table, mode: str = "append") -> int:
    """Commit `table` to `layer`; returns the new table version."""
    with LOCK:
        write_deltalake(table_uri(layer), table, mode=mode, storage_options=settings.storage_options)
        return open_table(layer).version()


def read(layer: str, columns: list[str] | None = None) -> pa.Table | None:
    dt = open_table(layer)
    if dt is None:
        return None
    return dt.to_pyarrow_dataset().to_table(columns=columns)


def add_actions(layer: str) -> pa.Table | None:
    dt = open_table(layer)
    if dt is None:
        return None
    return to_arrow(dt.get_add_actions(flatten=True))


def reset(layer: str | None = None) -> None:
    import shutil

    with LOCK:
        for lyr in [layer] if layer else LAYERS:
            if not settings.lake_uri.startswith("s3://"):
                shutil.rmtree(table_uri(lyr), ignore_errors=True)


def status(layer: str) -> dict:
    dt = open_table(layer)
    if dt is None:
        return {"rows": 0, "files": 0, "version": -1, "size_bytes": 0}
    acts = to_arrow(dt.get_add_actions(flatten=True))
    rows = sum(v or 0 for v in acts["num_records"].to_pylist()) if "num_records" in acts.column_names else 0
    size = sum(v or 0 for v in acts["size_bytes"].to_pylist()) if "size_bytes" in acts.column_names else 0
    return {"rows": rows, "files": acts.num_rows, "version": dt.version(), "size_bytes": size}


def delta_log(layer: str) -> list[dict]:
    """Parse the raw `_delta_log/*.json` commits (local lake) or fall back to table history."""
    uri = table_uri(layer)
    log_dir = Path(uri) / "_delta_log"
    entries: list[dict] = []
    if not settings.lake_uri.startswith("s3://") and log_dir.exists():
        for f in sorted(log_dir.glob("*.json")):
            version = int(f.stem)
            add = rem = 0
            info: dict = {}
            for line in f.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                rec = json.loads(line)
                if "add" in rec:
                    add += 1
                elif "remove" in rec:
                    rem += 1
                elif "commitInfo" in rec:
                    info = rec["commitInfo"]
            entries.append(
                {
                    "version": version,
                    "timestamp": info.get("timestamp"),
                    "operation": info.get("operation", "UNKNOWN"),
                    "add_files": add,
                    "remove_files": rem,
                    "metrics": info.get("operationMetrics", {}),
                }
            )
        return entries
    dt = open_table(layer)
    if dt is None:
        return []
    for h in reversed(dt.history()):
        entries.append(
            {
                "version": h.get("version"),
                "timestamp": h.get("timestamp"),
                "operation": h.get("operation", "UNKNOWN"),
                "add_files": int(h.get("operationMetrics", {}).get("num_added_files", 0) or 0),
                "remove_files": int(h.get("operationMetrics", {}).get("num_removed_files", 0) or 0),
                "metrics": h.get("operationMetrics", {}),
            }
        )
    return entries
