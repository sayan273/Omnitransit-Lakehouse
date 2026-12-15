"""Small-file compaction (OPTIMIZE) + Morton Z-Order, with measurable file-skipping.

Uses delta-rs native `optimize.z_order`. If the native op is unavailable it falls back to a
manual Morton-sort rewrite (reported with source="fallback").
"""
from __future__ import annotations

import time

import numpy as np
import pyarrow as pa

from . import medallion_store as store

# Demo query window (~ 2 deg x 2 deg around Houston) used to measure data skipping.
SKIP_BBOX = {"lat": (29.0, 31.0), "lon": (-96.5, -94.5)}
TARGET_FILES = 8


def _spread_bits(v: np.ndarray) -> np.ndarray:
    v = v.astype(np.uint64) & np.uint64(0xFFFF)
    v = (v | (v << np.uint64(8))) & np.uint64(0x00FF00FF)
    v = (v | (v << np.uint64(4))) & np.uint64(0x0F0F0F0F)
    v = (v | (v << np.uint64(2))) & np.uint64(0x33333333)
    v = (v | (v << np.uint64(1))) & np.uint64(0x55555555)
    return v


def morton_code(x: np.ndarray, y: np.ndarray, x_rng: tuple[float, float], y_rng: tuple[float, float]) -> np.ndarray:
    """Interleave the bits of 16-bit quantised x,y (the Z-order curve index)."""
    qx = np.clip((x - x_rng[0]) / max(x_rng[1] - x_rng[0], 1e-12) * 65535, 0, 65535)
    qy = np.clip((y - y_rng[0]) / max(y_rng[1] - y_rng[0], 1e-12) * 65535, 0, 65535)
    return _spread_bits(qx) | (_spread_bits(qy) << np.uint64(1))


def _stat_cols(acts: pa.Table, col: str) -> tuple[list, list]:
    mins = next((n for n in acts.column_names if n.startswith("min") and n.endswith("." + col) or n == f"min_{col}"), None)
    maxs = next((n for n in acts.column_names if n.startswith("max") and n.endswith("." + col) or n == f"max_{col}"), None)
    if mins is None or maxs is None:
        return [], []
    return acts[mins].to_pylist(), acts[maxs].to_pylist()


def scan_footprint(layer: str = "bronze") -> dict:
    """How many files must a bbox query read, judging by per-file min/max stats?"""
    acts = store.add_actions(layer)
    if acts is None or acts.num_rows == 0:
        return {"files_total": 0, "files_scanned": 0}
    keep = np.ones(acts.num_rows, dtype=bool)
    for col, (lo, hi) in SKIP_BBOX.items():
        mn, mx = _stat_cols(acts, col)
        if not mn:
            continue
        keep &= np.array([(a is None or b is None) or (a <= hi and b >= lo) for a, b in zip(mn, mx)])
    return {"files_total": acts.num_rows, "files_scanned": int(keep.sum())}


def _manual_zorder(layer: str, zcols: list[str], target_rows: int) -> None:
    tbl = store.read(layer)
    x, y = tbl[zcols[0]].to_numpy(), tbl[zcols[1]].to_numpy()
    code = morton_code(x, y, (float(x.min()), float(x.max())), (float(y.min()), float(y.max())))
    tbl = tbl.take(pa.array(np.argsort(code, kind="stable")))
    # one overwrite commit, split into files of `target_rows`
    from deltalake import write_deltalake
    from ..config import settings

    with store.LOCK:
        write_deltalake(
            store.table_uri(layer), tbl, mode="overwrite", storage_options=settings.storage_options,
            target_file_size=None, max_rows_per_file=target_rows, max_rows_per_group=target_rows,
            min_rows_per_group=min(target_rows, 1024),
        )


def compact(layer: str = "bronze", zorder: bool = True, zcols: tuple[str, ...] = ("lat", "lon")) -> dict:
    dt = store.open_table(layer)
    if dt is None:
        raise ValueError(f"layer '{layer}' is empty - ingest first")
    before = store.status(layer)
    foot_before = scan_footprint(layer)
    target_bytes = max(before["size_bytes"] // TARGET_FILES, 1)
    source = "live"
    t0 = time.perf_counter()
    with store.LOCK:
        try:
            if zorder:
                dt.optimize.z_order(list(zcols), target_size=target_bytes)
            else:
                dt.optimize.compact(target_size=max(before["size_bytes"], 1))
        except Exception:  # pragma: no cover - depends on delta-rs build
            if not zorder:
                raise
            _manual_zorder(layer, list(zcols), max(before["rows"] // TARGET_FILES, 1))
            source = "fallback"
    duration_ms = (time.perf_counter() - t0) * 1000
    after = store.status(layer)
    foot_after = scan_footprint(layer)
    fb = foot_before["files_scanned"]
    fa = foot_after["files_scanned"]
    return {
        "layer": layer,
        "files_before": before["files"],
        "files_after": after["files"],
        "zorder_cols": list(zcols) if zorder else [],
        "scan_files_before": fb,
        "scan_files_after": fa,
        "skipping_ratio": round(1 - fa / max(foot_after["files_total"], 1), 4),
        "skipping_ratio_before": round(1 - fb / max(foot_before["files_total"], 1), 4),
        "query_bbox": SKIP_BBOX,
        "version": after["version"],
        "duration_ms": round(duration_ms, 1),
        "source": source,
    }
