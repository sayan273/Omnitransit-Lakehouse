/* Typed API client for the OmniTransit FastAPI backend (see CLAUDE.md contract). */

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:7860").replace(/\/+$/, "");
export const WS_URL = API_URL.replace(/^http/i, "ws") + "/ws/live";

export type Source = "live" | "fallback" | "empirical_report";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
  /** status 0 = network failure / backend unreachable */
  get offline() {
    return this.status === 0;
  }
}

export function isOffline(e: unknown): boolean {
  return e instanceof ApiError && e.offline;
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_URL + path, init);
  } catch {
    throw new ApiError(`Backend unreachable at ${API_URL}`, 0);
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    throw new ApiError(`${res.status} ${res.statusText}${detail ? ` — ${detail}` : ""}`, res.status);
  }
  return (await res.json()) as T;
}

const get = <T,>(p: string) => request<T>(p);
const post = <T,>(p: string, body?: BodyInit, headers?: HeadersInit) =>
  request<T>(p, { method: "POST", body, headers });

/** Resolve a (possibly relative) backend asset URL. */
export function assetUrl(u: string): string {
  if (/^(https?:|data:|blob:)/i.test(u)) return u;
  return API_URL + (u.startsWith("/") ? u : "/" + u);
}

/* ------------------------------- types ---------------------------------- */

export interface Health {
  status: string;
  version?: string;
  deps?: Record<string, boolean | string>;
}

export interface Vehicle {
  id: string;
  lat: number;
  lon: number;
  speed_kmh: number;
  heading: number;
  cargo?: string;
  status?: string;
}

export interface LiveKpis {
  events_per_s: number;
  bronze_rows: number;
  silver_rows: number;
  gold_rows: number;
}

export interface LiveMessage {
  ts: number | string;
  vehicles: Vehicle[];
  kpis: LiveKpis;
}

export type LayerName = "bronze" | "silver" | "gold";

export interface LayerStatus {
  rows: number;
  files: number;
  version: number;
  size_bytes: number;
}

export interface LakehouseStatus {
  layers: Record<LayerName, LayerStatus>;
}

export interface IngestResult {
  rows: number;
  files_written: number;
  version: number;
}

export interface EtlResult {
  bronze_rows?: number;
  silver_rows: number;
  gold_rows: number;
  dropped_rows?: number;
  pipeline_ms?: number;
  arrow_ms: number;
  python_loop_ms: number;
  speedup: number;
  rows_compared?: number;
  source?: Source;
}

export interface CompactResult {
  layer: string;
  files_before: number;
  files_after: number;
  zorder_cols?: string[];
  scan_files_before: number;
  scan_files_after: number;
  skipping_ratio: number;
  skipping_ratio_before?: number;
  query_bbox?: unknown;
  duration_ms: number;
}

export interface DeltaLogEntry {
  version: number;
  timestamp: number | string;
  operation: string;
  add_files?: number;
  remove_files?: number;
  metrics?: Record<string, unknown> | null;
}

export interface DeltaLog {
  layer: string;
  entries: DeltaLogEntry[];
}

