import type { Critique, Diagnosis } from "../../types";
import { hhmmss, pct, human } from "../../format";
import { useMeta } from "../../hooks";

/** Ranked causes with confidence bars and the routing threshold line (70% by default). */
export function CauseBars({ d }: { d: Pick<Diagnosis, "causes" | "provisional"> }) {
  const { data: meta } = useMeta();
  const thr = meta?.threshold ?? 0.7;
  return (
    <>
      {(d.causes || []).map((c, i) => (
        <div key={c.mode + i} className="cbar" title={(c.for || []).join(" · ")}>
          <span className="truncate">{c.name} <span className="text-[11.5px] text-mute">{c.mode}</span></span>
          <div className="track">
            <div className={"fill " + (d.provisional ? "prov" : "")} style={{ width: `${Math.round(c.confidence * 100)}%` }} />
            <div className="thr" style={{ left: `${thr * 100}%` }} title={`routing threshold ${pct(thr)}`} />
          </div>
          <span className="pct">{pct(c.confidence)}</span>
        </div>
      ))}
    </>
  );
}

const ALL_FACTORS = ["signature", "similar_cases", "graph", "sensor", "context"];
export function Factors({ d }: { d: Pick<Diagnosis, "factors_used"> }) {
  const used = new Set(d.factors_used || []);
  return (
    <div className="factors">
      {ALL_FACTORS.map((f) => (
        <div key={f} className={"factor " + (used.has(f) ? "used" : "missing")}>{used.has(f) ? "✓" : "✗"} {f.replace("_", " ")}</div>
      ))}
    </div>
  );
}

export function CritiqueBox({ cr }: { cr: Critique }) {
  return (
    <div className={"crit " + cr.verdict}>
      <b>Critic: {cr.verdict.toUpperCase()}</b> {cr.note || ""}
      {!!cr.issues?.length && <ul className="tight">{cr.issues.map((i, k) => <li key={k}>{i}</li>)}</ul>}
      {!!cr.requests?.length && <div className="text-[12px] text-mute">Requests: {cr.requests.join(" · ")}</div>}
    </div>
  );
}

/** One diagnosis version with its critic verdict. */
export function DiagnosisVersion({ d, cr }: { d: Diagnosis; cr?: Critique }) {
  return (
    <div className={`ver ${d.status} ${d.provisional ? "provisional" : ""}`}>
      <div className="flex flex-wrap items-center gap-y-1">
        <span className="vtag">v{d.version}</span>
        {d.status === "approved"
          ? <span className="vtag approved">approved{d.approved_by === "critic" ? " by Critic" : ""}</span>
          : <span className="vtag draft">draft</span>}
        {d.provisional && <span className="vtag">provisional · partial evidence</span>}
        <span className="text-[12px] text-mute">{human(d.trigger_reason)} · {hhmmss(d.ts)} · decision <b>{d.decision}</b></span>
      </div>
      <CauseBars d={d} />
      <Factors d={d} />
      {d.summary && <div className="mt-2 mb-1">{d.summary}</div>}
      {d.changes && <div className="text-[12px] text-mute"><b>Changed:</b> {d.changes}</div>}
      {d.next_check && <div className="text-[12px] text-mute">Next check: <b>{d.next_check.check_id}</b> {d.next_check.name} ({d.next_check.minutes} min)</div>}
      {cr && <CritiqueBox cr={cr} />}
    </div>
  );
}
