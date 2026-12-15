"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Brain, Network, Send, Square, TerminalSquare } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { TerminalLog, type LogLine } from "@/components/terminal-log";
import { EmptyState, ErrorNote, GlassCard, NeonButton, OfflineBanner, PageHeader, Pill } from "@/components/ui";
import { api, errMsg, isOffline, runAgent, type AgentEvent, type AgentGraph, type GroundingInfo } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const THRESHOLD = 0.85;

const DEFAULT_GRAPH: AgentGraph = {
  nodes: [
    { id: "fetch_telemetry", label: "1. fetch_telemetry", description: "classify intent, snapshot Gold telemetry" },
    { id: "retriever", label: "2. retriever", description: "Qdrant HNSW retrieval + rerank" },
    { id: "reason_synthesize", label: "3. reason_synthesize", description: "multi-document cited answer" },
    { id: "validate_guardrails", label: "4. validate_guardrails", description: "grounding score ≥ 0.85 gate" },
    { id: "dispatch_router", label: "5. dispatch_router", description: "pass → auto-resolved dispatch" },
    { id: "fallback_escalate", label: "6. fallback_escalate", description: "escalate to human dispatcher" },
  ],
  edges: [
    { source: "fetch_telemetry", target: "retriever" },
    { source: "retriever", target: "reason_synthesize" },
    { source: "reason_synthesize", target: "validate_guardrails" },
    { source: "validate_guardrails", target: "dispatch_router", label: "pass: score ≥ 0.85" },
    { source: "validate_guardrails", target: "retriever", label: "retry: score < 0.85 & retry_count < 2" },
    { source: "validate_guardrails", target: "fallback_escalate", label: "escalate: score < 0.85 & retry_count ≥ 2" },
    { source: "dispatch_router", target: "END" },
    { source: "fallback_escalate", target: "END" },
  ],
};

const MAX_RETRIES = 2;

const POS: Record<string, { x: number; y: number }> = {
  fetch_telemetry: { x: 0, y: 0 },
  retriever: { x: 300, y: 0 },
  reason_synthesize: { x: 600, y: 0 },
  validate_guardrails: { x: 600, y: 200 },
  dispatch_router: { x: 300, y: 400 },
  fallback_escalate: { x: 900, y: 400 },
  END: { x: 600, y: 560 },
};

type AgentNodeData = {
  label: string;
  description?: string;
  status: "idle" | "active" | "done";
  visits: number;
  score?: number | null;
  [k: string]: unknown;
};
type AgentNode = Node<AgentNodeData, "agent">;

function AgentNodeView({ data }: NodeProps<AgentNode>) {
  const active = data.status === "active";
  const done = data.status === "done";
  const hs = "!h-2 !w-2 !border-0 !bg-neon-violet/70";
  return (
    <div
      className={cn(
        "w-52 rounded-xl border bg-ink-800/90 px-4 py-3 backdrop-blur transition-all duration-300",
        active && "scale-105 border-neon-cyan shadow-[0_0_28px_rgba(34,211,238,0.7)]",
        done && !active && "border-neon-emerald/60 shadow-glow-emerald",
        !active && !done && "border-white/15",
      )}
    >
      {(["top", "bottom", "left", "right"] as const).map((side) => {
        const pos = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right }[side];
        return (
          <span key={side}>
            <Handle id={`t-${side}`} type="target" position={pos} className={hs} />
            <Handle id={`s-${side}`} type="source" position={pos} className={hs} />
          </span>
        );
      })}
      <div className="flex items-center justify-between">
        <span className={cn("font-mono text-sm font-bold", active ? "text-neon-cyan" : done ? "text-neon-emerald" : "text-slate-200")}>
          {data.label}
        </span>
        {active && <span className="h-2 w-2 animate-pulse rounded-full bg-neon-cyan" />}
        {data.visits > 0 && <span className="rounded bg-white/10 px-1.5 font-mono text-[10px] text-slate-300">×{data.visits}</span>}
      </div>
      {data.description && <div className="mt-1 text-[11px] leading-snug text-slate-500">{data.description}</div>}
      {typeof data.score === "number" && (
        <div className={cn("mt-1.5 font-mono text-xs", data.score >= THRESHOLD ? "text-neon-emerald" : "text-neon-amber")}>
          grounding {data.score.toFixed(3)}
        </div>
      )}
    </div>
  );
}

const nodeTypes = { agent: AgentNodeView };

