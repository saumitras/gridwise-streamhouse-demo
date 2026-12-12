import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend } from "recharts";
import { Card, Empty, Kpi, NotAvailable, Q, TableWrap, Tabs, Unit } from "../components/ui";
import { useReliability } from "../hooks";
import { fixed } from "../format";
import type { Reliability as R, ReliabilityRow } from "../types";

const TEAL = "#f05a1e", AMBER = "#e0a52b", RED = "#a8324a", VIOLET = "#6e56cf";
const GRID = "#eef0f2";
const TICK = { fontSize: 11, fill: "#6b7280" };
const TT = { contentStyle: { borderRadius: 10, border: "1px solid #e3e5e8", fontSize: 12 } };

type Dim = "by_model" | "by_batch" | "by_firmware";
const DIM_LABEL: Record<Dim, string> = { by_model: "Model", by_batch: "Cable batch", by_firmware: "Firmware" };

export default function Reliability() {
  const q = useReliability();
  return (
    <Q q={q} endpoint="/api/reliability" fallback={<Card title="Reliability"><NotAvailable endpoint="/api/reliability" /></Card>}>
      {(d) => <Body d={d} />}
    </Q>
  );
}

function avg(xs: number[]) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }

function Body({ d }: { d: R }) {
  const [dim, setDim] = useState<Dim>("by_model");
  const trend = d.trend || [];
  const lastUp = trend.length ? trend[trend.length - 1].uptime_pct : avg((d.by_site || []).map((x) => x.uptime_pct ?? 0));
  const totalInc = trend.reduce((a, b) => a + (b.incidents || 0), 0);
  const mttr = avg((d.by_model || []).filter((x) => x.mttr_h != null).map((x) => x.mttr_h!));
  const worstSite = [...(d.by_site || [])].sort((a, b) => (a.uptime_pct ?? 100) - (b.uptime_pct ?? 100))[0];
  const rows = (d[dim] || []) as ReliabilityRow[];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi tone="teal" value={<>{fixed(lastUp, 2)}<Unit>%</Unit></>} label="Uptime (latest day)" />
        <Kpi value={totalInc} label={`Incidents (${trend.length} days)`} />
        <Kpi tone="amber" value={<>{fixed(mttr, 1)}<Unit>h</Unit></>} label="Mean time to repair (avg by model)" />
        <Kpi tone="red" value={worstSite ? <>{fixed(worstSite.uptime_pct, 1)}<Unit>%</Unit></> : "–"} label={worstSite ? `Lowest uptime: ${worstSite.key}` : "Lowest uptime site"} />
      </div>

      <Card title="Uptime trend" sub="Daily network uptime with incidents (Tableflow history)">
        {trend.length ? (
          <ResponsiveContainer width="100%" height={260}>
            <ComposedChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="day" tick={TICK} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={20} />
              <YAxis yAxisId="u" tick={TICK} tickLine={false} axisLine={false} domain={["auto", 100]} unit="%" width={52} />
              <YAxis yAxisId="i" orientation="right" tick={TICK} tickLine={false} axisLine={false} allowDecimals={false} width={32} />
              <Tooltip {...TT} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar yAxisId="i" dataKey="incidents" name="Incidents" fill={AMBER} fillOpacity={0.55} radius={[3, 3, 0, 0]} maxBarSize={18} />
              <Line yAxisId="u" type="monotone" dataKey="uptime_pct" name="Uptime %" stroke={TEAL} strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        ) : <Empty>No trend data yet.</Empty>}
      </Card>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Card title="Incidents by fleet slice" sub="Where failures cluster" right={
          <Tabs<Dim> value={dim} onChange={setDim} items={(Object.keys(DIM_LABEL) as Dim[]).map((k) => ({ value: k, label: DIM_LABEL[k] }))} />
        }>
          {rows.length ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="key" tick={TICK} tickLine={false} axisLine={{ stroke: GRID }} interval={0} />
                <YAxis tick={TICK} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip {...TT} />
                <Bar dataKey="incidents" name="Incidents" fill={RED} radius={[4, 4, 0, 0]} maxBarSize={40} />
              </BarChart>
            </ResponsiveContainer>
          ) : <Empty>No data for this slice.</Empty>}
        </Card>
        <Card title="Mean time to repair by model" sub="Hours from case opened to resolved">
          {(d.by_model || []).length ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={d.by_model} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }}>
                <CartesianGrid stroke={GRID} horizontal={false} />
                <XAxis type="number" tick={TICK} tickLine={false} axisLine={false} unit=" h" />
                <YAxis type="category" dataKey="key" tick={TICK} tickLine={false} axisLine={false} width={120} />
                <Tooltip {...TT} />
                <Bar dataKey="mttr_h" name="MTTR (h)" fill={VIOLET} radius={[0, 4, 4, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          ) : <Empty>No data.</Empty>}
        </Card>
      </div>

      <Card title="By site" pad={false}>
        {(d.by_site || []).length ? (
          <TableWrap max="50vh">
            <table className="tbl">
              <thead><tr><th>Site</th><th className="num">Chargers</th><th className="num">Uptime</th><th className="num">Incidents</th><th className="num">MTTR</th></tr></thead>
              <tbody>
                {[...d.by_site].sort((a, b) => (a.uptime_pct ?? 100) - (b.uptime_pct ?? 100)).map((r) => (
                  <tr key={r.key}>
                    <td className="font-medium">{r.key}</td>
                    <td className="num">{r.chargers ?? "–"}</td>
                    <td className={"num " + ((r.uptime_pct ?? 100) < 97 ? "font-semibold text-red" : "")}>{fixed(r.uptime_pct, 2)}%</td>
                    <td className="num">{r.incidents ?? "–"}</td>
                    <td className="num">{fixed(r.mttr_h, 1)} h</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No site data.</Empty>}
      </Card>
    </div>
  );
}
