import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkOrderRows } from "../useData";
import { useAppState, useMeta, useTechnicians } from "../hooks";
import { matchTenant, useTenant } from "../context/tenant";
import { useToast } from "../context/toast";
import { post } from "../api";
import { Badge, Bar, Card, Dot, Empty, Loading, PriorityBadge, TableWrap } from "../components/ui";
import { FallbackNote } from "../components/FallbackNote";
import { ago } from "../format";
import type { Technician, WorkOrder } from "../types";

const COLS: { key: string; label: string; match: (s: string) => boolean; next?: { status: string; label: string } }[] = [
  { key: "proposed", label: "Proposed", match: (s) => s === "proposed", next: { status: "accepted", label: "Technician accepts" } },
  { key: "accepted", label: "Accepted", match: (s) => s === "accepted", next: { status: "en_route", label: "Mark en route" } },
  { key: "en_route", label: "En route", match: (s) => ["en_route", "en route", "dispatched", "on_site", "in_progress"].includes(s), next: { status: "done", label: "Mark done" } },
  { key: "done", label: "Done", match: (s) => ["done", "completed", "resolved", "closed"].includes(s) },
];

export default function Field() {
  const wo = useWorkOrderRows();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const rows = (wo.data || []).filter((w) => w.status !== "cancelled");

  const move = async (w: WorkOrder, status: string) => {
    setBusy(w.wo_id);
    try {
      await post(`/api/workorder/${encodeURIComponent(w.case_id)}/${encodeURIComponent(w.wo_id)}`, { status });
      toast(<>Work order <b>{w.wo_id}</b> → {status.replace("_", " ")} (event on work_orders)</>, "ok");
      qc.invalidateQueries({ predicate: (q) => /^\/api\/(state|workorders|case\/)/.test(String(q.queryKey[0])) });
    } catch (e) { toast(`Update failed: ${(e as Error).message}`, "error"); }
    setBusy(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/workorders" show={wo.fallback} />
      {wo.loading ? <Loading /> : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {COLS.map((c) => {
            const items = rows.filter((w) => c.match(w.status));
            return (
              <div key={c.key} className="flex min-w-0 flex-col rounded-card border border-line bg-side">
                <div className="flex items-center justify-between px-3.5 pt-3 pb-2">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-mute">{c.label}</span>
                  <span className="rounded-full bg-white px-2 text-[11.5px] font-semibold text-mute">{items.length}</span>
                </div>
                <div className="flex max-h-[62vh] flex-col gap-2 overflow-auto px-2.5 pb-2.5">
                  {items.length ? items.map((w) => <WoCard key={w.wo_id} w={w} next={c.next} busy={busy === w.wo_id} onMove={move} />) : <div className="py-6 text-center text-[12px] text-dim">None</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <Roster />
    </div>
  );
}

function WoCard({ w, next, busy, onMove }: { w: WorkOrder; next?: { status: string; label: string }; busy: boolean; onMove: (w: WorkOrder, s: string) => void }) {
  return (
    <div className="rounded-xl border border-line bg-white px-3 py-2.5 text-[12.5px] shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] font-bold">{w.wo_id}</span>
        {w.priority && <PriorityBadge p={w.priority} />}
      </div>
      <div className="mt-1 font-mono text-[11.5px]">{w.charger_id || "–"}</div>
      <div className="text-mute">{[w.site_name, w.city].filter(Boolean).join(", ") || "–"}</div>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span><span className="text-mute">→ </span><b className="font-medium">{w.assignee_name || w.assignee || "unassigned"}</b></span>
        {w.eta_minutes != null && <span className="text-mute">ETA {w.eta_minutes} min</span>}
      </div>
      {!!w.parts?.length && (
        <div className="mt-1.5 flex flex-wrap gap-1">{w.parts.map((p, i) => <Badge key={i} tone="blue">{p.part}{p.qty > 1 ? ` ×${p.qty}` : ""}</Badge>)}</div>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <Link to={`/incidents/${encodeURIComponent(w.case_id)}`} className="link text-[12px]">{w.case_id}</Link>
        <span className="text-[11px] text-dim">{ago(w.created || w.ts)}</span>
      </div>
      {next && <button className={"btn sm mt-2 w-full justify-center " + (next.status === "accepted" ? "primary" : "")} disabled={busy} onClick={() => onMove(w, next.status)}>{busy ? "Saving…" : next.label}</button>}
    </div>
  );
}

function Roster() {
  const q = useTechnicians();
  const { data: state } = useAppState();
  const { data: meta } = useMeta();
  const { tenant } = useTenant();
  const fallback = !q.data && !!q.error;
  const rows: Technician[] = (q.data || (fallback ? (state?.roster || []) : [])).filter((t) => matchTenant(tenant, t));
  const sorted = [...rows].sort((a, b) => Number(b.on_shift) - Number(a.on_shift) || b.active_cases - a.active_cases);
  return (
    <Card title="Technician roster" sub="Shift and load from the engineer_roster table (Lightning Tables)" pad={false}>
      <div className="px-4 pt-3"><FallbackNote endpoint="/api/technicians" show={fallback} /></div>
      {!q.data && !q.error ? <Loading /> : sorted.length ? (
        <TableWrap max="50vh">
          <table className="tbl">
            <thead><tr><th>Name</th><th>Operator</th><th>Region</th><th>Level</th><th>Certified for</th><th>Shift</th><th>Load</th></tr></thead>
            <tbody>
              {sorted.map((t) => (
                <tr key={t.user_id}>
                  <td><div className="font-medium">{t.name}</div><div className="font-mono text-[11px] text-dim">{t.user_id}</div></td>
                  <td>{(t.operator && meta?.tenants?.[t.operator]?.name) || t.operator || "–"}</td>
                  <td>{t.region || "–"}</td>
                  <td>{t.level ? <Badge tone={t.level === "L2" ? "violet" : "gray"}>{t.level}</Badge> : "–"}</td>
                  <td><div className="flex flex-wrap gap-1">{(t.certs || []).map((c) => <Badge key={c}>{c}</Badge>)}</div></td>
                  <td><span className="inline-flex items-center gap-1.5"><Dot tone={t.on_shift ? "green" : "gray"} />{t.on_shift ? "On shift" : "Off shift"}</span></td>
                  <td className="w-40"><div className="flex items-center gap-2"><Bar value={Math.min(3, t.active_cases)} max={3} tone={t.active_cases >= 3 ? "red" : t.active_cases >= 2 ? "amber" : "teal"} /><span className="w-4 font-mono text-[12px]">{t.active_cases}</span></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : <Empty>No technicians.</Empty>}
    </Card>
  );
}
