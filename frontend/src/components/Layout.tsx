import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { NAV, navFor } from "../nav";
import { Icon } from "./Icons";
import { ErrorBoundary } from "./ErrorBoundary";
import { Chip, cx } from "./ui";
import { useApi, useAppState, useLive, useMeta, useTenants } from "../hooks";
import { useTenant } from "../context/tenant";
import { usePageMetaValue } from "../context/page";
import { useToast } from "../context/toast";
import { useTopic } from "../context/stream";
import { post } from "../api";
import { useNavigate } from "react-router-dom";

const LS_COLLAPSED = "cf.nav.collapsed";
const LS_ADMIN = "cf.nav.admin";

export function Layout() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(LS_COLLAPSED) === "1");
  useEffect(() => localStorage.setItem(LS_COLLAPSED, collapsed ? "1" : "0"), [collapsed]);
  const loc = useLocation();
  useEffect(() => { document.querySelector("main")?.scrollTo({ top: 0 }); }, [loc.pathname]);
  return (
    <div className="flex h-full gap-2 p-2">
      <Sidebar collapsed={collapsed} setCollapsed={setCollapsed} />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-line bg-white shadow-card">
        <TopBar />
        <main className="canvas min-h-0 flex-1 overflow-auto px-6 pt-5 pb-10">
          <ErrorBoundary resetKey={loc.pathname}><Outlet /></ErrorBoundary>
        </main>
      </div>
      <LiveNotifications />
    </div>
  );
}

// ------------------------------------------------------------------ sidebar
function useNavCounts(): Record<string, number> {
  const { data: state } = useAppState();
  const { data: drivers } = useApi<{ counts: { at_risk: number; offered: number; selected: number } }>("/api/drivers/at-risk", { interval: 5000 });
  const cases = state?.cases || [];
  const open = cases.filter((c) => c.charger_id && c.status !== "resolved" && c.trigger !== "fleet_watch").length;
  const warn = (state?.devices || []).filter((d) => d.status === "anomaly").length;
  const dr = drivers?.counts ? drivers.counts.at_risk + drivers.counts.offered + drivers.counts.selected : 0;
  return { "/incidents": open, "/warnings": warn, "/drivers": dr };
}

