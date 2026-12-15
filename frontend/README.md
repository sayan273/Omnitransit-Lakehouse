# OmniTransit Lakehouse — Frontend

Next.js 15 (App Router) + TypeScript + Tailwind CSS v3, dark cyber-logistics UI.
Components are hand-written shadcn-style primitives (no CLI required).

## Run

```bash
cp .env.example .env.local   # optional; default API is http://localhost:7860
npm install
npm run dev                  # http://localhost:3000
npm run build && npm start   # production
```

## Pages

| Route | Content |
|---|---|
| `/` | Executive KPIs + live corridor fleet map (SVG, `WS /ws/live`) |
| `/lakehouse` | Bronze/Silver/Gold explorer, ingest/ETL/compact, `_delta_log`, Z-Order file-skipping viz |
| `/vision` | Frame picker/upload → `/vision/detect`, annotated image, detections, Bronze stream |
| `/agent` | React Flow view of the 6-node cyclic agent graph, SSE run via `POST /api/v1/agent/run` |
| `/benchmarks` | Recharts: LHBench, Nurdin CV%, Arrow speedup, RAGAS, YOLO, HNSW + live latency probe |

## Notes

- Backend URL: `NEXT_PUBLIC_API_URL` (see `src/lib/api.ts`).
- If the backend is unreachable, every page shows a "backend offline" state with a graceful empty UI and retries automatically.
- Anything carrying a `source` field shows a `live` / `fallback` / `reported` badge.
- No external map tiles or fonts are used; the fleet map is pure SVG.
