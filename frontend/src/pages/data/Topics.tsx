import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMeta } from "../../hooks";
import { HIGH_VOLUME, useStreamBuffer, useStreamCounts, type StreamMsg } from "../../context/stream";
import { useOverlays } from "../../context/overlays";
import { matchTenant, useTenant } from "../../context/tenant";
import { Card, Empty, Toggle, cx } from "../../components/ui";
import { Icon } from "../../components/Icons";
import { hhmmss, pct } from "../../format";
import type { Rec } from "../../types";

const f1 = (x: any) => (x == null || Number.isNaN(+x) ? "–" : (+x).toFixed(1));

/** One-line summary of a topic message (port of streamLine() in web/app.js). */
export function streamText(topic: string, m: Rec): ReactNode {
  switch (topic) {
    case "device_events": return <>{m.charger_id} <span className={"sev" + (m.severity || "")[0]}>{m.severity}</span> {m.code} {(m.evt_text || "").slice(0, 90)}{m.source === "screen_photo" ? " · from screen photo" : ""}</>;
    case "sensor_readings": return `${m.charger_id} ${m.sensor}=${m.value}`;
    case "cases": return `${m.case_id} ${m.priority} ${m.trigger} · ${m.title}`;
    case "diagnoses": return `${m.case_id} v${m.version} ${m.status} · ${(m.causes || [])[0]?.name ?? "–"} ${pct(m.top_confidence)} · ${m.decision}`;
    case "critiques": return `${m.case_id} v${m.version} ${String(m.verdict || "").toUpperCase()} · ${(m.issues || [])[0] || m.note || ""}`;
    case "work_orders": return `${m.case_id} ${m.wo_id} ${m.status} · ${m.decision} → ${m.assignee_name || m.assignee}`;
    case "parts_reservations": return `${m.case_id} ${m.part} ×${m.qty} ${m.status}`;
    case "parts_inventory": return `${m.part}${m.depot_id ? " @" + m.depot_id : ""} on hand ${m.on_hand}, reserved ${m.reserved}`;
    case "engineer_roster": return `${m.name} ${m.on_shift ? "on shift" : "off shift"} · ${m.active_cases} active case(s)`;
    case "resolutions": return `${m.case_id} resolved · ${m.root_cause} · ${m.fix}`;
    case "lessons": return `${m.lesson_id} ${m.status} · ${(m.text || "").slice(0, 100)}`;
    case "device_state": return `${m.charger_id || "(key)"} plug ${m.connector_temp_c ?? "–"}° · cab ${m.cabinet_temp_c ?? "–"}° · ${m.output_kw ?? "–"} kW (Flink upsert table)`;
    case "anomalies": return `${m.charger_id} ${m.sensor} ${f1(m.actual)} vs expected ${f1(m.expected)} (band ${f1(m.lower_bound)}–${f1(m.upper_bound)}) · forecast 40 s ${f1(m.fc_40s)} (Flink ML)`;
    case "sentinel_cases": return `${m.case_id} ${m.charger_id} ${m.mode} · ${m.n_events} events, ${m.n_errors} errors (Flink SQL Sentinel)`;
    case "flink_drafts": return `${m.case_id} ${m.charger_id} Flink drafter ${m.status}`;
    case "flink_reviews": return `${m.case_id} ${m.charger_id} Flink critic: ${/APPROVED/i.test(m.critic || "") && !/NOT APPROVED/i.test(m.critic || "") ? "approved" : "sent back"}`;
    case "inspection_photos": return `${m.case_id || m.charger_id} ${m.kind === "error_screen" ? "screen photo" : "inspection photo"} ${m.check_id || ""}`;
    case "check_results": return `${m.case_id} ${m.check_id} ${m.result} (${m.status}, ${m.source})`;
    case "agent_traces": return `${m.agent} ${m.step}${m.tool ? " " + m.tool : ""}${m.ms ? " " + m.ms + "ms" : ""} ${m.case_id && m.case_id !== "-" ? m.case_id : ""}`;
    case "sessions": return `${m.session_id || ""} ${m.driver_name || m.driver_id || ""} ${m.charger_id || ""} ${m.status || ""}${m.soc_pct != null ? ` SoC ${m.soc_pct}%` : ""}${m.kw != null ? ` ${m.kw} kW` : ""}`;
    case "reservations": return `${m.reservation_id || ""} ${m.driver_name || m.driver_id || ""} @ ${m.site_name || m.site_id || ""} ${m.status || ""}`;
    case "driver_offers": return `${m.driver_name || m.driver_id || ""} → ${m.site_name || m.site_id || ""} ${m.status || ""}${m.credit_inr ? ` ₹${m.credit_inr}` : ""}`;
    case "bay_state": return `${m.site_id || ""} ${m.charger_id || ""} ${m.bay_id || ""} ${m.status || ""}`;
    default: return JSON.stringify(m).slice(0, 160);
  }
}

