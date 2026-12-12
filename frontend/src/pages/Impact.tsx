import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, Empty, Kpi, Loading, NotAvailable, Unit } from "../components/ui";
import { useBusiness, useImpact, useMeta } from "../hooks";
import { inr, num } from "../format";
import type { Business, Impact as Imp, Journey } from "../types";

const TEAL = "#f05a1e", RED = "#a8324a", AMBER = "#e0a52b";
const GRID = "#eef0f2";
const TICK = { fontSize: 11, fill: "#6b7280" };
const TT = { contentStyle: { borderRadius: 10, border: "1px solid #e3e5e8", fontSize: 12 } };
const inrShort = (v: number) => (Math.abs(v) >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : Math.abs(v) >= 1000 ? `₹${(v / 1000).toFixed(0)}k` : `₹${v}`);

function s(x?: number | null) {
  if (x == null) return "–";
  return x < 120 ? <>{Math.round(x)}<Unit>s</Unit></> : <>{(x / 60).toFixed(1)}<Unit>min</Unit></>;
}

export default function Impact() {
  const b = useBusiness();
  const imp = useImpact();
  const bizMissing = !b.data && !!b.error;
  return (
    <div className="flex flex-col gap-3">
      {b.data ? <BizKpis d={b.data} /> : bizMissing ? null : <Loading />}
      {imp.data && <ImpactKpis k={imp.data} />}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <Card title="Revenue lost vs protected" sub="Per day, from Tableflow history" className="xl:col-span-2">
          {b.data ? <Trend d={b.data} /> : bizMissing ? <NotAvailable endpoint="/api/business" /> : <Loading />}
        </Card>
        <Card title="By operator" sub="Revenue lost and incidents">
          {b.data ? <ByTenant d={b.data} /> : bizMissing ? <NotAvailable endpoint="/api/business" /> : <Loading />}
        </Card>
      </div>
      <Card title="Fault → fix, measured" sub="Seconds since each case opened, on Kafka timestamps (from /api/impact)">
        {imp.data ? <Journeys js={imp.data.journeys || []} /> : imp.error ? <NotAvailable endpoint="/api/impact" /> : <Loading />}
      </Card>
    </div>
  );
}

function BizKpis({ d }: { d: Business }) {
  const t = d.today || {};
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi tone="green" value={inr(t.revenue_protected_inr)} label="Revenue protected today" />
      <Kpi tone="teal" value={num(t.sessions_saved)} label="Sessions saved (drivers rebooked)" />
      <Kpi tone="violet" value={inr(t.credits_inr)} label="Credits issued to drivers" />
      <Kpi value={num(t.truck_rolls_avoided)} label="Truck rolls avoided" />
    </div>
  );
}

function ImpactKpis({ k }: { k: Imp }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi tone="teal" value={s(k.fault_to_work_order_s)} label={`Fault → work order (median of ${k.work_orders ?? 0})`} hint="From case opened to a technician's work order, measured on Kafka timestamps" />
      <Kpi value={s(k.fault_to_diagnosis_s)} label="Fault → first diagnosis" />
      <Kpi tone="amber" value={k.early_warning_lead_s != null ? <>{Math.round(k.early_warning_lead_s)}<Unit>s</Unit></> : k.early_warnings ? <>{k.early_warnings}<Unit>open</Unit></> : "–"} label="Early warning before the fault code" hint="Flink ML_DETECT_ANOMALIES flagged the sensor this long before the charger reported a fault" />
      <Kpi tone="red" value={<>{inr(k.revenue_at_risk_inr_per_h)}<Unit>/h</Unit></>} label={`Revenue at risk · ${k.chargers_down ?? 0} down`}
        hint={k.assumptions ? `Down chargers' kW × ${k.assumptions.utilisation * 100}% utilisation × ₹${k.assumptions.tariff_inr_per_kwh}/kWh` : undefined} />
      <Kpi value={k.parts_ready_rate == null ? "–" : <>{Math.round(k.parts_ready_rate * 100)}<Unit>%</Unit></>} label="Parts reserved before dispatch" />
      <Kpi tone="violet" value={k.preventive_cases ?? 0} label="Preventive cases (same batch / firmware)" />
    </div>
  );
}

function Trend({ d }: { d: Business }) {
  if (!d.trend?.length) return <Empty>No trend data yet.</Empty>;
  return (
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={d.trend} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey="day" tick={TICK} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={20} />
        <YAxis yAxisId="r" tick={TICK} tickLine={false} axisLine={false} tickFormatter={inrShort} width={56} />
        <YAxis yAxisId="i" orientation="right" tick={TICK} tickLine={false} axisLine={false} allowDecimals={false} width={30} />
        <Tooltip {...TT} formatter={(v: number, n: string) => (n === "Incidents" ? v : inr(v))} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar yAxisId="r" dataKey="revenue_lost_inr" name="Revenue lost" fill={RED} fillOpacity={0.75} radius={[3, 3, 0, 0]} maxBarSize={16} />
        <Bar yAxisId="r" dataKey="revenue_protected_inr" name="Revenue protected" fill={TEAL} radius={[3, 3, 0, 0]} maxBarSize={16} />
        <Line yAxisId="i" type="monotone" dataKey="incidents" name="Incidents" stroke={AMBER} strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function ByTenant({ d }: { d: Business }) {
  const { data: meta } = useMeta();
  if (!d.by_tenant?.length) return <Empty>No data.</Empty>;
  const rows = d.by_tenant.map((r) => ({ ...r, name: meta?.tenants?.[r.tenant]?.name || r.tenant }));
  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }}>
        <CartesianGrid stroke={GRID} horizontal={false} />
        <XAxis type="number" tick={TICK} tickLine={false} axisLine={false} tickFormatter={inrShort} />
        <YAxis type="category" dataKey="name" tick={TICK} tickLine={false} axisLine={false} width={110} />
        <Tooltip {...TT} formatter={(v: number, n: string) => (n === "Incidents" ? v : inr(v))} />
        <Bar dataKey="revenue_lost_inr" name="Revenue lost" fill={RED} radius={[0, 4, 4, 0]} maxBarSize={22} />
        <Bar dataKey="incidents" name="Incidents" fill={AMBER} radius={[0, 4, 4, 0]} maxBarSize={22} hide />
      </BarChart>
    </ResponsiveContainer>
  );
}

function Journeys({ js }: { js: Journey[] }) {
  if (!js.length) return <Empty>No measured journeys yet. Inject a fault and follow it to a work order.</Empty>;
  return (
    <div className="flex flex-col divide-y divide-line">
      {js.map((j) => (
        <div key={j.case_id} className="py-2.5 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-baseline gap-2 text-[12.5px]">
            <Link className="link font-mono" to={`/incidents/${encodeURIComponent(j.case_id)}`}>{j.case_id}</Link>
            <span className="font-mono text-mute">{j.charger_id}</span>
            <span className="text-dim">{j.trigger}</span>
          </div>
          <div className="journey">
            {j.steps.map((st, i) => (
              <div key={i} className={"st " + (st.step === "opened" && String(j.trigger).startsWith("anomaly") ? "amber" : st.step === "fault codes" ? "red" : "")}>
                <div className="t">+{st.t}s</div>
                <div className="text-[12.5px]">{st.step}</div>
                <div className="n">{st.note || ""}</div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
