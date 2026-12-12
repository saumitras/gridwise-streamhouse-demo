import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useAppState, useMeta, useParts } from "../hooks";
import { matchTenant, useTenant } from "../context/tenant";
import { Card, Empty, Loading, StatusBadge, TableWrap, cx } from "../components/ui";
import { FallbackNote } from "../components/FallbackNote";
import { dateTime } from "../format";
import type { PartsData } from "../types";

export default function Parts() {
  const q = useParts();
  const { data: state } = useAppState();
  const { data: meta } = useMeta();
  const { tenant } = useTenant();
  const fallback = !q.data && !!q.error;

  const data: PartsData | undefined = useMemo(() => {
    if (q.data) return q.data;
    if (!fallback || !state) return undefined;
    return {
      depots: [{ depot_id: "central", name: "Central", city: "" }],
      stock: state.inventory.map((i) => ({ part: i.part, description: meta?.parts?.[i.part]?.description, depot_id: "central", on_hand: i.on_hand, reserved: i.reserved, available: i.on_hand - i.reserved })),
      reservations: state.cases.filter((c) => matchTenant(tenant, c)).flatMap((c) => (c.parts || []).map((p) => ({ case_id: c.case_id, part: p.part, qty: p.qty, status: p.status, depot_id: p.depot_id, ts: p.ts }))),
    };
  }, [q.data, fallback, state, meta, tenant]);

  if (!data) return <Loading />;
  const parts = [...new Set(data.stock.map((s) => s.part))].sort();
  const cell = new Map(data.stock.map((s) => [`${s.part}|${s.depot_id}`, s]));
  const desc = (p: string) => data.stock.find((s) => s.part === p && s.description)?.description || meta?.parts?.[p]?.description || "";
  const depotName = (id?: string) => data.depots.find((d) => d.depot_id === id)?.name || id || "–";
  const res = [...data.reservations].sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));

  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/parts" show={fallback} />
      <Card title="Stock by depot" sub="Available (on hand / reserved). Red: none available; amber: one left." pad={false}>
        {parts.length ? (
          <TableWrap max="60vh">
            <table className="tbl">
              <thead><tr><th>Part</th><th>Description</th>{data.depots.map((d) => <th key={d.depot_id} className="num">{d.name}{d.city ? <span className="font-normal normal-case text-dim"> · {d.city}</span> : null}</th>)}<th className="num">Total</th></tr></thead>
              <tbody>
                {parts.map((p) => {
                  const total = data.depots.reduce((a, d) => a + (cell.get(`${p}|${d.depot_id}`)?.available ?? 0), 0);
                  return (
                    <tr key={p}>
                      <td className="font-mono text-[12px] font-semibold">{p}</td>
                      <td className="text-mute">{desc(p)}</td>
                      {data.depots.map((d) => {
                        const s = cell.get(`${p}|${d.depot_id}`);
                        if (!s) return <td key={d.depot_id} className="num text-dim">–</td>;
                        return (
                          <td key={d.depot_id} className={cx("num", s.available <= 0 ? "bg-red-50" : s.available <= 1 ? "bg-amber-50" : "")}>
                            <b className={cx("font-mono", s.available <= 0 ? "text-red" : s.available <= 1 ? "text-amber" : "")}>{s.available}</b>
                            <span className="ml-1 text-[11px] text-dim">({s.on_hand}/{s.reserved})</span>
                          </td>
                        );
                      })}
                      <td className="num font-mono font-semibold">{total}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No stock records.</Empty>}
      </Card>
      <Card title="Reservations" sub="Parts reserved or released for cases by the Parts agent" pad={false}>
        {res.length ? (
          <TableWrap max="45vh">
            <table className="tbl">
              <thead><tr><th>Case</th><th>Part</th><th>Description</th><th className="num">Qty</th><th>Status</th><th>Depot</th><th>Time</th></tr></thead>
              <tbody>
                {res.map((r, i) => (
                  <tr key={i}>
                    <td><Link className="link font-mono text-[12px]" to={`/incidents/${encodeURIComponent(r.case_id)}`}>{r.case_id}</Link></td>
                    <td className="font-mono text-[12px]">{r.part}</td>
                    <td className="text-mute">{desc(r.part)}</td>
                    <td className="num">{r.qty}</td>
                    <td><StatusBadge s={r.status} /></td>
                    <td>{depotName(r.depot_id)}</td>
                    <td className="whitespace-nowrap text-mute">{dateTime(r.ts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No reservations yet.</Empty>}
      </Card>
    </div>
  );
}
