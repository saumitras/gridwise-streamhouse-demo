import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDriversAtRisk } from "../hooks";
import { Badge, Card, Empty, Kpi, Q, StatusBadge, TableWrap } from "../components/ui";
import { ago, inr } from "../format";
import type { DriverRiskRow } from "../types";

const KIND_TONE: Record<string, "violet" | "blue" | "amber"> = { session: "violet", reservation: "blue", queue: "amber" };

export default function Drivers() {
  const q = useDriversAtRisk();
  const nav = useNavigate();
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const rows = q.data?.rows || [];
  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return rows.filter((r) => (!kind || r.kind === kind) && (!status || r.status === status) &&
      (!s || [r.driver_name, r.driver_id, r.vehicle, r.site_name, r.charger_id].some((x) => (x || "").toLowerCase().includes(s))));
  }, [rows, kind, status, search]);
  const c = q.data?.counts || {};
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Kpi tone="red" value={c.at_risk ?? (q.data ? rows.filter((r) => r.status === "at_risk").length : "–")} label="Drivers at risk" hint="Mid-session, queued or reserved on a charger that is faulted or failing" />
        <Kpi tone="amber" value={c.offered ?? "–"} label="Offered an alternative" />
        <Kpi tone="green" value={c.booked ?? "–"} label="Rebooked" />
        <Kpi value={c.expired ?? "–"} label="Offers expired" />
      </div>
      <Card title="Drivers at risk" sub="From the materialized driver_risk table; offers from the Driver-recovery Streaming Agent"
        right={<>
          <input className="input w-48" placeholder="Search driver, site…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All kinds</option><option value="session">Session</option><option value="reservation">Reservation</option><option value="queue">Queue</option>
          </select>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option><option value="at_risk">At risk</option><option value="offered">Offered</option><option value="selected">Selected</option><option value="booked">Booked</option>
          </select>
        </>} pad={false}>
        <Q q={q} endpoint="/api/drivers/at-risk">
          {() => filtered.length ? (
            <TableWrap max="68vh">
              <table className="tbl">
                <thead><tr><th>Driver</th><th>Vehicle</th><th>Kind</th><th>Site</th><th>Charger / bay</th><th>Risk</th><th>Since</th><th>Status</th><th>Best offer</th></tr></thead>
                <tbody>{filtered.map((r) => <Row key={r.driver_id} r={r} onClick={() => nav(`/drivers/${encodeURIComponent(r.driver_id)}`)} />)}</tbody>
              </table>
            </TableWrap>
          ) : <Empty>No drivers at risk{kind || status || search ? " match the filters" : " right now"}.</Empty>}
        </Q>
      </Card>
    </div>
  );
}

function Row({ r, onClick }: { r: DriverRiskRow; onClick: () => void }) {
  const best = [...(r.offers || [])].filter((o) => o.status !== "expired").sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))[0];
  return (
    <tr className="click" onClick={onClick}>
      <td><div className="font-medium">{r.driver_name}</div><div className="font-mono text-[11px] text-dim">{r.driver_id}</div></td>
      <td>{r.vehicle || "–"}</td>
      <td><Badge tone={KIND_TONE[r.kind] || "gray"}>{r.kind}</Badge></td>
      <td>{r.site_name || r.site_id || "–"}</td>
      <td className="font-mono text-[12px]">{r.charger_id || "–"}{r.bay_id ? ` · ${r.bay_id}` : ""}</td>
      <td><Badge tone={r.risk === "HIGH" ? "red" : "amber"}>{r.risk}</Badge></td>
      <td className="whitespace-nowrap text-mute">{ago(r.since)}</td>
      <td><StatusBadge s={r.status} /></td>
      <td className="text-[12px]">{best ? <>{best.site_name}{best.distance_km != null ? ` · ${best.distance_km.toFixed(1)} km` : ""}{best.credit_inr ? ` · ${inr(best.credit_inr)} credit` : ""}</> : <span className="text-dim">–</span>}</td>
    </tr>
  );
}
