"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BarChart3, Boxes, Database, Eye, Hexagon, Network } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";
import { VIEW_ROUTES, useModule } from "./module-context";

const NAV = [
  { href: "/", label: "Command Center", icon: Activity },
  { href: "/lakehouse", label: "Lakehouse", icon: Database },
  { href: "/vision", label: "Vision", icon: Eye },
  { href: "/agent", label: "Agent Graph", icon: Network },
  { href: "/benchmarks", label: "Benchmarks", icon: BarChart3 },
];

function StatusDot({ ok, probing, label }: { ok: boolean; probing?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-slate-400">
      <span className="relative flex h-2.5 w-2.5">
        {ok && <span className="absolute inline-flex h-full w-full animate-pulseRing rounded-full bg-neon-emerald" />}
        <span
          className={cn(
            "relative inline-flex h-2.5 w-2.5 rounded-full",
            probing ? "bg-slate-500" : ok ? "bg-neon-emerald" : "bg-neon-rose",
          )}
        />
      </span>
      {label}
    </div>
  );
}

export function Sidebar() {
  const path = usePathname();
  const { online, probing, wsConnected, health } = useLive();
  const { view } = useModule();
  const nav = NAV.filter((n) => VIEW_ROUTES[view].includes(n.href));
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-white/10 bg-ink-900/70 p-4 backdrop-blur-xl md:flex">
        <div className="mb-8 flex items-center gap-2.5 px-2">
          <div className="grid h-9 w-9 place-items-center rounded-xl border border-neon-cyan/50 bg-neon-cyan/10 shadow-glow-cyan">
            <Hexagon className="h-5 w-5 text-neon-cyan" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-wide text-white">OmniTransit</div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-neon-violet">Lakehouse</div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-1">
          {nav.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={cn(
                "group flex items-center gap-3 rounded-lg border px-3 py-2.5 text-sm transition",
                active(href)
                  ? "border-neon-cyan/40 bg-neon-cyan/10 text-neon-cyan shadow-glow-cyan"
                  : "border-transparent text-slate-400 hover:border-white/10 hover:bg-white/5 hover:text-white",
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Link>
          ))}
        </nav>

        <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
          <StatusDot ok={online} probing={probing} label={probing ? "probing API…" : online ? "API online" : "API offline"} />
          <StatusDot ok={wsConnected} label={wsConnected ? "live stream" : "stream down"} />
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            <Boxes className="h-3 w-3" />
            {health?.version ? `v${health.version}` : "no version"}
          </div>
        </div>
      </aside>

      {/* mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center gap-1 overflow-x-auto border-b border-white/10 bg-ink-900/80 px-3 py-2 backdrop-blur-xl md:hidden">
        <Hexagon className="mr-1 h-5 w-5 shrink-0 text-neon-cyan" />
        {nav.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs",
              active(href) ? "bg-neon-cyan/15 text-neon-cyan" : "text-slate-400",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </Link>
        ))}
        <span
          className={cn("ml-auto h-2.5 w-2.5 shrink-0 rounded-full", online ? "bg-neon-emerald" : "bg-neon-rose")}
          title={online ? "API online" : "API offline"}
        />
      </header>
    </>
  );
}
