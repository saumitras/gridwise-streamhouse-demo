import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Rec } from "../types";

// One EventSource for the whole app. Components subscribe by topic; a ring buffer keeps recent messages so
// pages opened later (Live topics, activity feed) start with history. High-volume topics are throttled into the buffer.

export interface StreamMsg { id: number; topic: string; m: Rec; at: number }
type Listener = (msg: StreamMsg) => void;
export const HIGH_VOLUME = new Set(["sensor_readings", "device_state", "bay_state"]);

class Bus {
  listeners = new Map<string, Set<Listener>>();
  buffer: StreamMsg[] = [];
  counts: Record<string, number> = {};
  connected = false;
  seq = 0;
  lastStored: Record<string, number> = {};
  version = 0;
  on(topic: string, fn: Listener) {
    if (!this.listeners.has(topic)) this.listeners.set(topic, new Set());
    this.listeners.get(topic)!.add(fn);
    return () => this.listeners.get(topic)?.delete(fn);
  }
  emit(topic: string, m: Rec) {
    const msg: StreamMsg = { id: ++this.seq, topic, m, at: Date.now() };
    this.counts[topic] = (this.counts[topic] || 0) + 1;
    // keep at most ~4 telemetry messages per second per topic in the buffer
    const store = !HIGH_VOLUME.has(topic) || msg.at - (this.lastStored[topic] || 0) > 250;
    if (store) {
      this.lastStored[topic] = msg.at;
      this.buffer.push(msg);
      if (this.buffer.length > 800) this.buffer.splice(0, this.buffer.length - 800);
      this.version++;
    }
    for (const key of [topic, "*"]) this.listeners.get(key)?.forEach((fn) => { try { fn(msg); } catch (e) { console.error(e); } });
  }
}

const Ctx = createContext<Bus | null>(null);

export function StreamProvider({ children }: { children: ReactNode }) {
  const busRef = useRef<Bus>(new Bus());
  useEffect(() => {
    const bus = busRef.current;
    let es: EventSource | null = null;
    let closed = false;
    const open = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => { bus.connected = true; };
      es.onerror = () => { bus.connected = false; };
      es.onmessage = (e) => {
        try {
          const { topic, m } = JSON.parse(e.data);
          if (topic) bus.emit(topic, m || {});
        } catch { /* ping or garbage */ }
      };
    };
    open();
    return () => { closed = true; void closed; es?.close(); };
  }, []);
  return <Ctx.Provider value={busRef.current}>{children}</Ctx.Provider>;
}

export function useBus() {
  const b = useContext(Ctx);
  if (!b) throw new Error("StreamProvider missing");
  return b;
}

/** Subscribe to one or more topics ("*" for all). The callback may change between renders. */
export function useTopic(topics: string | string[], cb: Listener) {
  const bus = useBus();
  const ref = useRef(cb);
  ref.current = cb;
  const key = Array.isArray(topics) ? topics.join(",") : topics;
  useEffect(() => {
    const offs = key.split(",").map((t) => bus.on(t, (m) => ref.current(m)));
    return () => offs.forEach((o) => o());
  }, [bus, key]);
}

/** Recent buffered messages, re-read at most every `ms` milliseconds (cheap throttled re-render). */
export function useStreamBuffer(ms = 700, filter?: (m: StreamMsg) => boolean, limit = 400) {
  const bus = useBus();
  const [, setTick] = useState(0);
  const ver = useRef(-1);
  useEffect(() => {
    const t = setInterval(() => {
      if (bus.version !== ver.current) { ver.current = bus.version; setTick((x) => x + 1); }
    }, ms);
    return () => clearInterval(t);
  }, [bus, ms]);
  const out = filter ? bus.buffer.filter(filter) : bus.buffer;
  return out.slice(-limit);
}

/** Live per-topic message counts since the page loaded. */
export function useStreamCounts(ms = 1000) {
  const bus = useBus();
  const [counts, setCounts] = useState<Record<string, number>>({ ...bus.counts });
  useEffect(() => {
    const t = setInterval(() => setCounts({ ...bus.counts }), ms);
    return () => clearInterval(t);
  }, [bus, ms]);
  return { counts, connected: bus.connected };
}
