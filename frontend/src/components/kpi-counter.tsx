"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { accentText, type Accent, GlassCard } from "./ui";

export function KpiCounter({
  label,
  value,
  decimals = 0,
  suffix,
  accent = "cyan",
  icon,
  hint,
  badge,
}: {
  label: string;
  value: number | null | undefined;
  decimals?: number;
  suffix?: string;
  accent?: Accent;
  icon?: ReactNode;
  hint?: string;
  badge?: ReactNode;
}) {
  const [shown, setShown] = useState<number>(typeof value === "number" ? value : 0);
  const fromRef = useRef(shown);
  const raf = useRef<number | null>(null);

  useEffect(() => {
    if (typeof value !== "number" || !isFinite(value)) return;
    const from = fromRef.current;
    const to = value;
    const start = performance.now();
    const dur = 700;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      const cur = from + (to - from) * e;
      fromRef.current = cur;
      setShown(cur);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [value]);

  const has = typeof value === "number" && isFinite(value);
  return (
    <GlassCard accent={accent} className="p-4">
      <div className="flex items-start justify-between">
        <span className="text-xs uppercase tracking-wider text-slate-400">{label}</span>
        <span className={cn("opacity-80", accentText[accent])}>{icon}</span>
      </div>
      <div className={cn("mt-2 font-mono text-3xl font-bold tabular-nums", accentText[accent])}>
        {has
          ? shown.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
          : "—"}
        {suffix && has && <span className="ml-1 text-base text-slate-400">{suffix}</span>}
      </div>
      <div className="mt-1 flex min-h-[18px] items-center justify-between gap-2 text-xs text-slate-500">
        <span>{hint}</span>
        {badge}
      </div>
    </GlassCard>
  );
}
