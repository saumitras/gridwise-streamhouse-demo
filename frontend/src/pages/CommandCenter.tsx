import { Link, useNavigate } from "react-router-dom";
import { useImpact, useMeta, useOverview } from "../hooks";
import { useIncidentRows, useNetworkData } from "../useData";
import { useStreamBuffer } from "../context/stream";
import { useOverlays } from "../context/overlays";
import { NetworkMap } from "../components/NetworkMap";
import { AgentMesh } from "../components/AgentMesh";
import { Badge, Card, Empty, Kpi, Loading, PriorityBadge, Unit, cx } from "../components/ui";
import { ago, hhmmss, inr, pct } from "../format";
import type { IncidentRow, Overview } from "../types";

function fmtS(x?: number | null) {
  if (x == null) return "–";
  return x < 120 ? <>{Math.round(x)}<Unit>s</Unit></> : <>{(x / 60).toFixed(1)}<Unit>min</Unit></>;
}

function Kpis({ ov }: { ov?: Overview }) {
  const { data: imp } = useImpact();
  const k = ov?.kpis;
  const up = k?.uptime_pct, sla = k?.sla_pct;
  const ftw = k?.fault_to_work_order_s ?? imp?.fault_to_work_order_s;
  const lead = k?.early_warning_lead_s ?? imp?.early_warning_lead_s;
  const down = k?.chargers_down ?? imp?.chargers_down;
  const rev = k?.revenue_at_risk_inr_per_h ?? imp?.revenue_at_risk_inr_per_h;
  return (
    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
      <Kpi tone={up != null && sla != null && up < sla ? "red" : "green"} value={up != null ? <>{up.toFixed(1)}<Unit>%</Unit></> : "–"}
        label={sla != null ? `Uptime vs ${sla}% SLA` : "Uptime (needs /api/overview)"} sub={k?.sessions_today != null ? `${k.sessions_today} sessions today` : undefined} />
      <Kpi tone={down ? "red" : undefined} value={<>{down ?? "–"}{k?.chargers_total != null && <Unit>/ {k.chargers_total}</Unit>}</>}
        label="Chargers down" sub={k?.chargers_warning ? `${k.chargers_warning} with early warnings` : imp?.early_warnings ? `${imp.early_warnings} early warnings` : undefined} />
      <Kpi tone="violet" value={k ? <>{k.drivers_at_risk ?? 0}<Unit>at risk</Unit></> : "–"} label="Drivers affected" sub={k ? `${k.drivers_rebooked ?? 0} rebooked` : "needs /api/overview"} />
      <Kpi tone="red" value={<>{inr(rev ?? 0)}<Unit>/h</Unit></>} label="Revenue at risk"
        sub={k?.revenue_protected_inr_today ? `${inr(k.revenue_protected_inr_today)} protected today` : undefined}
        hint={imp?.assumptions ? `Down chargers' kW × ${imp.assumptions.utilisation * 100}% utilisation × ₹${imp.assumptions.tariff_inr_per_kwh}/kWh` : undefined} />
      <Kpi tone="teal" value={fmtS(ftw)} label="Fault → work order" sub={imp?.work_orders ? `median of ${imp.work_orders}` : undefined} hint="From case opened to a technician's work order, measured on Kafka timestamps" />
      <Kpi value={lead != null ? fmtS(lead) : imp?.early_warnings ? <>{imp.early_warnings}<Unit>open</Unit></> : "–"} label="Early-warning lead"
        hint="Flink ML_DETECT_ANOMALIES flagged the sensor this long before the charger reported a fault" />
    </div>
  );
}

function IncidentList({ rows }: { rows: IncidentRow[] }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty>No open incidents. Inject a fault from the top bar to watch the agents work.</Empty>;
  return (
    <div className="flex flex-col gap-2">
      {rows.slice(0, 8).map((r) => (
        <div key={r.case_id} onClick={() => nav(`/incidents/${encodeURIComponent(r.case_id)}`)}
          className="cursor-pointer rounded-xl border border-line bg-white px-3 py-2 transition-colors hover:border-teal-100 hover:bg-side">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[12.5px] font-bold">{r.case_id}</span>
            <span className="flex items-center gap-1.5 font-mono text-[11.5px]">{r.charger_id} <PriorityBadge p={r.priority} /></span>
          </div>
          <div className="truncate text-[12px] text-mute" title={r.title}>{r.title}</div>
          <div className="mt-0.5 flex items-center justify-between gap-2 text-[12px]">
            <span className="truncate font-medium text-teal">{r.stage}</span>
            <span className="flex-none text-dim">{r.top_confidence != null ? pct(r.top_confidence) + " · " : ""}{ago(r.opened)}</span>
          </div>
        </div>
      ))}
      {rows.length > 8 && <Link to="/incidents" className="link text-center text-[12.5px]">All {rows.length} incidents →</Link>}
    </div>
  );
}

