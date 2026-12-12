import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { useAppState, useMeta, useSite } from "../hooks";
import { useNetworkData } from "../useData";
import { usePageMeta } from "../context/page";
import { FallbackNote } from "../components/FallbackNote";
import { Badge, Card, Empty, Kpi, Loading, StatusBadge, Unit, cx } from "../components/ui";
import { Icon } from "../components/Icons";
import { ago, fixed, hhmmss, inr } from "../format";
import type { Bay, SiteCharger, SiteDetail } from "../types";

// ------------------------------------------------------------------ bay tile styling
const BAY: Record<string, { tile: string; label: string; dot: string; text: string }> = {
  available: { tile: "bg-green-50 border-green-100", label: "Available", dot: "bg-green", text: "text-green" },
  charging: { tile: "bg-ion-50 border-ion-100", label: "Charging", dot: "bg-ion-bar", text: "text-ion" },
  reserved: { tile: "bg-violet-50 border-violet-100", label: "Reserved", dot: "bg-violet", text: "text-violet" },
  faulted: { tile: "bg-red-50 border-red-100", label: "Faulted", dot: "bg-red", text: "text-red" },
  offline: { tile: "bg-soft border-line", label: "Offline", dot: "bg-dim", text: "text-mute" },
};
const bayStyle = (s: string) => BAY[s] || BAY.offline;

function BayTile({ b }: { b: Bay }) {
  const st = bayStyle(b.status);
  const s = b.session, r = b.reservation;
  return (
    <div className={cx("relative flex min-h-[104px] flex-col rounded-[10px] border px-2.5 py-2 transition-shadow hover:shadow-card", st.tile)}>
      <div className="flex items-center justify-between gap-1">
        <span className="font-mono text-[11px] font-semibold text-ink">{b.bay_id}</span>
        <span className={cx("flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide", st.text)}>
          <span className={cx("inline-block h-1.5 w-1.5 rounded-full", st.dot, b.status === "charging" && "live-dot")} />{st.label}
        </span>
      </div>
      {b.connector && <div className="text-[10.5px] text-mute">{b.connector}</div>}
      <div className="mt-auto pt-1.5">
        {s ? (
          <>
            <Link to={`/drivers/${encodeURIComponent(s.driver_id)}`} className="block truncate text-[12.5px] font-medium text-ink no-underline hover:text-teal">{s.driver_name}</Link>
            {s.vehicle && <div className="truncate text-[10.5px] text-mute">{s.vehicle}</div>}
            {s.soc_pct != null && (
              <div className="mt-1 flex items-center gap-1.5">
                <div className="relative h-[6px] flex-1 overflow-hidden rounded-full bg-white">
                  <div className={cx("absolute inset-y-0 left-0 rounded-full", s.soc_pct >= 80 ? "bg-green" : "bg-ion-bar")} style={{ width: `${Math.min(100, s.soc_pct)}%` }} />
                </div>
                <span className="font-mono text-[10.5px] font-semibold">{Math.round(s.soc_pct)}%</span>
              </div>
            )}
            <div className="mt-0.5 flex justify-between font-mono text-[10.5px] text-mute">
              <span>{s.kw != null ? `${fixed(s.kw, 0)} kW` : ""}</span>
              <span>{s.eta_min != null ? `ETA ${Math.round(s.eta_min)} min` : ""}</span>
            </div>
          </>
        ) : r ? (
          <>
            <Link to={`/drivers/${encodeURIComponent(r.driver_id)}`} className="block truncate text-[12.5px] font-medium text-ink no-underline hover:text-violet">{r.driver_name}</Link>
            <div className="text-[10.5px] text-mute">reserved{r.at ? ` for ${hhmmss(r.at).slice(0, 5)}` : ""}</div>
          </>
        ) : b.status === "faulted" ? (
          <div className="text-[11px] text-red">Out of service</div>
        ) : b.status === "available" ? (
          <div className="text-[11px] text-green">Free now</div>
        ) : <div className="text-[11px] text-dim">—</div>}
      </div>
    </div>
  );
}

function Sensor({ label, v, unit, hot }: { label: string; v?: number; unit: string; hot?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-dim">{label}</div>
      <div className={cx("font-mono text-[12px]", hot ? "font-bold text-red" : "text-ink")}>{v == null ? "–" : `${fixed(v, unit === "rpm" ? 0 : unit === "kW" ? 0 : 1)}${unit === "rpm" ? "" : " "}${unit}`}</div>
    </div>
  );
}

