"""Vectorised PyArrow ETL: Bronze -> Silver -> Gold, plus bbox / Haversine feature kernels.

No Python row loops in the hot path. `python_loop_speed` exists only as the measured baseline
for the live Arrow-vs-loop speedup.
"""
from __future__ import annotations

import math
import time
import uuid
from datetime import datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc

from .. import fleet_sim

R_KM = fleet_sim.EARTH_R_KM
SPEEDING_KMH = 105.0
MAX_PLAUSIBLE_KMH = 200.0

BRONZE_SCHEMA = pa.schema(
    [
        ("event_id", pa.string()),
        ("vehicle_id", pa.string()),
        ("ts", pa.timestamp("us", tz="UTC")),
        ("lat", pa.float64()),
        ("lon", pa.float64()),
        ("speed_kmh_reported", pa.float64()),
        ("heading", pa.float64()),
        ("cargo_class", pa.string()),
        ("corridor", pa.string()),
    ]
)


# ----------------------------------------------------------------- synthetic Bronze source
class TelemetryGenerator:
    """Emits raw telemetry (with ~1% duplicates and ~0.5% corrupt coordinates, like real feeds)."""

    def __init__(self, seed: int = 7):
        self.rng = np.random.default_rng(seed)
        self.clock = datetime.now(timezone.utc).timestamp() - 3 * 3600
        self.window_s = 600.0

    def batch(self, n: int) -> pa.Table:
        rng = self.rng
        t = self.clock + rng.uniform(0, self.window_s, n)
        self.clock += self.window_s
        idx = rng.integers(0, fleet_sim.N_VEHICLES_LAKE, n)
        lat, lon, hd = fleet_sim.positions(idx, t)
        lat = lat + rng.normal(0, 1e-5, n)  # GPS jitter (~1 m)
        lon = lon + rng.normal(0, 1e-5, n)
        spd = fleet_sim.vehicle_speed_kmh(idx) + rng.normal(0, 2, n)
        bad = rng.random(n) < 0.005
        lat = np.where(bad, 999.0, lat)
        ids = np.array([uuid.uuid4().hex[:16] for _ in range(n)], dtype=object)
        dup = rng.random(n) < 0.01
        if dup.any() and n > 1:
            ids[dup] = ids[rng.integers(0, n, int(dup.sum()))]
        ci = fleet_sim.corridor_of(idx)
        return pa.table(
            {
                "event_id": pa.array(ids, pa.string()),
                "vehicle_id": pa.array([f"TRK-{i:03d}" for i in idx], pa.string()),
                "ts": pa.array((t * 1e6).astype("int64"), pa.timestamp("us", tz="UTC")),
                "lat": pa.array(lat),
                "lon": pa.array(lon),
                "speed_kmh_reported": pa.array(spd),
                "heading": pa.array(hd),
                "cargo_class": pa.array([fleet_sim.CARGO[i % len(fleet_sim.CARGO)] for i in idx], pa.string()),
                "corridor": pa.array([fleet_sim.CORRIDORS[i]["name"] for i in ci], pa.string()),
            },
            schema=BRONZE_SCHEMA,
        )


GENERATOR = TelemetryGenerator()


# ----------------------------------------------------------------- kernels
def _rad(a):
    return pc.multiply(a, math.pi / 180.0)


def haversine_km(lat1, lon1, lat2, lon2):
    dlat = _rad(pc.subtract(lat2, lat1))
    dlon = _rad(pc.subtract(lon2, lon1))
    s1 = pc.sin(pc.divide(dlat, 2.0))
    s2 = pc.sin(pc.divide(dlon, 2.0))
    a = pc.add(pc.multiply(s1, s1), pc.multiply(pc.multiply(pc.cos(_rad(lat1)), pc.cos(_rad(lat2))), pc.multiply(s2, s2)))
    return pc.multiply(pc.asin(pc.sqrt(a)), 2.0 * R_KM)


def add_bbox_features(table: pa.Table, frame_w: float | str = "frame_w", frame_h: float | str = "frame_h") -> pa.Table:
    """bbox_area = (x2-x1)*(y2-y1);  bbox_occupancy = bbox_area / (frame_w*frame_h)."""
    w = pc.subtract(table["x2"], table["x1"])
    h = pc.subtract(table["y2"], table["y1"])
    area = pc.multiply(w, h)
    fw = table[frame_w] if isinstance(frame_w, str) else frame_w
    fh = table[frame_h] if isinstance(frame_h, str) else frame_h
    occ = pc.divide(area, pc.multiply(fw, fh))
    return table.append_column("bbox_area", area).append_column("bbox_occupancy", occ)


def _shift(arr: pa.ChunkedArray) -> pa.Array:
    a = arr.combine_chunks() if isinstance(arr, pa.ChunkedArray) else arr
    return pa.concat_arrays([pa.nulls(1, a.type), a.slice(0, len(a) - 1)])


