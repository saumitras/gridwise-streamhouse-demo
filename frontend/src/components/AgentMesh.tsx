// The agent mesh: topics and agents as an SVG graph, with pulses travelling along the edges as messages arrive
// (port of renderMesh/onTopic from web/app.js). Pulses are drawn imperatively so React never re-renders per message.
import { useEffect, useMemo, useRef } from "react";
import { useMeta } from "../hooks";
import { useBus } from "../context/stream";
import type { Rec } from "../types";

const N: Record<string, [number, number, string]> = {
  "t:device_events": [70, 50, "device_events"], "t:sensor_readings": [70, 105, "sensor_readings"], "t:inspection_photos": [70, 235, "inspection_photos"],
  "a:sentinel": [205, 60, "Sentinel"], "a:anomaly_watch": [205, 150, "Flink ML watch"], "a:inspector": [205, 250, "Visual Inspector"],
  "t:cases": [335, 78, "cases"], "t:check_results": [335, 235, "check_results"],
  "a:diagnosis": [470, 78, "Diagnosis"], "a:critic": [470, 185, "Critic"],
  "t:diagnoses": [600, 78, "diagnoses"], "t:critiques": [600, 185, "critiques"],
  "a:dispatch": [735, 40, "Dispatch"], "a:parts": [735, 120, "Parts"], "a:fleetwatch": [735, 200, "Fleet-watch"],
  "t:work_orders": [870, 40, "work_orders"], "t:parts_reservations": [870, 120, "parts_reservations"], "t:cases_pv": [870, 200, "cases (preventive)"],
  "t:resolutions": [600, 300, "resolutions"], "a:learning": [735, 300, "Learning"], "t:lessons": [870, 300, "lessons"],
  "c:ctx": [270, 340, "Live context · Lightning Tables via SQL and the Real-Time Context Engine (MCP)"],
};
const E: [string, string][] = [
  ["t:device_events", "a:sentinel"], ["t:sensor_readings", "a:anomaly_watch"], ["a:anomaly_watch", "t:cases"], ["a:sentinel", "t:cases"], ["t:cases", "a:diagnosis"],
  ["a:diagnosis", "t:diagnoses"], ["t:diagnoses", "a:critic"], ["a:critic", "t:critiques"], ["t:critiques", "a:diagnosis"], ["a:critic", "t:diagnoses"],
  ["t:diagnoses", "a:dispatch"], ["t:diagnoses", "a:parts"], ["t:diagnoses", "a:fleetwatch"],
  ["a:dispatch", "t:work_orders"], ["a:parts", "t:parts_reservations"], ["a:fleetwatch", "t:cases_pv"],
  ["t:inspection_photos", "a:inspector"], ["a:inspector", "t:check_results"], ["t:check_results", "a:diagnosis"], ["a:inspector", "t:device_events"],
  ["t:resolutions", "a:learning"], ["a:learning", "t:lessons"],
];
const CTX = ["a:diagnosis", "a:critic", "a:dispatch", "a:parts", "a:fleetwatch", "a:inspector"];

function edgePath(a: string, b: string) {
  const [x1, y1] = N[a], [x2, y2] = N[b];
  if (a === "a:inspector" && b === "t:device_events") return `M${x1 - 40},${y1 - 12} C${x1 - 80},${y1 - 80} ${x2 + 40},${y2 + 90} ${x2 + 10},${y2 + 14}`;
  if (a === "t:critiques" && b === "a:diagnosis") return `M${x1 - 30},${y1 - 12} C${x1 - 60},${y1 - 60} ${x2 + 40},${y2 + 50} ${x2 + 22},${y2 + 22}`;
  if (a === "a:critic" && b === "t:diagnoses") return `M${x1 + 24},${y1 - 14} C${x1 + 60},${y1 - 50} ${x2 - 40},${y2 + 40} ${x2 - 20},${y2 + 14}`;
  if (b === "c:ctx") return `M${x1},${y1 + 24} C${x1},${y1 + 90} ${x2 + 60},${y2 - 40} ${x2 + 60},${y2 - 12}`;
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}
const eid = (a: string, b: string) => `e-${a}-${b}`.replace(/[:]/g, "_");
const nid = (id: string) => `n-${id}`.replace(/[:]/g, "_");
const cid = (id: string) => `c-${id}`.replace(/[:]/g, "_");

