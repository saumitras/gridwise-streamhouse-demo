import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useIncidentRows } from "../useData";
import { useMeta } from "../hooks";
import { FallbackNote } from "../components/FallbackNote";
import { Badge, Card, Empty, Kpi, Loading, PriorityBadge, Tabs, TableWrap, cx } from "../components/ui";
import { ago, countdown, pct } from "../format";
import type { IncidentRow } from "../types";

type View = "open" | "preventive" | "resolved" | "all";

export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

const isPreventive = (r: IncidentRow) => r.trigger === "fleet_watch" || r.status === "preventive";
const isResolved = (r: IncidentRow) => r.status === "resolved" || r.status === "closed";

export function SlaTimer({ due, now }: { due?: string; now: number }) {
  if (!due) return <span className="text-dim">–</span>;
  const c = countdown(due, now);
  const warn = !c.breached && c.ms < 30 * 60e3;
  return <span className={cx("font-mono text-[12px] font-semibold tabular-nums", c.breached ? "text-red" : warn ? "text-amber" : "text-ink")}>{c.breached ? "breached " : ""}{c.text}</span>;
}

export default function Incidents() {
  const { data, fallback, loading } = useIncidentRows();
  const { data: meta } = useMeta();
  const nav = useNavigate();
  const now = useNow();
  const [view, setView] = useState<View>("open");
  const [pri, setPri] = useState("");
  const [city, setCity] = useState("");
  const [search, setSearch] = useState("");
  const rows = data || [];
  const counts = {
    open: rows.filter((r) => !isPreventive(r) && !isResolved(r)).length,
    preventive: rows.filter((r) => isPreventive(r) && !isResolved(r)).length,
    resolved: rows.filter(isResolved).length,
    all: rows.length,
  };
  const cities = useMemo(() => [...new Set(rows.map((r) => r.city).filter(Boolean))] as string[], [rows]);
  const filtered = rows.filter((r) => {
    if (view === "open" && (isPreventive(r) || isResolved(r))) return false;
    if (view === "preventive" && (!isPreventive(r) || isResolved(r))) return false;
    if (view === "resolved" && !isResolved(r)) return false;
    if (pri && r.priority !== pri) return false;
    if (city && r.city !== city) return false;
    if (search) {
      const s = search.toLowerCase();
      if (![r.case_id, r.charger_id, r.site_name, r.title, r.owner, r.top_mode].some((x) => (x || "").toLowerCase().includes(s))) return false;
    }
    return true;
  }).sort((a, b) => (a.priority || "").localeCompare(b.priority || "") || (b.opened || "").localeCompare(a.opened || ""));
  const breached = rows.filter((r) => !isResolved(r) && r.sla_due && new Date(r.sla_due).getTime() < now).length;
  const p1 = rows.filter((r) => !isResolved(r) && !isPreventive(r) && r.priority === "P1").length;
  const drivers = rows.filter((r) => !isResolved(r)).reduce((a, r) => a + (r.drivers_affected || 0), 0);

  return (
    <div className="flex flex-col gap-3.5">
      <FallbackNote endpoint="/api/incidents" show={fallback} />
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
        <Kpi value={counts.open} label="Open incidents" tone="red" />
        <Kpi value={p1} label="P1 open" tone={p1 ? "red" : undefined} />
        <Kpi value={breached} label="SLA breached" tone={breached ? "red" : "green"} />
        <Kpi value={counts.preventive} label="Preventive (Fleet-watch)" tone="violet" />
        <Kpi value={fallback ? "–" : drivers} label="Drivers affected" hint={fallback ? "needs /api/incidents" : undefined} />
      </div>
      <Card pad={false}
        title="Incident queue"
        sub={fallback ? "SLA due estimated from priority (P1 4 h, P2 8 h, P3 24 h)" : "Priority, SLA, stage and owner per case"}
        right={<>
          <input className="input w-[200px]" placeholder="Search case, charger, site…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="select" value={pri} onChange={(e) => setPri(e.target.value)}><option value="">All priorities</option><option>P1</option><option>P2</option><option>P3</option></select>
          <select className="select" value={city} onChange={(e) => setCity(e.target.value)}><option value="">All cities</option>{cities.map((c) => <option key={c}>{c}</option>)}</select>
        </>}>
        <div className="border-b border-line px-4 py-2">
          <Tabs<View> value={view} onChange={setView} items={[
            { value: "open", label: `Open · ${counts.open}` }, { value: "preventive", label: `Preventive · ${counts.preventive}` },
            { value: "resolved", label: `Resolved · ${counts.resolved}` }, { value: "all", label: `All · ${counts.all}` },
          ]} />
        </div>
        {loading ? <Loading /> : !filtered.length ? <Empty>No incidents in this view. Inject a fault from the top bar to watch the agents work.</Empty> : (
          <TableWrap max="calc(100vh - 330px)">
            <table className="tbl">
              <thead><tr>
                <th>Case</th><th>Pri</th><th>Charger · site</th><th>Title</th><th>Trigger</th><th>Stage</th><th>Owner</th><th className="num">Top cause</th><th className="num">Drivers</th><th>Opened</th><th>SLA</th>
              </tr></thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.case_id} className="click" onClick={() => nav(`/incidents/${encodeURIComponent(r.case_id)}`)}>
                    <td className="font-mono font-semibold">{r.case_id}</td>
                    <td><PriorityBadge p={r.priority} /></td>
                    <td className="whitespace-nowrap"><div className="font-mono text-[11.5px]">{r.charger_id}</div><div className="text-[11.5px] text-mute">{r.site_name}{r.city ? `, ${r.city}` : ""}</div></td>
                    <td className="max-w-[320px]"><div className="truncate" title={r.title}>{r.title}</div>{meta && r.operator && <div className="text-[11px] text-dim">{meta.tenants?.[r.operator]?.name || r.operator}</div>}</td>
                    <td><Badge tone={r.trigger.startsWith("anomaly") ? "amber" : r.trigger === "fleet_watch" ? "violet" : "gray"}>{r.trigger}</Badge></td>
                    <td className="max-w-[220px] truncate font-medium text-teal" title={r.stage}>{r.stage}</td>
                    <td className="whitespace-nowrap">{r.owner || <span className="text-dim">–</span>}</td>
                    <td className="num whitespace-nowrap">{r.top_mode ? <><span className="text-mute">{r.top_mode}</span> <b>{pct(r.top_confidence)}</b></> : "–"}</td>
                    <td className="num">{r.drivers_affected ?? "–"}</td>
                    <td className="whitespace-nowrap text-mute">{ago(r.opened)}</td>
                    <td className="whitespace-nowrap">{isResolved(r) ? <span className="text-green">met</span> : <SlaTimer due={r.sla_due} now={now} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
