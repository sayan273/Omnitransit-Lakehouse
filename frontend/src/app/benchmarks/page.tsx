"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, BarChart3, Cloud, Cpu, Layers, MessageSquareText, ScanEye, Search, Timer, Workflow } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { useModule, visibleIn } from "@/components/module-context";
import { DataTable, EmptyState, ErrorNote, GlassCard, NeonButton, OfflineBanner, PageHeader, Pill, SourceBadge } from "@/components/ui";
import { api, errMsg, isOffline, type BenchSummary, type LatencyProbe, type ModuleTag, type Source } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const COLORS = ["#22d3ee", "#a78bfa", "#34d399", "#fbbf24", "#fb7185"];
const AXIS = { stroke: "#64748b", fontSize: 11 };
const TOOLTIP = {
  contentStyle: { background: "rgba(8,10,20,0.95)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 8, fontSize: 12 },
  labelStyle: { color: "#e2e8f0" },
  cursor: { fill: "rgba(255,255,255,0.05)" },
};

/** Fixed-precision number; "—" = the report does not give this figure. */
function fx(v: number | null | undefined, dp = 0, suffix = ""): string {
  if (v == null || !isFinite(v)) return "—";
  return v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) + suffix;
}

const MODULE_LABEL: Record<ModuleTag, string> = { I: "Module I", II: "Module II", joint: "Joint" };