export function AgentMesh({ className }: { className?: string }) {
  const { data: meta } = useMeta();
  const bus = useBus();
  const svgRef = useRef<SVGSVGElement>(null);
  const rt = useMemo(() => Object.fromEntries((meta?.agents || []).map((a) => [a.name, a])), [meta?.agents]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const q = (id: string) => svg.querySelector<SVGElement>("#" + id);
    const lastPulse: Record<string, number> = {};
    const timers = new Set<number>();
    const pulse = (a: string, b: string, cls = "") => {
      const p = q(eid(a, b)) as SVGPathElement | null;
      const g = q("pulses");
      if (!p || !g || document.hidden) return;
      const len = p.getTotalLength();
      const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("r", "4");
      c.setAttribute("class", "pulse " + cls);
      g.appendChild(c);
      const t0 = performance.now(), dur = 700;
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / dur), pt = p.getPointAtLength(k * len);
        c.setAttribute("cx", String(pt.x));
        c.setAttribute("cy", String(pt.y));
        if (k < 1) requestAnimationFrame(step); else c.remove();
      };
      requestAnimationFrame(step);
    };
    const later = (fn: () => void, ms: number) => { const t = window.setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    // initial counts
    for (const [topic, n] of Object.entries(bus.counts)) { const el = q(cid("t:" + topic)); if (el) el.textContent = n.toLocaleString(); }

    const off = bus.on("*", ({ topic, m }: { topic: string; m: Rec }) => {
      const key = topic === "cases" && m.trigger === "fleet_watch" ? "t:cases_pv" : "t:" + topic;
      const cnt = q(cid(key));
      if (cnt) cnt.textContent = (bus.counts[topic] || 0).toLocaleString();
      const now = performance.now();
      if ((topic === "sensor_readings" || topic === "device_events") && now - (lastPulse[topic] || 0) < 350 && m.severity !== "Error") return;
      lastPulse[topic] = now;
      const red = m.severity === "Error" || topic === "cases" ? "red" : topic === "critiques" && m.verdict === "revise" ? "amber" : "";
      if (topic === "anomalies") { pulse("t:sensor_readings", "a:anomaly_watch", "amber"); return; }
      for (const [a, b] of E) {
        if (b === key && a.startsWith("a:")) {
          if (topic === "diagnoses" && a === "a:critic" && m.status !== "approved") continue;
          if (topic === "diagnoses" && a === "a:diagnosis" && m.status === "approved" && m.approved_by === "critic") continue;
          if (topic === "device_events" && a === "a:inspector" && m.source !== "screen_photo") continue;
          if (topic === "cases" && a === "a:anomaly_watch" && m.trigger !== "anomaly") continue;
          if (topic === "cases" && a === "a:sentinel" && m.trigger === "anomaly") continue;
          pulse(a, b, red);
        }
        if (a === key) {
          if (topic === "diagnoses" && b !== "a:critic" && m.status !== "approved") continue;
          if (topic === "diagnoses" && b === "a:critic" && m.status !== "draft") continue;
          if (topic === "critiques" && m.verdict !== "revise") continue;
          if (topic === "check_results" && m.status !== "confirmed") continue;
          if (topic === "cases" && m.trigger === "fleet_watch") continue;
          if (topic === "cases" && a === "a:sentinel" && m.trigger === "anomaly") continue;
          if (topic === "cases" && a === "a:anomaly_watch" && m.trigger !== "anomaly") continue;
          later(() => pulse(a, b, red), 650);
        }
      }
      if (topic === "agent_traces") {
        const g = q(nid("a:" + m.agent)) as (SVGElement & { _t?: number }) | null;
        if (g && (m.step === "model_turn" || m.step === "start" || m.step === "tool_call")) {
          g.classList.add("busy");
          clearTimeout(g._t);
          g._t = window.setTimeout(() => g.classList.remove("busy"), 2500);
        }
        if (m.step === "tool_call") pulse("a:" + m.agent, "c:ctx", "violet");
      }
    });
    return () => { off(); timers.forEach((t) => clearTimeout(t)); };
  }, [bus]);

  return (
    <svg ref={svgRef} className={"mesh " + (className || "")} viewBox="0 0 940 380" preserveAspectRatio="xMidYMid meet">
      <g>
        {E.map(([a, b]) => <path key={a + b} className="edge" id={eid(a, b)} d={edgePath(a, b)} />)}
        {CTX.map((a) => <path key={a} className="edge" style={{ strokeDasharray: "2 4" }} id={eid(a, "c:ctx")} d={edgePath(a, "c:ctx")} />)}
      </g>
      {Object.entries(N).map(([id, [x, y, label]]) => {
        if (id.startsWith("t:")) {
          const w = Math.max(96, label.length * 6.6 + 16);
          return (
            <g key={id} className="n-topic" id={nid(id)}>
              <rect x={x - w / 2} y={y - 13} width={w} height={26} rx={7} />
              <text x={x} y={y + 4} textAnchor="middle">{label}</text>
              <text className="cnt" id={cid(id)} x={x} y={y + 24} textAnchor="middle" />
            </g>
          );
        }
        if (id.startsWith("a:")) {
          const a = rt[id.slice(2)] || ({} as Rec);
          const ml = id === "a:anomaly_watch";
          const cls = ml || a.runtime === "flink" ? "flink" : a.model === "deterministic" ? "det" : "";
          return (
            <g key={id} className={"n-agent " + cls} id={nid(id)}>
              <title>{`${label} · ${a.model || ""} · handled ${a.handled ?? 0}`}</title>
              <circle cx={x} cy={y} r={22} />
              <text x={x} y={y - 28} textAnchor="middle">{label}</text>
              <text className="rt" x={x} y={y + 4} textAnchor="middle">{ml ? "ARIMA" : a.runtime === "flink" ? "Flink" : a.model === "deterministic" ? "rules" : "Claude"}</text>
            </g>
          );
        }
        return (
          <g key={id} className="n-ctx" id={nid(id)}>
            <rect x={x - 250} y={y - 14} width={500} height={28} rx={6} />
            <text x={x} y={y + 4} textAnchor="middle">{label}</text>
          </g>
        );
      })}
      <g id="pulses" />
    </svg>
  );
}
