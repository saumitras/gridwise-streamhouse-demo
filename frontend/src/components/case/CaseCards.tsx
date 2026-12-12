// Case detail cards, ported from renderDetail() in web/app.js.
import { useState } from "react";
import { Link } from "react-router-dom";
import type { Case, Journey, Meta, Trace } from "../../types";
import { post, postForm } from "../../api";
import { useToast } from "../../context/toast";
import { useOverlays } from "../../context/overlays";
import { fixed, hhmmss, pct } from "../../format";
import { PhotoBoxes } from "../Photo";
import { SubCard, PriorityBadge, Empty } from "../ui";
import { DiagnosisVersion } from "./Diagnosis";
import { Icon } from "../Icons";
import { slug } from "../../derive";

export function EarlyWarningCard({ c, meta }: { c: Case; meta?: Meta }) {
  const an = c.anomaly;
  if (!an) return null;
  return (
    <div className="mb-3 rounded-xl border border-amber-100 bg-amber-50 px-3.5 py-3">
      <h4 className="m-0 mb-1.5 flex items-baseline justify-between gap-2 text-[13.5px] font-semibold">
        <span>Early warning · Flink ML</span>
        <span className="text-[12px] font-normal text-mute">ML_DETECT_ANOMALIES + ML_FORECAST on {meta?.topic_prefix}sensor_readings</span>
      </h4>
      <div className="text-[15px] font-semibold">{an.sensor} {fixed(an.actual)} {an.unit} vs expected {fixed(an.expected)} (band {an.band != null ? fixed(an.band) : "–"})</div>
      <div className="text-[12.5px] text-mute">
        Forecast: +12 s {fixed(an.fc_12s)} · +24 s {fixed(an.fc_24s)} · +40 s {fixed(an.fc_40s)} {an.unit}
        {an.eta_to_limit_s != null && <> · reaches the {an.limit} {an.unit} limit in <b>~{an.eta_to_limit_s} s</b></>}
      </div>
      {c.lead_s
        ? <div className="mt-1.5"><b>{c.lead_s} s</b> later the charger reported the fault: {c.escalation || ""}</div>
        : <div className="mt-1.5 text-[12.5px] text-mute">No fault code from the charger yet.</div>}
    </div>
  );
}

export function JourneyCard({ c, journey }: { c: Case; journey?: Journey }) {
  if (!journey) return null;
  return (
    <SubCard title="Fault → fix, measured" sub="seconds since the case opened (Kafka timestamps)">
      <div className="journey">
        {journey.steps.map((s, i) => (
          <div key={i} className={"st " + (s.step === "opened" && String(c.trigger).startsWith("anomaly") ? "amber" : s.step === "fault codes" ? "red" : "")}>
            <div className="t">+{s.t}s</div><div>{s.step}</div><div className="n">{s.note || ""}</div>
          </div>
        ))}
      </div>
    </SubCard>
  );
}

export function DiagnosisCard({ c }: { c: Case }) {
  const crit = Object.fromEntries((c.critiques || []).map((x) => [x.version, x]));
  const vers = [...(c.diagnoses || [])].reverse();
  return (
    <SubCard title="Diagnosis ⇄ Critic" sub="confidence from score_causes, never from the model">
      {vers.length ? vers.map((d, i) => <DiagnosisVersion key={d.version + "-" + i} d={d} cr={crit[d.version]} />) : <div className="text-[12.5px] text-mute">Diagnosis agent is drafting…</div>}
    </SubCard>
  );
}

export function TimelineCard({ c }: { c: Case }) {
  return (
    <SubCard title="Timeline">
      <div className="max-h-[260px] overflow-auto text-[12.5px]">
        {(c.timeline || []).map((e, i) => (
          <div key={i} className="grid grid-cols-[70px_90px_1fr] gap-1.5 border-b border-dashed border-line py-[3px]">
            <span className="text-mute">{hhmmss(e.ts)}</span><span className="font-medium text-teal">{e.kind}</span><span>{e.text}</span>
          </div>
        ))}
      </div>
    </SubCard>
  );
}