export interface Preview {
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface SampleFrames {
  frames: { name: string; url: string }[];
}

export interface Detection {
  label: string;
  conf: number;
  bbox: number[];
  bbox_area?: number;
  bbox_occupancy?: number;
}

export interface DetectResult {
  detections: Detection[];
  image_b64?: string;
  latency_ms?: number;
  model?: string;
  source?: Source;
  bronze_event_id?: string | number | null;
}

export interface AgentGraph {
  nodes: { id: string; label?: string; description?: string }[];
  edges: { source: string; target: string; label?: string }[];
}

export interface AgentEvent {
  type: "node_start" | "node_end" | "final" | string;
  node?: string;
  state?: Record<string, unknown>;
  grounding_score?: number | null;
  iteration?: number;
  retry_count?: number;
  /** final event only: "auto_resolved" (dispatch_router) or "escalated" (fallback_escalate) */
  outcome?: string;
  answer?: string;
  grounded?: boolean;
  engine?: string;
  /** answer generator: "local-extractive" or "groq:<model>" */
  generator?: string;
}

export interface GroundingInfo {
  score?: number;
  support?: number;
  coverage?: number;
  unmatched_terms?: string[];
}

export interface LatencyProbe {
  arrow_ms: number;
  qdrant_ms: number;
  yolo_ms: number;
  source?: Source;
}

/* ---- /api/v1/benchmarks/summary (figures from the three B.Tech reports, source = empirical_report) ---- */

export type ModuleTag = "I" | "II" | "joint";

interface Sourced {
  source: Source;
  module: ModuleTag;
  title?: string;
}

export interface ZOrderRow {
  rate_ev_s: number;
  query_before_s: number;
  query_after_s: number;
  latency_drop_pct: number;
  speedup_x: number;
  files_before: number;
  files_after: number;
  file_ratio: string;
  cpu_pct: number;
  events_per_15min: number | null;
}

export interface ArrowBench extends Sourced {
  workload: string;
  hardware: string;
  speedup: number;
  baseline: string;
  optimised: string;
  pickle_udf: { batch_ms: number; ms_per_img: number; img_per_s: number; speedup_x: number };
  arrow_pandas_udf: { batch_ms: number; ms_per_img: number; img_per_s: number; speedup_x: number; reduction_pct: number; max_records_per_batch: number };
  note?: string;
  live?: { arrow_ms: number; python_loop_ms: number; speedup: number; rows_compared: number; source: Source } | null;
}

export interface LhRow {
  format: string;
  relative: string;
  relative_min_x: number;
  relative_max_x: number;
  read_s: number;
  load_s: number;
  note: string | null;
}

export interface CvRow {
  platform: string;
  cv_sf10_pct: number;
  cv_sf100_pct: number;
  cv_sf1000_pct: number;
}

export interface YoloVariant {
  model: string;
  params_m: number;
  latency_ms: number;
  fps: number;
  map50_pct: number;
  map50_95_pct: number | null;
}

interface RuntimeStats {
  fps: number;
  mean_ms: number;
  p95_ms: number;
  vram_gb: number;
}

export interface RetrievalRow {
  method: string;
  recall_at_5_pct: number;
  recall_at_10_pct: number;
  mrr_at_10: number | null;
  p50_ms: number | null;
  p95_ms: number;
}

export interface RagRegRow {
  system: string;
  faithfulness: number;
  relevance: number | null;
  hallucination_pct: number;
  latency_ms: number;
}

export interface RagDispatchRow {
  system: string;
  groundedness_pct: number;
  hallucination_pct: number;
  multi_doc_pct: number;
  rouge_l: number | null;
}

export interface AgentNode {
  node: string;
  mean_ms: number;
  detail: string | null;
}

export interface BenchSummary {
  meta?: { source: Source; reports: { id: string; module: string; author: string; roll: string; title: string }[] };
  zorder_compaction?: Sourced & { target_block: string; data: ZOrderRow[] };
  arrow?: ArrowBench;
  lhbench?: Sourced & { unit: string; data: LhRow[] };
  nurdin_cv?: Sourced & { citation: string; unit: string; scale_factors: number[]; data: CvRow[]; private_cloud_p99_tail_cv_max_pct: number; mitigation: string };
  yolo?: Sourced & {
    gpu: string;
    conf_threshold: number;
    tensorrt_fp16_variants: YoloVariant[];
    pytorch_vs_tensorrt: { model: string; pytorch_fp32: RuntimeStats; tensorrt_fp16: RuntimeStats; fps_speedup_x: number };
  };
  retrieval?: Sourced & {
    index: { m: number; ef_construct: number };
    data: RetrievalRow[];
    regulatory_top_k: { passages: number; ef_search: number; top1_pct: number; top5_pct: number; top20_pct: number };
  };
  rag?: Sourced & {
    regulatory: { queries: number; data: RagRegRow[] };
    dispatch: { scenarios: number; data: RagDispatchRow[] };
  };
  agent_latency?: Sourced & {
    nodes: AgentNode[];
    single_pass_mean_ms: number;
    single_pass_p95_ms: number;
    joint_report_mean_ms: number;
    joint_report_p95_ms: number;
    joint_report_note: string;
    first_pass_validation_pct: number;
    auto_resolved_pct: number;
    escalated_pct: number;
    ungrounded_pct: number;
    note?: string;
  };
  hnsw?: {
    m: number;
    ef_construct: number;
    ef_search: number;
    dim: number;
    mode: string;
    embedder: string;
    recall_at_10: number | null;
    source: Source;
    note: string | null;
  };
}

/* ------------------------------ endpoints ------------------------------- */

export const api = {
  health: () => get<Health>("/health"),
  lakehouseStatus: () => get<LakehouseStatus>("/api/v1/lakehouse/status"),
  ingest: (n = 5000, batches = 20) =>
    post<IngestResult>(`/api/v1/lakehouse/ingest?n=${n}&batches=${batches}`),
  etl: () => post<EtlResult>("/api/v1/lakehouse/etl"),
  reset: () => post<unknown>("/api/v1/lakehouse/reset"),
  compact: (zorder = true) => post<CompactResult>(`/api/v1/lakehouse/compact?zorder=${zorder}`),
  deltaLog: (layer: LayerName) => get<DeltaLog>(`/api/v1/lakehouse/delta-log/${layer}`),
  preview: (layer: LayerName, limit = 20) => get<Preview>(`/api/v1/lakehouse/preview/${layer}?limit=${limit}`),
  visionSamples: () => get<SampleFrames>("/api/v1/vision/samples"),
  detectSample: (sample: string) => {
    const fd = new FormData();
    fd.append("sample", sample);
    return post<DetectResult>("/api/v1/vision/detect", fd);
  },
  detectFile: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return post<DetectResult>("/api/v1/vision/detect", fd);
  },
  bronzeStream: (limit = 30) => get<unknown>(`/api/v1/vision/bronze-stream?limit=${limit}`),
  agentGraph: () => get<AgentGraph>("/api/v1/agent/graph"),
  benchmarks: () => get<BenchSummary>("/api/v1/benchmarks/summary"),
  latency: () => get<LatencyProbe>("/api/v1/benchmarks/latency"),
};

/**
 * POST /api/v1/agent/run and consume the SSE stream using fetch + ReadableStream.
 * Calls onEvent for every parsed `data:` JSON payload. Resolves when stream ends.
 */
export async function runAgent(
  query: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(API_URL + "/api/v1/agent/run", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ query }),
      signal,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") return;
    throw new ApiError(`Backend unreachable at ${API_URL}`, 0);
  }
  if (!res.ok || !res.body) throw new ApiError(`${res.status} ${res.statusText}`, res.status);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  const flushBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const raw of block.split(/\r?\n/)) {
      if (raw.startsWith("data:")) dataLines.push(raw.slice(5).replace(/^ /, ""));
    }
    if (!dataLines.length) return;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") return;
    try {
      onEvent(JSON.parse(payload) as AgentEvent);
    } catch {
      /* ignore malformed chunk */
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      // SSE events are separated by a blank line
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
        flushBlock(block);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) flushBlock(buf);
  } catch (e) {
    if ((e as Error)?.name === "AbortError") return;
    throw e;
  }
}
