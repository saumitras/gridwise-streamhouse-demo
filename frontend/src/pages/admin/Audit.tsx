import { useState } from "react";
import { Badge, Card, Empty, Q, TableWrap } from "../../components/ui";
import { useAudit } from "../../hooks";
import { dateTime } from "../../format";

const KIND_TONE: Record<string, "violet" | "teal" | "gray"> = { agent: "violet", person: "teal", system: "gray" };

export default function Audit() {
  const q = useAudit(300);
  const [kind, setKind] = useState("");
  const [search, setSearch] = useState("");
  return (
    <Card title="Audit log" sub="Agent actions, human approvals and system changes" pad={false}
      right={<>
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All actors</option><option value="agent">Agents</option><option value="person">People</option><option value="system">System</option>
        </select>
        <input className="input w-[220px]" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </>}>
      <Q q={q} endpoint="/api/audit">
        {(rows) => {
          const shown = rows.filter((r) => (!kind || r.actor_kind === kind) && (!search || JSON.stringify(r).toLowerCase().includes(search.toLowerCase())));
          if (!shown.length) return <Empty>No audit entries{kind || search ? " match the filter" : " yet"}.</Empty>;
          return (
            <TableWrap max="calc(100vh - 220px)">
              <table className="tbl">
                <thead><tr><th>Time</th><th>Actor</th><th>Kind</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
                <tbody>
                  {shown.map((r, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap font-mono text-[11.5px] text-mute">{dateTime(r.ts)}</td>
                      <td className="font-medium">{r.actor}</td>
                      <td><Badge tone={KIND_TONE[r.actor_kind] || "gray"}>{r.actor_kind}</Badge></td>
                      <td>{r.action.replace(/_/g, " ")}</td>
                      <td className="font-mono text-[12px]">{r.target || "–"}</td>
                      <td className="max-w-[420px] truncate text-mute" title={detailText(r.detail)}>{detailText(r.detail)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          );
        }}
      </Q>
    </Card>
  );
}

/** detail may be a string or an object (agent trace fields): show it as "key value · key value". */
function detailText(d: unknown): string {
  if (d == null || d === "") return "";
  if (typeof d !== "object") return String(d);
  return Object.entries(d as Record<string, unknown>).filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `${k.replace(/_/g, " ")} ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ");
}
