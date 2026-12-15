"use client";

import { useRef } from "react";
import type { Vehicle } from "@/lib/api";

const W = 900;
const H = 460;
const PAD = 40;

interface Bounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

function statusColor(s?: string): string {
  const v = (s ?? "").toLowerCase();
  if (/(alert|delay|fault|breakdown|late|error)/.test(v)) return "#fb7185";
  if (/(idle|stop|park|wait|load)/.test(v)) return "#fbbf24";
  if (/(transit|moving|route|active|run|ok|deliver)/.test(v)) return "#34d399";
  return "#a78bfa";
}

export function FleetMap({
  vehicles,
  trails,
  selected,
  onSelect,
}: {
  vehicles: Vehicle[];
  trails: Record<string, [number, number][]>;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
}) {
  // bounds only ever expand → the map doesn't jitter while vehicles move
  const bounds = useRef<Bounds | null>(null);
  const pts: [number, number][] = [];
  for (const v of vehicles) pts.push([v.lat, v.lon]);
  for (const t of Object.values(trails)) for (const p of t) pts.push(p);

  if (pts.length) {
    const lats = pts.map((p) => p[0]);
    const lons = pts.map((p) => p[1]);
    const b = bounds.current;
    const nb: Bounds = {
      minLat: Math.min(...lats, b?.minLat ?? Infinity),
      maxLat: Math.max(...lats, b?.maxLat ?? -Infinity),
      minLon: Math.min(...lons, b?.minLon ?? Infinity),
      maxLon: Math.max(...lons, b?.maxLon ?? -Infinity),
    };
    bounds.current = nb;
  }
  const b = bounds.current;
  const latSpanRaw = b ? b.maxLat - b.minLat : 0;
  const lonSpanRaw = b ? b.maxLon - b.minLon : 0;
  const latSpan = Math.max(latSpanRaw, 0.02) * 1.2;
  const lonSpan = Math.max(lonSpanRaw, 0.02) * 1.2;
  const cLat = b ? (b.minLat + b.maxLat) / 2 : 0;
  const cLon = b ? (b.minLon + b.maxLon) / 2 : 0;

  const proj = (lat: number, lon: number): [number, number] => {
    const x = PAD + ((lon - (cLon - lonSpan / 2)) / lonSpan) * (W - 2 * PAD);
    const y = H - PAD - ((lat - (cLat - latSpan / 2)) / latSpan) * (H - 2 * PAD);
    return [x, y];
  };

  const sel = vehicles.find((v) => v.id === selected);

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full rounded-xl border border-white/10 bg-[#050711]"
        onClick={() => onSelect?.(null)}
      >
        <defs>
          <pattern id="grid" width="45" height="46" patternUnits="userSpaceOnUse">
            <path d="M 45 0 L 0 0 0 46" fill="none" stroke="rgba(34,211,238,0.08)" strokeWidth="1" />
          </pattern>
          <radialGradient id="vignette" cx="50%" cy="50%" r="70%">
            <stop offset="0%" stopColor="rgba(167,139,250,0.10)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0)" />
          </radialGradient>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <rect width={W} height={H} fill="url(#grid)" />
        <rect width={W} height={H} fill="url(#vignette)" />

        {/* corridor spine: vehicles ordered along the main axis */}
        {vehicles.length > 1 && (
          <polyline
            fill="none"
            stroke="rgba(34,211,238,0.18)"
            strokeWidth="14"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={[...vehicles]
              .sort((a, c) => (lonSpanRaw >= latSpanRaw ? a.lon - c.lon : a.lat - c.lat))
              .map((v) => proj(v.lat, v.lon).join(","))
              .join(" ")}
          />
        )}

        {/* trails */}
        {Object.entries(trails).map(([id, t]) =>
          t.length > 1 ? (
            <polyline
              key={id}
              fill="none"
              stroke={id === selected ? "#22d3ee" : "rgba(167,139,250,0.55)"}
              strokeWidth={id === selected ? 2 : 1.2}
              strokeDasharray="3 3"
              points={t.map((p) => proj(p[0], p[1]).join(",")).join(" ")}
            />
          ) : null,
        )}

        {/* vehicles */}
        {vehicles.map((v) => {
          const [x, y] = proj(v.lat, v.lon);
          const c = statusColor(v.status);
          const isSel = v.id === selected;
          return (
            <g
              key={v.id}
              transform={`translate(${x},${y})`}
              style={{ transition: "transform 0.9s linear", cursor: "pointer" }}
              onClick={(e) => {
                e.stopPropagation();
                onSelect?.(v.id);
              }}
            >
              <circle r={isSel ? 16 : 11} fill={c} opacity="0.12" />
              <g transform={`rotate(${Number.isFinite(v.heading) ? v.heading : 0})`} filter="url(#glow)">
                <path d="M0,-9 L6,7 L0,3 L-6,7 Z" fill={c} stroke="#fff" strokeOpacity="0.5" strokeWidth="0.6" />
              </g>
              <text y={-15} textAnchor="middle" className="fill-slate-300" style={{ fontSize: 10, fontFamily: "monospace" }}>
                {v.id}
              </text>
            </g>
          );
        })}

        {vehicles.length === 0 && (
          <g>
            <text x={W / 2} y={H / 2 - 6} textAnchor="middle" className="fill-slate-500" style={{ fontSize: 15 }}>
              No telemetry yet
            </text>
            <text x={W / 2} y={H / 2 + 16} textAnchor="middle" className="fill-slate-600" style={{ fontSize: 11, fontFamily: "monospace" }}>
              waiting for WS /ws/live …
            </text>
          </g>
        )}

        {/* legend */}
        <g transform={`translate(14,${H - 14})`} style={{ fontSize: 10, fontFamily: "monospace" }}>
          {[
            ["#34d399", "moving"],
            ["#fbbf24", "idle"],
            ["#fb7185", "alert"],
            ["#a78bfa", "other"],
          ].map(([col, label], i) => (
            <g key={label} transform={`translate(${i * 70},0)`}>
              <circle r="4" fill={col} cy="-3" />
              <text x="9" className="fill-slate-500">
                {label}
              </text>
            </g>
          ))}
        </g>
      </svg>

      {sel && (
        <div className="absolute right-3 top-3 rounded-lg border border-neon-cyan/40 bg-ink-900/90 p-3 font-mono text-xs backdrop-blur">
          <div className="mb-1 font-bold text-neon-cyan">{sel.id}</div>
          <div className="text-slate-300">status: {sel.status ?? "—"}</div>
          <div className="text-slate-300">cargo: {sel.cargo ?? "—"}</div>
          <div className="text-slate-300">speed: {sel.speed_kmh?.toFixed?.(1)} km/h</div>
          <div className="text-slate-300">heading: {sel.heading?.toFixed?.(0)}°</div>
          <div className="text-slate-500">
            {sel.lat?.toFixed?.(4)}, {sel.lon?.toFixed?.(4)}
          </div>
        </div>
      )}
    </div>
  );
}
