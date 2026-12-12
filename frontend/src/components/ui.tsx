import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ApiError } from "../api";

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

// ------------------------------------------------------------------ cards
export function Card({ title, sub, right, children, className, bodyClass, pad = true }: {
  title?: ReactNode; sub?: ReactNode; right?: ReactNode; children?: ReactNode; className?: string; bodyClass?: string; pad?: boolean;
}) {
  return (
    <section className={cx("min-w-0 rounded-card border border-line bg-white shadow-card", className)}>
      {(title || right) && (
        <header className="flex items-center justify-between gap-3 border-b border-line/70 px-4 pt-3.5 pb-3">
          <div className="min-w-0">
            {title && <h2 className="m-0 truncate text-[15px] font-semibold tracking-tight">{title}</h2>}
            {sub && <p className="m-0 truncate text-[12.5px] text-mute">{sub}</p>}
          </div>
          {right && <div className="flex flex-none items-center gap-2">{right}</div>}
        </header>
      )}
      <div className={cx(pad && "px-4 py-3", bodyClass)}>{children}</div>
    </section>
  );
}

/** Smaller inner card (used inside the case detail, drawers). */
export function SubCard({ title, sub, children, className }: { title?: ReactNode; sub?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("mb-3 rounded-xl border border-line bg-white px-3.5 py-3", className)}>
      {title && (
        <h4 className="m-0 mb-2 flex items-baseline justify-between gap-2 text-[13.5px] font-semibold">
          <span>{title}</span>
          {sub && <span className="text-[12px] font-normal text-mute">{sub}</span>}
        </h4>
      )}
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ chips, badges
type Tone = "teal" | "red" | "amber" | "violet" | "green" | "gray" | "blue" | "ion";
const TONE: Record<Tone, string> = {
  teal: "bg-teal-50 text-teal-d border-teal-100",
  red: "bg-red-50 text-red border-red-100",
  amber: "bg-amber-50 text-amber border-amber-100",
  violet: "bg-violet-50 text-violet border-violet-100",
  green: "bg-green-50 text-green border-green-100",
  gray: "bg-soft text-mute border-line",
  blue: "bg-blue-50 text-blue border-[#cfdcf6]",
  ion: "bg-ion-50 text-ion border-ion-100",
};
export function Badge({ tone = "gray", children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-px text-[11px] font-medium", TONE[tone], className)}>{children}</span>;
}
export function Chip({ children, title, tone }: { children: ReactNode; title?: string; tone?: "cloud" | "lt" | "live" }) {
  const t = tone === "cloud" ? "bg-teal-50 border-teal-100" : tone === "lt" ? "bg-teal-50 border-teal-100" : "bg-white border-line2";
  return <span title={title} className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wide text-mute", t)}>{children}</span>;
}
export function PriorityBadge({ p }: { p?: string }) {
  const tone: Tone = p === "P1" ? "red" : p === "P2" ? "amber" : "violet";
  return <Badge tone={tone}>{p || "–"}</Badge>;
}
const STATUS_TONE: Record<string, Tone> = {
  ok: "green", available: "green", approved: "teal", done: "green", resolved: "green", booked: "green", confirmed: "green", connected: "green", running: "green", RUNNING: "green", active: "green", completed: "green",
  warning: "amber", anomaly: "amber", draft: "amber", proposed: "amber", offered: "amber", selected: "blue", reserved: "blue", "en route": "blue", en_route: "blue", accepted: "blue", charging: "ion", preventive: "violet", watch: "violet", swapped: "amber", pending: "amber", degraded: "amber",
  fault: "red", faulted: "red", open: "red", breached: "red", failed: "red", FAILED: "red", error: "red", at_risk: "red", HIGH: "red", expired: "gray", offline: "gray", cancelled: "gray", MEDIUM: "amber", disconnected: "gray", stopped: "gray",
};
export function StatusBadge({ s, label }: { s?: string | null; label?: string }) {
  return <Badge tone={STATUS_TONE[s || ""] || "gray"}>{label ?? (s || "–").replace(/_/g, " ")}</Badge>;
}
export const toneOf = (s?: string) => STATUS_TONE[s || ""] || "gray";
export const DOT: Record<string, string> = { green: "bg-green", amber: "bg-amberb", red: "bg-red", violet: "bg-violet", teal: "bg-teal", blue: "bg-blue", ion: "bg-ion-bar", gray: "bg-dim" };
export function Dot({ tone = "gray", live }: { tone?: string; live?: boolean }) {
  return <span className={cx("inline-block h-2 w-2 flex-none rounded-full", DOT[tone] || DOT.gray, live && "live-dot")} />;
}

// ------------------------------------------------------------------ KPI
export function Kpi({ value, label, tone, hint, sub }: { value: ReactNode; label: ReactNode; tone?: "teal" | "red" | "violet" | "amber" | "green" | "ion"; hint?: string; sub?: ReactNode }) {
  const c = tone === "teal" ? "text-teal" : tone === "red" ? "text-red" : tone === "violet" ? "text-violet" : tone === "amber" ? "text-amber" : tone === "green" ? "text-green" : tone === "ion" ? "text-ion" : "";
  return (
    <div title={hint} className="min-w-0 rounded-card border border-line bg-white px-4 py-3 shadow-card">
      <div className="mb-1 truncate font-mono text-[10.5px] uppercase tracking-[.08em] text-mute">{label}</div>
      <div className={cx("whitespace-nowrap text-[24px] font-semibold tracking-tight", c)}>{value}</div>
      {sub && <div className="truncate text-[11px] text-dim">{sub}</div>}
    </div>
  );
}
export const Unit = ({ children }: { children: ReactNode }) => <small className="ml-0.5 text-[12px] font-medium text-mute">{children}</small>;

// ------------------------------------------------------------------ empty and unavailable states
export function Empty({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center text-[13px] text-dim">{icon}{children}</div>;
}
export function NotAvailable({ endpoint, children }: { endpoint: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
      <div className="grid h-10 w-10 place-items-center rounded-full bg-soft text-dim">
        <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.2 1.4" /></svg>
      </div>
      <div className="text-[13.5px] font-medium text-ink">Not available yet</div>
      <div className="max-w-md text-[12.5px] text-mute">
        {children ?? <>The backend endpoint <code className="font-mono text-[12px]">{endpoint}</code> is being built. This view fills in automatically once it answers.</>}
      </div>
    </div>
  );
}
export function Loading({ label = "Loading…" }: { label?: string }) {
  return <div className="flex items-center gap-2 px-4 py-8 text-[13px] text-dim"><Spinner />{label}</div>;
}
export function Spinner({ size = 14 }: { size?: number }) {
  return <svg className="animate-spin" width={size} height={size} viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity=".2" strokeWidth="2" /><path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>;
}

/**
 * Renders a query: loading, "not available yet" (404 / missing endpoint), error, or the children with data.
 * Keeps showing old data when a refetch fails.
 */
export function Q<T>({ q, endpoint, children, empty, fallback }: {
  q: UseQueryResult<T, ApiError>; endpoint: string; children: (d: T) => ReactNode; empty?: (d: T) => boolean; fallback?: ReactNode;
}) {
  if (q.data !== undefined) {
    if (empty && empty(q.data)) return <Empty>Nothing here right now.</Empty>;
    return <>{children(q.data)}</>;
  }
  if (q.error) {
    if (q.error.notAvailable) return fallback !== undefined ? <>{fallback}</> : <NotAvailable endpoint={endpoint} />;
    return <Empty>Could not load {endpoint}: {q.error.message}</Empty>;
  }
  return <Loading />;
}

// ------------------------------------------------------------------ small controls
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <div className="inline-flex gap-0.5 rounded-[11px] bg-[#f0f0ee] p-[3px]">
      {items.map((it) => (
        <button key={it.value} onClick={() => onChange(it.value)}
          className={cx("cursor-pointer rounded-lg border-0 px-3 py-1 text-[13px]", value === it.value ? "bg-white font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "bg-transparent text-mute hover:text-ink")}>
          {it.label}
        </button>
      ))}
    </div>
  );
}
export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 whitespace-nowrap text-[12.5px] text-mute">
      <input type="checkbox" className="hidden" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={cx("relative h-[20px] w-[36px] rounded-full border transition-colors", checked ? "border-ink bg-ink" : "border-line2 bg-[#ececea]")}>
        <span className={cx("absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-all", checked ? "left-[18px]" : "left-[2px]")} />
      </span>
      {label}
    </label>
  );
}
export function Bar({ value, max = 1, tone = "teal", h = 6 }: { value: number; max?: number; tone?: string; h?: number }) {
  const w = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return <div className="relative w-full overflow-hidden rounded-full bg-[#ececea]" style={{ height: h }}><div className={cx("absolute inset-y-0 left-0 rounded-full", DOT[tone] || "bg-teal")} style={{ width: `${w}%` }} /></div>;
}
export const Mono = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cx("font-mono text-[12px]", className)}>{children}</span>;
export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="mt-5 mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[.08em] text-mute first:mt-0">{children}</h3>;
}
export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[12.5px]">
      <span className="font-mono text-[10.5px] uppercase tracking-[.08em] text-mute">{label}</span>
      {children}
      {hint && <span className="text-[11.5px] text-dim">{hint}</span>}
    </label>
  );
}
/** Scrollable table container with sticky header. */
export function TableWrap({ children, max = "70vh", className }: { children: ReactNode; max?: string; className?: string }) {
  return <div className={cx("overflow-auto", className)} style={{ maxHeight: max }}>{children}</div>;
}
