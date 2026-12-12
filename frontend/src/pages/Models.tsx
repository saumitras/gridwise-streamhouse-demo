import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useHistory, useMeta, usePolicies } from "../hooks";
import { useLakehouse, CalibrationControls } from "../components/Lakehouse";
import { Badge, Card, Empty, Kpi, Loading, SubCard, Unit } from "../components/ui";
import { pct } from "../format";
import type { Calibration } from "../types";

function chain(cal?: Calibration) {
  const out: Calibration[] = [];
  let c: Calibration | null | undefined = cal;
  while (c && out.length < 10) { out.push(c); c = c.previous; }
  return out;
}
const COLORS = ["#f05a1e", "#9aa1aa", "#6e56cf", "#e0a52b"];

export default function Models() {
  const { data: meta } = useMeta();
  const { data: hist } = useHistory(5000);
  const { refresh, run, running } = useLakehouse();
  const pol = usePolicies();
  const cal = hist?.calibration || meta?.calibration_table;
  const versions = chain(cal);
  // one chart row per raw score in any version's points
  const xs = [...new Set(versions.flatMap((v) => v.points.map((p) => p[0])))].sort((a, b) => a - b);
  const interp = (pts: [number, number][], x: number) => {
    for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1); }
    return pts[pts.length - 1]?.[1];
  };
  const data = xs.map((x) => Object.fromEntries([["x", x], ["ideal", x], ...versions.map((v) => [v.version, +interp(v.points, x).toFixed(3)])]));
  const measured = hist?.result?.calibration || [];
  const weights = meta?.scoring_weights || meta?.weights;
  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Kpi tone="teal" value={cal?.version || "–"} label="Calibration in use" sub={cal?.source} />
        <Kpi value={<>{pct(meta?.threshold)}</>} label="Routing threshold" sub="route to a technician at or above" />
        <Kpi value={versions.length} label="Versions in history" />
        <Kpi value={measured.length ? <>{measured.reduce((a, b) => a + b.n, 0)}<Unit>cases</Unit></> : "–"} label="Measured in the lakehouse" sub={measured.length ? "case_history (Tableflow)" : "run the lakehouse queries"} />
      </div>
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
        <Card title="Calibration curve" sub="raw score from score_causes → calibrated confidence">
          {!cal ? <Loading /> : (
            <>
              <div className="h-[280px]">
                <ResponsiveContainer>
                  <LineChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: -8 }}>
                    <CartesianGrid stroke="#eef0f2" />
                    <XAxis dataKey="x" type="number" domain={[0, 1]} tickFormatter={(v) => pct(v)} tick={{ fontSize: 11, fill: "#6b7280" }} />
                    <YAxis domain={[0, 1]} tickFormatter={(v) => pct(v)} tick={{ fontSize: 11, fill: "#6b7280" }} />
                    <Tooltip formatter={(v: number) => pct(v)} labelFormatter={(v) => `raw ${pct(v as number)}`} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line dataKey="ideal" name="ideal (y = x)" stroke="#d5d9de" strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                    {versions.map((v, i) => <Line key={v.version} dataKey={v.version} stroke={COLORS[i % COLORS.length]} strokeWidth={i ? 1.5 : 2.5} dot={{ r: 3 }} isAnimationActive={false} />)}
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <CalibrationControls cal={cal} onChange={refresh} />
            </>
          )}
        </Card>
        <Card title="Measured accuracy per band" sub="predicted vs measured, from the lakehouse" right={<button className="btn sm" disabled={running} onClick={run}>{running ? "Running…" : "Run queries"}</button>}>
          {!measured.length ? <Empty>No lakehouse result yet. Run the queries (Flink snapshot over Iceberg).</Empty> : (
            <>
              <div className="legend"><span><i style={{ background: "var(--color-line2)" }} />predicted</span><span><i style={{ background: "var(--color-teal)" }} />measured</span></div>
              <div className="cal">
                {measured.map((x) => [
                  <span key={x.band + "a"}>{Math.round(x.band * 100)}–{Math.round(x.band * 100 + 20)}%</span>,
                  <div key={x.band + "b"} className="tr"><div className="p" style={{ width: `${x.predicted * 100}%` }} /><div className="m" style={{ width: `${x.measured * 100}%` }} /></div>,
                  <span key={x.band + "c"}>{pct(x.measured)} <span className="text-[11.5px] text-mute">n={x.n}</span></span>,
                ])}
              </div>
            </>
          )}
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
        <Card title="Version history" pad={false}>
          <table className="tbl">
            <thead><tr><th>Version</th><th>Source</th><th>Points (raw → calibrated)</th><th /></tr></thead>
            <tbody>
              {versions.map((v, i) => (
                <tr key={v.version + i}>
                  <td className="font-mono font-semibold">{v.version}</td>
                  <td className="text-mute">{v.source || "–"}</td>
                  <td className="font-mono text-[11.5px]">{v.points.map((p) => `${p[0]}→${p[1]}`).join("  ")}</td>
                  <td>{i === 0 ? <Badge tone="teal">in use</Badge> : <Badge>previous</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Scoring and anomaly model" sub="deterministic scorer; models never set numbers">
          {weights ? (
            <SubCard title="Scoring weights">
              <div className="kv">{Object.entries(weights).map(([k, v]) => [<span key={k} className="k">{k.replace(/_/g, " ")}</span>, <span key={k + "v"} className="font-mono">{String(v)}</span>])}</div>
            </SubCard>
          ) : (
            <SubCard title="Scoring factors">
              <div className="text-[12.5px] text-mute">score_causes combines five evidence factors: <b className="text-ink">signature</b> (event codes), <b className="text-ink">similar cases</b>, <b className="text-ink">graph</b> (charger model, batch, firmware), <b className="text-ink">sensor</b> trends and <b className="text-ink">context</b> (fleet patterns, bulletins), then maps the raw score through the calibration curve.</div>
            </SubCard>
          )}
          <SubCard title="Anomaly model" sub="Flink ML_DETECT_ANOMALIES (ARIMA) + ML_FORECAST">
            {pol.data ? (
              <div className="kv">
                <span className="k">Connector temp</span><span>± {pol.data.anomaly.connector_c} °C outside band</span>
                <span className="k">Cabinet temp</span><span>± {pol.data.anomaly.cabinet_c} °C outside band</span>
                <span className="k">Fan speed</span><span>± {pol.data.anomaly.fan_rpm} rpm outside band</span>
              </div>
            ) : <div className="text-[12.5px] text-mute">Thresholds come from Rules &amp; policies (/api/policies).</div>}
          </SubCard>
        </Card>
      </div>
    </div>
  );
}
