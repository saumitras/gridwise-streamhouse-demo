// Client-side fallbacks built from the endpoints that exist today (/api/state, /api/meta),
// used while the new endpoints (/api/incidents, /api/network, ...) are still being built.
import type { AppState, Case, Device, IncidentRow, Meta, Network, Site, Trace, Warning, WorkOrder } from "./types";

export const CITY_COORDS: Record<string, [number, number]> = {
  Mumbai: [19.076, 72.8777], Pune: [18.5204, 73.8567], Bengaluru: [12.9716, 77.5946], Bangalore: [12.9716, 77.5946], Lonavala: [18.7546, 73.4062],
  Hyderabad: [17.385, 78.4867], Delhi: [28.6139, 77.209], "New Delhi": [28.6139, 77.209], Chennai: [13.0827, 80.2707], Kolkata: [22.5726, 88.3639],
  Ahmedabad: [23.0225, 72.5714], Jaipur: [26.9124, 75.7873], Gurugram: [28.4595, 77.0266], Noida: [28.5355, 77.391], Kochi: [9.9312, 76.2673],
};
// known demo facilities, so the fallback map is roughly right
const FACILITY_COORDS: Record<string, [number, number]> = {
  "Andheri East Hub": [19.1136, 72.8697], "BKC Mall Basement P2": [19.0662, 72.8654], "Expressway Food Plaza": [18.7546, 73.4062],
  "Hinjewadi Phase 2 Hub": [18.5913, 73.7389], "Whitefield Tech Park": [12.9698, 77.75], "Hosur Road Highway Plaza": [12.8452, 77.6602],
};

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
function hash(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

const RANK: Record<string, number> = { ok: 0, warning: 1, anomaly: 2, fault: 3 };
export const worstStatus = (xs: string[]) => xs.reduce((w, s) => ((RANK[s] ?? 0) > (RANK[w] ?? 0) ? s : w), "ok");

/** Sites grouped from /api/meta systems by facility (fallback for /api/network). */
export function networkFromMeta(meta?: Meta, state?: AppState): Network | undefined {
  if (!meta) return undefined;
  const devs = new Map((state?.devices || []).map((d) => [d.charger_id, d]));
  const by = new Map<string, Site>();
  for (const s of meta.systems) {
    const name = s.facility || s.charger_id;
    const id = slug(name);
    let site = by.get(id);
    if (!site) {
      const base = FACILITY_COORDS[name] || CITY_COORDS[s.city || ""] || [20.5, 78.9];
      const h = hash(name);
      const jitter = FACILITY_COORDS[name] ? [0, 0] : [((h % 100) / 100 - 0.5) * 0.08, (((h >> 8) % 100) / 100 - 0.5) * 0.08];
      site = { site_id: id, name, city: s.city || "", operator: s.operator, lat: base[0] + jitter[0], lon: base[1] + jitter[1], chargers: [],
        bays_total: 0, bays_free: 0, bays_charging: 0, bays_faulted: 0, bays_reserved: 0, queue: 0, status: "ok", open_cases: [] };
      by.set(id, site);
    }
    site.chargers.push(s.charger_id);
    const d = devs.get(s.charger_id);
    const st = d?.status || "ok";
    site.bays_total! += 1;
    if (st === "fault") site.bays_faulted! += 1;
    else if ((d?.sensors?.output_kw ?? 0) > 5) site.bays_charging! += 1;
    else site.bays_free! += 1;
    site.status = worstStatus([site.status, st === "watch" ? "warning" : st]);
    if (d?.open_case && !site.open_cases!.includes(d.open_case)) site.open_cases!.push(d.open_case);
  }
  const sites = [...by.values()];
  const cities = [...new Set(sites.map((s) => s.city))].map((name) => ({ name, lat: CITY_COORDS[name]?.[0] ?? 20, lon: CITY_COORDS[name]?.[1] ?? 78 }));
  return { cities, sites, depots: [] };
}

export function stageOf(c: Case) {
  if (c.status === "resolved") return "resolved";
  if (c.trigger === "fleet_watch") return "preventive · " + (c.recommended_check?.name || "inspect");
  const d = c.diagnoses?.[c.diagnoses.length - 1];
  const w = c.work_orders?.filter((x) => x.status !== "cancelled").slice(-1)[0];
  if (w) return `work order ${w.status} → ${w.assignee_name || w.assignee}`;
  if (d) return `diagnosis v${d.version} ${d.status}`;
  return "diagnosing…";
}

const SLA_H: Record<string, number> = { P1: 4, P2: 8, P3: 24 };
/** Incident rows from /api/state cases (fallback for /api/incidents). SLA due is estimated from the priority. */
export function incidentsFromState(state?: AppState, meta?: Meta): IncidentRow[] | undefined {
  if (!state) return undefined;
  const sys = new Map((meta?.systems || []).map((s) => [s.charger_id, s]));
  return state.cases.filter((c) => c.charger_id).map((c) => {
    const s = sys.get(c.charger_id);
    const d = c.diagnoses?.[c.diagnoses.length - 1];
    const w = c.work_orders?.filter((x) => x.status !== "cancelled").slice(-1)[0];
    const opened = c.timeline?.[0]?.ts || c.ts;
    const due = opened ? new Date(new Date(opened).getTime() + (SLA_H[c.priority] || 8) * 3600e3).toISOString() : undefined;
    return {
      case_id: c.case_id, charger_id: c.charger_id, site_id: s?.facility ? slug(s.facility) : undefined, site_name: s?.facility, city: s?.city,
      operator: c.operator || s?.operator, trigger: c.trigger, priority: c.priority, status: c.status, stage: stageOf(c), title: c.title, opened,
      sla_due: c.status === "resolved" ? undefined : due, sla_breached: !!due && c.status !== "resolved" && new Date(due).getTime() < Date.now(),
      owner: w?.assignee_name || w?.assignee, top_mode: d?.top_mode, top_confidence: d?.top_confidence, drivers_affected: undefined,
    };
  }).sort((a, b) => (b.opened || "").localeCompare(a.opened || ""));
}

/** Latest anomaly per charger x sensor from /api/state devices (fallback for /api/warnings). */
export function warningsFromState(state?: AppState, meta?: Meta): Warning[] | undefined {
  if (!state) return undefined;
  const sys = new Map((meta?.systems || []).map((s) => [s.charger_id, s]));
  const caseOf = new Map(state.cases.filter((c) => c.anomaly).map((c) => [c.charger_id, c.case_id]));
  const out: Warning[] = [];
  for (const d of state.devices as Device[]) {
    const latest = new Map<string, any>();
    for (const a of d.anomalies || []) latest.set(a.sensor, a);
    for (const a of latest.values()) {
      out.push({ charger_id: d.charger_id, site_name: sys.get(d.charger_id)?.facility, city: d.city, sensor: a.sensor, actual: a.actual, expected: a.expected,
        lower_bound: a.lower_bound, upper_bound: a.upper_bound, fc_12s: a.fc_12s, fc_24s: a.fc_24s, fc_40s: a.fc_40s, eta_to_limit_s: a.eta_to_limit_s,
        limit: a.limit, unit: a.sensor?.includes("temp") ? "°C" : a.sensor === "fan_rpm" ? "rpm" : a.sensor === "output_kw" ? "kW" : "", ts: a.ts || a.detected_at, case_id: d.open_case || caseOf.get(d.charger_id) || null });
    }
  }
  return out.sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
}

/** Work orders from /api/state cases (fallback for /api/workorders). */
export function workOrdersFromState(state?: AppState, meta?: Meta): WorkOrder[] | undefined {
  if (!state) return undefined;
  const sys = new Map((meta?.systems || []).map((s) => [s.charger_id, s]));
  return state.cases.flatMap((c) => (c.work_orders || []).map((w) => ({
    ...w, charger_id: c.charger_id, site_name: sys.get(c.charger_id)?.facility, city: sys.get(c.charger_id)?.city, priority: c.priority, created: w.ts,
    parts: (c.parts || []).filter((p) => p.status === "reserved"),
  })));
}

/** Agent traces from /api/state (fallback for /api/runs). */
export const runsFromState = (state?: AppState): Trace[] | undefined => (state ? [...state.traces].reverse() : undefined);
