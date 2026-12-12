import { Badge, Card, Loading, Mono, TableWrap } from "../../components/ui";
import { FallbackNote } from "../../components/FallbackNote";
import { useMeta, useTenants } from "../../hooks";
import { pct100 } from "../../format";
import type { TenantRow } from "../../types";

export default function Tenants() {
  const q = useTenants();
  const { data: meta } = useMeta();
  const fallback = !q.data && !!q.error;
  let rows: (TenantRow & { badge?: string })[] | undefined = q.data;
  if (!rows && fallback && meta) {
    rows = Object.entries(meta.tenants).map(([id, t]) => {
      const sys = meta.systems.filter((s) => s.operator === id);
      return {
        id, name: t.name, badge: t.badge, cities: [...new Set(sys.map((s) => s.city || ""))].filter(Boolean),
        sites: new Set(sys.map((s) => s.facility)).size, chargers: sys.length, sla_uptime: undefined,
      };
    });
  }
  return (
    <div className="flex flex-col gap-3">
      <FallbackNote endpoint="/api/tenants" show={fallback} />
      <Card title="Operators" sub="Each charge point operator is a tenant: every record carries its tenant, and every view and agent tool filters on it" pad={false}>
        {!rows ? <Loading /> : (
          <TableWrap>
            <table className="tbl">
              <thead><tr><th>Operator</th><th>ID</th><th>Cities</th><th className="num">Sites</th><th className="num">Chargers</th><th className="num">SLA uptime</th></tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td><div className="flex items-center gap-2">
                      <span className="grid h-7 w-7 place-items-center rounded-lg bg-teal-50 text-[10.5px] font-bold text-teal-d">{t.badge || meta?.tenants?.[t.id]?.badge || t.name.slice(0, 2).toUpperCase()}</span>
                      <span className="font-medium">{t.name}</span></div></td>
                    <td><Mono>{t.id}</Mono></td>
                    <td><div className="flex flex-wrap gap-1">{(t.cities || []).map((c) => <Badge key={c} tone="gray">{c}</Badge>)}</div></td>
                    <td className="num">{t.sites ?? "–"}</td>
                    <td className="num">{t.chargers ?? "–"}</td>
                    <td className="num">{t.sla_uptime != null ? pct100(t.sla_uptime <= 1 ? t.sla_uptime * 100 : t.sla_uptime, 1) : "–"}</td>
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
