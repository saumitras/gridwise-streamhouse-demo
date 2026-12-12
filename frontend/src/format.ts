// Small formatting helpers shared by every page.
export const pct = (x: number | null | undefined, digits = 0) =>
  x == null || Number.isNaN(+x) ? "–" : `${(x * 100).toFixed(digits)}%`;
export const pct100 = (x: number | null | undefined, digits = 1) => (x == null ? "–" : `${(+x).toFixed(digits)}%`);
export const hhmmss = (ts?: string | number | null) =>
  ts ? new Date(ts).toLocaleTimeString([], { hour12: false }) : "";
export const dateTime = (ts?: string | number | null) =>
  ts ? new Date(ts).toLocaleString([], { hour12: false, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–";
export const inr = (x?: number | null) => (x == null ? "–" : `₹${Math.round(x).toLocaleString("en-IN")}`);
export const num = (x?: number | null, digits = 0) => (x == null ? "–" : (+x).toLocaleString("en-IN", { maximumFractionDigits: digits }));
export const fixed = (x?: number | null, digits = 1) => (x == null || Number.isNaN(+x) ? "–" : (+x).toFixed(digits));
export function secs(x?: number | null) {
  if (x == null) return "–";
  if (x < 120) return `${Math.round(x)} s`;
  if (x < 7200) return `${(x / 60).toFixed(1)} min`;
  return `${(x / 3600).toFixed(1)} h`;
}
export function ago(ts?: string | number | null) {
  if (!ts) return "–";
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
/** mm:ss countdown, negative when overdue. */
export function countdown(due?: string | null, now = Date.now()) {
  if (!due) return { text: "–", breached: false, ms: 0 };
  const ms = new Date(due).getTime() - now;
  const a = Math.abs(ms) / 1000;
  const h = Math.floor(a / 3600), m = Math.floor((a % 3600) / 60), s = Math.floor(a % 60);
  const t = h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(s).padStart(2, "0")}`;
  return { text: ms < 0 ? `-${t}` : t, breached: ms < 0, ms };
}
export const titleCase = (s?: string | null) => (s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export const human = (s?: string | null) => (s || "").replace(/_/g, " ");
