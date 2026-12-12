import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useNetworkData } from "../useData";
import { useMeta } from "../hooks";
import { NetworkMap } from "../components/NetworkMap";
import { FallbackNote } from "../components/FallbackNote";
import { Card, Empty, Kpi, Loading, StatusBadge, TableWrap, Unit } from "../components/ui";
import { inr } from "../format";

export default function NetworkPage() {
  const { data, fallback, loading } = useNetworkData();
  const { data: meta } = useMeta();
  const nav = useNavigate();
  const [city, setCity] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const sites = data?.sites || [];
  const cities = useMemo(() => [...new Set(sites.map((s) => s.city))].sort(), [sites]);
  const rows = sites.filter((s) => (!city || s.city === city) && (!status || s.status === status || (status === "warning" && s.status === "anomaly"))
    && (!search || `${s.name} ${s.site_id} ${s.city} ${s.chargers.join(" ")}`.toLowerCase().includes(search.toLowerCase())));
  const sum = (k: "bays_total" | "bays_free" | "bays_faulted" | "bays_charging") => sites.reduce((a, s) => a + (s[k] || 0), 0);
  const risk = sites.reduce((a, s) => a + (s.revenue_at_risk_inr_per_h || 0), 0);
  const order: Record<string, number> = { fault: 0, anomaly: 1, warning: 1, ok: 2 };
  rows.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.name.localeCompare(b.name));

  if (loading && !data) return <Loading />;
  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/network" show={fallback} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi value={sites.length} label={`Sites in ${cities.length} cities`} />
        <Kpi value={sites.reduce((a, s) => a + s.chargers.length, 0)} label="Chargers" />
        <Kpi tone="green" value={<>{sum("bays_free")}<Unit>/ {sum("bays_total")}</Unit></>} label="Bays free" />
        <Kpi tone="ion" value={sum("bays_charging")} label="Bays charging" />
        <Kpi tone="red" value={sum("bays_faulted")} label={`Bays faulted · ${sites.filter((s) => s.status === "fault").length} site(s) in fault`} />
        <Kpi tone="red" value={<>{inr(risk)}<Unit>/h</Unit></>} label="Revenue at risk" />
      </div>
      <Card title="Network map" sub="Sites coloured by their worst charger status · click a site to open its bay board" pad={false} bodyClass="p-2">
        <NetworkMap sites={rows} depots={data?.depots} height={440} />
      </Card>
      <Card title="Sites" sub={`${rows.length} of ${sites.length}`} pad={false}
        right={<>
          <input className="input w-[200px]" placeholder="Search site or charger…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="select" value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">All cities</option>{cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option><option value="ok">OK</option><option value="warning">Warning</option><option value="fault">Fault</option>
          </select>
        </>}>
        {rows.length ? (
          <TableWrap max="60vh">
            <table className="tbl">
              <thead><tr>
                <th>Site</th><th>City</th><th>Operator</th><th>Status</th><th className="num">Free</th><th className="num">Charging</th>
                <th className="num">Faulted</th><th className="num">Total</th><th className="num">Queue</th><th>Open cases</th><th className="num">Revenue at risk</th>
              </tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.site_id} className="click" onClick={() => nav(`/network/${encodeURIComponent(s.site_id)}`)}>
                    <td><div className="font-medium">{s.name}</div><div className="font-mono text-[11px] text-dim">{s.chargers.length} chargers</div></td>
                    <td>{s.city}</td>
                    <td>{meta?.tenants?.[s.operator]?.name || s.operator}</td>
                    <td><StatusBadge s={s.status} /></td>
                    <td className="num text-green">{s.bays_free ?? "–"}</td>
                    <td className="num">{s.bays_charging ?? "–"}</td>
                    <td className={"num " + (s.bays_faulted ? "font-semibold text-red" : "")}>{s.bays_faulted ?? "–"}</td>
                    <td className="num">{s.bays_total ?? s.chargers.length}</td>
                    <td className="num">{s.queue ?? "–"}</td>
                    <td className="font-mono text-[11.5px]">{s.open_cases?.length ? s.open_cases.join(", ") : <span className="text-dim">—</span>}</td>
                    <td className="num">{s.revenue_at_risk_inr_per_h ? <span className="text-red">{inr(s.revenue_at_risk_inr_per_h)}/h</span> : <span className="text-dim">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No sites match.</Empty>}
      </Card>
    </div>
  );
}