function layoutPos(id: string, idx: number, total: number) {
  if (POS[id]) return POS[id];
  const ang = (idx / Math.max(1, total)) * Math.PI * 2;
  return { x: 300 + Math.cos(ang) * 340, y: 110 + Math.sin(ang) * 200 };
}

function pickHandles(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? ["s-right", "t-left"] : ["s-left", "t-right"];
  }
  return dy >= 0 ? ["s-bottom", "t-top"] : ["s-top", "t-bottom"];
}

const now = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

function summarize(state: Record<string, unknown> | undefined): string {
  if (!state) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(state)) {
    if (v == null) continue;
    let s: string;
    if (k === "grounding" && typeof v === "object") {
      const g = v as GroundingInfo;
      s = `{score:${g.score?.toFixed?.(3)} support:${g.support?.toFixed?.(2)} coverage:${g.coverage?.toFixed?.(2)}${g.unmatched_terms?.length ? ` unmatched:${g.unmatched_terms.length}` : ""}}`;
    } else if (typeof v === "string") s = v.length > 80 ? v.slice(0, 80) + "…" : v;
    else if (typeof v === "number" || typeof v === "boolean") s = String(v);
    else if (Array.isArray(v)) s = `[${v.length}]`;
    else s = "{…}";
    parts.push(`${k}=${s}`);
  }
  return parts.slice(0, 8).join(" ");
}

type Retrieved = { id?: string | number; section?: string; score?: number; rerank_score?: number };

function groundingOf(state: Record<string, unknown> | undefined): GroundingInfo | null {
  const g = state?.grounding;
  return g && typeof g === "object" ? (g as GroundingInfo) : null;
}

interface FinalInfo {
  answer: string | null;
  grounded: boolean | null;
  engine?: string;
  generator?: string;
  outcome?: string;
  retryCount?: number;
  iteration?: number;
}

/** split markdown-ish answer into body + trailing 'Sources:' block */
function splitSources(text: string): { body: string; sources: string | null } {
  const m = text.match(/\n\s*\**Sources:?\**:?\s*\n?/i);
  if (!m || m.index == null) return { body: text, sources: null };
  return { body: text.slice(0, m.index).trim(), sources: text.slice(m.index + m[0].length).trim() };
}

function extractAnswer(state: Record<string, unknown> | undefined): string | null {
  if (!state) return null;
  for (const k of ["answer", "final_answer", "response", "draft", "output"]) {
    if (typeof state[k] === "string" && state[k]) return state[k] as string;
  }
  return null;
}

