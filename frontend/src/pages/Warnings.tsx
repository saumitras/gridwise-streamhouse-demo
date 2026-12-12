import { Link } from "react-router-dom";
import { Area, ComposedChart, Line, ReferenceLine, Scatter, XAxis, YAxis } from "recharts";
import { useWarningRows } from "../useData";
import { FallbackNote } from "../components/FallbackNote";
import { Card, Empty, Kpi, Loading, TableWrap, Unit, cx } from "../components/ui";
import { ago, fixed, secs } from "../format";
import type { Warning } from "../types";

const SENSOR: Record<string, string> = { connector_temp_c: "Connector temp", cabinet_temp_c: "Cabinet temp", fan_rpm: "Fan speed", output_kw: "Output power" };

/** Band (lower..upper) as an area, expected dashed, actual dot at t=0 and forecast points at +12/+24/+40 s. */
function MiniBand({ w }: { w: Warning }) {
  const lo = w.lower_bound, hi = w.upper_bound;
  const band = lo != null && hi != null ? ([lo, hi] as [number, number]) : undefined;
  const pts = [
    { t: 0, band, expected: w.expected, actual: w.actual },
    { t: 12, band, expected: w.expected, fc: w.fc_12s },
    { t: 24, band, expected: w.expected, fc: w.fc_24s },
    { t: 40, band, expected: w.expected, fc: w.fc_40s },
  ];
  const base = [w.actual, w.expected, lo, hi, w.fc_12s, w.fc_24s, w.fc_40s].filter((v): v is number => v != null && Number.isFinite(+v));
  // only stretch the scale to the limit when it is close (or an ETA exists); otherwise the band collapses to a line
  const span0 = Math.max(...base) - Math.min(...base) || 1;
  const near = w.limit != null && (w.eta_to_limit_s != null || Math.abs(w.limit - Math.max(...base)) < span0 * 1.5);
  const vals = near ? [...base, w.limit as number] : base;
  const min = Math.min(...vals), max = Math.max(...vals), pad = (max - min) * 0.12 || 1;
  return (
    <ComposedChart width={160} height={44} data={pts} margin={{ top: 3, right: 4, bottom: 3, left: 4 }}>
      <XAxis dataKey="t" type="number" domain={[-2, 42]} hide />
      <YAxis domain={[min - pad, max + pad]} hide />
      {band && <Area dataKey="band" stroke="none" fill="#f05a1e" fillOpacity={0.14} isAnimationActive={false} />}
      <Line dataKey="expected" stroke="#9aa1aa" strokeDasharray="3 3" dot={false} strokeWidth={1.2} isAnimationActive={false} />
      {near && <ReferenceLine y={w.limit} stroke="#a8324a" strokeWidth={1} />}
      <Line dataKey="fc" stroke="#e0a52b" strokeWidth={1.2} dot={{ r: 2.2, fill: "#e0a52b", stroke: "none" }} connectNulls isAnimationActive={false} />
      <Scatter dataKey="actual" fill="#a8324a" isAnimationActive={false} shape={(p: { cx?: number; cy?: number }) => <circle cx={p.cx} cy={p.cy} r={3.2} fill="#b7791f" stroke="#fff" strokeWidth={1} />} />
    </ComposedChart>
  );
}

export default function Warnings() {
  const { data, fallback, loading } = useWarningRows();
  if (loading && !data) return <Loading />;
  const rows = data || [];
  const chargers = new Set(rows.map((r) => r.charger_id)).size;
  const linked = rows.filter((r) => r.case_id).length;
  const etas = rows.map((r) => r.eta_to_limit_s).filter((x): x is number => x != null && x >= 0);
  const soonest = etas.length ? Math.min(...etas) : null;
  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/warnings" show={fallback} />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi tone="amber" value={rows.length} label="Open early warnings" hint="Latest Flink ML anomaly per charger × sensor" />
        <Kpi value={chargers} label="Chargers affected" />
        <Kpi tone="teal" value={<>{linked}<Unit>/ {rows.length}</Unit></>} label="Linked to a case" />
        <Kpi tone={soonest != null ? "red" : undefined} value={soonest != null ? secs(soonest) : "–"} label="Soonest ETA to the derate limit" />
      </div>
      <Card title="Early warnings" sub="ML_DETECT_ANOMALIES (ARIMA band) and ML_FORECAST on sensor_readings · chart: band, expected (dashed), actual and forecast +12/+24/+40 s" pad={false}>
        {rows.length ? (
          <TableWrap max="72vh">
            <table className="tbl">
              <thead><tr>
                <th>Charger</th><th>Site</th><th>Sensor</th><th className="num">Actual</th><th className="num">Expected (band)</th>
                <th className="num">Forecast 12 / 24 / 40 s</th><th>Trend</th><th className="num">ETA to limit</th><th>Age</th><th>Case</th>
              </tr></thead>
              <tbody>
                {rows.map((w, i) => {
                  const out = w.upper_bound != null && w.actual > w.upper_bound || w.lower_bound != null && w.actual < w.lower_bound;
                  return (
                    <tr key={w.charger_id + w.sensor + i}>
                      <td className="font-mono text-[12px] font-semibold">{w.charger_id}</td>
                      <td><div>{w.site_name || "–"}</div><div className="text-[11px] text-mute">{w.city}</div></td>
                      <td>{SENSOR[w.sensor] || w.sensor}</td>
                      <td className={cx("num font-mono font-semibold", out ? "text-amber" : "")}>{fixed(w.actual)} <span className="text-[11px] font-normal text-mute">{w.unit}</span></td>
                      <td className="num font-mono text-[12px]">{fixed(w.expected)} <span className="text-mute">({fixed(w.lower_bound)}–{fixed(w.upper_bound)})</span></td>
                      <td className="num font-mono text-[12px] text-amber">{fixed(w.fc_12s)} / {fixed(w.fc_24s)} / {fixed(w.fc_40s)}</td>
                      <td className="py-0.5"><MiniBand w={w} /></td>
                      <td className={cx("num font-mono", w.eta_to_limit_s != null ? "font-semibold text-red" : "text-dim")}>
                        {w.eta_to_limit_s != null ? `~${secs(w.eta_to_limit_s)}` : "—"}
                        {w.limit != null && <div className="text-[10.5px] font-normal text-mute">limit {w.limit} {w.unit}</div>}
                      </td>
                      <td className="whitespace-nowrap text-mute">{ago(w.ts)}</td>
                      <td>{w.case_id ? <Link className="link font-mono text-[12px]" to={`/incidents/${encodeURIComponent(w.case_id)}`}>{w.case_id}</Link> : <span className="text-dim">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No early warnings. Flink ML has not flagged any sensor outside its expected band.</Empty>}
      </Card>
    </div>
  );
}
