"use client";

import { useState } from "react";
import { Activity, Database, Gauge, Layers, Truck, Zap } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { FleetMap } from "@/components/fleet-map";
import { KpiCounter } from "@/components/kpi-counter";
import { useModule } from "@/components/module-context";
import { DataTable, EmptyState, GlassCard, OfflineBanner, PageHeader, Pill } from "@/components/ui";
import { api } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { fmtTime } from "@/lib/utils";

export default function HomePage() {
  const { online, probing, wsConnected, vehicles, trails, kpis, lastTs, eventsHistory, health } = useLive();
  const { view, info } = useModule();
  const [selected, setSelected] = useState<string | null>(null);
  const status = useApi(() => api.lakehouseStatus(), [online], 8000);

  const moving = vehicles.filter((v) => (v.speed_kmh ?? 0) > 1).length;
  const avgSpeed = vehicles.length ? vehicles.reduce((a, v) => a + (v.speed_kmh || 0), 0) / vehicles.length : null;
  const layers = status.data?.layers;
  const max = Math.max(1, ...eventsHistory);

  return (
    <div>
      <PageHeader
        title="Command Center"
        subtitle="Executive KPIs and live corridor fleet telemetry streamed into the Bronze layer"
        right={
          <div className="flex items-center gap-2">
            <Pill accent={wsConnected ? "emerald" : "rose"}>{wsConnected ? "● LIVE" : "○ STREAM DOWN"}</Pill>
            {lastTs != null && <Pill accent="violet">last {fmtTime(lastTs)}</Pill>}
          </div>
        }
      />

      {!probing && !online && <OfflineBanner />}

      <GlassCard className="mb-6" accent={view === "module1" ? "cyan" : view === "module2" ? "violet" : "emerald"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-white">{info.label}</div>
            <p className="mt-0.5 text-xs text-slate-400">{info.scope}</p>
          </div>
          {info.author && <Pill accent={view === "module1" ? "cyan" : "violet"}>{info.author} · {info.roll}</Pill>}
        </div>
      </GlassCard>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCounter label="Events / sec" value={kpis?.events_per_s} decimals={1} accent="cyan" icon={<Zap className="h-4 w-4" />} hint="ingest throughput" />
        <KpiCounter label="Bronze rows" value={kpis?.bronze_rows ?? layers?.bronze.rows} accent="amber" icon={<Database className="h-4 w-4" />} hint="raw telemetry" />
        <KpiCounter label="Silver rows" value={kpis?.silver_rows ?? layers?.silver.rows} accent="violet" icon={<Layers className="h-4 w-4" />} hint="Arrow-cleaned" />
        <KpiCounter label="Gold rows" value={kpis?.gold_rows ?? layers?.gold.rows} accent="emerald" icon={<Gauge className="h-4 w-4" />} hint="corridor aggregates" />
      </div>

      <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <GlassCard className="xl:col-span-2" accent="cyan" title="Live corridor fleet map" icon={<Truck className="h-4 w-4" />}
          right={<span className="font-mono text-xs text-slate-500">{vehicles.length} vehicles</span>}>
          <FleetMap vehicles={vehicles} trails={trails} selected={selected} onSelect={setSelected} />
        </GlassCard>

        <div className="flex flex-col gap-4">
          <KpiCounter label="Active vehicles" value={online || vehicles.length ? vehicles.length : null} accent="emerald" icon={<Truck className="h-4 w-4" />} hint={`${moving} moving`} />
          <KpiCounter label="Avg speed" value={avgSpeed} decimals={1} suffix="km/h" accent="violet" icon={<Activity className="h-4 w-4" />} hint="fleet mean" />
          <GlassCard title="Throughput (events/s)" className="flex-1">
            {eventsHistory.length ? (
              <svg viewBox="0 0 200 60" className="h-24 w-full">
                <polyline
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth="1.8"
                  points={eventsHistory.map((v, i) => `${(i / Math.max(1, eventsHistory.length - 1)) * 200},${58 - (v / max) * 54}`).join(" ")}
                />
                <polyline
                  fill="rgba(34,211,238,0.12)"
                  stroke="none"
                  points={`0,60 ${eventsHistory.map((v, i) => `${(i / Math.max(1, eventsHistory.length - 1)) * 200},${58 - (v / max) * 54}`).join(" ")} 200,60`}
                />
              </svg>
            ) : (
              <EmptyState className="min-h-[96px]">no stream data</EmptyState>
            )}
          </GlassCard>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <GlassCard className="xl:col-span-2" title="Fleet roster" icon={<Truck className="h-4 w-4" />}>
          {vehicles.length ? (
            <DataTable
              columns={["id", "status", "cargo", "speed_kmh", "heading", "lat", "lon"]}
              rows={vehicles as unknown as Record<string, unknown>[]}
            />
          ) : (
            <EmptyState>{online ? "Waiting for the first telemetry frame…" : "Backend offline — no vehicles to show."}</EmptyState>
          )}
        </GlassCard>

        <GlassCard title="System dependencies" icon={<Layers className="h-4 w-4" />}>
          {health?.deps ? (
            <ul className="space-y-2 font-mono text-xs">
              {Object.entries(health.deps).map(([k, v]) => {
                const ok = v === true || (typeof v === "string" && v !== "missing" && v !== "false");
                return (
                  <li key={k} className="flex items-center justify-between rounded-md border border-white/10 bg-white/[0.03] px-3 py-2">
                    <span className="text-slate-300">{k}</span>
                    <span className={ok ? "text-neon-emerald" : "text-neon-amber"}>
                      {typeof v === "string" ? v : ok ? "installed" : "fallback"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState>health unavailable</EmptyState>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