function ChartBox({ children, height = 260 }: { children: ReactNode; height?: number }) {
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

function Stat({ label, value, sub, accent = "text-neon-cyan" }: { label: string; value: ReactNode; sub?: ReactNode; accent?: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
      <div className="truncate text-[10px] uppercase tracking-wider text-slate-500" title={label}>
        {label}
      </div>
      <div className={cn("truncate font-mono text-lg font-bold", accent)}>{value}</div>
      {sub && <div className="truncate text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

function Tags({ module, source }: { module?: ModuleTag; source?: Source }) {
  return (
    <div className="flex items-center gap-1.5">
      {module && <Pill accent={module === "I" ? "cyan" : module === "II" ? "violet" : "emerald"}>{MODULE_LABEL[module]}</Pill>}
      {source && <SourceBadge source={source} />}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-xs leading-relaxed text-slate-500">{children}</p>;
}

/* ------------------------------ headline KPIs ----------------------------- */

function Headlines({ d, view }: { d: BenchSummary; view: ReturnType<typeof useModule>["view"] }) {
  const z50 = d.zorder_compaction?.data.find((r) => r.rate_ev_s === 50000);
  const trt = d.yolo?.pytorch_vs_tensorrt;
  const hn = d.retrieval?.data.find((r) => r.method.includes("ef_search=128"));
  const rt = d.rag?.regulatory.data.find((r) => r.system === "RAG-Token");
  const items: { tag: ModuleTag; label: string; value: string; sub: string; accent: string }[] = [];
  if (z50) items.push({ tag: "I", label: "Z-Order compaction @ 50K ev/s", value: fx(z50.speedup_x, 2, "×"), sub: `${fx(z50.query_before_s, 2)} s → ${fx(z50.query_after_s, 2)} s (${fx(z50.latency_drop_pct, 2)}% drop)`, accent: "text-neon-emerald" });
  if (d.arrow) items.push({ tag: "I", label: "Arrow Pandas UDF vs Pickle UDF", value: fx(d.arrow.speedup, 2, "×"), sub: `${fx(d.arrow.pickle_udf.batch_ms, 1)} ms → ${fx(d.arrow.arrow_pandas_udf.batch_ms, 1)} ms / 500 images`, accent: "text-neon-emerald" });
  if (d.lhbench) items.push({ tag: "I", label: "Delta Lake read (3 TB TPC-DS)", value: fx(d.lhbench.data[0]?.read_s, 0, " s"), sub: "Iceberg 5,977 s · Hudi 4,836 s", accent: "text-neon-cyan" });
  if (trt) items.push({ tag: "II", label: `${trt.model} TensorRT FP16 vs PyTorch FP32`, value: fx(trt.fps_speedup_x, 2, "×"), sub: `${fx(trt.pytorch_fp32.fps)} → ${fx(trt.tensorrt_fp16.fps)} FPS`, accent: "text-neon-emerald" });
  if (hn) items.push({ tag: "II", label: "DPR + Qdrant HNSW (ef_search=128)", value: fx(hn.recall_at_10_pct, 1, "%"), sub: `Recall@10 · P95 ${fx(hn.p95_ms, 1)} ms`, accent: "text-neon-violet" });
  if (rt) items.push({ tag: "II", label: "BART RAG-Token hallucination", value: fx(rt.hallucination_pct, 1, "%"), sub: `faithfulness ${fx(rt.faithfulness, 3)} · parametric 38.6%`, accent: "text-neon-violet" });
  if (d.agent_latency) items.push({ tag: "joint", label: "6-node agent, single pass", value: fx(d.agent_latency.single_pass_mean_ms, 1, " ms"), sub: `P95 ${fx(d.agent_latency.single_pass_p95_ms, 1)} ms`, accent: "text-neon-amber" });
  const shown = items.filter((i) => visibleIn(view, i.tag));
  if (!shown.length) return null;
  return (
    <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {shown.map((i) => (
        <GlassCard key={i.label} accent={i.tag === "II" ? "violet" : i.tag === "I" ? "cyan" : "emerald"}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">{i.label}</div>
            <SourceBadge source="empirical_report" />
          </div>
          <div className={cn("mt-1 font-mono text-4xl font-bold", i.accent)}>{i.value}</div>
          <div className="mt-1 text-xs text-slate-500">{i.sub}</div>
        </GlassCard>
      ))}
    </div>
  );
}

/* ------------------------------ Module I cards ---------------------------- */

function ZOrderCard({ d }: { d: NonNullable<BenchSummary["zorder_compaction"]> }) {
  const chart = d.data.map((r) => ({ name: `${r.rate_ev_s / 1000}K ev/s`, "before compaction (s)": r.query_before_s, "after Z-Order (s)": r.query_after_s }));
  const rows = d.data.map((r) => ({
    "Rate (ev/s)": fx(r.rate_ev_s),
    "Query before (s)": fx(r.query_before_s, 2),
    "Query after (s)": fx(r.query_after_s, 2),
    "Latency drop": fx(r.latency_drop_pct, 2, "%"),
    Speedup: fx(r.speedup_x, 2, "×"),
    "Files in:out": r.file_ratio,
    "CPU util": fx(r.cpu_pct, 1, "%"),
  }));
  const big = d.data.find((r) => r.events_per_15min);
  return (
    <GlassCard className="xl:col-span-2" title="Z-Order compaction — query latency vs ingest rate" icon={<Layers className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartBox>
          <BarChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 8 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis dataKey="name" {...AXIS} />
            <YAxis {...AXIS} unit="s" />
            <Tooltip {...TOOLTIP} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="before compaction (s)" fill="#fb7185" radius={[4, 4, 0, 0]} />
            <Bar dataKey="after Z-Order (s)" fill="#34d399" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartBox>
        <div>
          <DataTable columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-56" />
          <Note>
            Small files are compacted into {d.target_block}.
            {big ? ` At 50,000 ev/s a 15-minute window holds ${fx(big.events_per_15min! / 1e6, 0, "M")} events (${big.files_before} files → ${big.files_after}).` : ""}
          </Note>
        </div>
      </div>
    </GlassCard>
  );
}

function ArrowCard({ a }: { a: NonNullable<BenchSummary["arrow"]> }) {
  const rows = [
    { UDF: "Pickle UDF", "Batch (ms)": fx(a.pickle_udf.batch_ms, 1), "ms / image": fx(a.pickle_udf.ms_per_img, 4), "Images / s": fx(a.pickle_udf.img_per_s, 1), Speedup: fx(a.pickle_udf.speedup_x, 2, "×"), Reduction: "—" },
    {
      UDF: `Arrow Pandas UDF (maxRecordsPerBatch=${a.arrow_pandas_udf.max_records_per_batch})`,
      "Batch (ms)": fx(a.arrow_pandas_udf.batch_ms, 1),
      "ms / image": fx(a.arrow_pandas_udf.ms_per_img, 4),
      "Images / s": fx(a.arrow_pandas_udf.img_per_s, 1),
      Speedup: fx(a.arrow_pandas_udf.speedup_x, 2, "×"),
      Reduction: fx(a.arrow_pandas_udf.reduction_pct, 2, "%"),
    },
  ];
  const live = a.live;
  const liveChart = live ? [{ name: "Arrow", ms: live.arrow_ms }, { name: "Python loop", ms: live.python_loop_ms }] : [];
  return (
    <GlassCard title="PySpark Arrow Pandas UDF vs Pickle UDF" icon={<Cpu className="h-4 w-4" />} right={<Tags module={a.module} source={a.source} />}>
      <div className="mb-3 grid grid-cols-3 gap-2">
        <Stat label="speed-up" value={fx(a.speedup, 2, "×")} accent="text-neon-emerald" />
        <Stat label="workload" value={a.workload} />
        <Stat label="cluster node" value={a.hardware} />
      </div>
      <DataTable columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-40" />
      {a.note && <Note>{a.note}</Note>}
      <div className="mt-3 rounded-xl border border-neon-amber/30 bg-neon-amber/5 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-neon-amber">Live single-node check</span>
          {live && <SourceBadge source={live.source} />}
        </div>
        {live ? (
          <>
            <div className="mb-2 font-mono text-xs text-slate-300">
              PyArrow vs Python loop: <b className="text-neon-emerald">{fx(live.speedup, 2, "×")}</b> over {live.rows_compared.toLocaleString()} rows
            </div>
            <ChartBox height={110}>
              <BarChart data={liveChart} layout="vertical" margin={{ top: 0, right: 16, left: 24, bottom: 0 }}>
                <XAxis type="number" {...AXIS} unit="ms" />
                <YAxis type="category" dataKey="name" width={90} {...AXIS} />
                <Tooltip {...TOOLTIP} />
                <Bar dataKey="ms" fill="#34d399" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ChartBox>
          </>
        ) : (
          <div className="text-xs text-slate-500">No live measurement yet — run ETL on the Lakehouse page.</div>
        )}
        <p className="mt-2 text-[11px] text-neon-amber/80">Not comparable to the report’s cluster figure: single-node PyArrow vs a Python loop.</p>
      </div>
    </GlassCard>
  );
}

function LhBenchCard({ d }: { d: NonNullable<BenchSummary["lhbench"]> }) {
  const chart = d.data.map((r) => ({ name: r.format, "read (s)": r.read_s, "load (s)": r.load_s }));
  const rows = d.data.map((r) => ({ Format: r.format, "Relative read cost": r.relative, "Read (s)": fx(r.read_s), "Load (s)": fx(r.load_s) }));
  const note = d.data.find((r) => r.note)?.note;
  return (
    <GlassCard title="CIDR 2023 LHBench — 3 TB TPC-DS" icon={<BarChart3 className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <ChartBox>
        <BarChart data={chart} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
          <XAxis dataKey="name" {...AXIS} />
          <YAxis {...AXIS} unit="s" />
          <Tooltip {...TOOLTIP} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="read (s)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
          <Bar dataKey="load (s)" fill="#a78bfa" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartBox>
      <DataTable className="mt-3" columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-40" />
      {note && <Note>Delta Lake: {note}.</Note>}
    </GlassCard>
  );
}

function CvCard({ d }: { d: NonNullable<BenchSummary["nurdin_cv"]> }) {
  const chart = d.data.map((r) => ({ name: r.platform, "SF10": r.cv_sf10_pct, "SF100": r.cv_sf100_pct, "SF1000": r.cv_sf1000_pct }));
  const rows = d.data.map((r) => ({ Platform: r.platform, "SF 10": fx(r.cv_sf10_pct, 3, "%"), "SF 100": fx(r.cv_sf100_pct, 3, "%"), "SF 1000": fx(r.cv_sf1000_pct, 3, "%") }));
  return (
    <GlassCard title={`Cloud vs private-cloud variance — ${d.citation}`} icon={<Cloud className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <ChartBox>
        <BarChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 8 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
          <XAxis dataKey="name" {...AXIS} />
          <YAxis {...AXIS} unit="%" />
          <Tooltip {...TOOLTIP} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="SF10" fill="#22d3ee" radius={[4, 4, 0, 0]} />
          <Bar dataKey="SF100" fill="#a78bfa" radius={[4, 4, 0, 0]} />
          <Bar dataKey="SF1000" fill="#fbbf24" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartBox>
      <DataTable className="mt-3" columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-40" />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Stat label="Private-cloud P99 tail CV (max)" value={fx(d.private_cloud_p99_tail_cv_max_pct, 3, "%")} accent="text-neon-rose" />
        <Stat label="Mitigation" value={d.mitigation} accent="text-neon-emerald" />
      </div>
      <Note>Mean coefficient of variation of query run time at TPC-DS scale factors 10 / 100 / 1000.</Note>
    </GlassCard>
  );
}

/* ------------------------------ Module II cards --------------------------- */

function YoloCard({ d }: { d: NonNullable<BenchSummary["yolo"]> }) {
  const rows = d.tensorrt_fp16_variants.map((v) => ({
    Model: v.model,
    "Params (M)": fx(v.params_m, 1),
    "Latency (ms)": fx(v.latency_ms, 1),
    FPS: fx(v.fps),
    "mAP@0.50": fx(v.map50_pct, 1, "%"),
    "mAP@0.50:0.95": fx(v.map50_95_pct, 1, "%"),
  }));
  const chart = d.tensorrt_fp16_variants.map((v) => ({ name: v.model, FPS: v.fps }));
  const pt = d.pytorch_vs_tensorrt;
  const cmp = [
    { Runtime: "PyTorch FP32", FPS: fx(pt.pytorch_fp32.fps), "Mean (ms)": fx(pt.pytorch_fp32.mean_ms, 2), "P95 (ms)": fx(pt.pytorch_fp32.p95_ms, 2), "VRAM (GB)": fx(pt.pytorch_fp32.vram_gb, 2) },
    { Runtime: "TensorRT FP16", FPS: fx(pt.tensorrt_fp16.fps), "Mean (ms)": fx(pt.tensorrt_fp16.mean_ms, 2), "P95 (ms)": fx(pt.tensorrt_fp16.p95_ms, 2), "VRAM (GB)": fx(pt.tensorrt_fp16.vram_gb, 2) },
  ];
  return (
    <GlassCard title={`YOLOv8 on ${d.gpu} (conf ≥ ${fx(d.conf_threshold, 2)})`} icon={<ScanEye className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">TensorRT FP16 variants</div>
          <DataTable columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-40" />
          <ChartBox height={150}>
            <BarChart data={chart} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
              <XAxis dataKey="name" {...AXIS} />
              <YAxis {...AXIS} />
              <Tooltip {...TOOLTIP} />
              <Bar dataKey="FPS" fill="#34d399" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartBox>
        </div>
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">{pt.model}: PyTorch FP32 → TensorRT FP16</div>
          <DataTable columns={Object.keys(cmp[0])} rows={cmp} maxHeight="max-h-40" />
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat label="FPS gain" value={fx(pt.fps_speedup_x, 2, "×")} accent="text-neon-emerald" />
            <Stat label="Mean latency" value={`${fx(pt.pytorch_fp32.mean_ms, 2)} → ${fx(pt.tensorrt_fp16.mean_ms, 2)}`} sub="ms" />
            <Stat label="VRAM" value={`${fx(pt.pytorch_fp32.vram_gb, 2)} → ${fx(pt.tensorrt_fp16.vram_gb, 2)}`} sub="GB" />
          </div>
        </div>
      </div>
    </GlassCard>
  );
}

function RetrievalCard({ d, live }: { d: NonNullable<BenchSummary["retrieval"]>; live: BenchSummary["hnsw"] }) {
  const rows = d.data.map((r) => ({
    Method: r.method,
    "Recall@5": fx(r.recall_at_5_pct, 1, "%"),
    "Recall@10": fx(r.recall_at_10_pct, 1, "%"),
    "MRR@10": fx(r.mrr_at_10, 3),
    "P50 (ms)": fx(r.p50_ms, 1),
    "P95 (ms)": fx(r.p95_ms, 1),
  }));
  const chart = d.data.map((r) => ({ name: r.method.replace("DPR + Qdrant HNSW", "HNSW").replace("DPR brute-force MIPS", "DPR MIPS"), "Recall@5": r.recall_at_5_pct, "Recall@10": r.recall_at_10_pct }));
  const lat = d.data.map((r) => ({ name: r.method.replace("DPR + Qdrant HNSW", "HNSW").replace("DPR brute-force MIPS", "DPR MIPS"), "P95 (ms)": r.p95_ms }));
  const t = d.regulatory_top_k;
  return (
    <GlassCard className="xl:col-span-2" title={`DPR + Qdrant HNSW (M=${d.index.m}, ef_construct=${d.index.ef_construct})`} icon={<Search className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartBox height={230}>
          <BarChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 8 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis dataKey="name" {...AXIS} interval={0} />
            <YAxis {...AXIS} unit="%" domain={[50, 100]} />
            <Tooltip {...TOOLTIP} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="Recall@5" fill="#22d3ee" radius={[4, 4, 0, 0]} />
            <Bar dataKey="Recall@10" fill="#a78bfa" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartBox>
        <ChartBox height={230}>
          <BarChart data={lat} margin={{ top: 8, right: 8, left: -8, bottom: 8 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis dataKey="name" {...AXIS} interval={0} />
            <YAxis {...AXIS} unit="ms" />
            <Tooltip {...TOOLTIP} />
            <Bar dataKey="P95 (ms)" fill="#fbbf24" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartBox>
      </div>
      <DataTable className="mt-3" columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-48" />
      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label={`Regulatory Top-1 (${fx(t.passages)} passages)`} value={fx(t.top1_pct, 1, "%")} />
        <Stat label="Top-5" value={fx(t.top5_pct, 1, "%")} />
        <Stat label="Top-20" value={fx(t.top20_pct, 1, "%")} />
        <Stat label="ef_search" value={fx(t.ef_search)} accent="text-neon-violet" />
      </div>
      {live && (
        <div className="mt-3 rounded-xl border border-neon-amber/30 bg-neon-amber/5 p-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-neon-amber">This deployment</span>
            <SourceBadge source={live.source} />
          </div>
          <div className="font-mono text-xs text-slate-300">
            {live.mode} · {live.embedder} · dim {live.dim} · M={live.m}, ef_construct={live.ef_construct}, ef_search={live.ef_search}
            {live.recall_at_10 != null ? ` · live recall@10 ${fx(live.recall_at_10 * 100, 1, "%")}` : ""}
          </div>
          {live.note && <p className="mt-1 text-[11px] text-neon-amber/80">{live.note}</p>}
        </div>
      )}
    </GlassCard>
  );
}

function RagCard({ d }: { d: NonNullable<BenchSummary["rag"]> }) {
  const reg = d.regulatory.data.map((r) => ({
    System: r.system,
    Faithfulness: fx(r.faithfulness, 3),
    Relevance: fx(r.relevance, 3),
    "Hallucination": fx(r.hallucination_pct, 1, "%"),
    "Latency (ms)": fx(r.latency_ms),
  }));
  const dsp = d.dispatch.data.map((r) => ({
    System: r.system,
    Groundedness: fx(r.groundedness_pct, 1, "%"),
    Hallucination: fx(r.hallucination_pct, 1, "%"),
    "Multi-doc": fx(r.multi_doc_pct, 1, "%"),
    "ROUGE-L": fx(r.rouge_l, 1),
  }));
  const chart = d.dispatch.data.map((r) => ({ name: r.system, Groundedness: r.groundedness_pct, Hallucination: r.hallucination_pct, "Multi-doc": r.multi_doc_pct }));
  return (
    <GlassCard className="xl:col-span-2" title="BART RAG-Token vs baselines" icon={<MessageSquareText className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Regulatory QA — {fx(d.regulatory.queries)} queries</div>
          <DataTable columns={Object.keys(reg[0])} rows={reg} maxHeight="max-h-40" />
          <div className="mb-1 mt-4 text-[11px] uppercase tracking-wider text-slate-500">Dispatch advisory — {fx(d.dispatch.scenarios)} scenarios</div>
          <DataTable columns={Object.keys(dsp[0])} rows={dsp} maxHeight="max-h-40" />
        </div>
        <ChartBox height={300}>
          <BarChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 8 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis dataKey="name" {...AXIS} interval={0} />
            <YAxis {...AXIS} unit="%" />
            <Tooltip {...TOOLTIP} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="Groundedness" fill="#34d399" radius={[4, 4, 0, 0]} />
            <Bar dataKey="Multi-doc" fill="#22d3ee" radius={[4, 4, 0, 0]} />
            <Bar dataKey="Hallucination" fill="#fb7185" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartBox>
      </div>
      <Note>“—” means the report does not give that figure for that system.</Note>
    </GlassCard>
  );
}

/* ------------------------------- joint card ------------------------------- */

function AgentLatencyCard({ d }: { d: NonNullable<BenchSummary["agent_latency"]> }) {
  const chart = d.nodes.map((n) => ({ name: n.node, "mean (ms)": n.mean_ms }));
  const rows = d.nodes.map((n) => ({ Node: n.node, "Mean (ms)": fx(n.mean_ms, 1), Detail: n.detail ?? "—" }));
  // dispatch_router and fallback_escalate are mutually exclusive terminal branches: the pass path excludes fallback_escalate.
  const passPath = d.nodes.filter((n) => n.node !== "fallback_escalate");
  const passSum = passPath.reduce((a, n) => a + n.mean_ms, 0);
  const dispatch = d.nodes.find((n) => n.node === "dispatch_router");
  const fallback = d.nodes.find((n) => n.node === "fallback_escalate");
  return (
    <GlassCard className="xl:col-span-2" title="6-node LangGraph pipeline latencies" icon={<Workflow className="h-4 w-4" />} right={<Tags module={d.module} source={d.source} />}>
      <div className="mb-4 rounded-xl border border-neon-emerald/30 bg-neon-emerald/5 p-3 text-xs leading-relaxed text-slate-300">
        <div className="mb-1 font-semibold text-neon-emerald">How {fx(d.single_pass_mean_ms, 1)} ms is computed</div>
        <p>
          <span className="font-mono text-neon-emerald">{fx(d.single_pass_mean_ms, 1)} ms</span> is the exact single-pass automated dispatch path:{" "}
          <span className="font-mono">
            {passPath.map((n) => fx(n.mean_ms, 1)).join(" + ")} = {fx(passSum, 1)} ms
          </span>{" "}
          ({passPath.map((n) => n.node).join(" → ")}).
        </p>
        <p className="mt-1">
          <span className="font-mono">dispatch_router</span> ({fx(dispatch?.mean_ms, 1)} ms) and <span className="font-mono">fallback_escalate</span> ({fx(fallback?.mean_ms, 1)} ms) are{" "}
          <b>mutually exclusive conditional terminal branches</b> out of <span className="font-mono">validate_guardrails</span> (pass → dispatch_router → END; escalate after 2 retries → fallback_escalate → END), not sequential
          steps — so <span className="font-mono">fallback_escalate</span> is never added to the pass-path total. Only {fx(d.escalated_pct, 1)}% of requests take the escalation branch.
        </p>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Single pass (mean)" value={fx(d.single_pass_mean_ms, 1, " ms")} accent="text-neon-emerald" />
        <Stat label="Single pass (P95)" value={fx(d.single_pass_p95_ms, 1, " ms")} accent="text-neon-emerald" />
        <Stat label="Joint report (mean)" value={fx(d.joint_report_mean_ms, 1, " ms")} sub={d.joint_report_note} accent="text-neon-amber" />
        <Stat label="Joint report (P95)" value={fx(d.joint_report_p95_ms, 1, " ms")} sub={d.joint_report_note} accent="text-neon-amber" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartBox height={240}>
          <BarChart data={chart} layout="vertical" margin={{ top: 4, right: 16, left: 24, bottom: 4 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" horizontal={false} />
            <XAxis type="number" {...AXIS} unit="ms" />
            <YAxis type="category" dataKey="name" width={130} {...AXIS} />
            <Tooltip {...TOOLTIP} />
            <Bar dataKey="mean (ms)" fill="#a78bfa" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ChartBox>
        <div>
          <DataTable columns={Object.keys(rows[0])} rows={rows} maxHeight="max-h-48" />
          <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="1st-pass valid" value={fx(d.first_pass_validation_pct, 1, "%")} />
            <Stat label="Auto-resolved" value={fx(d.auto_resolved_pct, 1, "%")} />
            <Stat label="Escalated" value={fx(d.escalated_pct, 1, "%")} accent="text-neon-amber" />
            <Stat label="Ungrounded" value={fx(d.ungrounded_pct, 1, "%")} accent="text-neon-emerald" />
          </div>
        </div>
      </div>
    </GlassCard>
  );
}

/* ------------------------------ latency probe ----------------------------- */

interface ProbePoint extends LatencyProbe {
  n: number;
}

function LatencyProbeCard({ disabled }: { disabled: boolean }) {
  const [hist, setHist] = useState<ProbePoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const counter = useRef(0);

  const probe = useCallback(async () => {
    setBusy(true);
    try {
      const r = await api.latency();
      counter.current += 1;
      setHist((h) => [...h.slice(-29), { ...r, n: counter.current }]);
      setErr(null);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(probe, 2500);
    return () => clearInterval(t);
  }, [auto, probe]);

  const last = hist[hist.length - 1];
  return (
    <GlassCard
      accent="cyan"
      title="Live latency probe (this server)"
      icon={<Timer className="h-4 w-4" />}
      right={
        <div className="flex items-center gap-2">
          {last && <SourceBadge source={last.source} />}
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="accent-cyan-400" />
            auto
          </label>
          <NeonButton accent="cyan" loading={busy} disabled={disabled} icon={<Activity className="h-4 w-4" />} onClick={probe}>
            Probe
          </NeonButton>
        </div>
      }
    >
      <ErrorNote error={isOffline(err) ? null : err} />
      {last ? (
        <div className="mb-4 grid grid-cols-3 gap-3">
          {[
            ["Arrow ETL", last.arrow_ms, "text-neon-cyan"],
            ["Qdrant search", last.qdrant_ms, "text-neon-violet"],
            ["YOLOv8 inference", last.yolo_ms, "text-neon-emerald"],
          ].map(([k, v, c]) => (
            <div key={k as string} className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
              <div className="text-[11px] uppercase tracking-wider text-slate-500">{k as string}</div>
              <div className={cn("font-mono text-2xl font-bold tabular-nums", c as string)}>
                {typeof v === "number" ? v.toFixed(1) : "—"}
                <span className="ml-1 text-xs text-slate-500">ms</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {hist.length ? (
        <ChartBox height={220}>
          <LineChart data={hist} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis dataKey="n" {...AXIS} />
            <YAxis {...AXIS} unit="ms" />
            <Tooltip {...TOOLTIP} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Line type="monotone" dataKey="arrow_ms" stroke="#22d3ee" dot={false} strokeWidth={2} isAnimationActive={false} />
            <Line type="monotone" dataKey="qdrant_ms" stroke="#a78bfa" dot={false} strokeWidth={2} isAnimationActive={false} />
            <Line type="monotone" dataKey="yolo_ms" stroke="#34d399" dot={false} strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ChartBox>
      ) : (
        <EmptyState>{disabled ? "Backend offline." : "Press Probe (or enable auto) to sample live latencies."}</EmptyState>
      )}
      {isOffline(err) && <div className="mt-2 text-xs text-neon-rose">{errMsg(err)}</div>}
    </GlassCard>
  );
}

/* ---------------------------------- page ---------------------------------- */

export default function BenchmarksPage() {
  const { online } = useLive();
  const { view, info } = useModule();
  const summary = useApi<BenchSummary>(() => api.benchmarks(), [online]);
  const offline = isOffline(summary.error);
  const d: BenchSummary = summary.data ?? {};
  const has = summary.data != null;

  return (
    <div>
      <PageHeader
        title="Benchmarks"
        subtitle={`Empirical results from the three submitted B.Tech reports — ${info.short === "Joint" ? "joint platform view" : `${info.short}: ${info.author}`}`}
        right={
          <div className="flex gap-2">
            <Pill accent="violet">empirical_report</Pill>
            <Pill accent="emerald">live</Pill>
            <Pill accent="amber">fallback</Pill>
          </div>
        }
      />
      {offline && <OfflineBanner onRetry={summary.reload} />}
      {!offline && <ErrorNote error={summary.error} />}

      {has && <Headlines d={d} view={view} />}

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        {visibleIn(view, "I") && d.zorder_compaction && <ZOrderCard d={d.zorder_compaction} />}
        {visibleIn(view, "I") && d.arrow && <ArrowCard a={d.arrow} />}
        {visibleIn(view, "I") && d.lhbench && <LhBenchCard d={d.lhbench} />}
        {visibleIn(view, "I") && d.nurdin_cv && <CvCard d={d.nurdin_cv} />}
        {visibleIn(view, "II") && d.yolo && (
          <div className="xl:col-span-2">
            <YoloCard d={d.yolo} />
          </div>
        )}
        {visibleIn(view, "II") && d.retrieval && <RetrievalCard d={d.retrieval} live={d.hnsw} />}
        {visibleIn(view, "II") && d.rag && <RagCard d={d.rag} />}
        {d.agent_latency && <AgentLatencyCard d={d.agent_latency} />}
        {!has && !offline && !summary.loading && (
          <div className="xl:col-span-2">
            <EmptyState>No benchmark data returned.</EmptyState>
          </div>
        )}
      </div>

      <LatencyProbeCard disabled={offline} />
    </div>
  );
}
