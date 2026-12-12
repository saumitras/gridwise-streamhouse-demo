import type { IconName } from "./components/Icons";

export interface NavItem { path: string; label: string; icon: IconName; title: string; subtitle: string; external?: boolean }
export interface NavGroup { label: string; admin?: boolean; items: NavItem[] }

// The console's left-nav sections and pages.
export const NAV: NavGroup[] = [
  { label: "Overview", items: [
    { path: "/", label: "Command center", icon: "home", title: "Command center", subtitle: "Uptime, incidents, drivers and agents across the network, live" },
  ] },
  { label: "Operate", items: [
    { path: "/network", label: "Network", icon: "network", title: "Network", subtitle: "Sites, chargers and bays on the map" },
    { path: "/incidents", label: "Incidents", icon: "incident", title: "Incidents", subtitle: "Cases opened by Sentinel, Flink ML early warnings, screen photos and Fleet-watch" },
    { path: "/warnings", label: "Early warnings", icon: "warning", title: "Early warnings", subtitle: "Flink ML_DETECT_ANOMALIES and ML_FORECAST per charger and sensor" },
    { path: "/drivers", label: "Driver recovery", icon: "driver", title: "Driver recovery", subtitle: "Drivers at risk, offers from the recovery agent, live re-check on Lightning Tables" },
    { path: "/field", label: "Field service", icon: "field", title: "Field service", subtitle: "Work orders and the technician roster" },
    { path: "/parts", label: "Parts & depots", icon: "parts", title: "Parts & depots", subtitle: "Stock per depot and reservations per case" },
  ] },
  { label: "Intelligence", items: [
    { path: "/agents", label: "Agents", icon: "agents", title: "Agents", subtitle: "Every Claude agent, Flink Streaming Agent, Flink SQL and ML job, and rule" },
    { path: "/runs", label: "Agent runs", icon: "runs", title: "Agent runs", subtitle: "The glass box: every model turn and tool call" },
    { path: "/copilot", label: "Copilot", icon: "copilot", title: "Copilot", subtitle: "Ask the network in plain language, answered through the Real-Time Context Engine" },
    { path: "/knowledge", label: "Knowledge", icon: "book", title: "Knowledge", subtitle: "Error codes, failure modes, checks, fixes, bulletins and lessons" },
    { path: "/policies", label: "Rules & policies", icon: "policy", title: "Rules & policies", subtitle: "Routing threshold, Sentinel rule, anomaly thresholds and human approvals" },
    { path: "/models", label: "Models & calibration", icon: "model", title: "Models & calibration", subtitle: "Calibration versions and scoring weights" },
  ] },
  { label: "Analytics", items: [
    { path: "/reliability", label: "Reliability", icon: "reliability", title: "Reliability", subtitle: "Uptime, incidents and MTTR by model, batch, firmware and site" },
    { path: "/impact", label: "Business impact", icon: "impact", title: "Business impact", subtitle: "Revenue protected, sessions saved, credits and truck rolls avoided" },
    { path: "/lakehouse", label: "Lakehouse", icon: "lake", title: "Lakehouse · Tableflow", subtitle: "Flink snapshot queries over the Iceberg tables Tableflow keeps for each topic" },
    { path: "/reports", label: "Reports", icon: "report", title: "Reports", subtitle: "Weekly operator report and SLA evidence" },
  ] },
  { label: "Data", admin: true, items: [
    { path: "/data/topics", label: "Live topics", icon: "topics", title: "Live topics", subtitle: "Every message on the Kafka topics, human-readable" },
    { path: "/data/explorer", label: "Data explorer", icon: "database", title: "Data explorer", subtitle: "Source records and parsed data" },
    { path: "/data/streamhouse", label: "Streamhouse health", icon: "health", title: "Streamhouse health", subtitle: "Kafka, Flink statements, Lightning Tables, Tableflow and the Context Engine" },
  ] },
  { label: "Admin", admin: true, items: [
    { path: "/admin/tenants", label: "Tenants", icon: "tenants", title: "Tenants", subtitle: "Charge point operators and their data isolation" },
    { path: "/admin/users", label: "Users & roles", icon: "users", title: "Users & roles", subtitle: "People, roles and tenants" },
    { path: "/admin/audit", label: "Audit log", icon: "audit", title: "Audit log", subtitle: "Every action by agents, people and the system" },
    { path: "/admin/simulation", label: "Simulation", icon: "sim", title: "Simulation", subtitle: "Scenario injection, screen photos and reset" },
  ] },
];

export const ALL_ITEMS = NAV.flatMap((g) => g.items);

/** Best nav match for a pathname (longest prefix). */
export function navFor(pathname: string): NavItem | undefined {
  let best: NavItem | undefined;
  for (const it of ALL_ITEMS) {
    const hit = it.path === "/" ? pathname === "/" : pathname === it.path || pathname.startsWith(it.path + "/");
    if (hit && (!best || it.path.length > best.path.length)) best = it;
  }
  return best;
}
