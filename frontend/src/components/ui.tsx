"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Loader2, WifiOff, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Source } from "@/lib/api";

export type Accent = "cyan" | "violet" | "emerald" | "rose" | "amber";

export const accentText: Record<Accent, string> = {
  cyan: "text-neon-cyan",
  violet: "text-neon-violet",
  emerald: "text-neon-emerald",
  rose: "text-neon-rose",
  amber: "text-neon-amber",
};
export const accentBorder: Record<Accent, string> = {
  cyan: "border-neon-cyan/40",
  violet: "border-neon-violet/40",
  emerald: "border-neon-emerald/40",
  rose: "border-neon-rose/40",
  amber: "border-neon-amber/40",
};
export const accentGlow: Record<Accent, string> = {
  cyan: "shadow-glow-cyan",
  violet: "shadow-glow-violet",
  emerald: "shadow-glow-emerald",
  rose: "",
  amber: "",
};

export function GlassCard({
  children,
  className,
  accent,
  title,
  icon,
  right,
}: {
  children: ReactNode;
  className?: string;
  accent?: Accent;
  title?: ReactNode;
  icon?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl",
        "shadow-[0_8px_32px_rgba(0,0,0,0.45)]",
        accent && accentBorder[accent],
        accent && accentGlow[accent],
        className,
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
      {(title || right) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-300">
            {icon && <span className={accent ? accentText[accent] : "text-neon-cyan"}>{icon}</span>}
            {title}
          </h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

const srcStyle: Record<string, string> = {
  live: "border-neon-emerald/50 bg-neon-emerald/10 text-neon-emerald",
  fallback: "border-neon-amber/50 bg-neon-amber/10 text-neon-amber",
  empirical_report: "border-neon-violet/50 bg-neon-violet/10 text-neon-violet",
};

export function SourceBadge({ source, className }: { source?: Source | string | null; className?: string }) {
  if (!source) return null;
  return (
    <span
      title={`data source: ${source}`}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider",
        srcStyle[source] ?? "border-white/20 bg-white/5 text-slate-300",
        className,
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {source}
    </span>
  );
}

export function Pill({ children, accent = "cyan", className }: { children: ReactNode; accent?: Accent; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border bg-white/5 px-2 py-0.5 font-mono text-[11px]",
        accentBorder[accent],
        accentText[accent],
        className,
      )}
    >
      {children}
    </span>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  accent?: Accent;
  loading?: boolean;
  icon?: ReactNode;
};

const btnAccent: Record<Accent, string> = {
  cyan: "border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/15 hover:shadow-glow-cyan",
  violet: "border-neon-violet/50 text-neon-violet hover:bg-neon-violet/15 hover:shadow-glow-violet",
  emerald: "border-neon-emerald/50 text-neon-emerald hover:bg-neon-emerald/15 hover:shadow-glow-emerald",
  rose: "border-neon-rose/50 text-neon-rose hover:bg-neon-rose/15",
  amber: "border-neon-amber/50 text-neon-amber hover:bg-neon-amber/15",
};

export function NeonButton({ accent = "cyan", loading, icon, children, className, disabled, ...rest }: BtnProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-lg border bg-white/[0.03] px-3.5 py-2 text-sm font-medium transition",
        "disabled:cursor-not-allowed disabled:opacity-40",
        btnAccent[accent],
        className,
      )}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function PageHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="bg-gradient-to-r from-neon-cyan via-neon-violet to-neon-emerald bg-clip-text text-2xl font-bold tracking-tight text-transparent md:text-3xl">
          {title}
        </h1>
        {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function OfflineBanner({ onRetry, message }: { onRetry?: () => void; message?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neon-rose/40 bg-neon-rose/10 px-4 py-3 text-sm">
      <div className="flex items-center gap-3 text-neon-rose">
        <WifiOff className="h-5 w-5" />
        <div>
          <div className="font-semibold">Backend offline</div>
          <div className="text-xs text-rose-200/70">
            {message ?? "Cannot reach the API. Start the FastAPI server (port 7860) or set NEXT_PUBLIC_API_URL."}
          </div>
        </div>
      </div>
      {onRetry && (
        <NeonButton accent="rose" onClick={onRetry} icon={<RefreshCw className="h-4 w-4" />}>
          Retry
        </NeonButton>
      )}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="mb-4 rounded-lg border border-neon-amber/40 bg-neon-amber/10 px-3 py-2 font-mono text-xs text-neon-amber">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

export function EmptyState({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex min-h-[120px] items-center justify-center rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-sm text-slate-500",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function DataTable({
  columns,
  rows,
  className,
  maxHeight = "max-h-80",
}: {
  columns: string[];
  rows: Record<string, unknown>[];
  className?: string;
  maxHeight?: string;
}) {
  return (
    <div className={cn("overflow-auto rounded-lg border border-white/10", maxHeight, className)}>
      <table className="w-full min-w-max border-collapse text-left font-mono text-xs">
        <thead className="sticky top-0 bg-ink-800/95 backdrop-blur">
          <tr>
            {columns.map((c) => (
              <th key={c} className="whitespace-nowrap border-b border-white/10 px-3 py-2 font-semibold text-neon-cyan">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-white/5 hover:bg-white/[0.04]">
              {columns.map((c) => (
                <td key={c} className="whitespace-nowrap px-3 py-1.5 text-slate-300">
                  {fmtCell(r[c])}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length || 1} className="px-3 py-6 text-center text-slate-500">
                no rows
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function fmtCell(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(4);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
