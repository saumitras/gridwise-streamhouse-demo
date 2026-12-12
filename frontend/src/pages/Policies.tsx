import { useEffect, useState, type ReactNode } from "react";
import { Card, Field, Kpi, Loading, NotAvailable, SubCard } from "../components/ui";
import { useMeta, usePolicies } from "../hooks";
import { put, withParams } from "../api";
import { useTenant } from "../context/tenant";
import { useToast } from "../context/toast";
import { pct } from "../format";
import type { Policies as P } from "../types";

const REQUIRES = [
  { v: "none", l: "No approval (agent acts alone)" },
  { v: "technician", l: "Technician" },
  { v: "senior_engineer", l: "Senior engineer" },
  { v: "ops_manager", l: "Ops manager" },
];

export default function Policies() {
  const q = usePolicies();
  const { data: meta } = useMeta();
  const { tenant } = useTenant();
  const toast = useToast();
  const [draft, setDraft] = useState<P | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (q.data) setDraft(structuredClone(q.data)); }, [q.data]);

  const dirty = !!draft && !!q.data && JSON.stringify(draft) !== JSON.stringify(q.data);

  if (!q.data) {
    if (q.error?.notAvailable || (q.error && !q.isLoading)) {
      return (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi tone="teal" value={pct(meta?.threshold)} label="Routing threshold (live, from /api/meta)" hint="A diagnosis routes to a technician only when the calibrated top cause reaches this confidence" />
            <Kpi value={meta?.calibration || "–"} label="Calibration in use" />
          </div>
          <Card title="Rules & policies"><NotAvailable endpoint="/api/policies" /></Card>
        </div>
      );
    }
    return <Loading />;
  }
  if (!draft) return <Loading />;

  const set = (fn: (d: P) => void) => setDraft((d) => { if (!d) return d; const n = structuredClone(d); fn(n); return n; });
  const save = async () => {
    setSaving(true);
    try {
      const r = await put<P>(withParams("/api/policies", { tenant }), draft);
      toast("Policies saved. Agents read them on their next turn.", "ok");
      if (r && typeof r === "object" && "routing_threshold" in r) setDraft(structuredClone(r));
      await q.refetch();
    } catch (e) { toast(`Save failed: ${(e as Error).message}`, "error"); }
    setSaving(false);
  };
  const numIn = (value: number | undefined, on: (v: number) => void, step = 1) => (
    <input type="number" className="input w-full" step={step} value={value ?? ""} onChange={(e) => on(e.target.value === "" ? 0 : +e.target.value)} />
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="sticky top-0 z-10 flex items-center justify-between rounded-xl border border-line bg-white/95 px-4 py-2 shadow-card backdrop-blur">
        <div className="text-[12.5px] text-mute">{dirty ? <span className="font-medium text-amber">Unsaved changes</span> : "All changes saved"}{tenant ? ` · operator ${meta?.tenants?.[tenant]?.name || tenant}` : " · all operators"}</div>
        <div className="flex gap-2">
          <button className="btn sm" disabled={!dirty || saving} onClick={() => setDraft(structuredClone(q.data!))}>Reset</button>
          <button className="btn primary sm" disabled={!dirty || saving} onClick={save}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Card title="Routing" sub="When a diagnosis is confident enough to dispatch a technician">
          <Field label={`Routing threshold: ${Math.round(draft.routing_threshold * 100)}%`} hint="Calibrated confidence of the top cause needed to route to a technician; below it the case escalates to L2.">
            <div className="flex items-center gap-3">
              <input type="range" min={0} max={100} className="flex-1 accent-[#f05a1e]" value={Math.round(draft.routing_threshold * 100)}
                onChange={(e) => set((d) => { d.routing_threshold = +e.target.value / 100; })} />
              <input type="number" min={0} max={100} className="input w-20" value={Math.round(draft.routing_threshold * 100)}
                onChange={(e) => set((d) => { d.routing_threshold = Math.max(0, Math.min(100, +e.target.value)) / 100; })} />
              <span className="text-mute">%</span>
            </div>
          </Field>
        </Card>

        <Card title="Sentinel rule" sub="Flink SQL OVER window on device_events that opens a case">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Min events">{numIn(draft.sentinel?.min_events, (v) => set((d) => { d.sentinel.min_events = v; }))}</Field>
            <Field label="Min errors">{numIn(draft.sentinel?.min_errors, (v) => set((d) => { d.sentinel.min_errors = v; }))}</Field>
            <Field label="Window (min)">{numIn(draft.sentinel?.window_min, (v) => set((d) => { d.sentinel.window_min = v; }))}</Field>
          </div>
        </Card>

        <Card title="Anomaly thresholds" sub="Limits used for the early-warning ETA and severity">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Connector °C">{numIn(draft.anomaly?.connector_c, (v) => set((d) => { d.anomaly.connector_c = v; }), 0.5)}</Field>
            <Field label="Cabinet °C">{numIn(draft.anomaly?.cabinet_c, (v) => set((d) => { d.anomaly.cabinet_c = v; }), 0.5)}</Field>
            <Field label="Fan rpm (min)">{numIn(draft.anomaly?.fan_rpm, (v) => set((d) => { d.anomaly.fan_rpm = v; }), 50)}</Field>
          </div>
        </Card>

        <Card title="Driver recovery limits" sub="What the recovery agent may offer without a person">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Max credit per driver (₹)">{numIn(draft.recovery?.max_credit_inr, (v) => set((d) => { d.recovery.max_credit_inr = v; }), 10)}</Field>
            <Field label="Offers per driver">{numIn(draft.recovery?.offers_per_driver, (v) => set((d) => { d.recovery.offers_per_driver = v; }))}</Field>
          </div>
        </Card>
      </div>

      <Card title="Human-approval matrix" sub="Every agent action has an approver or a policy" pad={false}>
        {draft.hitl?.length ? (
          <table className="tbl">
            <thead><tr><th>Action</th><th>Requires</th><th>Note</th></tr></thead>
            <tbody>
              {draft.hitl.map((h, i) => (
                <tr key={h.action + i}>
                  <td className="font-medium">{h.action.replace(/_/g, " ")}</td>
                  <td className="w-[240px]">
                    <select className="select w-full" value={h.requires} onChange={(e) => set((d) => { d.hitl[i].requires = e.target.value; })}>
                      {REQUIRES.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}
                      {!REQUIRES.some((r) => r.v === h.requires) && <option value={h.requires}>{h.requires}</option>}
                    </select>
                  </td>
                  <td><input className="input w-full" value={h.note || ""} onChange={(e) => set((d) => { d.hitl[i].note = e.target.value; })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="px-4 py-3"><SubCard>No approval rules defined.</SubCard></div>}
      </Card>
      <Legend>Changes are written with <code className="font-mono">PUT /api/policies</code>{tenant ? ` for ${tenant}` : ""}; the audit log records who changed what.</Legend>
    </div>
  );
}

const Legend = ({ children }: { children: ReactNode }) => <div className="px-1 text-[12px] text-dim">{children}</div>;