def derive_speed(sorted_tbl: pa.Table) -> pa.Table:
    """Adds dist_km and speed_kmh_derived using Haversine between consecutive pings per vehicle.

    Input must be sorted by (vehicle_id, ts).
    """
    lat, lon, ts, veh = (sorted_tbl[c] for c in ("lat", "lon", "ts", "vehicle_id"))
    plat, plon, pts, pveh = _shift(lat), _shift(lon), _shift(ts), _shift(veh)
    same = pc.equal(veh.combine_chunks(), pveh)
    dist = haversine_km(plat, plon, lat.combine_chunks(), lon.combine_chunks())
    dt_h = pc.divide(pc.cast(pc.subtract(ts.combine_chunks(), pts), pa.int64()).cast(pa.float64()), 3.6e9)
    ok = pc.and_(same, pc.greater(dt_h, 0.0))
    speed = pc.if_else(ok, pc.divide(dist, dt_h), pa.scalar(None, pa.float64()))
    dist = pc.if_else(ok, dist, pa.scalar(None, pa.float64()))
    return sorted_tbl.append_column("dist_km", dist).append_column("speed_kmh_derived", speed)


def python_loop_speed(sorted_tbl: pa.Table) -> list[float | None]:
    """Row-at-a-time baseline (deliberately naive) used only to measure the Arrow speedup."""
    lat = sorted_tbl["lat"].to_pylist()
    lon = sorted_tbl["lon"].to_pylist()
    ts = [t.timestamp() for t in sorted_tbl["ts"].to_pylist()]
    veh = sorted_tbl["vehicle_id"].to_pylist()
    out: list[float | None] = [None]
    for i in range(1, len(lat)):
        dt = (ts[i] - ts[i - 1]) / 3600.0
        if veh[i] != veh[i - 1] or dt <= 0:
            out.append(None)
            continue
        p1, p2 = math.radians(lat[i - 1]), math.radians(lat[i])
        dphi = p2 - p1
        dl = math.radians(lon[i] - lon[i - 1])
        a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
        out.append(2 * R_KM * math.asin(math.sqrt(a)) / dt)
    return out


# ----------------------------------------------------------------- medallion transforms
def bronze_to_silver(bronze: pa.Table) -> pa.Table:
    valid = pc.and_(
        pc.and_(pc.is_valid(bronze["lat"]), pc.is_valid(bronze["lon"])),
        pc.and_(
            pc.and_(pc.greater_equal(bronze["lat"], -90.0), pc.less_equal(bronze["lat"], 90.0)),
            pc.and_(pc.greater_equal(bronze["lon"], -180.0), pc.less_equal(bronze["lon"], 180.0)),
        ),
    )
    t = bronze.filter(valid)
    # de-duplicate on event_id (keep first occurrence), fully vectorised
    t = t.append_column("_i", pa.array(np.arange(t.num_rows, dtype=np.int64)))
    first = t.group_by("event_id", use_threads=False).aggregate([("_i", "min")])["_i_min"]
    t = t.take(pc.take(first, pc.sort_indices(first))).drop_columns(["_i"])
    t = t.sort_by([("vehicle_id", "ascending"), ("ts", "ascending")])
    t = derive_speed(t)
    keep = pc.and_(pc.is_valid(t["speed_kmh_derived"]), pc.less_equal(t["speed_kmh_derived"], MAX_PLAUSIBLE_KMH))
    t = t.filter(keep)  # also drops corridor wrap-around "teleports"
    speeding = pc.greater(t["speed_kmh_derived"], SPEEDING_KMH)
    t = t.append_column("is_speeding", speeding)
    t = t.append_column("ts_hour", pc.floor_temporal(t["ts"], unit="hour"))
    return t


def silver_to_gold(silver: pa.Table) -> pa.Table:
    t = silver.append_column("_spd_i", pc.cast(silver["is_speeding"], pa.int64()))
    g = t.group_by(["corridor", "ts_hour"]).aggregate(
        [
            ("event_id", "count"),
            ("speed_kmh_derived", "mean"),
            ("speed_kmh_derived", "max"),
            ("_spd_i", "sum"),
            ("vehicle_id", "count_distinct"),
        ]
    )
    mapping = {
        "event_id_count": "events",
        "speed_kmh_derived_mean": "avg_speed_kmh",
        "speed_kmh_derived_max": "max_speed_kmh",
        "_spd_i_sum": "speeding_events",
        "vehicle_id_count_distinct": "active_vehicles",
    }
    g = g.rename_columns([mapping.get(c, c) for c in g.column_names])
    pct = pc.multiply(pc.divide(pc.cast(g["speeding_events"], pa.float64()), pc.cast(g["events"], pa.float64())), 100.0)
    return g.append_column("speeding_pct", pct).sort_by([("ts_hour", "ascending"), ("corridor", "ascending")])


def timed_arrow_vs_loop(table: pa.Table, loop_cap: int = 60_000) -> dict:
    """Run the Haversine-speed kernel with PyArrow and with a Python loop on identical data."""
    s = table.sort_by([("vehicle_id", "ascending"), ("ts", "ascending")])
    if s.num_rows > loop_cap:
        s = s.slice(0, loop_cap)
    t0 = time.perf_counter()
    derive_speed(s)
    arrow_ms = (time.perf_counter() - t0) * 1000
    t0 = time.perf_counter()
    python_loop_speed(s)
    loop_ms = (time.perf_counter() - t0) * 1000
    return {
        "rows_compared": s.num_rows,
        "arrow_ms": round(arrow_ms, 3),
        "python_loop_ms": round(loop_ms, 3),
        "speedup": round(loop_ms / max(arrow_ms, 1e-6), 2),
    }
