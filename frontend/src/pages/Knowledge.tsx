import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Badge, Card, Empty, Loading, NotAvailable, StatusBadge, TableWrap, Tabs } from "../components/ui";
import { FallbackNote } from "../components/FallbackNote";
import { useAppState, useKb, useMeta } from "../hooks";
import { matchTenant, useTenant } from "../context/tenant";
import { useToast } from "../context/toast";
import { useQueryClient } from "@tanstack/react-query";
import { post } from "../api";
import type { Lesson, Rec } from "../types";

type TabKey = "codes" | "modes" | "checks" | "fixes" | "bulletins" | "lessons";

function SevTag({ sev }: { sev?: string }) {
  if (!sev) return <span className="text-dim">–</span>;
  return <span className={"tag " + sev[0]}>{sev}</span>;
}

function matches(r: Rec, q: string) {
  if (!q) return true;
  return JSON.stringify(r).toLowerCase().includes(q.toLowerCase());
}

/** Generic dense table for rows whose columns are not known in advance. */
function GenericTable({ rows, prefer }: { rows: Rec[]; prefer?: string[] }) {
  const cols = useMemo(() => {
    const seen: string[] = [];
    for (const p of prefer || []) if (rows.some((r) => r[p] !== undefined)) seen.push(p);
    for (const r of rows) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
    return seen.slice(0, 8);
  }, [rows, prefer]);
  if (!rows.length) return <Empty>Nothing here.</Empty>;
  return (
    <TableWrap>
      <table className="tbl">
        <thead><tr>{cols.map((c) => <th key={c}>{c.replace(/_/g, " ")}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => <td key={c} className={c.endsWith("_id") || c === "code" || c === "mode" ? "font-mono text-[12px]" : ""}>{cell(r[c])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
function cell(v: any): ReactNode {
  if (v == null || v === "") return <span className="text-dim">–</span>;
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ");
  if (typeof v === "object") return <span className="font-mono text-[11px]">{JSON.stringify(v)}</span>;
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

export default function Knowledge() {
  const [tab, setTab] = useState<TabKey>("codes");
  const [q, setQ] = useState("");
  const kb = useKb();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { tenant } = useTenant();
  const fallback = !kb.data && !!kb.error?.notAvailable;

  const codes: Rec[] | undefined = kb.data?.codes ?? (fallback ? Object.values(meta?.kb || {}) : undefined);
  const modes: Rec[] | undefined = kb.data?.modes ?? (fallback && meta ? Object.entries(meta.modes).map(([mode, name]) => ({ mode, name })) : undefined);
  const checks: Rec[] | undefined = kb.data?.checks ?? (fallback ? Object.values(meta?.checks || {}) : undefined);
  const lessons: Lesson[] | undefined = (kb.data?.lessons ?? (fallback ? state?.lessons : undefined))?.filter((l) => matchTenant(tenant, l));
  const fixes = kb.data?.fixes;
  const bulletins = kb.data?.bulletins;

  const count = (xs?: unknown[]) => (xs ? ` (${xs.length})` : "");
  const loading = !kb.data && !kb.error;

  return (
    <div className="flex flex-col gap-3">
      <FallbackNote endpoint="/api/kb" show={fallback} />
      <Card
        title={
          <Tabs<TabKey> value={tab} onChange={setTab} items={[
            { value: "codes", label: `Error codes${count(codes)}` },
            { value: "modes", label: `Failure modes${count(modes)}` },
            { value: "checks", label: `Checks${count(checks)}` },
            { value: "fixes", label: `Fixes${count(fixes)}` },
            { value: "bulletins", label: `Bulletins${count(bulletins)}` },
            { value: "lessons", label: `Lessons${count(lessons)}` },
          ]} />
        }
        right={<input className="input w-[240px]" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />}
        pad={false}
      >
        {loading ? <Loading /> : (
          <>
            {tab === "codes" && (codes ? <CodesTable rows={codes.filter((r) => matches(r, q))} /> : <NotAvailable endpoint="/api/kb" />)}
            {tab === "modes" && (modes ? <ModesTable rows={modes.filter((r) => matches(r, q))} /> : <NotAvailable endpoint="/api/kb" />)}
            {tab === "checks" && (checks ? <ChecksTable rows={checks.filter((r) => matches(r, q))} modes={meta?.modes || {}} /> : <NotAvailable endpoint="/api/kb" />)}
            {tab === "fixes" && (fixes ? <GenericTable rows={fixes.filter((r) => matches(r, q))} prefer={["fix_id", "mode", "name", "description", "minutes", "parts"]} /> : <NotAvailable endpoint="/api/kb" />)}
            {tab === "bulletins" && (bulletins ? <GenericTable rows={bulletins.filter((r) => matches(r, q))} prefer={["bulletin_id", "id", "title", "manufacturer", "model", "firmware", "issued", "summary"]} /> : <NotAvailable endpoint="/api/kb" />)}
            {tab === "lessons" && (lessons ? <Lessons rows={lessons.filter((r) => matches(r, q))} /> : <NotAvailable endpoint="/api/kb" />)}
          </>
        )}
      </Card>
    </div>
  );
}

function CodesTable({ rows }: { rows: Rec[] }) {
  if (!rows.length) return <Empty>No matching codes.</Empty>;
  return (
    <TableWrap>
      <table className="tbl">
        <thead><tr><th>Code</th><th>Severity</th><th>Subsystem</th><th>OCPP</th><th>Meaning</th><th>What to do</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code}>
              <td className="font-mono text-[12px] font-semibold">{r.code}</td>
              <td><SevTag sev={r.severity} /></td>
              <td>{r.subsystem || "–"}</td>
              <td className="font-mono text-[11.5px] text-mute">{r.ocpp_error || r.ocpp || "–"}</td>
              <td className="max-w-[360px]">{r.meaning || "–"}</td>
              <td className="max-w-[360px] text-mute">{r.action || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function ModesTable({ rows }: { rows: Rec[] }) {
  if (!rows.length) return <Empty>No matching failure modes.</Empty>;
  return (
    <TableWrap>
      <table className="tbl">
        <thead><tr><th>Mode</th><th>Name</th><th>Description</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.mode}>
              <td className="font-mono text-[12px] font-semibold">{r.mode}</td>
              <td className="font-medium">{r.name}</td>
              <td className="text-mute">{r.description || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function ChecksTable({ rows, modes }: { rows: Rec[]; modes: Record<string, string> }) {
  if (!rows.length) return <Empty>No matching checks.</Empty>;
  const m = (x?: string) => (x ? <span title={modes[x]}><Badge tone="gray">{x}</Badge> <span className="text-[12px] text-mute">{modes[x] || ""}</span></span> : <span className="text-dim">–</span>);
  return (
    <TableWrap>
      <table className="tbl">
        <thead><tr><th>Check</th><th>Name</th><th>Confirms</th><th>Rules out</th><th className="num">Minutes</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.check_id}>
              <td className="font-mono text-[12px] font-semibold">{r.check_id}</td>
              <td>{r.name}</td>
              <td>{m(r.confirms)}</td>
              <td>{m(r.rules_out)}</td>
              <td className="num">{r.minutes ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function Lessons({ rows }: { rows: Lesson[] }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const { data: meta } = useMeta();
  const sorted = [...rows].sort((a, b) => (a.status === "proposed" ? -1 : 0) - (b.status === "proposed" ? -1 : 0) || (b.ts || "").localeCompare(a.ts || ""));
  if (!sorted.length) return <Empty>No lessons yet. Resolve a case and the Learning agent drafts one.</Empty>;
  const approve = async (id: string) => {
    setBusy(id);
    try {
      await post(`/api/lesson/${encodeURIComponent(id)}`, { status: "approved" });
      toast("Lesson approved: it now feeds score_causes for this tenant, and the case joins the similar-case library.", "ok");
      qc.invalidateQueries();
    } catch (e) { toast(`Approve failed: ${(e as Error).message}`, "error"); }
    setBusy(null);
  };
  return (
    <div className="grid grid-cols-1 gap-3 p-4 xl:grid-cols-2">
      {sorted.map((l) => (
        <div key={l.lesson_id} className={"rounded-xl border bg-white px-3.5 py-3 " + (l.status === "proposed" ? "border-amber-100 bg-amber-50/40" : "border-line")}>
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[12px] text-mute">
            <span className="font-mono font-semibold text-ink">{l.lesson_id}</span>
            <StatusBadge s={l.status} />
            {l.operator && <span>{meta?.tenants?.[l.operator]?.name || l.operator}</span>}
            {l.source_case && <span>from <Link className="link" to={`/incidents/${encodeURIComponent(l.source_case)}`}>{l.source_case}</Link></span>}
            {!l.source_case && l.source_issue && <span>from {l.source_issue}</span>}
            {l.approved_by && <span>· approved by {meta?.people?.[l.approved_by]?.name || l.approved_by}</span>}
          </div>
          <div className="text-[13px]">{l.text}</div>
          {!!l.covers?.length && (
            <div className="mt-2 flex flex-wrap gap-1">{l.covers.map((c) => <Badge key={c} tone="teal">{c}</Badge>)}</div>
          )}
          {l.status === "proposed" && (
            <div className="mt-2.5">
              <button className="btn primary sm" disabled={busy === l.lesson_id} onClick={() => approve(l.lesson_id)}>Approve (senior engineer)</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
