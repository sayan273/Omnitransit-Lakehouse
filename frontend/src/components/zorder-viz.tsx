"use client";

import { useMemo } from "react";
import type { CompactResult } from "@/lib/api";
import { cn } from "@/lib/utils";

const CAP = 240;

const toPct = (r: number) => (r <= 1 ? r * 100 : r);

/** deterministic scatter so the "before" picture is stable between renders */
function scatterIdx(total: number, k: number): Set<number> {
  const out = new Set<number>();
  if (total <= 0) return out;
  let seed = 1337 + total * 31 + k;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const target = Math.min(k, total);
  let guard = 0;
  while (out.size < target && guard++ < total * 20) out.add(Math.floor(rnd() * total));
  return out;
}

function FileGrid({
  total,
  scanned,
  clustered,
  tone,
}: {
  total: number;
  scanned: number;
  clustered: boolean;
  tone: "rose" | "emerald";
}) {
  const scale = total > CAP ? total / CAP : 1;
  const shownTotal = Math.min(total, CAP);
  const shownScan = Math.min(shownTotal, Math.max(scanned > 0 ? 1 : 0, Math.round(scanned / scale)));
  const hit = useMemo(() => {
    if (clustered) {
      const s = new Set<number>();
      const start = Math.floor((shownTotal - shownScan) / 3);
      for (let i = 0; i < shownScan; i++) s.add(start + i);
      return s;
    }
    return scatterIdx(shownTotal, shownScan);
  }, [shownTotal, shownScan, clustered]);

  if (total <= 0) return <div className="py-8 text-center text-xs text-slate-600">no files</div>;

  return (
    <div className="grid gap-[3px]" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(14px, 1fr))" }}>
      {Array.from({ length: shownTotal }, (_, i) => (
        <div
          key={i}
          className={cn(
            "aspect-square rounded-[3px] border transition-colors",
            hit.has(i)
              ? tone === "rose"
                ? "border-neon-rose/80 bg-neon-rose/70 shadow-[0_0_6px_rgba(251,113,133,0.7)]"
                : "border-neon-emerald/80 bg-neon-emerald/70 shadow-[0_0_6px_rgba(52,211,153,0.7)]"
              : "border-white/10 bg-white/[0.04]",
          )}
        />
      ))}
    </div>
  );
}

export function ZorderViz({ result }: { result: CompactResult }) {
  const ratio = result.skipping_ratio;
  const pct = Number.isFinite(ratio) ? (ratio <= 1 ? ratio * 100 : ratio) : 0;
  const cols = result.zorder_cols?.length ? result.zorder_cols.join(", ") : "—";
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-xs text-slate-400">
        <span>
          layer: <b className="text-white">{result.layer}</b>
        </span>
        <span>
          z-order cols: <b className="text-neon-violet">{cols}</b>
        </span>
        <span>
          duration: <b className="text-white">{result.duration_ms?.toFixed?.(0)} ms</b>
        </span>
        <span>
          files: <b className="text-white">{result.files_before}</b> → <b className="text-neon-emerald">{result.files_after}</b>
        </span>
        <span className="ml-auto rounded-md border border-neon-emerald/40 bg-neon-emerald/10 px-2 py-0.5 text-neon-emerald">
          file skipping {typeof result.skipping_ratio_before === "number" ? `${toPct(result.skipping_ratio_before).toFixed(1)}% → ` : ""}
          {pct.toFixed(1)}%
        </span>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-neon-rose/20 bg-black/30 p-4">
          <div className="mb-3 flex items-center justify-between text-xs">
            <span className="font-semibold uppercase tracking-wider text-neon-rose">Before — many small files</span>
            <span className="font-mono text-slate-400">
              scan {result.scan_files_before}/{result.files_before}
            </span>
          </div>
          <FileGrid total={result.files_before} scanned={result.scan_files_before} clustered={false} tone="rose" />
        </div>
        <div className="rounded-xl border border-neon-emerald/20 bg-black/30 p-4">
          <div className="mb-3 flex items-center justify-between text-xs">
            <span className="font-semibold uppercase tracking-wider text-neon-emerald">After — compacted + Z-Order</span>
            <span className="font-mono text-slate-400">
              scan {result.scan_files_after}/{result.files_after}
            </span>
          </div>
          <FileGrid total={result.files_after} scanned={result.scan_files_after} clustered tone="emerald" />
        </div>
      </div>
      <p className="mt-3 text-[11px] text-slate-500">
        Highlighted squares are files a selective predicate must read. Z-Order co-locates similar keys so min/max stats
        let the engine skip the rest. {result.files_before > CAP && `(grid capped at ${CAP} squares, scaled)`}
        {result.query_bbox != null && (
          <span className="ml-1 font-mono text-slate-400">query bbox: {JSON.stringify(result.query_bbox)}</span>
        )}
      </p>
    </div>
  );
}