function ActivityFeed({ ov }: { ov?: Overview }) {
  const { openMessage } = useOverlays();
  const nav = useNavigate();
  const live = useStreamBuffer(800, (x) => x.topic === "agent_traces" || x.topic === "cases" || x.topic === "work_orders" || x.topic === "driver_offers", 60).slice().reverse();
  if (!live.length && ov?.activity?.length) {
    return (
      <div className="flex flex-col">
        {ov.activity.slice(0, 40).map((a, i) => (
          <div key={i} className="flex gap-2 border-b border-line py-1.5 text-[12px] last:border-0">
            <span className="w-[58px] flex-none font-mono text-dim">{hhmmss(a.ts)}</span>
            <span className="min-w-0 flex-1"><b className="text-teal">{a.agent}</b> {a.text}{a.case_id && <> · <button className="link border-0 bg-transparent p-0 text-[12px]" onClick={() => nav(`/incidents/${encodeURIComponent(a.case_id!)}`)}>{a.case_id}</button></>}</span>
          </div>
        ))}
      </div>
    );
  }
  if (!live.length) return <Empty>Agent steps appear here as they happen.</Empty>;
  return (
    <div className="flex flex-col">
      {live.map(({ id, topic, m }) => {
        let who = m.agent as string, text: string;
        if (topic === "cases") { who = m.trigger === "fleet_watch" ? "fleetwatch" : m.trigger?.startsWith("anomaly") ? "anomaly_watch" : "sentinel"; text = `opened ${m.case_id} (${m.priority}) on ${m.charger_id}`; }
        else if (topic === "work_orders") { who = "dispatch"; text = `${m.wo_id} ${m.status} → ${m.assignee_name || m.assignee}`; }
        else if (topic === "driver_offers") { who = "recovery"; text = `offer for ${m.driver_name || m.driver_id}: ${m.site_name || m.site_id} (${m.status || "offered"})`; }
        else text = `${String(m.step || "").replace(/_/g, " ")}${m.tool ? ` · ${m.tool}` : ""}${m.tool_calls?.length ? ` → ${m.tool_calls.join(", ")}` : ""}${m.ms ? ` · ${m.ms} ms` : ""}`;
        return (
          <div key={id} onClick={() => openMessage(topic, m)} className="flex cursor-pointer gap-2 rounded-md border-b border-line px-1 py-1.5 text-[12px] last:border-0 hover:bg-side">
            <span className="w-[58px] flex-none font-mono text-dim">{hhmmss(m.ts)}</span>
            <span className="min-w-0 flex-1 truncate"><b className={cx(topic === "cases" ? "text-red" : topic === "driver_offers" ? "text-violet" : "text-teal")}>{who}</b> {text}</span>
            {m.case_id && m.case_id !== "-" && <span className="flex-none font-mono text-[11px] text-mute">{m.case_id}</span>}
          </div>
        );
      })}
    </div>
  );
}

export default function CommandCenter() {
  const ovq = useOverview();
  const ov = ovq.data;
  const { data: net, loading: netLoading } = useNetworkData();
  const inc = useIncidentRows();
  const { data: meta } = useMeta();
  const nav = useNavigate();
  const open = (ov?.incidents?.length ? ov.incidents : inc.data || []).filter((r) => r.status !== "resolved" && r.trigger !== "fleet_watch" && r.status !== "preventive");
  const sites = net?.sites || [];
  const byStatus = (s: string) => sites.filter((x) => x.status === s).length;
  return (
    <div className="flex flex-col gap-3.5">
      <Kpis ov={ov} />
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <Card title="Network" sub={sites.length ? `${sites.length} sites · ${byStatus("fault")} fault · ${byStatus("anomaly") + byStatus("warning")} warning` : "Sites by status"}
          right={<Link to="/network" className="link text-[12.5px]">Open network →</Link>} pad={false} bodyClass="p-2">
          {netLoading ? <Loading /> : <NetworkMap sites={sites} depots={net?.depots} height={380} compact onSelect={(id) => nav(`/network/${encodeURIComponent(id)}`)} />}
        </Card>
        <Card title="Live incidents" sub={`${open.length} open`} right={<Link to="/incidents" className="link text-[12.5px]">Queue →</Link>} bodyClass="max-h-[400px] overflow-auto">
          {inc.loading && !ov ? <Loading /> : <IncidentList rows={open} />}
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <Card title="Agent mesh" sub={`${meta?.agents.length ?? "–"} agents talk only through Kafka topics`} right={<Link to="/agents" className="link text-[12.5px]">Agents →</Link>}>
          <AgentMesh />
        </Card>
        <Card title="Agent activity" sub="agent_traces, live" right={<Link to="/runs" className="link text-[12.5px]">All runs →</Link>} bodyClass="max-h-[430px] overflow-auto">
          <ActivityFeed ov={ov} />
        </Card>
      </div>
      {!!ov?.timeline?.length && (
        <Card title="Today's timeline">
          <div className="flex flex-col">
            {ov.timeline.slice(0, 30).map((t, i) => (
              <div key={i} className="flex items-center gap-3 border-b border-dashed border-line py-1.5 text-[12.5px] last:border-0">
                <span className="w-[64px] flex-none font-mono text-dim">{hhmmss(t.ts)}</span>
                <Badge tone={t.kind === "fault" || t.kind === "case" ? "red" : t.kind === "warning" || t.kind === "anomaly" ? "amber" : t.kind === "driver" ? "violet" : "teal"}>{t.kind}</Badge>
                <span>{t.text}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