function Sidebar({ collapsed, setCollapsed }: { collapsed: boolean; setCollapsed: (v: boolean) => void }) {
  const [admin, setAdmin] = useState(() => localStorage.getItem(LS_ADMIN) === "1");
  useEffect(() => localStorage.setItem(LS_ADMIN, admin ? "1" : "0"), [admin]);
  const loc = useLocation();
  const counts = useNavCounts();
  const inAdminRoute = NAV.some((g) => g.admin && g.items.some((it) => loc.pathname.startsWith(it.path)));
  const groups = NAV.filter((g) => !g.admin || admin || inAdminRoute);
  return (
    <aside className={cx("no-print flex h-full flex-none flex-col transition-[width] duration-150", collapsed ? "w-[60px]" : "w-[244px]")}>
      <div className={cx("relative flex items-center gap-2.5 px-3 pt-3 pb-3", collapsed && "justify-center px-0")}>
        <Link to="/" title="Home: Command center" className={cx("flex min-w-0 items-center gap-2.5 text-ink no-underline", !collapsed && "flex-1")}>
          <div className="grid h-8 w-8 flex-none place-items-center rounded-[9px] bg-teal text-white"><Icon name="bolt" size={17} strokeWidth={1.9} /></div>
          {!collapsed && (
            <div className="min-w-0 flex-1 leading-tight">
              {/* the collapse button sits beside the name only, so the subtitle can use the full width */}
              <div className="pr-9 text-[17px] font-semibold tracking-tight">GridWise</div>
              <div className="truncate text-[11px] text-mute">Confluent Streamhouse Demo</div>
            </div>
          )}
        </Link>
        {!collapsed && (
          <button className="btn ghost sm absolute right-2 top-1.5 !px-1.5 text-mute" title="Collapse menu" onClick={() => setCollapsed(true)}><Icon name="collapse" /></button>
        )}
      </div>
      {!collapsed && <TenantSwitcher />}
      <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {groups.map((g, gi) => (
          <div key={g.label} className={cx(gi > 0 && "mt-4")}>
            {!collapsed
              ? gi > 0 && <div className="flex items-center gap-1 px-3 pb-1.5 text-[13px] text-mute">{g.label}<Icon name="chevron" size={12} /></div>
              : gi > 0 && <div className="mx-3 mb-2 border-t border-line" />}
            {g.items.map((it) => (
              <NavLink key={it.path} to={it.path} end={it.path === "/"} title={collapsed ? it.label : undefined}
                className={({ isActive }) => cx("mb-0.5 flex items-center gap-3 rounded-[10px] px-3 py-[7px] text-[14px] no-underline transition-colors",
                  collapsed && "justify-center px-0",
                  isActive ? "bg-[#e9e9e6] font-medium text-ink" : "text-ink/85 hover:bg-[#ececea]")}>
                <Icon name={it.icon} className="text-ink/70" />
                {!collapsed && <span className="min-w-0 flex-1 truncate">{it.label}</span>}
                {!collapsed && counts[it.path] > 0 && (
                  <span className="min-w-[22px] rounded-md bg-red px-1.5 text-center font-mono text-[11px] font-medium leading-[18px] text-white">{counts[it.path]}</span>
                )}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="px-1.5 pb-1">
        {!collapsed && <UptimeMeter />}
        {!collapsed && (
          <label className="mb-1 flex cursor-pointer items-center justify-between rounded-lg px-3 py-1.5 text-[12.5px] text-mute hover:bg-[#ececea]">
            <span className="flex items-center gap-2"><Icon name="shield" size={14} />Admin pages</span>
            <input type="checkbox" className="hidden" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
            <span className={cx("relative h-[18px] w-[32px] rounded-full transition-colors", admin ? "bg-ink" : "bg-line2")}>
              <span className={cx("absolute top-[3px] h-3 w-3 rounded-full bg-white shadow transition-all", admin ? "left-[17px]" : "left-[3px]")} />
            </span>
          </label>
        )}
        <div className={cx("flex items-center gap-2.5 px-2 py-2", collapsed && "flex-col")}>
          <div className="relative flex-none" title="Ops manager · Voltara">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-[#f3d9c9] text-[12px] font-semibold text-[#8a3a12]">OM</div>
            <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-[#f3f3f2] bg-green" />
          </div>
          {!collapsed && <div className="min-w-0 flex-1 truncate leading-tight"><div className="text-[13.5px] font-medium">Ops manager</div><div className="text-[12px] text-mute">Network operations</div></div>}
          {collapsed && <button className="btn ghost sm !px-1.5" title="Expand menu" onClick={() => setCollapsed(false)}><Icon name="expand" /></button>}
        </div>
      </div>
    </aside>
  );
}

function UptimeMeter() {
  const { data } = useApi<{ kpis: { uptime_pct: number; sla_pct: number; chargers_down: number; chargers_total: number } }>("/api/overview", { interval: 8000, tenant: true });
  const k = data?.kpis;
  const pct = k ? Math.max(0, Math.min(100, ((k.uptime_pct - 90) / 10) * 100)) : 0;
  return (
    <div className="mx-1 mb-2 rounded-xl border border-line bg-white px-3 py-2.5">
      <div className="flex items-baseline justify-between">
        <span className="text-[12.5px] font-semibold">Uptime</span>
        <span className="font-mono text-[11px] text-mute">{k ? `${k.uptime_pct.toFixed(2)} / ${k.sla_pct}` : "–"}</span>
      </div>
      <div className="mt-2 h-[5px] overflow-hidden rounded-full bg-[#ececea]"><div className="h-full rounded-full bg-teal transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
      {k && <div className="mt-1.5 font-mono text-[10.5px] text-dim">{k.chargers_down} OF {k.chargers_total} CHARGERS DOWN</div>}
    </div>
  );
}

function TenantSwitcher() {
  const { tenant, setTenant } = useTenant();
  const { data: meta } = useMeta();
  const { data: tenants } = useTenants();
  const opts = tenants?.length
    ? tenants.map((t) => ({ id: t.id, name: t.name, sites: t.sites, chargers: t.chargers }))
    : Object.entries(meta?.tenants || {}).map(([id, t]) => ({ id, name: t.name, sites: undefined, chargers: undefined }));
  const cur = opts.find((o) => o.id === tenant);
  const name = cur?.name || "All operators";
  const sub = cur ? `${cur.sites ?? "–"} SITES · ${cur.chargers ?? "–"} CHARGERS` : `${opts.length} OPERATORS · ${opts.reduce((a, o) => a + (o.chargers || 0), 0) || "–"} CHARGERS`;
  return (
    <div className="px-1.5 pb-3">
      <label className="relative flex cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-white px-2.5 py-2 shadow-card hover:border-line2">
        <div className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-ink text-[13px] font-semibold text-white">{name.slice(0, 1)}</div>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[13.5px] font-semibold">{name}</div>
          <div className="truncate font-mono text-[10px] tracking-wide text-mute">{sub}</div>
        </div>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="flex-none text-mute"><path d="M5 6l3-3 3 3M5 10l3 3 3-3" /></svg>
        <select className="absolute inset-0 cursor-pointer opacity-0" value={tenant} onChange={(e) => setTenant(e.target.value)} aria-label="Operator">
          <option value="">All operators</option>
          {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ top bar
function TopBar() {
  const loc = useLocation();
  const item = navFor(loc.pathname);
  const group = NAV.find((g) => g.items.some((it) => it === item));
  const pm = usePageMetaValue();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { data: live } = useLive();
  const rate = Object.values(state?.rates || {}).reduce((a, b) => a + b, 0);
  const label = meta?.bus?.label || "";
  const cloud = label.includes("Confluent");
  const ltAvg = live?.lightning?.stats?.avg_ms ?? meta?.lightning?.avg_ms;
  const ltOn = live?.lightning?.enabled ?? meta?.lightning?.enabled;
  const title = pm.title ?? item?.title ?? "GridWise";
  return (
    <header className="no-print flex flex-none items-center gap-4 border-b border-line bg-white px-6 py-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {group && <span className="hidden flex-none text-[15px] text-mute sm:inline">{group.label}</span>}
        {group && <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="hidden flex-none text-dim sm:inline"><path d="M6 4l4 4-4 4" /></svg>}
        <div className="min-w-[180px]">
          <h1 className="m-0 truncate text-[20px] font-semibold leading-tight tracking-tight">{title}</h1>
          {(pm.subtitle ?? item?.subtitle) && <p className="m-0 truncate text-[12px] text-mute">{pm.subtitle ?? item?.subtitle}</p>}
        </div>
      </div>
      <div className="hidden flex-none flex-wrap items-center justify-end gap-1.5 xl:flex">
        <Chip title={label}><span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-green" /><b className="font-medium text-ink">LIVE</b>{cloud && <span>· ap-south-1</span>}</Chip>
        <span className="hidden 2xl:inline-flex"><Chip title="Messages per second, all topics"><b className="font-medium text-ink">{rate.toFixed(1)}</b> MSG/S</Chip></span>
        {ltOn && <Chip title="Lightning Tables SQL API: average query latency">⚡ LIGHTNING <b className="font-medium text-teal-d">{ltAvg ?? "–"} MS</b></Chip>}
        {live?.rtce && <span className="hidden 2xl:inline-flex"><Chip title="Calls from the agents to Confluent's Real-Time Context Engine (MCP)">CONTEXT ENGINE <b className="font-medium text-ink">{live.rtce.calls}</b></Chip></span>}
      </div>
      <InjectFault />
    </header>
  );
}

function InjectFault() {
  const { data: meta } = useMeta();
  const toast = useToast();
  const [sc, setSc] = useState("");
  const [busy, setBusy] = useState(false);
  const entries = Object.entries(meta?.scenarios || {});
  const value = sc || entries[0]?.[0] || "";
  const go = async () => {
    if (!value) return;
    setBusy(true);
    try {
      const r = await post<{ label: string; expect: string }>("/api/inject", { scenario: value });
      toast(<><b>Fault injected:</b> {r.label}<br /><span className="text-[12px] text-mute">Expect: {r.expect}</span></>, "warn");
    } catch (e) { toast(`Inject failed: ${(e as Error).message}`, "error"); }
    setBusy(false);
  };
  return (
    <div className="flex flex-none items-center gap-2">
      <select className="select max-w-[200px]" value={value} onChange={(e) => setSc(e.target.value)} title={meta?.scenarios?.[value]?.expect}>
        {entries.map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </select>
      <button className="btn primary !px-4" disabled={busy || !value} onClick={go}><Icon name="bolt" size={14} />Inject fault</button>
    </div>
  );
}

// ------------------------------------------------------------------ toasts for new cases, and query invalidation on events
function LiveNotifications() {
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();
  const seen = useState(() => new Set<string>())[0];
  useTopic("cases", ({ m }) => {
    const key = `${m.case_id}|${m.trigger}`;
    if (seen.has(key) || m.trigger === "fleet_watch") return;
    seen.add(key);
    const open = <button className="link ml-1 border-0 bg-transparent p-0 text-[12.5px]" onClick={() => nav(`/incidents/${encodeURIComponent(m.case_id)}`)}>Open</button>;
    if (m.trigger === "anomaly") toast(<><b>{m.case_id}</b> early warning on {m.charger_id}: Flink ML flagged {m.anomaly?.sensor || "a sensor"} before any fault code {open}</>, "warn");
    else if (m.trigger === "anomaly+sentinel") toast(<><b>{m.case_id}</b>: fault codes arrived {m.lead_s ?? "?"} s after the early warning {open}</>, "error");
    else toast(<><b>{m.case_id}</b> opened by {m.trigger === "screen_photo" ? "a screen photo" : "Sentinel"} on {m.charger_id} {open}</>, "error");
  });
  // refresh lists quickly when the agents publish something (throttled)
  const last = useState(() => ({ t: 0 }))[0];
  useTopic(["cases", "diagnoses", "critiques", "work_orders", "parts_reservations", "check_results", "resolutions", "lessons", "driver_offers", "reservations"], () => {
    const now = Date.now();
    if (now - last.t < 1200) return;
    last.t = now;
    setTimeout(() => qc.invalidateQueries({ predicate: (q) => {
      const k = String(q.queryKey[0] || "");
      return /^\/api\/(state|case\/|incidents|overview|impact|workorders|parts|drivers|driver\/|kb|warnings)/.test(k);
    } }), 300);
  });
  return null;
}
