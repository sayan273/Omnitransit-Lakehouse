"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Eye, ImageUp, ScanSearch, TerminalSquare } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { TerminalLog, type LogLine } from "@/components/terminal-log";
import {
  DataTable,
  EmptyState,
  ErrorNote,
  GlassCard,
  NeonButton,
  OfflineBanner,
  PageHeader,
  Pill,
  SourceBadge,
} from "@/components/ui";
import { api, assetUrl, errMsg, isOffline, type DetectResult } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { cn, fmtTime } from "@/lib/utils";

function toEvents(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["events", "rows", "items", "detections", "data"]) {
      if (Array.isArray(o[k])) return o[k] as Record<string, unknown>[];
    }
  }
  return [];
}

function eventLine(e: Record<string, unknown>, i: number): LogLine {
  const ts = e.ts ?? e.timestamp ?? e.event_time ?? e.created_at;
  if (typeof e.label === "string" && typeof e.conf === "number") {
    const n = (k: string) => (typeof e[k] === "number" ? Math.round(e[k] as number) : "?");
    return {
      id: `${i}-${String(e.event_id ?? i)}`,
      ts: ts != null ? fmtTime(ts) : undefined,
      level: "ok",
      text: `#${String(e.event_id ?? "—").slice(0, 8)} ${String(e.frame_name ?? "")} ${e.label} conf=${e.conf.toFixed(2)} bbox=[${n("x1")},${n("y1")},${n("x2")},${n("y2")}] ${n("frame_w")}x${n("frame_h")} ${String(e.model ?? "")}`,
    };
  }
  const parts: string[] = [];
  for (const [k, v] of Object.entries(e)) {
    if (k === "ts" || k === "timestamp" || k === "event_time" || k === "created_at") continue;
    parts.push(`${k}=${typeof v === "number" ? (Number.isInteger(v) ? v : v.toFixed(3)) : typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return { id: `${i}-${String(e.event_id ?? e.id ?? i)}`, ts: ts != null ? fmtTime(ts) : undefined, level: "ok", text: parts.join(" ") };
}

export default function VisionPage() {
  const { online } = useLive();
  const samples = useApi(() => api.visionSamples(), [online]);
  const stream = useApi(() => api.bronzeStream(30), [online], 3000);

  const [picked, setPicked] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<DetectResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const frames = samples.data?.frames ?? [];
  const sampleUrl = frames.find((f) => f.name === picked)?.url;
  const srcPreview = preview ?? (sampleUrl ? assetUrl(sampleUrl) : null);

  async function detect() {
    setBusy(true);
    setErr(null);
    try {
      const r = file ? await api.detectFile(file) : picked ? await api.detectSample(picked) : null;
      if (r) setResult(r);
      stream.reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const annotated = useMemo(() => {
    const b = result?.image_b64;
    if (!b) return null;
    return b.startsWith("data:") ? b : `data:${b.startsWith("/9j/") ? "image/jpeg" : "image/png"};base64,${b}`;
  }, [result]);

  const lines = useMemo(() => toEvents(stream.data).map(eventLine), [stream.data]);
  const offline = isOffline(samples.error) || isOffline(stream.error);

  const rows = (result?.detections ?? []).map((d) => ({
    label: d.label,
    conf: d.conf,
    bbox: Array.isArray(d.bbox) ? d.bbox.map((x) => Math.round(x)).join(", ") : "",
    bbox_area: d.bbox_area,
    bbox_occupancy: d.bbox_occupancy,
  }));

  return (
    <div>
      <PageHeader
        title="Vision Perception"
        subtitle="YOLOv8s detections (conf ≥ 0.50) emitted as Bronze events"
        right={<Pill accent="violet">YOLOv8s</Pill>}
      />
      {offline && <OfflineBanner onRetry={() => { samples.reload(); stream.reload(); }} />}

      <div className="mb-6 grid gap-4 xl:grid-cols-5">
        <GlassCard className="xl:col-span-2" title="Input frame" icon={<Camera className="h-4 w-4" />} accent="cyan">
          {frames.length ? (
            <div className="mb-4 grid grid-cols-3 gap-2">
              {frames.map((f) => (
                <button
                  key={f.name}
                  onClick={() => {
                    setPicked(f.name);
                    setFile(null);
                  }}
                  title={f.name}
                  className={cn(
                    "group overflow-hidden rounded-lg border transition",
                    picked === f.name && !file ? "border-neon-cyan shadow-glow-cyan" : "border-white/10 hover:border-white/30",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={assetUrl(f.url)} alt={f.name} className="aspect-video w-full object-cover" />
                  <div className="truncate bg-black/50 px-1.5 py-0.5 text-left font-mono text-[10px] text-slate-400">{f.name}</div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState className="mb-4">{offline ? "Backend offline — no sample frames." : samples.loading ? "loading…" : "No sample frames available."}</EmptyState>
          )}

          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f) setPicked(null);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <NeonButton accent="violet" icon={<ImageUp className="h-4 w-4" />} onClick={() => inputRef.current?.click()}>
              Upload image
            </NeonButton>
            <NeonButton accent="cyan" loading={busy} disabled={!file && !picked} icon={<ScanSearch className="h-4 w-4" />} onClick={detect}>
              Detect
            </NeonButton>
          </div>
          {file && <div className="mt-2 font-mono text-xs text-slate-400">upload: {file.name}</div>}
          {srcPreview && (
            <div className="mt-4 overflow-hidden rounded-xl border border-white/10">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={srcPreview} alt="selected frame" className="w-full" />
            </div>
          )}
          <ErrorNote error={err} />
        </GlassCard>

        <GlassCard className="xl:col-span-3" title="Annotated output" icon={<Eye className="h-4 w-4" />} accent="emerald"
          right={
            result && (
              <div className="flex items-center gap-2 font-mono text-xs text-slate-400">
                {result.model && <span>{result.model}</span>}
                {typeof result.latency_ms === "number" && <span>{result.latency_ms.toFixed(1)} ms</span>}
                <SourceBadge source={result.source} />
              </div>
            )
          }>
          {annotated ? (
            <div className="relative overflow-hidden rounded-xl border border-neon-emerald/30">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={annotated} alt="annotated detections" className="w-full" />
              <div className="pointer-events-none absolute inset-x-0 h-12 animate-scan bg-gradient-to-b from-transparent via-neon-cyan/15 to-transparent" />
            </div>
          ) : (
            <EmptyState className="min-h-[260px]">
              {busy ? "running inference…" : "Pick a sample frame or upload an image, then press Detect."}
            </EmptyState>
          )}
          {result && (
            <div className="mt-3 flex flex-wrap items-center gap-3 font-mono text-xs text-slate-400">
              <span>{result.detections?.length ?? 0} detections</span>
              {result.bronze_event_id != null && (
                <span>
                  bronze_event_id: <b className="text-neon-amber">{String(result.bronze_event_id)}</b>
                </span>
              )}
            </div>
          )}
        </GlassCard>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <GlassCard title="Detections" icon={<ScanSearch className="h-4 w-4" />}>
          {result ? (
            <DataTable columns={["label", "conf", "bbox", "bbox_area", "bbox_occupancy"]} rows={rows} />
          ) : (
            <EmptyState>No detections yet.</EmptyState>
          )}
        </GlassCard>

        <GlassCard title="Bronze stream" icon={<TerminalSquare className="h-4 w-4" />} accent="amber"
          right={<span className="font-mono text-[11px] text-slate-500">polling 3s</span>}>
          <TerminalLog lines={lines} title="bronze.detections" height="h-72" empty={offline ? "backend offline" : "no detection events in Bronze yet"} />
        </GlassCard>
      </div>
    </div>
  );
}
