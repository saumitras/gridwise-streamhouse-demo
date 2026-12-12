import { useState } from "react";
import { Badge, Card, Empty, Loading, Mono, TableWrap } from "../../components/ui";
import { FallbackNote } from "../../components/FallbackNote";
import { useMeta, useUsers } from "../../hooks";
import { useTenant } from "../../context/tenant";
import { ago } from "../../format";
import type { UserRow } from "../../types";

const ROLE_TONE: Record<string, "teal" | "violet" | "amber" | "blue" | "gray"> = {
  admin: "violet", ops_manager: "teal", senior_engineer: "amber", service_engineer: "blue", technician: "blue",
};
const tenantFromId = (id: string) => (id.startsWith("u-v-") ? "voltara" : id.startsWith("u-n-") ? "nimbus" : undefined);

export default function Users() {
  const q = useUsers();
  const { data: meta } = useMeta();
  const { tenant } = useTenant();
  const [search, setSearch] = useState("");
  const fallback = !q.data && !!q.error;
  let rows: UserRow[] | undefined = q.data;
  if (!rows && fallback && meta) rows = Object.entries(meta.people).map(([user_id, p]) => ({ user_id, name: p.name, role: p.role, tenant: tenantFromId(user_id) }));
  const shown = rows?.filter((u) => (!tenant || !u.tenant || u.tenant === tenant) && (!search || JSON.stringify(u).toLowerCase().includes(search.toLowerCase())));
  return (
    <div className="flex flex-col gap-3">
      <FallbackNote endpoint="/api/users" show={fallback} />
      <Card title="Users & roles" sub={shown ? `${shown.length} people` : undefined} pad={false}
        right={<input className="input w-[220px]" placeholder="Search people…" value={search} onChange={(e) => setSearch(e.target.value)} />}>
        {!shown ? <Loading /> : !shown.length ? <Empty>No users.</Empty> : (
          <TableWrap>
            <table className="tbl">
              <thead><tr><th>Name</th><th>User ID</th><th>Email</th><th>Role</th><th>Operator</th><th>Last active</th></tr></thead>
              <tbody>
                {shown.map((u) => (
                  <tr key={u.user_id}>
                    <td><div className="flex items-center gap-2">
                      <span className="grid h-6 w-6 place-items-center rounded-full bg-soft text-[10px] font-semibold text-mute">{u.name.split(" ").map((x) => x[0]).join("").slice(0, 2)}</span>
                      <span className="font-medium">{u.name}</span></div></td>
                    <td><Mono>{u.user_id}</Mono></td>
                    <td className="text-mute">{u.email_masked || "–"}</td>
                    <td><Badge tone={ROLE_TONE[u.role] || "gray"}>{u.role.replace(/_/g, " ")}</Badge></td>
                    <td>{(u.tenant && meta?.tenants?.[u.tenant]?.name) || u.tenant || "All"}</td>
                    <td className="text-mute">{u.last_active ? ago(u.last_active) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