export default function AgentPage() {
  const { online } = useLive();
  const graphReq = useApi(() => api.agentGraph(), [online]);
  const graph = graphReq.data ?? DEFAULT_GRAPH;
  const usingDefault = !graphReq.data;
  const offline = isOffline(graphReq.error);

  const [query, setQuery] = useState("What is the expected delay on the Mumbai–Pune corridor for refrigerated cargo?");
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [active, setActive] = useState<string | null>(null);
  const [visits, setVisits] = useState<Record<string, number>>({});
  const [done, setDone] = useState<Set<string>>(new Set());
  const [traversed, setTraversed] = useState<Set<string>>(new Set());
  const [score, setScore] = useState<number | null>(null);
  const [scoreHist, setScoreHist] = useState<number[]>([]);
  const [iteration, setIteration] = useState<number>(0);
  const [retryCount, setRetryCount] = useState<number>(0);
  const [lines, setLines] = useState<LogLine[]>([]);
  const [finalState, setFinalState] = useState<Record<string, unknown> | null>(null);
  const [finalInfo, setFinalInfo] = useState<FinalInfo | null>(null);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [retrieved, setRetrieved] = useState<Retrieved[]>([]);
  const [reranked, setReranked] = useState<Retrieved[]>([]);
  const [lastQuery, setLastQuery] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const prevNode = useRef<string | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const onEvent = useCallback((e: AgentEvent) => {
    const g0 = groundingOf(e.state);
    const gs = typeof e.grounding_score === "number" ? e.grounding_score : typeof g0?.score === "number" ? g0.score : null;
    if (g0?.unmatched_terms) setUnmatched(g0.unmatched_terms);
    if (Array.isArray(e.state?.retrieved)) setRetrieved(e.state.retrieved as Retrieved[]);
    if (Array.isArray(e.state?.reranked)) setReranked(e.state.reranked as Retrieved[]);
    if (typeof e.state?.current_query === "string") setLastQuery(e.state.current_query);
    if (gs != null) setScore(gs);
    if (typeof e.iteration === "number") setIteration(e.iteration);
    if (typeof e.retry_count === "number") setRetryCount(e.retry_count);
    if (e.type === "node_start" && e.node) {
      const node = e.node;
      setActive(node);
      setVisits((v) => ({ ...v, [node]: (v[node] ?? 0) + 1 }));
      if (prevNode.current) {
        const key = `${prevNode.current}->${node}`;
        setTraversed((t) => new Set(t).add(key));
      }
      prevNode.current = node;
      setLines((l) => [...l.slice(-299), { ts: now(), level: "node", text: `▶ ${node}${e.iteration != null ? ` (iter ${e.iteration})` : ""}` }]);
    } else if (e.type === "node_end" && e.node) {
      const node = e.node;
      setDone((d) => new Set(d).add(node));
      if (gs != null && node === "validate_guardrails") setScoreHist((h) => [...h, gs]);
      setLines((l) => [
        ...l.slice(-299),
        {
          ts: now(),
          level: gs != null && gs < THRESHOLD ? "warn" : "ok",
          text: `■ ${node}${gs != null ? ` grounding=${gs.toFixed(3)}` : ""} ${summarize(e.state)}`,
        },
      ]);
    } else if (e.type === "final") {
      setActive(null);
      setDone((d) => new Set(d).add("END"));
      if (e.node) setTraversed((t) => new Set(t).add(`${e.node}->END`));
      setFinalState(e.state ?? {});
      setFinalInfo({
        answer: typeof e.answer === "string" ? e.answer : extractAnswer(e.state),
        grounded: typeof e.grounded === "boolean" ? e.grounded : null,
        engine: e.engine,
        generator: e.generator,
        outcome: e.outcome,
        retryCount: e.retry_count,
        iteration: e.iteration,
      });
      setLines((l) => [
        ...l.slice(-299),
        {
          ts: now(),
          level: e.grounded === false ? "warn" : "ok",
          text: `✔ final grounded=${String(e.grounded)} engine=${e.engine ?? "?"} answer=${e.generator ?? "?"} outcome=${e.outcome ?? "?"} retries=${e.retry_count ?? "?"} iteration=${e.iteration ?? "?"} ${gs != null ? `grounding=${gs.toFixed(3)}` : ""}`,
        },
      ]);
      if (gs != null) setScoreHist((h) => (h[h.length - 1] === gs ? h : [...h, gs]));
    } else {
      setLines((l) => [...l.slice(-299), { ts: now(), text: JSON.stringify(e) }]);
    }
  }, []);

  async function start() {
    if (!query.trim() || running) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setErr(null);
    setActive(null);
    setVisits({});
    setDone(new Set());
    setTraversed(new Set());
    setScore(null);
    setScoreHist([]);
    setIteration(0);
    setRetryCount(0);
    setFinalState(null);
    setFinalInfo(null);
    setUnmatched([]);
    setRetrieved([]);
    setReranked([]);
    setLastQuery(null);
    setLines([{ ts: now(), text: `$ POST /api/v1/agent/run  query="${query}"` }]);
    prevNode.current = null;
    try {
      await runAgent(query, onEvent, ac.signal);
      setLines((l) => [...l, { ts: now(), text: "stream closed" }]);
    } catch (e) {
      setErr(e);
      setLines((l) => [...l, { ts: now(), level: "error", text: errMsg(e) }]);
    } finally {
      setRunning(false);
      setActive(null);
    }
  }

  function stop() {
    abortRef.current?.abort();
    setRunning(false);
    setActive(null);
    setLines((l) => [...l, { ts: now(), level: "warn", text: "aborted by user" }]);
  }

  const nodes: AgentNode[] = useMemo(() => {
    const real: AgentNode[] = graph.nodes.map((n, i) => ({
      id: n.id,
      type: "agent" as const,
      position: layoutPos(n.id, i, graph.nodes.length),
      draggable: true,
      data: {
        label: n.label ?? n.id,
        description: n.description,
        status: active === n.id ? "active" : done.has(n.id) ? "done" : "idle",
        visits: visits[n.id] ?? 0,
        score: n.id === "validate_guardrails" ? score : undefined,
      },
    }));
    // edge targets that are not graph nodes (e.g. END) are rendered as terminal markers
    const known = new Set(graph.nodes.map((n) => n.id));
    const terminals = [...new Set(graph.edges.map((e) => e.target))].filter((t) => !known.has(t));
    const term: AgentNode[] = terminals.map((t, i) => ({
      id: t,
      type: "agent" as const,
      position: layoutPos(t, graph.nodes.length + i, graph.nodes.length + terminals.length),
      draggable: true,
      data: { label: t, description: "terminal", status: done.has(t) ? "done" : "idle", visits: 0 },
    }));
    return [...real, ...term];
  }, [graph, active, done, visits, score]);

  const edges: Edge[] = useMemo(() => {
    const posOf = (id: string) => nodes.find((n) => n.id === id)?.position ?? { x: 0, y: 0 };
    return graph.edges.map((e, i) => {
      const [sh, th] = pickHandles(posOf(e.source), posOf(e.target));
      const hot = active === e.source;
      const seen = traversed.has(`${e.source}->${e.target}`);
      const color = hot ? "#22d3ee" : seen ? "#34d399" : "#475569";
      return {
        id: `${e.source}-${e.target}-${i}`,
        source: e.source,
        target: e.target,
        sourceHandle: sh,
        targetHandle: th,
        label: e.label,
        animated: hot || (running && seen),
        markerEnd: { type: MarkerType.ArrowClosed, color },
        style: { stroke: color, strokeWidth: hot || seen ? 2.2 : 1.4 },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 4,
      };
    });
  }, [graph, nodes, active, traversed, running]);

  const pct = Math.max(0, Math.min(1, score ?? 0)) * 100;

  return (
    <div>
      <PageHeader
        title="Agentic RAG Graph"
        subtitle="6-node cyclic LangGraph (Module II Table 3.2) — validate_guardrails passes at grounding_score ≥ 0.85, retries via the retriever (max 2), else escalates"
        right={<Pill accent={running ? "cyan" : "violet"}>{running ? "● running" : "idle"}</Pill>}
      />
      {offline && <OfflineBanner onRetry={graphReq.reload} message="Showing the static reference graph. Start the backend to run queries." />}

      <GlassCard className="mb-4" accent="violet">
        <div className="flex flex-col gap-3 md:flex-row">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && start()}
            placeholder="Ask the logistics knowledge base…"
            className="flex-1 rounded-lg border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white outline-none placeholder:text-slate-600 focus:border-neon-violet/60"
          />
          {running ? (
            <NeonButton accent="rose" icon={<Square className="h-4 w-4" />} onClick={stop}>
              Stop
            </NeonButton>
          ) : (
            <NeonButton accent="violet" icon={<Send className="h-4 w-4" />} onClick={start} disabled={!query.trim()}>
              Run agent
            </NeonButton>
          )}
        </div>
        <ErrorNote error={err} />
      </GlassCard>

      <div className="mb-4 grid gap-4 xl:grid-cols-4">
        <GlassCard className="xl:col-span-3" title="StateGraph" icon={<Network className="h-4 w-4" />} accent="cyan"
          right={usingDefault ? <Pill accent="amber">reference layout</Pill> : <Pill accent="emerald">from /agent/graph</Pill>}>
          <div className="h-[560px] overflow-hidden rounded-xl border border-white/10 bg-[#050711]">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.15 }}
              nodesConnectable={false}
              proOptions={{ hideAttribution: true }}
              colorMode="dark"
              minZoom={0.3}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="rgba(167,139,250,0.25)" />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        </GlassCard>

        <div className="flex flex-col gap-4">
          <GlassCard title="Grounding score" icon={<Brain className="h-4 w-4" />} accent={score != null && score >= THRESHOLD ? "emerald" : "amber"}>
            <div className={cn("font-mono text-4xl font-bold tabular-nums", score == null ? "text-slate-600" : score >= THRESHOLD ? "text-neon-emerald" : "text-neon-amber")}>
              {score == null ? "—" : score.toFixed(3)}
            </div>
            <div className="relative mt-3 h-3 rounded-full bg-white/10">
              <div
                className={cn("h-full rounded-full transition-all duration-500", score != null && score >= THRESHOLD ? "bg-neon-emerald" : "bg-neon-amber")}
                style={{ width: `${pct}%` }}
              />
              <div className="absolute inset-y-[-3px] w-0.5 bg-neon-cyan" style={{ left: `${THRESHOLD * 100}%` }} title="exit gate 0.85" />
            </div>
            <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-500">
              <span>0</span>
              <span className="text-neon-cyan">gate 0.85</span>
              <span>1</span>
            </div>
            <div className="mt-3 font-mono text-xs text-slate-400">
              validations: <b className="text-white">{iteration}</b> · retry_count: <b className="text-white">{retryCount}</b> / {MAX_RETRIES}
              {(visits.retriever ?? 0) > 1 && <span className="ml-2 text-neon-amber">↺ {(visits.retriever ?? 0) - 1} loop-back(s)</span>}
            </div>
            {scoreHist.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {scoreHist.map((s, i) => (
                  <Pill key={i} accent={s >= THRESHOLD ? "emerald" : "amber"}>{s.toFixed(2)}</Pill>
                ))}
              </div>
            )}
          </GlassCard>

          <GlassCard
            title="Final answer"
            className="flex-1"
            accent={finalInfo ? (finalInfo.grounded === false ? "amber" : "emerald") : undefined}
            right={
              finalInfo && (
                <div className="flex items-center gap-1.5">
                  {finalInfo.engine && <Pill accent="violet">{finalInfo.engine}</Pill>}
            {finalInfo.generator && <Pill accent={finalInfo.generator.startsWith("groq") ? "cyan" : "amber"}>{finalInfo.generator}</Pill>}
                  {finalInfo.grounded === false ? (
                    <Pill accent="amber">{finalInfo.outcome === "escalated" ? "escalated" : "low confidence"}</Pill>
                  ) : finalInfo.grounded ? (
                    <Pill accent="emerald">grounded</Pill>
                  ) : null}
                </div>
              )
            }
          >
            {finalInfo ? (
              <>
                {finalInfo.grounded === false && (
                  <div className="mb-3 rounded-lg border border-neon-amber/40 bg-neon-amber/10 p-3 text-xs text-neon-amber">
                    <div className="mb-1 font-semibold">
                      Escalated to human dispatcher — grounding gate not met after {finalInfo.retryCount ?? retryCount} retries ({finalInfo.iteration ?? iteration} validation(s)).
                    </div>
                    {unmatched.length > 0 && (
                      <div>
                        Unmatched terms:{" "}
                        {unmatched.map((t) => (
                          <span key={t} className="mr-1 inline-block rounded border border-neon-amber/40 px-1.5 font-mono">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {finalInfo.answer ? (
                  (() => {
                    const { body, sources } = splitSources(finalInfo.answer);
                    return (
                      <>
                        <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{body}</p>
                        {sources && (
                          <div className="mt-3 rounded-lg border border-white/10 bg-black/30 p-3">
                            <div className="mb-1 text-[11px] uppercase tracking-wider text-neon-cyan">Sources</div>
                            <p className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-400">{sources}</p>
                          </div>
                        )}
                      </>
                    );
                  })()
                ) : (
                  <pre className="max-h-48 overflow-auto font-mono text-[11px] text-slate-400">{JSON.stringify(finalState, null, 2)}</pre>
                )}
                {finalInfo.grounded !== false && unmatched.length > 0 && (
                  <div className="mt-2 text-[11px] text-slate-500">
                    unmatched terms: <span className="font-mono">{unmatched.join(", ")}</span>
                  </div>
                )}
              </>
            ) : (
              <EmptyState className="min-h-[80px]">{running ? "reasoning…" : "run a query"}</EmptyState>
            )}
          </GlassCard>
        </div>
      </div>

      {(retrieved.length > 0 || reranked.length > 0) && (
        <GlassCard className="mb-4" title="Retrieval trace" icon={<Network className="h-4 w-4" />}
          right={lastQuery ? <span className="max-w-md truncate font-mono text-[11px] text-slate-500" title={lastQuery}>query: {lastQuery}</span> : undefined}>
          <div className="grid gap-4 md:grid-cols-2">
            {([
              ["Retrieved (HNSW)", retrieved, "score"],
              ["Reranked", reranked, "rerank_score"],
            ] as const).map(([name, list, key]) => (
              <div key={name}>
                <div className="mb-2 text-xs uppercase tracking-wider text-slate-500">{name}</div>
                <div className="space-y-1">
                  {list.map((r, i) => {
                    const v = typeof r[key] === "number" ? (r[key] as number) : null;
                    return (
                      <div key={`${r.id}-${i}`} className="relative overflow-hidden rounded-md border border-white/10 bg-black/30 px-3 py-1.5 font-mono text-xs">
                        {v != null && <div className="absolute inset-y-0 left-0 bg-neon-violet/15" style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} />}
                        <div className="relative flex justify-between gap-3">
                          <span className="truncate text-slate-300">{String(r.id)}{r.section ? ` · ${r.section}` : ""}</span>
                          <span className="text-neon-violet">{v != null ? v.toFixed(3) : "—"}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      )}

      <GlassCard title="SSE event stream" icon={<TerminalSquare className="h-4 w-4" />}>
        <TerminalLog lines={lines} title="agent.run (text/event-stream)" height="h-56" empty="no run yet" />
      </GlassCard>
    </div>
  );
}
