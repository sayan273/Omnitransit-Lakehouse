"use client";

import { useCallback, useState } from "react";
import { Database, FileClock, Layers, Play, RotateCcw, Shrink, Table2, UploadCloud, Workflow } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { TerminalLog, type LogLine } from "@/components/terminal-log";
import { ZorderViz } from "@/components/zorder-viz";
import {
  DataTable,
  EmptyState,
  ErrorNote,
  GlassCard,
  NeonButton,
  OfflineBanner,
  PageHeader,
  Pill,
  SourceBadge,
  accentText,
  type Accent,
} from "@/components/ui";
import { api, errMsg, isOffline, type CompactResult, type EtlResult, type LayerName } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { cn, fmtBytes, fmtDateTime, fmtNum } from "@/lib/utils";

const LAYERS: { id: LayerName; label: string; accent: Accent; blurb: string }[] = [
  { id: "bronze", label: "Bronze", accent: "amber", blurb: "raw telemetry + detections" },
  { id: "silver", label: "Silver", accent: "cyan", blurb: "Arrow-cleaned features" },
  { id: "gold", label: "Gold", accent: "emerald", blurb: "corridor aggregates" },
];

const now = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

export default function LakehousePage() {
  const { online } = useLive();
  const status = useApi(() => api.lakehouseStatus(), [online], 6000);
  const [layer, setLayer] = useState<LayerName>("bronze");
  const log = useApi(() => api.deltaLog(layer), [layer, online]);
  const preview = useApi(() => api.preview(layer, 20), [layer, online]);

  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<LogLine[]>([]);
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [etl, setEtl] = useState<EtlResult | null>(null);
  const [compact, setCompact] = useState<CompactResult | null>(null);
  const [n, setN] = useState(5000);
  const [zorder, setZorder] = useState(true);

  const say = useCallback((text: string, level: LogLine["level"] = "info") => {
    setLines((l) => [...l.slice(-199), { ts: now(), text, level }]);
  }, []);

  const refreshAll = () => {
    status.reload();
    log.reload();
    preview.reload();
  };

  async function run<T>(name: string, fn: () => Promise<T>, fmt: (r: T) => string, after?: (r: T) => void) {
    setBusy(name);
    setActionErr(null);
    say(`$ ${name} …`);
    try {
      const r = await fn();
      say(fmt(r), "ok");
      after?.(r);
      refreshAll();
    } catch (e) {
      setActionErr(e);
      say(`${name} failed: ${errMsg(e)}`, "error");
    } finally {
      setBusy(null);
    }
  }

  const offline = isOffline(status.error);

  return (
    <div>
      <PageHeader
        title="Lakehouse Explorer"
        subtitle="Delta Lake medallion architecture — Bronze → Silver → Gold with real _delta_log"
        right={<Pill accent="violet">delta-rs · PyArrow</Pill>}
      />
      {offline && <OfflineBanner onRetry={refreshAll} />}
      {!offline && <ErrorNote error={status.error} />}

      {/* layer status */}
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        {LAYERS.map((L) => {
          const s = status.data?.layers?.[L.id];
          return (
            <button
              key={L.id}
              onClick={() => setLayer(L.id)}
              className={cn("text-left transition", layer === L.id ? "scale-[1.01]" : "opacity-80 hover:opacity-100")}
            >
              <GlassCard accent={layer === L.id ? L.accent : undefined} className="h-full">
                <div className="mb-3 flex items-center justify-between">
                  <div className={cn("flex items-center gap-2 text-lg font-bold", accentText[L.accent])}>
                    <Layers className="h-5 w-5" />
                    {L.label}
                  </div>
                  <Pill accent={L.accent}>v{s ? s.version : "—"}</Pill>
                </div>
                <div className="font-mono text-3xl font-bold text-white tabular-nums">{fmtNum(s?.rows)}</div>
                <div className="text-xs text-slate-500">rows · {L.blurb}</div>
                <div className="mt-3 flex gap-4 font-mono text-xs text-slate-400">
                  <span>{fmtNum(s?.files)} files</span>
                  <span>{fmtBytes(s?.size_bytes)}</span>
                </div>
              </GlassCard>
            </button>
          );
        })}
      </div>

      {/* actions */}
      <GlassCard className="mb-6" title="Pipeline controls" icon={<Workflow className="h-4 w-4" />} accent="violet">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="mb-1 block text-[11px] uppercase tracking-wider text-slate-500">rows (n)</label>
            <input
              type="number"
              min={100}
              step={500}
              value={n}
              onChange={(e) => setN(Math.max(1, Number(e.target.value) || 0))}
              className="w-28 rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm text-white outline-none focus:border-neon-cyan/60"
            />
          </div>
          <NeonButton
            accent="amber"
            loading={busy === "ingest"}
            disabled={!!busy}
            icon={<UploadCloud className="h-4 w-4" />}
            onClick={() =>
              run(
                "ingest",
                () => api.ingest(n),
                (r) => `ingested ${fmtNum(r.rows)} rows → ${r.files_written} small files (Bronze v${r.version})`,
              )
            }
          >
            Ingest → Bronze
          </NeonButton>
          <NeonButton
            accent="cyan"
            loading={busy === "etl"}
            disabled={!!busy}
            icon={<Play className="h-4 w-4" />}
            onClick={() =>
              run(
                "etl",
                () => api.etl(),
                (r) =>
                  `ETL done: bronze=${fmtNum(r.bronze_rows)} silver=${fmtNum(r.silver_rows)} gold=${fmtNum(r.gold_rows)} dropped=${fmtNum(r.dropped_rows)} pipeline=${r.pipeline_ms?.toFixed?.(0)}ms | single-node arrow=${r.arrow_ms?.toFixed?.(1)}ms loop=${r.python_loop_ms?.toFixed?.(1)}ms (${r.speedup?.toFixed?.(2)}x over ${fmtNum(r.rows_compared)} rows) [${r.source ?? "?"}]`,
                setEtl,
              )
            }
          >
            Run ETL
          </NeonButton>
          <NeonButton
            accent="emerald"
            loading={busy === "compact"}
            disabled={!!busy}
            icon={<Shrink className="h-4 w-4" />}
            onClick={() =>
              run(
                "compact",
                () => api.compact(zorder),
                (r) =>
                  `compact ${r.layer}: ${r.files_before} → ${r.files_after} files, scan ${r.scan_files_before} → ${r.scan_files_after}, skipping ${(r.skipping_ratio <= 1 ? r.skipping_ratio * 100 : r.skipping_ratio).toFixed(1)}% in ${r.duration_ms?.toFixed?.(0)}ms`,
                setCompact,
              )
            }
          >
            Compact{zorder ? " + Z-Order" : ""}
          </NeonButton>
          <NeonButton
            accent="rose"
            loading={busy === "reset"}
            disabled={!!busy}
            icon={<RotateCcw className="h-4 w-4" />}
            onClick={() =>
              run(
                "reset",
                () => api.reset(),
                () => "lakehouse reset — all layers cleared",
                () => {
                  setEtl(null);
                  setCompact(null);
                },
              )
            }
          >
            Reset
          </NeonButton>
          <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm text-slate-300">
            <input type="checkbox" checked={zorder} onChange={(e) => setZorder(e.target.checked)} className="accent-emerald-400" />
            Z-Order (Morton)
          </label>
        </div>
        <ErrorNote error={actionErr} />
        <TerminalLog className="mt-4" lines={lines} title="lakehouse.ops" height="h-40" empty="run an action to see output" />

        {etl && (
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              ["Bronze → Silver → Gold", `${fmtNum(etl.bronze_rows)} → ${fmtNum(etl.silver_rows)} → ${fmtNum(etl.gold_rows)}`, "text-neon-violet"],
              ["Dropped rows", fmtNum(etl.dropped_rows), "text-neon-rose"],
              ["Pipeline time", `${etl.pipeline_ms?.toFixed?.(0) ?? "—"} ms`, "text-neon-cyan"],
              ["Arrow (single node)", `${etl.arrow_ms?.toFixed?.(1)} ms`, "text-neon-cyan"],
              ["Python row loop", `${etl.python_loop_ms?.toFixed?.(1)} ms`, "text-neon-amber"],
              ["Single-node speed-up", `${etl.speedup?.toFixed?.(2)}×`, "text-neon-emerald"],
              ["Rows compared", fmtNum(etl.rows_compared), "text-slate-300"],
            ].map(([k, v, c]) => (
              <div key={k} className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">{k}</div>
                <div className={cn("font-mono text-lg font-bold", c)}>{v}</div>
              </div>
            ))}
            <div className="col-span-full flex items-center gap-2 text-xs text-slate-500">
              ETL measurement source: <SourceBadge source={etl.source} />
              <span className="text-slate-600">· single-node PyArrow vs Python loop — not comparable to the reported 5.79× cluster figure</span>
            </div>
          </div>
        )}
      </GlassCard>

      {/* z-order viz */}
      <GlassCard className="mb-6" title="Z-Order file skipping — before vs after" icon={<Database className="h-4 w-4" />} accent="emerald">
        {compact ? (
          <ZorderViz result={compact} />
        ) : (
          <EmptyState>Run “Ingest” (creates many small files) then “Compact + Z-Order” to visualise data skipping.</EmptyState>
        )}
      </GlassCard>

      {/* delta log + preview */}
      <div className="mb-3 flex items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-slate-500">layer</span>
        {LAYERS.map((L) => (
          <button
            key={L.id}
            onClick={() => setLayer(L.id)}
            className={cn(
              "rounded-md border px-3 py-1 font-mono text-xs transition",
              layer === L.id ? "border-neon-cyan/60 bg-neon-cyan/15 text-neon-cyan" : "border-white/10 text-slate-400 hover:text-white",
            )}
          >
            {L.id}
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <GlassCard title={`_delta_log · ${layer}`} icon={<FileClock className="h-4 w-4" />}>
          {log.data?.entries?.length ? (
            <div className="max-h-96 space-y-2 overflow-auto pr-1">
              {[...log.data.entries]
                .sort((a, b) => b.version - a.version)
                .map((e) => (
                  <div key={e.version} className="rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-neon-cyan">v{e.version}</span>
                      <span className="text-neon-violet">{e.operation}</span>
                      <span className="text-slate-500">{fmtDateTime(e.timestamp)}</span>
                    </div>
                    <div className="mt-1 flex gap-4 text-slate-400">
                      <span className="text-neon-emerald">+{e.add_files ?? 0} add</span>
                      <span className="text-neon-rose">−{e.remove_files ?? 0} remove</span>
                    </div>
                    {e.metrics && Object.keys(e.metrics).length > 0 && (
                      <pre className="mt-1 overflow-x-auto text-[10px] text-slate-500">{JSON.stringify(e.metrics)}</pre>
                    )}
                  </div>
                ))}
            </div>
          ) : (
            <EmptyState>{offline ? "Backend offline" : log.loading ? "loading…" : "No commits in this table yet."}</EmptyState>
          )}
        </GlassCard>

        <GlassCard title={`preview · ${layer}`} icon={<Table2 className="h-4 w-4" />}>
          {preview.data?.columns?.length ? (
            <DataTable columns={preview.data.columns} rows={preview.data.rows} maxHeight="max-h-96" />
          ) : (
            <EmptyState>{offline ? "Backend offline" : preview.loading ? "loading…" : "Table is empty — ingest some data."}</EmptyState>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
