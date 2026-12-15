"""Deterministic corridor fleet simulator.

Vehicles move along straight great-circle-ish corridor segments as a pure function of
(vehicle index, epoch seconds). This lets the batch generator (Bronze ingest) and the live
WebSocket stream share one model, and lets the Silver Haversine-derived speed be checked
against the ground-truth speed.
"""
from __future__ import annotations

import math

import numpy as np

EARTH_R_KM = 6371.0088

CORRIDORS = [
    {"name": "I-10 Houston-New Orleans", "a": (29.76, -95.37), "b": (29.95, -90.07)},
    {"name": "I-80 Chicago-Omaha", "a": (41.88, -87.63), "b": (41.26, -95.93)},
    {"name": "I-95 New York-Baltimore", "a": (40.71, -74.01), "b": (39.29, -76.61)},
    {"name": "I-5 Los Angeles-San Francisco", "a": (34.05, -118.24), "b": (37.77, -122.42)},
]
CARGO = ["hazmat_class3", "dry_van", "reefer", "flatbed", "hazmat_class8", "tanker"]
N_VEHICLES_LAKE = 200
N_VEHICLES_LIVE = 24


def _hav(lat1, lon1, lat2, lon2) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R_KM * math.asin(math.sqrt(a))


for _c in CORRIDORS:
    _c["length_km"] = _hav(*_c["a"], *_c["b"])
    (la, lo), (lb, lob) = _c["a"], _c["b"]
    y = math.sin(math.radians(lob - lo)) * math.cos(math.radians(lb))
    x = math.cos(math.radians(la)) * math.sin(math.radians(lb)) - math.sin(math.radians(la)) * math.cos(math.radians(lb)) * math.cos(math.radians(lob - lo))
    _c["bearing"] = (math.degrees(math.atan2(y, x)) + 360) % 360

_LAT_A = np.array([c["a"][0] for c in CORRIDORS])
_LON_A = np.array([c["a"][1] for c in CORRIDORS])
_LAT_B = np.array([c["b"][0] for c in CORRIDORS])
_LON_B = np.array([c["b"][1] for c in CORRIDORS])
_LEN = np.array([c["length_km"] for c in CORRIDORS])
_BEAR = np.array([c["bearing"] for c in CORRIDORS])


def vehicle_speed_kmh(idx: np.ndarray) -> np.ndarray:
    """60..119 km/h; roughly a quarter of the fleet exceeds the 105 km/h speeding threshold."""
    return 60.0 + ((idx * 13) % 60)


def corridor_of(idx: np.ndarray) -> np.ndarray:
    return idx % len(CORRIDORS)


def positions(idx: np.ndarray, t: np.ndarray):
    """Return lat, lon, heading for vehicle indices `idx` at epoch seconds `t` (broadcasting)."""
    idx = np.asarray(idx)
    t = np.asarray(t, dtype=np.float64)
    ci = corridor_of(idx)
    length = _LEN[ci]
    phase_km = (idx * 37) % length
    travelled = phase_km + vehicle_speed_kmh(idx) * t / 3600.0
    frac = (travelled / length) % 1.0
    reverse = (idx // len(CORRIDORS)) % 2 == 1
    frac = np.where(reverse, 1.0 - frac, frac)
    lat = _LAT_A[ci] + (_LAT_B[ci] - _LAT_A[ci]) * frac
    lon = _LON_A[ci] + (_LON_B[ci] - _LON_A[ci]) * frac
    heading = np.where(reverse, (_BEAR[ci] + 180) % 360, _BEAR[ci])
    return lat, lon, heading


def live_snapshot(t: float) -> list[dict]:
    idx = np.arange(N_VEHICLES_LIVE)
    lat, lon, hd = positions(idx, np.full(idx.shape, t))
    spd = vehicle_speed_kmh(idx)
    out = []
    for i in idx:
        out.append(
            {
                "id": f"TRK-{int(i):03d}",
                "lat": round(float(lat[i]), 5),
                "lon": round(float(lon[i]), 5),
                "speed_kmh": round(float(spd[i] + 3 * math.sin(t / 7 + i)), 1),
                "heading": round(float(hd[i]), 1),
                "cargo": CARGO[int(i) % len(CARGO)],
                "corridor": CORRIDORS[int(i) % len(CORRIDORS)]["name"],
                "status": "speeding" if spd[i] > 105 else "en_route",
            }
        )
    return out
