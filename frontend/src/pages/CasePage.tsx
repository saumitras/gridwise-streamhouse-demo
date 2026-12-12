import { Link, useParams } from "react-router-dom";
import { useAppState, useCase, useImpact, useMeta } from "../hooks";
import { usePageMeta } from "../context/page";
import { useOverlays } from "../context/overlays";
import { useNetworkData } from "../useData";
import { Badge, Card, Empty, Loading, NotAvailable, PriorityBadge, StatusBadge } from "../components/ui";
import {
  DiagnosisCard, DispatchCard, EarlyWarningCard, FleetWatchCard, GlassBox, InspectionCard, JourneyCard, PartsCard, ResolveCard, TimelineCard,
} from "../components/case/CaseCards";
import { stageOf } from "../derive";
import { ago, pct } from "../format";
import { Icon } from "../components/Icons";

export default function CasePage() {
  const { caseId = "" } = useParams();
  const q = useCase(caseId);
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { data: impact } = useImpact();
  const { data: net } = useNetworkData();
  const { openMessage } = useOverlays();
  const c = q.data;
  const card = meta?.systems.find((s) => s.charger_id === c?.charger_id);
  usePageMeta(c ? `Case ${c.case_id}` : `Case ${caseId}`, c ? `${c.charger_id} · ${card?.model || ""} · ${card?.facility || ""}, ${card?.city || ""} · ${c.trigger}` : undefined);

  if (!c) {
    if (q.error?.status === 404) return <Card><Empty>Case {caseId} was not found. <Link className="link" to="/incidents">Back to incidents</Link></Empty></Card>;
    if (q.error) return <Card><NotAvailable endpoint={`/api/case/${caseId}`}>{q.error.message}</NotAvailable></Card>;
    return <Loading />;
  }
  const site = net?.sites.find((s) => s.chargers.includes(c.charger_id));
  const d0 = c.diagnoses?.[c.diagnoses.length - 1];
  const journey = impact?.journeys?.find((j) => j.case_id === c.case_id);
  const wo = c.work_orders?.filter((w) => w.status !== "cancelled").slice(-1)[0];
  return (
    <div className="flex flex-col gap-3.5">
      {/* header strip */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-card border border-line bg-white px-4 py-3 shadow-card">
        <Link to="/incidents" className="btn ghost sm !px-1.5" title="Back to incidents"><Icon name="collapse" /></Link>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[17px] font-bold">{c.case_id}</span>
          <PriorityBadge p={c.priority} />
          <StatusBadge s={c.status} />
          <Badge tone={c.trigger.startsWith("anomaly") ? "amber" : c.trigger === "fleet_watch" ? "violet" : "gray"}>{c.trigger}</Badge>
        </div>
        <div className="min-w-[240px] flex-1 text-[13px] text-mute">{c.title}</div>
        <Info k="Charger" v={<span className="font-mono">{c.charger_id}</span>} />
        <Info k="Site" v={site ? <Link className="link" to={`/network/${encodeURIComponent(site.site_id)}`}>{site.name}</Link> : card?.facility || "–"} />
        <Info k="Stage" v={stageOf(c)} />
        <Info k="Top cause" v={d0?.causes?.[0] ? `${d0.causes[0].name} ${pct(d0.top_confidence)}` : "–"} />
        <Info k="Owner" v={wo?.assignee_name || wo?.assignee || "–"} />
        <Info k="Opened" v={ago(c.timeline?.[0]?.ts || c.ts)} />
      </div>
      {!!c.codes && Object.keys(c.codes).length > 0 && (
        <div className="-mt-1.5 flex flex-wrap gap-1.5">
          {Object.entries(c.codes).map(([k, n]) => (
            <span key={k} title={meta?.kb?.[k]?.meaning} className="rounded-full border border-line bg-white px-2.5 py-0.5 font-mono text-[11.5px]">{k} ×{n}</span>
          ))}
          {c.rule && <span className="px-1 text-[11.5px] text-mute">{c.rule}</span>}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-[1.25fr_1fr_1fr]">
        <div className="min-w-0">
          <EarlyWarningCard c={c} meta={meta} />
          <JourneyCard c={c} journey={journey} />
          <DiagnosisCard c={c} />
          <TimelineCard c={c} />
        </div>
        <div className="min-w-0">
          <DispatchCard c={c} />
          <PartsCard c={c} />
          <FleetWatchCard c={c} allCases={state?.cases || []} />
          <InspectionCard c={c} meta={meta} />
          <ResolveCard c={c} meta={meta} />
        </div>
        <div className="min-w-0">
          <div className="rounded-xl border border-line bg-white px-3.5 py-3 xl:sticky xl:top-0">
            <h4 className="m-0 mb-2 flex items-baseline justify-between text-[13.5px] font-semibold">
              <span>Glass box</span><span className="text-[12px] font-normal text-mute">every model turn and tool call (agent_traces)</span>
            </h4>
            <div className="max-h-[75vh] overflow-auto">
              <GlassBox traces={c.traces || []} onOpen={(t) => openMessage("agent_traces", t)} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Info({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="min-w-0 text-[12.5px]"><div className="text-[11px] uppercase tracking-wide text-dim">{k}</div><div className="max-w-[260px] truncate">{v}</div></div>;
}
