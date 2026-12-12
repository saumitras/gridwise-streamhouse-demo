// Human-readable view of one topic message (port of humanize() from web/app.js).
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { Meta, Rec } from "../types";
import { useMeta } from "../hooks";
import { pct } from "../format";
import { CauseBars, Factors } from "./case/Diagnosis";
import { PhotoBoxes } from "./Photo";
import { useOverlays } from "../context/overlays";

const SENSOR_LABEL: Record<string, [string, string]> = {
  connector_temp_c: ["Connector temperature", "°C"], cabinet_temp_c: ["Cabinet temperature", "°C"], fan_rpm: ["Fan speed", "rpm"], output_kw: ["Output power", "kW"],
};
export const DECISION: Record<string, string> = {
  route_to_engineer: "route to a field technician", escalate_l2: "escalate to the senior engineer (L2)", provisional: "provisional: no routing on partial evidence",
};

export function Fmt({ v }: { v: any }) {
  if (v == null || v === "") return <span className="text-mute">—</span>;
  if (Array.isArray(v)) return v.length && typeof v[0] !== "object" ? <>{v.join(", ")}</> : <pre className="raw">{JSON.stringify(v, null, 2)}</pre>;
  if (typeof v === "object") return <pre className="raw">{JSON.stringify(v, null, 2)}</pre>;
  if (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v)) return <>{new Date(v).toLocaleString()}</>;
  if (typeof v === "string" && (v.startsWith("{") || v.startsWith("["))) {
    try { return <pre className="raw">{JSON.stringify(JSON.parse(v), null, 2)}</pre>; } catch { /* plain text */ }
  }
  return <>{String(v)}</>;
}
export function FieldsTable({ obj, keys }: { obj: Rec; keys?: string[] }) {
  const ks = (keys || Object.keys(obj)).filter((k) => obj[k] !== undefined);
  if (!ks.length) return null;
  return (
    <div className="fields">
      {ks.map((k) => [<div key={k + "k"} className="k">{k.replace(/_/g, " ")}</div>, <div key={k + "v"}><Fmt v={obj[k]} /></div>])}
    </div>
  );
}
const Sec = ({ children }: { children: ReactNode }) => <div className="msg-sec">{children}</div>;
const Tag = ({ sev }: { sev?: string }) => <span className={"tag " + (sev || "")[0]}>{sev}</span>;
const List = ({ xs }: { xs?: string[] }) => (xs?.length ? <ul className="tight">{xs.map((x, i) => <li key={i}>{x}</li>)}</ul> : null);