export function DispatchCard({ c }: { c: Case }) {
  const toast = useToast();
  const wos = (c.work_orders || []).filter((w) => w.status !== "cancelled");
  const accept = async (wo: string) => {
    try { await post(`/api/workorder/${encodeURIComponent(c.case_id)}/${encodeURIComponent(wo)}`, { status: "accepted" }); toast("Work order accepted (event on work_orders).", "ok"); }
    catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <SubCard title="Dispatch">
      {wos.length ? wos.map((w, i) => (
        <div key={w.wo_id} className={i ? "mt-2.5 border-t border-line pt-2.5" : ""}>
          <div className="kv">
            <span className="k">Work order</span><span><b>{w.wo_id}</b> · {w.status}</span>
            <span className="k">Decision</span><span>{w.decision === "route_to_engineer" ? "Route to field technician" : w.decision === "escalate_l2" ? "Escalate to senior engineer (L2)" : w.decision}</span>
            <span className="k">Assignee</span><span>{w.assignee_name || w.assignee}{w.eta_minutes ? ` · ETA ${w.eta_minutes} min` : ""}</span>
          </div>
          {w.brief && <div className="mt-2 mb-1 whitespace-pre-wrap text-[12.5px] text-mute">{w.brief}</div>}
          {w.status === "proposed" && <button className="btn primary sm" onClick={() => accept(w.wo_id)}>Technician accepts</button>}
        </div>
      )) : <div className="text-[12.5px] text-mute">Waiting for an approved diagnosis.</div>}
    </SubCard>
  );
}

export function PartsCard({ c }: { c: Case }) {
  return (
    <SubCard title="Parts">
      {(c.parts || []).length ? (c.parts || []).map((p, i) => (
        <div key={i} className="kv mb-1">
          <span className="k font-mono">{p.part}</span>
          <span>{p.description || ""} ×{p.qty} · <b>{p.status}</b>{p.depot_id ? ` · ${p.depot_id}` : ""}<br /><span className="text-[12px] text-mute">{p.reason || ""}</span></span>
        </div>
      )) : <div className="text-[12.5px] text-mute">No parts reserved yet.</div>}
    </SubCard>
  );
}

export function FleetWatchCard({ c, allCases }: { c: Case; allCases: Case[] }) {
  const pv = allCases.filter((x) => x.source_case === c.case_id);
  return (
    <SubCard title="Fleet-watch">
      {pv.length ? pv.map((x) => (
        <div key={x.case_id} className="kv mb-1.5">
          <Link className="k link font-mono" to={`/incidents/${encodeURIComponent(x.case_id)}`}>{x.charger_id}</Link>
          <span><PriorityBadge p={x.priority} /> {x.reason}<br /><span className="text-[12px] text-mute">Check: {x.recommended_check?.name || ""}</span></span>
        </div>
      )) : c.source_case
        ? <div className="text-[12.5px] text-mute">Preventive case raised from <Link className="link" to={`/incidents/${encodeURIComponent(c.source_case)}`}>{c.source_case}</Link>: {c.reason || ""}</div>
        : <div className="text-[12.5px] text-mute">No fleet actions yet.</div>}
    </SubCard>
  );
}

export function InspectionCard({ c, meta }: { c: Case; meta?: Meta }) {
  const toast = useToast();
  const { openLightbox } = useOverlays();
  const d0 = c.diagnoses?.[c.diagnoses.length - 1];
  const [chk, setChk] = useState<string>("");
  const [sample, setSample] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const check = chk || d0?.next_check?.check_id || "CHK-01";
  if (c.trigger === "fleet_watch") return null;
  const results = c.checks || [];
  const photos = (c.photos || []).slice().reverse();
  const send = async () => {
    const fd = new FormData();
    fd.append("case_id", c.case_id); fd.append("check_id", check); fd.append("kind", "inspection");
    if (file) fd.append("file", file); else if (sample) fd.append("sample", sample); else return toast("Pick a sample photo or choose a file.", "warn");
    setBusy(true);
    try { await postForm("/api/photo", fd); toast("Photo stored; its link went to inspection_photos. Visual Inspector is on it.", "ok"); setSample(null); setFile(null); }
    catch (e) { toast((e as Error).message, "error"); }
    setBusy(false);
  };
  const decide = async (photo_id: string, decision: "confirm" | "reject") => {
    try {
      await post(`/api/check/${encodeURIComponent(c.case_id)}`, { photo_id, decision });
      toast(decision === "confirm" ? "Finding confirmed → check_results. Diagnosis re-ranks; Parts and Fleet-watch react." : "Finding rejected: the score is unchanged.", decision === "confirm" ? "ok" : "info");
    } catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <>
      <SubCard title="Visual inspection" sub="photo → S3 link on Kafka → Claude vision">
        <div className="text-[12.5px] text-mute">Check:{" "}
          <select className="select mt-1 w-full" value={check} onChange={(e) => setChk(e.target.value)}>
            {Object.values(meta?.checks || {}).map((k) => <option key={k.check_id} value={k.check_id}>{k.check_id} {k.name}</option>)}
          </select>
        </div>
        <div className="samples">
          {(meta?.samples || []).filter((s) => !s.startsWith("error_screen")).map((s) => (
            <img key={s} src={`/assets/photos/${s}`} title={s} className={sample === s ? "sel" : ""} onClick={() => { setSample(sample === s ? null : s); setFile(null); }} />
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <label className="btn sm cursor-pointer"><Icon name="camera" size={14} />{file ? file.name : "Take / choose photo"}
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] || null); setSample(null); }} />
          </label>
          <button className="btn primary sm" disabled={busy} onClick={send}>Send photo</button>
        </div>
      </SubCard>
      {photos.map((p) => {
        const r = results.filter((x) => x.photo_id === p.photo_id).slice(-1)[0];
        const caption = r ? `${r.result.toUpperCase()} · ${r.check_id} · ${pct(r.confidence)} — ${r.finding}` : "Visual Inspector is looking at the photo…";
        return (
          <SubCard key={p.photo_id}>
            <PhotoBoxes url={p.url} regions={r?.regions} onClick={() => openLightbox(p.url, r?.regions, caption)} />
            {r ? <>
              <div className="mt-2 text-[12.5px]"><span className={"res-" + r.result}>{r.result.toUpperCase()}</span> {r.check_id} · {pct(r.confidence)} · {r.status} ({r.source})<br />{r.finding}</div>
              {r.status === "proposed" && (
                <div className="mt-1.5 flex gap-1.5">
                  <button className="btn primary sm" onClick={() => decide(p.photo_id, "confirm")}>Confirm finding</button>
                  <button className="btn danger sm" onClick={() => decide(p.photo_id, "reject")}>Reject</button>
                </div>
              )}
            </> : <div className="mt-2 text-[12.5px] text-mute">Visual Inspector is looking at the photo…</div>}
          </SubCard>
        );
      })}
    </>
  );
}

