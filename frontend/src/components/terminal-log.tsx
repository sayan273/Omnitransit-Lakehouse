"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export interface LogLine {
  id?: string | number;
  ts?: string;
  level?: "info" | "ok" | "warn" | "error" | "node";
  text: string;
}

const lvl: Record<string, string> = {
  info: "text-slate-300",
  ok: "text-neon-emerald",
  warn: "text-neon-amber",
  error: "text-neon-rose",
  node: "text-neon-violet",
};

export function TerminalLog({
  lines,
  title = "terminal",
  className,
  empty = "waiting for events…",
  height = "h-64",
}: {
  lines: LogLine[];
  title?: string;
  className?: string;
  empty?: string;
  height?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div className={cn("overflow-hidden rounded-xl border border-white/10 bg-black/60", className)}>
      <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-3 py-1.5">
        <span className="h-2.5 w-2.5 rounded-full bg-neon-rose/80" />
        <span className="h-2.5 w-2.5 rounded-full bg-neon-amber/80" />
        <span className="h-2.5 w-2.5 rounded-full bg-neon-emerald/80" />
        <span className="ml-2 font-mono text-[11px] text-slate-500">{title}</span>
      </div>
      <div ref={ref} className={cn("overflow-auto p-3 font-mono text-xs leading-relaxed", height)}>
        {lines.length === 0 ? (
          <div className="text-slate-600">
            $ {empty}
            <span className="ml-1 animate-pulse">▌</span>
          </div>
        ) : (
          lines.map((l, i) => (
            <div key={l.id ?? i} className={cn("whitespace-pre-wrap break-all", lvl[l.level ?? "info"])}>
              {l.ts && <span className="mr-2 text-slate-600">{l.ts}</span>}
              {l.text}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
