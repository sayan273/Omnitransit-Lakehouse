"use client";

import { usePathname, useRouter } from "next/navigation";
import { GraduationCap } from "lucide-react";
import { cn } from "@/lib/utils";
import { MODULES, VIEW_ROUTES, useModule, type ModuleView } from "./module-context";

const ACCENT: Record<ModuleView, string> = {
  joint: "border-neon-emerald/60 bg-neon-emerald/15 text-neon-emerald shadow-glow-emerald",
  module1: "border-neon-cyan/60 bg-neon-cyan/15 text-neon-cyan shadow-glow-cyan",
  module2: "border-neon-violet/60 bg-neon-violet/15 text-neon-violet shadow-glow-violet",
};

/** Top navbar with the 3-way viva module filter (Joint | Module I | Module II). */
export function TopBar() {
  const { view, setView, info } = useModule();
  const path = usePathname();
  const router = useRouter();

  const choose = (v: ModuleView) => {
    setView(v);
    // If the current page is not part of the chosen module, jump to the Command Center.
    const allowed = VIEW_ROUTES[v];
    const here = allowed.some((r) => (r === "/" ? path === "/" : path.startsWith(r)));
    if (!here) router.push("/");
  };

  return (
    <div className="z-20 border-b border-white/10 bg-ink-900/80 px-3 py-2.5 backdrop-blur-xl md:sticky md:top-0 md:px-8">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-slate-500">
          <GraduationCap className="h-4 w-4 text-neon-amber" />
          Viva view
        </div>
        <div role="tablist" aria-label="Viva module filter" className="flex flex-wrap gap-1.5">
          {MODULES.map((m) => {
            const on = m.id === view;
            return (
              <button
                key={m.id}
                role="tab"
                aria-selected={on}
                data-module={m.id}
                onClick={() => choose(m.id)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-xs font-medium transition",
                  on ? ACCENT[m.id] : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/25 hover:text-white",
                )}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <div className="hidden text-[11px] text-slate-500 2xl:block">{info.scope}</div>
      </div>
    </div>
  );
}