export default function Topics() {
  const { data: meta } = useMeta();
  const { tenant } = useTenant();
  const { openMessage, message } = useOverlays();
  const { counts, connected } = useStreamCounts(1000);
  const [telemetry, setTelemetry] = useState(false);
  const [traces, setTraces] = useState(true);
  const [paused, setPaused] = useState(false);
  const [only, setOnly] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [selId, setSelId] = useState<number | null>(null);
  const live = useStreamBuffer(500, undefined, 800);
  const frozen = useRef<StreamMsg[]>([]);
  if (!paused) frozen.current = live;
  const all = paused ? frozen.current : live;

  const topics = useMemo(() => [...new Set([...Object.keys(meta?.topics || {}), ...Object.keys(counts)])].sort(), [meta?.topics, counts]);
  const rows = all.filter(({ topic, m }) => {
    if (only.size && !only.has(topic)) return false;
    if (!only.size) {
      if (HIGH_VOLUME.has(topic) && !telemetry) return false;
      if (topic === "device_events" && m.severity === "Info" && !telemetry) return false;
      if (topic === "agent_traces" && !traces) return false;
    }
    if (!matchTenant(tenant, m)) return false;
    if (search && !JSON.stringify(m).toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  }).slice(-400);

  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, rows[rows.length - 1]?.id]);
  useEffect(() => { if (!message) setSelId(null); }, [message]);

  const toggle = (t: string) => setOnly((s) => { const n = new Set(s); n.has(t) ? n.delete(t) : n.add(t); return n; });
  return (
    <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-[260px_minmax(0,1fr)]">
      <Card title="Topics" sub={connected ? "Connected to /api/stream" : "Connecting…"} bodyClass="!px-2 max-h-[calc(100vh-190px)] overflow-auto">
        <div className="mb-1 flex items-center justify-between px-2 text-[11.5px] text-mute">
          <span>{only.size ? `${only.size} selected` : "All topics"}</span>
          {!!only.size && <button className="link border-0 bg-transparent p-0 text-[11.5px]" onClick={() => setOnly(new Set())}>Clear</button>}
        </div>
        {topics.map((t) => (
          <label key={t} title={meta?.topics?.[t]?.desc} className={cx("flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] hover:bg-side", only.has(t) && "bg-teal-50")}>
            <input type="checkbox" className="accent-[#f05a1e]" checked={only.has(t)} onChange={() => toggle(t)} />
            <span className={cx("tp min-w-0 flex-1 truncate font-mono text-[11.5px]", t)}>{t}</span>
            <span className="font-mono text-[11px] text-dim">{(counts[t] || 0).toLocaleString()}</span>
          </label>
        ))}
      </Card>
      <Card pad={false} title="Live topics" sub="Click a message to read it"
        right={<>
          <input className="input w-[180px]" placeholder="Filter text…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Toggle checked={telemetry} onChange={setTelemetry} label="Telemetry" />
          <Toggle checked={traces} onChange={setTraces} label="Agent steps" />
          <button className={cx("btn sm", paused && "primary")} onClick={() => setPaused(!paused)} title="Pause the list (messages keep arriving)">
            <Icon name={paused ? "play" : "pause"} size={13} />{paused ? "Resume" : "Pause"}
          </button>
        </>}>
        <div ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
          className="h-[calc(100vh-230px)] min-h-[360px] overflow-auto bg-side p-1 font-mono text-[11.5px]">
          {!rows.length ? <Empty>Waiting for messages{only.size ? " on the selected topics" : ""}…</Empty> : rows.map(({ id, topic, m }) => {
            const img = m.url || m.photo_url;
            return (
              <div key={id} onClick={() => { setSelId(id); openMessage(topic, m); }}
                className={cx("flex cursor-pointer items-center gap-2 overflow-hidden whitespace-nowrap rounded-md px-2 py-[3px]",
                  selId === id ? "bg-teal-50 shadow-[inset_0_0_0_1px_var(--color-teal-100)]" : "hover:bg-white hover:shadow-[inset_0_0_0_1px_var(--color-line)]")}>
                <span className="flex-none text-dim">{hhmmss(m.ts)}</span>
                <span className={"tp " + topic}>{meta?.topic_prefix || ""}{topic}</span>
                {img && <img src={img} alt="" className="h-5 w-[26px] flex-none rounded border border-line2 object-cover" />}
                <span className="truncate">{streamText(topic, m)}</span>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
