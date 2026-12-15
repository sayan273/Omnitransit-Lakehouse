"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, WS_URL, type Health, type LiveKpis, type LiveMessage, type Vehicle } from "@/lib/api";

type Trails = Record<string, [number, number][]>;

interface LiveState {
  /** websocket connected */
  wsConnected: boolean;
  /** /health reachable */
  online: boolean;
  /** true until the first health probe completes */
  probing: boolean;
  health: Health | null;
  vehicles: Vehicle[];
  trails: Trails;
  kpis: LiveKpis | null;
  lastTs: number | string | null;
  eventsHistory: number[];
}

const Ctx = createContext<LiveState>({
  wsConnected: false,
  online: false,
  probing: true,
  health: null,
  vehicles: [],
  trails: {},
  kpis: null,
  lastTs: null,
  eventsHistory: [],
});

export const useLive = () => useContext(Ctx);

const TRAIL_LEN = 14;

export function LiveProvider({ children }: { children: ReactNode }) {
  const [wsConnected, setWsConnected] = useState(false);
  const [online, setOnline] = useState(false);
  const [probing, setProbing] = useState(true);
  const [health, setHealth] = useState<Health | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [trails, setTrails] = useState<Trails>({});
  const [kpis, setKpis] = useState<LiveKpis | null>(null);
  const [lastTs, setLastTs] = useState<number | string | null>(null);
  const [eventsHistory, setEventsHistory] = useState<number[]>([]);
  const trailsRef = useRef<Trails>({});

  // health polling
  useEffect(() => {
    let alive = true;
    const probe = async () => {
      try {
        const h = await api.health();
        if (!alive) return;
        setHealth(h);
        setOnline(true);
      } catch {
        if (!alive) return;
        setOnline(false);
        setHealth(null);
      } finally {
        if (alive) setProbing(false);
      }
    };
    probe();
    const t = setInterval(probe, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  // websocket with auto-reconnect
  useEffect(() => {
    let alive = true;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (!alive) return;
      try {
        ws = new WebSocket(WS_URL);
      } catch {
        schedule();
        return;
      }
      ws.onopen = () => {
        attempt = 0;
        if (alive) setWsConnected(true);
      };
      ws.onmessage = (ev) => {
        if (!alive) return;
        try {
          const msg = JSON.parse(ev.data as string) as LiveMessage;
          const vs = Array.isArray(msg.vehicles) ? msg.vehicles : [];
          const next: Trails = { ...trailsRef.current };
          for (const v of vs) {
            const arr = next[v.id] ? [...next[v.id]] : [];
            const last = arr[arr.length - 1];
            if (!last || last[0] !== v.lat || last[1] !== v.lon) arr.push([v.lat, v.lon]);
            next[v.id] = arr.slice(-TRAIL_LEN);
          }
          trailsRef.current = next;
          setTrails(next);
          setVehicles(vs);
          if (msg.kpis) {
            setKpis(msg.kpis);
            setEventsHistory((h) => [...h.slice(-39), Number(msg.kpis.events_per_s) || 0]);
          }
          setLastTs(msg.ts ?? Date.now());
        } catch {
          /* ignore bad frame */
        }
      };
      ws.onclose = () => {
        if (alive) setWsConnected(false);
        schedule();
      };
      ws.onerror = () => {
        ws?.close();
      };
    };

    const schedule = () => {
      if (!alive) return;
      attempt += 1;
      retry = setTimeout(connect, Math.min(1000 * 2 ** Math.min(attempt, 4), 10000));
    };

    connect();
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, []);

  const value = useMemo(
    () => ({ wsConnected, online, probing, health, vehicles, trails, kpis, lastTs, eventsHistory }),
    [wsConnected, online, probing, health, vehicles, trails, kpis, lastTs, eventsHistory],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