function humanize(topic: string, m: Rec, meta: Meta | undefined, ctx: { openCase: (id: string) => void; photo: (url: string, regions?: any) => ReactNode }): { lead: ReactNode; body?: ReactNode } {
  const kb = meta?.kb?.[m.code] || ({} as Rec);
  const person = (id: string) => meta?.people?.[id]?.name || id;
  const modeName = (x?: string) => (x && meta?.modes?.[x] ? `${meta.modes[x]} (${x})` : x || "");
  const checkName = (id?: string) => (id && meta?.checks?.[id] ? `${id} ${meta.checks[id].name}` : id || "");
  const tenantName = (op?: string) => (op && meta?.tenants?.[op]?.name) || op;
  switch (topic) {
    case "device_events":
      return {
        lead: <>Charger <b>{m.charger_id}</b> reported <code>{m.code}</code> <Tag sev={m.severity} />{kb.meaning ? <> — {kb.meaning}</> : null}{m.source === "screen_photo" && <i> (read from a photo of the charger's screen)</i>}</>,
        body: <FieldsTable obj={{ charger: m.charger_id, operator: tenantName(m.operator), time: m.ts, severity: m.severity, ocpp_error: kb.ocpp_error, subsystem: m.subsystem, what_to_do: kb.action, source: m.source, raw_status_line: m.evt_text }} />,
      };
    case "sensor_readings": {
      const [label, unit] = SENSOR_LABEL[m.sensor] || [m.sensor, ""];
      return { lead: <><b>{m.charger_id}</b>: {label} is <b>{m.value} {unit}</b></>, body: <FieldsTable obj={{ charger: m.charger_id, sensor: m.sensor, value: `${m.value} ${unit}`, time: m.ts }} /> };
    }
    case "anomalies":
      return {
        lead: <>Flink ML flagged <b>{m.charger_id}</b>: {SENSOR_LABEL[m.sensor]?.[0] || m.sensor} at <b>{(+m.actual).toFixed(1)}</b>, expected {(+m.expected).toFixed(1)} (band {(+m.lower_bound).toFixed(1)}–{(+m.upper_bound).toFixed(1)}).</>,
        body: <FieldsTable obj={{ forecast_12s: m.fc_12s, forecast_24s: m.fc_24s, forecast_40s: m.fc_40s, eta_to_limit_s: m.eta_to_limit_s, time: m.ts }} />,
      };
    case "cases":
      return {
        lead: m.trigger === "fleet_watch"
          ? <>Fleet-watch opened preventive case <b>{m.case_id}</b> on <b>{m.charger_id}</b>: {m.reason || m.title}</>
          : <>Case <b>{m.case_id}</b> opened ({m.trigger}, {m.priority}) on <b>{m.charger_id}</b>: {m.title}</>,
        body: <>
          <FieldsTable obj={{ priority: m.priority, status: m.status, trigger: m.trigger, rule: m.rule, event_codes: m.codes ? Object.entries(m.codes).map(([k, v]) => `${k} ×${v}`) : undefined,
            recommended_check: m.recommended_check ? `${m.recommended_check.check_id} ${m.recommended_check.name}` : undefined, source_case: m.source_case, time: m.ts }} />
          <div className="mt-2.5"><button className="btn sm" onClick={() => ctx.openCase(m.case_id)}>Open case</button></div>
        </>,
      };
    case "diagnoses":
      return {
        lead: <>Diagnosis <b>v{m.version}</b> ({m.status}{m.provisional ? ", provisional" : ""}) for case <b>{m.case_id}</b>: most likely <b>{m.causes?.[0]?.name || m.top_mode}</b> at <b>{pct(m.top_confidence)}</b> → {DECISION[m.decision] || m.decision}.</>,
        body: <>
          <CauseBars d={m} /><Factors d={m} />
          {m.summary && <div className="mt-2">{m.summary}</div>}
          {!!m.reasoning?.length && <><Sec>Reasoning</Sec><List xs={m.reasoning} /></>}
          {m.changes && <><Sec>What changed</Sec><div>{m.changes}</div></>}
          <Sec>Details</Sec>
          <FieldsTable obj={{ next_check: m.next_check ? `${m.next_check.check_id} ${m.next_check.name} (${m.next_check.minutes} min)` : undefined, trigger: m.trigger_reason, approved_by: m.approved_by,
            tools_used: m.tools_used, similar_cases: m.similar_case_ids, checks_applied: (m.checks_applied || []).map((c: Rec) => `${c.check_id} ${c.result}`), model: m.model, time: m.ts }} />
        </>,
      };
    case "critiques":
      return {
        lead: m.verdict === "approve" ? <>The Critic <b>approved</b> diagnosis v{m.version} of case {m.case_id}. {m.note || ""}</> : <>The Critic <b>sent back</b> diagnosis v{m.version} of case {m.case_id}.</>,
        body: <>
          {!!m.issues?.length && <><Sec>Issues</Sec><List xs={m.issues} /></>}
          {!!m.requests?.length && <><Sec>Requests</Sec><List xs={m.requests} /></>}
          <Sec>Details</Sec><FieldsTable obj={{ verdict: m.verdict, tools_used: m.tools_used, runtime: m.runtime, time: m.ts }} />
        </>,
      };
    case "work_orders":
      return {
        lead: <>Work order <b>{m.wo_id}</b> is <b>{m.status}</b>: {DECISION[m.decision] || m.decision} → <b>{m.assignee_name || person(m.assignee)}</b>{m.eta_minutes ? `, ETA ${m.eta_minutes} min` : ""}.</>,
        body: <>
          {m.brief && <><Sec>Brief for the technician</Sec><div className="whitespace-pre-wrap">{m.brief}</div></>}
          <Sec>Details</Sec><FieldsTable obj={{ case: m.case_id, priority: m.priority, diagnosis_version: m.diagnosis_version, reason: m.reason, time: m.ts }} />
        </>,
      };
    case "parts_reservations":
      return { lead: <><b>{m.description || m.part}</b> ×{m.qty} <b>{m.status}</b> for case {m.case_id}.</>, body: <FieldsTable obj={{ part: m.part, depot: m.depot_id, reason: m.reason, lead_time: m.lead_days != null ? `${m.lead_days} days` : undefined, diagnosis_version: m.diagnosis_version, time: m.ts }} /> };
    case "parts_inventory":
      return { lead: <><b>{meta?.parts?.[m.part]?.description || m.part}</b>: {m.on_hand} on hand, {m.reserved} reserved.</>, body: <FieldsTable obj={{ part: m.part, depot: m.depot_id, on_hand: m.on_hand, reserved: m.reserved, available: m.on_hand - m.reserved, time: m.ts }} /> };
    case "engineer_roster":
      return { lead: <><b>{m.name}</b> ({(m.role || "").replace("_", " ")}, {m.level}) is {m.on_shift ? <b>on shift</b> : "off shift"} with {m.active_cases} active case(s).</>, body: <FieldsTable obj={{ operator: tenantName(m.operator), region: m.region, certified_for: m.certs, time: m.ts }} /> };
    case "inspection_photos":
      return {
        lead: m.kind === "error_screen"
          ? <>A technician photographed the display of <b>{m.charger_id}</b>. The Visual Inspector reads the codes and publishes them as charger events.</>
          : <>A technician sent a photo for <b>{checkName(m.check_id)}</b> on case {m.case_id}. Only this link travels on Kafka; the image stays in object storage.</>,
        body: <>{m.url && <><Sec>Photo</Sec>{ctx.photo(m.url)}</>}<Sec>Details</Sec><FieldsTable obj={{ photo_id: m.photo_id, charger: m.charger_id, link: m.url, time: m.ts }} /></>,
      };
    case "check_results":
      return {
        lead: <><b>{checkName(m.check_id)}</b>: <span className={"res-" + m.result}>{(m.result || "").toUpperCase()}</span> — {m.status} by {m.source === "vision" ? "the Visual Inspector" : m.source}{m.confidence != null ? ` (${pct(m.confidence)})` : ""}.</>,
        body: <>{m.finding && <><Sec>Finding</Sec><div>{m.finding}</div></>}{m.photo_url && <><Sec>Photo</Sec>{ctx.photo(m.photo_url, m.regions)}</>}<Sec>Details</Sec><FieldsTable obj={{ case: m.case_id, confirmed_by: m.confirmed_by, model: m.model, time: m.ts }} /></>,
      };
    case "resolutions":
      return { lead: <>Case <b>{m.case_id}</b> resolved: root cause <b>{modeName(m.root_cause)}</b> — {m.fix}.</>, body: <FieldsTable obj={{ notes: m.notes, engineer: m.engineer, time: m.ts }} /> };
    case "lessons":
      return { lead: <>Lesson <b>{m.lesson_id}</b> ({m.status}): {m.text}</>, body: <FieldsTable obj={{ covers: m.covers, source_case: m.source_case, agent_was_right: m.agent_was_right, approved_by: m.approved_by, time: m.ts }} /> };
    case "agent_traces":
      if (m.step === "tool_call") return { lead: <><b>{m.agent}</b> called the tool <code>{m.tool}</code>{m.case_id && m.case_id !== "-" ? ` for case ${m.case_id}` : ""} ({m.ms} ms).</>, body: <><Sec>Input</Sec><Fmt v={m.input} /><Sec>Output</Sec><Fmt v={m.output} /></> };
      if (m.step === "model_turn") return { lead: <><b>{m.agent}</b> asked {m.model} (turn {m.turn}, {m.ms} ms, {m.input_tokens} tokens in / {m.output_tokens} out){m.tool_calls?.length ? <>, which chose: <code>{m.tool_calls.join(", ")}</code></> : null}.</>, body: m.text ? <><Sec>Model text</Sec><div className="whitespace-pre-wrap">{m.text}</div></> : null };
      return { lead: <><b>{m.agent}</b>: {String(m.step || "").replace(/_/g, " ")}{m.case_id && m.case_id !== "-" ? ` (case ${m.case_id})` : ""}.</>, body: <FieldsTable obj={Object.fromEntries(Object.entries(m).filter(([k]) => !["agent", "step", "case_id"].includes(k)))} /> };
    case "sessions":
      return { lead: <>Charging session <b>{m.session_id}</b>{m.driver_name ? <> for <b>{m.driver_name}</b></> : null}{m.charger_id ? <> on {m.charger_id}</> : null}{m.status ? <>: {m.status}</> : null}.</>, body: <FieldsTable obj={m} /> };
    case "reservations":
      return { lead: <>Reservation <b>{m.reservation_id}</b>{m.driver_name ? <> for <b>{m.driver_name}</b></> : null}{m.site_name || m.site_id ? <> at {m.site_name || m.site_id}</> : null}{m.status ? <>: {m.status}</> : null}.</>, body: <FieldsTable obj={m} /> };
    case "driver_offers":
      return { lead: <>Recovery offer{m.driver_name ? <> for <b>{m.driver_name}</b></> : null}: {m.site_name || m.site_id}{m.credit_inr ? <>, credit ₹{m.credit_inr}</> : null}{m.status ? <> ({m.status})</> : null}.</>, body: <FieldsTable obj={m} /> };
    default:
      return { lead: <>Message on <code>{topic}</code>.</>, body: <FieldsTable obj={m} /> };
  }
}

export function Humanized({ topic, m }: { topic: string; m: Rec }) {
  const { data: meta } = useMeta();
  const nav = useNavigate();
  const { openLightbox, closeMessage } = useOverlays();
  const h = humanize(topic, m, meta, {
    openCase: (id) => { closeMessage(); nav(`/incidents/${encodeURIComponent(id)}`); },
    photo: (url, regions) => <PhotoBoxes url={url} regions={regions} onClick={() => openLightbox(url, regions, m.finding || "")} />,
  });
  return (
    <div className="msg">
      <div className="msg-lead">{h.lead}</div>
      {h.body}
      <details className="mt-3.5">
        <summary className="link cursor-pointer text-[13px]">Raw message (as on the topic)</summary>
        <pre className="raw">{JSON.stringify(m, null, 2)}</pre>
      </details>
    </div>
  );
}