export function ResolveCard({ c, meta }: { c: Case; meta?: Meta }) {
  const toast = useToast();
  const d0 = c.diagnoses?.[c.diagnoses.length - 1];
  const [root, setRoot] = useState("");
  const [notes, setNotes] = useState("");
  if (c.trigger === "fleet_watch") return null;
  const resolved = c.status === "resolved";
  const rc = root || d0?.top_mode || Object.keys(meta?.modes || {})[0] || "";
  const go = async () => {
    try { await post(`/api/resolve/${encodeURIComponent(c.case_id)}`, { root_cause: rc, notes }); toast("Resolved → resolutions. The Learning agent drafts a lesson.", "ok"); }
    catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <SubCard title="Resolve">
      {resolved ? <div className="text-[12.5px] text-mute">Resolved: {c.resolution?.root_cause} — {c.resolution?.fix}</div> : (
        <div className="flex flex-wrap gap-1.5">
          <select className="select max-w-full" value={rc} onChange={(e) => setRoot(e.target.value)}>
            {Object.entries(meta?.modes || {}).map(([k, v]) => <option key={k} value={k}>{k} {v}</option>)}
          </select>
          <input className="input min-w-[140px] flex-1" placeholder="Technician notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <button className="btn primary sm" onClick={go}>Resolve case</button>
        </div>
      )}
    </SubCard>
  );
}

export function GlassBox({ traces, onOpen }: { traces: Trace[]; onOpen?: (t: Trace) => void }) {
  const ts = traces.slice(-120).reverse();
  if (!ts.length) return <Empty>No agent steps yet.</Empty>;
  return (
    <div className="trace">
      {ts.map((t, i) => (
        <div key={i} className="tr cursor-pointer hover:bg-side" onClick={() => onOpen?.(t)}>
          <span className="ag">{t.agent}</span> {t.step}{" "}
          {t.tool && <><span className="tool">{t.tool}</span> <span className="text-[11.5px] text-mute">{typeof t.input === "string" ? t.input.slice(0, 160) : ""}</span></>}
          {t.tool_calls && <> → <span className="tool">{t.tool_calls.join(", ")}</span></>}{" "}
          <span className="ms">{t.ms ? t.ms + " ms" : ""}{t.input_tokens ? ` · ${t.input_tokens}/${t.output_tokens} tok` : ""}</span>
          {t.text && <div className="text-[11.5px] text-mute">{t.text}</div>}
          {t.output && <div className="text-[11.5px] text-[#5f7895]">{String(typeof t.output === "string" ? t.output : JSON.stringify(t.output)).slice(0, 260)}</div>}
        </div>
      ))}
    </div>
  );
}

export const siteLink = (facility?: string) => (facility ? `/network/${slug(facility)}` : undefined);
