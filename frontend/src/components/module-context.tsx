"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ModuleTag } from "@/lib/api";

/** The viva view: whole platform, or one author's module. */
export type ModuleView = "joint" | "module1" | "module2";

export interface ModuleInfo {
  id: ModuleView;
  /** exact label shown on the navbar switcher */
  label: string;
  short: string;
  author?: string;
  roll?: string;
  tag: ModuleTag;
  scope: string;
}

export const MODULES: ModuleInfo[] = [
  {
    id: "joint",
    label: "Joint Platform",
    short: "Joint",
    tag: "joint",
    scope: "End-to-end platform: telemetry lakehouse → perception → retrieval → agent.",
  },
  {
    id: "module1",
    label: "Module I: Priyanshi Saha (23013001614)",
    short: "Module I",
    author: "Priyanshi Saha",
    roll: "23013001614",
    tag: "I",
    scope: "Delta Lake medallion lakehouse, Z-Order small-file compaction, Arrow/Pandas UDF ETL, LHBench and cloud-variance studies.",
  },
  {
    id: "module2",
    label: "Module II: Sayan Bose (23013002155)",
    short: "Module II",
    author: "Sayan Bose",
    roll: "23013002155",
    tag: "II",
    scope: "YOLOv8 perception, DPR + Qdrant HNSW retrieval, BART RAG-Token synthesis and the LangGraph dispatch agent.",
  },
];

/** Nav routes visible per view. */
export const VIEW_ROUTES: Record<ModuleView, string[]> = {
  joint: ["/", "/lakehouse", "/vision", "/agent", "/benchmarks"],
  module1: ["/", "/lakehouse", "/benchmarks"],
  module2: ["/", "/vision", "/agent", "/benchmarks"],
};

/** Is content tagged `tag` shown in `view`? Joint-tagged content is shown in every view. */
export function visibleIn(view: ModuleView, tag: ModuleTag): boolean {
  if (view === "joint" || tag === "joint") return true;
  return (view === "module1" && tag === "I") || (view === "module2" && tag === "II");
}

interface Ctx {
  view: ModuleView;
  info: ModuleInfo;
  setView: (v: ModuleView) => void;
}

const STORAGE_KEY = "omnitransit.module";
const ModuleCtx = createContext<Ctx>({ view: "joint", info: MODULES[0], setView: () => {} });

export const useModule = () => useContext(ModuleCtx);

export function ModuleProvider({ children }: { children: ReactNode }) {
  const [view, setViewState] = useState<ModuleView>("joint");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY) as ModuleView | null;
      if (saved && MODULES.some((m) => m.id === saved)) setViewState(saved);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const setView = useCallback((v: ModuleView) => {
    setViewState(v);
    try {
      window.localStorage.setItem(STORAGE_KEY, v);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<Ctx>(() => ({ view, info: MODULES.find((m) => m.id === view) ?? MODULES[0], setView }), [view, setView]);
  return <ModuleCtx.Provider value={value}>{children}</ModuleCtx.Provider>;
}