function ChargerCard({ c }: { c: SiteCharger }) {
  const s = c.sensors || {};
  const ct = s.connector_temp_c, cab = s.cabinet_temp_c;
  const border = c.status === "fault" ? "border-red-100" : c.status === "warning" || c.status === "anomaly" ? "border-amber-100" : "border-line";
  const strip = c.status === "fault" ? "bg-red" : c.status === "warning" || c.status === "anomaly" ? "bg-amberb" : c.status === "watch" ? "bg-violet" : "bg-green";
  return (
    <div className={cx("relative overflow-hidden rounded-xl border bg-white shadow-card", border)}>
      <div className={cx("absolute inset-y-0 left-0 w-[3px]", strip)} />
      <div className="flex items-start justify-between gap-2 border-b border-line px-3.5 pt-2.5 pb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[13px] font-bold">{c.charger_id}</span>
            <StatusBadge s={c.status} />
          </div>
          <div className="truncate text-[11.5px] text-mute">
            {[c.model, c.max_kw ? `${c.max_kw} kW` : null, c.firmware ? `fw ${c.firmware}` : null, c.cable_batch ? `cable ${c.cable_batch}` : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        {c.open_case && (
          <Link to={`/incidents/${encodeURIComponent(c.open_case)}`} className="no-underline">
            <Badge tone="red" className="hover:bg-red-100">{c.open_case} <Icon name="expand" size={10} /></Badge>
          </Link>
        )}
      </div>
      <div className="grid grid-cols-4 gap-2 px-3.5 py-2">
        <Sensor label="Plug" v={ct} unit="°C" hot={ct != null && ct > 75} />
        <Sensor label="Cabinet" v={cab} unit="°C" hot={cab != null && cab > 55} />
        <Sensor label="Fan" v={s.fan_rpm} unit="rpm" />
        <Sensor label="Output" v={s.output_kw} unit="kW" />
      </div>
      <div className="grid gap-2 px-3 pb-3" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(c.bays.length, 1), 3)}, minmax(0, 1fr))` }}>
        {c.bays.length ? c.bays.map((b) => <BayTile key={b.bay_id} b={b} />) : <div className="text-[12px] text-dim">No bays reported.</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ page
export default function SitePage() {
  const { siteId = "" } = useParams();
  const q = useSite(siteId);
  const net = useNetworkData();
  const { data: state } = useAppState();
  const { data: meta } = useMeta();
  const fallbackNeeded = !q.data && !!q.error;

  // degraded view from /api/network (or meta) + /api/state devices
  const derived = useMemo<SiteDetail | undefined>(() => {
    if (!fallbackNeeded) return undefined;
    const site = net.data?.sites.find((s) => s.site_id === siteId);
    if (!site) return undefined;
    const devs = new Map((state?.devices || []).map((d) => [d.charger_id, d]));
    const sys = new Map((meta?.systems || []).map((s) => [s.charger_id, s]));
    const chargers: SiteCharger[] = site.chargers.map((id) => {
      const d = devs.get(id);
      const card = sys.get(id) || d;
      const status = d?.status || "ok";
      const bayStatus = status === "fault" ? "faulted" : (d?.sensors?.output_kw ?? 0) > 5 ? "charging" : "available";
      return {
        charger_id: id, model: card?.model, manufacturer: card?.manufacturer, max_kw: card?.max_kw, firmware: card?.firmware, cable_batch: card?.cable_batch,
        status: d?.watch && status === "ok" ? "watch" : status, open_case: d?.open_case || d?.watch || null, sensors: d?.sensors,
        bays: [{ bay_id: card?.bay || id, connector: card?.connector, status: bayStatus, session: null, reservation: null }],
      };
    });
    return { site, chargers, queue: [], drivers_at_risk: [], nearby: [] };
  }, [fallbackNeeded, net.data, state, meta, siteId]);

  const data = q.data || derived;
  const site = data?.site;
  const opName = site ? meta?.tenants?.[site.operator]?.name || site.operator : "";
  usePageMeta(site?.name || (fallbackNeeded || q.isLoading ? undefined : siteId), site ? `${site.city} · ${opName} · ${data!.chargers.length} chargers` : undefined);

  if (!data) {
    if (q.isLoading || (fallbackNeeded && net.loading)) return <Loading />;
    return (
      <Card><Empty>Site <code className="font-mono">{siteId}</code> was not found. <Link className="link" to="/network">Back to the network</Link></Empty></Card>
    );
  }

  const bays = data.chargers.flatMap((c) => c.bays);
  const count = (s: string) => bays.filter((b) => b.status === s).length;
  const atRiskHere = data.drivers_at_risk || [];

  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint={`/api/site/${siteId}`} show={!q.data} />
      <div className="flex items-center gap-2 text-[12.5px] text-mute">
        <Link to="/network" className="link">Network</Link><span>/</span><span>{site!.city}</span><span>/</span><span className="text-ink">{site!.name}</span>
        <span className="ml-1"><StatusBadge s={site!.status} /></span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi tone="green" value={<>{count("available")}<Unit>/ {bays.length}</Unit></>} label="Bays free" />
        <Kpi tone="ion" value={count("charging")} label="Charging now" />
        <Kpi tone="violet" value={count("reserved")} label="Reserved" />
        <Kpi tone="red" value={count("faulted") + count("offline")} label={`Faulted / offline`} />
        <Kpi value={data.queue.length || site!.queue || 0} label="Drivers in queue" />
        <Kpi tone={site!.revenue_at_risk_inr_per_h ? "red" : undefined} value={<>{inr(site!.revenue_at_risk_inr_per_h || 0)}<Unit>/h</Unit></>} label="Revenue at risk" />
      </div>

      <Card title="Bay board" sub="Every connector at this site, live: who is charging, who has reserved, what is out of service"
        right={<div className="hidden flex-wrap gap-3 text-[11.5px] text-mute md:flex">
          {(["available", "charging", "reserved", "faulted", "offline"] as const).map((k) => (
            <span key={k} className="flex items-center gap-1.5"><span className={cx("inline-block h-2.5 w-2.5 rounded-[3px] border", BAY[k].tile)} />{BAY[k].label} <b className="text-ink">{count(k)}</b></span>
          ))}
        </div>}>
        {data.chargers.length ? (
          <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))" }}>
            {data.chargers.map((c) => <ChargerCard key={c.charger_id} c={c} />)}
          </div>
        ) : <Empty>No chargers at this site.</Empty>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Queue" sub="Drivers waiting on site">
          {data.queue.length ? (
            <ul className="m-0 list-none p-0">
              {data.queue.map((d, i) => (
                <li key={d.driver_id} className="flex items-center gap-2.5 border-b border-line py-1.5 text-[12.5px] last:border-0">
                  <span className="grid h-6 w-6 flex-none place-items-center rounded-full bg-soft font-mono text-[11px] text-mute">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <Link to={`/drivers/${encodeURIComponent(d.driver_id)}`} className="link">{d.driver_name}</Link>
                    <div className="truncate text-[11px] text-mute">{d.vehicle}{d.arrived ? ` · arrived ${ago(d.arrived)}` : ""}</div>
                  </div>
                  {d.wait_min != null && <span className={cx("font-mono text-[12px]", d.wait_min > 15 ? "text-red" : "text-mute")}>{Math.round(d.wait_min)} min</span>}
                </li>
              ))}
            </ul>
          ) : <Empty>No one waiting.</Empty>}
        </Card>
        <Card title="Drivers at risk here" sub="Sessions, reservations and queue affected by faults">
          {atRiskHere.length ? (
            <ul className="m-0 list-none p-0">
              {atRiskHere.map((r) => (
                <li key={r.driver_id} className="flex items-center gap-2 border-b border-line py-1.5 text-[12.5px] last:border-0">
                  <div className="min-w-0 flex-1">
                    <Link to={`/drivers/${encodeURIComponent(r.driver_id)}`} className="link">{r.driver_name}</Link>
                    <div className="truncate text-[11px] text-mute">{r.kind}{r.charger_id ? ` · ${r.charger_id}` : ""}{r.bay_id ? ` ${r.bay_id}` : ""}{r.vehicle ? ` · ${r.vehicle}` : ""}</div>
                  </div>
                  <Badge tone={r.risk === "HIGH" ? "red" : "amber"}>{r.risk}</Badge>
                  <StatusBadge s={r.status} />
                </li>
              ))}
            </ul>
          ) : <Empty>No drivers at risk at this site.</Empty>}
        </Card>
        <Card title="Nearby sites" sub="Where the recovery agent can send drivers">
          {data.nearby.length ? (
            <ul className="m-0 list-none p-0">
              {data.nearby.map((n) => (
                <li key={n.site_id} className="flex items-center gap-2 border-b border-line py-1.5 text-[12.5px] last:border-0">
                  <Link to={`/network/${encodeURIComponent(n.site_id)}`} className="link min-w-0 flex-1 truncate">{n.name}</Link>
                  <span className="font-mono text-[11.5px] text-mute">{fixed(n.distance_km, 1)} km</span>
                  <Badge tone={n.bays_free > 0 ? "green" : "red"}>{n.bays_free} free</Badge>
                </li>
              ))}
            </ul>
          ) : <Empty>{q.data ? "No nearby sites." : "Available once /api/site is live."}</Empty>}
        </Card>
      </div>
    </div>
  );
}
