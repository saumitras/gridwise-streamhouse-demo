import { type ReactNode } from "react";
import { Badge, Card, Empty, Kpi, Loading, NotAvailable, StatusBadge, TableWrap, Unit } from "../../components/ui";
import { FallbackNote } from "../../components/FallbackNote";
import { useAppState, useLive, useMeta, useStreamhouse } from "../../hooks";
import { fixed, num } from "../../format";
import type { Streamhouse as SH } from "../../types";

function phaseTone(p?: string): "green" | "red" | "amber" | "gray" {
  const u = (p || "").toUpperCase();
  if (["RUNNING", "COMPLETED", "ACTIVE", "SYNCED", "OK", "READY", "HEALTHY"].includes(u)) return "green";
  if (["FAILED", "FAILING", "ERROR", "DEGRADED", "STOPPED"].includes(u)) return "red";
  if (!u) return "gray";
  return "amber";
}
const Phase = ({ p }: { p?: string }) => <Badge tone={phaseTone(p)}>{p || "–"}</Badge>;

export default function StreamhouseHealth() {
  const q = useStreamhouse();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { data: live } = useLive();
  const fallback = !q.data && !!q.error;

  if (!q.data && !q.error) return <Loading />;

  const d: SH = q.data ?? {
    kafka: {
      bootstrap: meta?.bus?.label,
      topics: Object.keys({ ...(state?.counts || {}), ...(meta?.topics || {}) }).map((name) => ({ name, rate: state?.rates?.[name], count: state?.counts?.[name] })),
    },
    rtce: live?.rtce ? { calls: live.rtce.calls, ok: live.rtce.ok, last_ms: live.rtce.last_ms } : undefined,
  };
  const prefix = meta?.topic_prefix || "";
  const topics = [...(d.kafka?.topics || [])].sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0) || (b.count ?? 0) - (a.count ?? 0));
  const totalRate = topics.reduce((a, t) => a + (t.rate ?? 0), 0);
  const lt = live?.lightning;
  const flinkRunning = d.flink?.filter((f) => phaseTone(f.phase) === "green").length;
  const subjects = d.schema_registry?.subjects;

  return (
    <div className="flex flex-col gap-3">
      <FallbackNote endpoint="/api/streamhouse" show={fallback} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Kpi tone="teal" value={<>{totalRate.toFixed(1)}<Unit>msg/s</Unit></>} label={`${topics.length} Kafka topics`} />
        <Kpi value={d.flink ? <>{flinkRunning}<Unit>/ {d.flink.length}</Unit></> : "–"} label="Flink statements running" />
        <Kpi tone="amber" value={lt?.enabled ? <>{lt.stats?.avg_ms ?? lt.ms ?? "–"}<Unit>ms</Unit></> : "off"} label="⚡ Lightning Tables avg query" />
        <Kpi tone="violet" value={num(d.rtce?.calls ?? live?.rtce?.calls)} label={`Context Engine calls · last ${d.rtce?.last_ms ?? live?.rtce?.last_ms ?? "–"} ms`} />
        <Kpi value={Array.isArray(subjects) ? subjects.length : subjects ?? "–"} label="Schema Registry subjects" />
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Card title="Kafka" sub={d.kafka?.bootstrap || "Confluent Cloud"} pad={false}>
          {topics.length ? (
            <TableWrap max="56vh">
              <table className="tbl">
                <thead><tr><th>Topic</th><th className="num">msg/s</th><th className="num">Messages</th><th>Description</th></tr></thead>
                <tbody>
                  {topics.map((t) => (
                    <tr key={t.name}>
                      <td className="font-mono text-[12px] text-teal-d">{t.name.startsWith(prefix) ? t.name : prefix + t.name}</td>
                      <td className={"num " + ((t.rate ?? 0) > 0 ? "font-semibold text-teal" : "text-dim")}>{fixed(t.rate, 1)}</td>
                      <td className="num">{num(t.count)}</td>
                      <td className="max-w-[300px] truncate text-[12px] text-mute" title={meta?.topics?.[t.name.replace(prefix, "")]?.desc}>{meta?.topics?.[t.name.replace(prefix, "")]?.desc || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : <Empty>No topics reported.</Empty>}
        </Card>

        <div className="flex flex-col gap-3">
          <Card title="Flink statements" sub="Sentinel, ML anomaly/forecast, materialized tables, streaming agents" pad={false}>
            {d.flink ? (d.flink.length ? (
              <table className="tbl">
                <thead><tr><th>Statement</th><th>Phase</th><th>Detail</th></tr></thead>
                <tbody>{d.flink.map((f) => <tr key={f.name}><td className="font-mono text-[12px]">{f.name}</td><td><Phase p={f.phase} /></td><td className="text-[12px] text-mute">{f.detail || ""}</td></tr>)}</tbody>
              </table>
            ) : <Empty>No statements.</Empty>) : <NotAvailable endpoint="/api/streamhouse" />}
          </Card>

          <Card title="⚡ Lightning Tables" sub="Low-latency SQL over Flink upsert tables">
            {d.lightning?.length ? (
              <table className="tbl mb-3">
                <thead><tr><th>Table</th><th>Phase</th></tr></thead>
                <tbody>{d.lightning.map((l) => <tr key={l.topic}><td className="font-mono text-[12px]">{l.topic}</td><td><Phase p={l.phase} /></td></tr>)}</tbody>
              </table>
            ) : null}
            {lt ? (
              <Stats items={[
                ["Status", lt.enabled ? <StatusBadge s="active" label="enabled" /> : <StatusBadge s="offline" label="disabled" />],
                ["Last poll", `${lt.ms ?? "–"} ms`],
                ["Queries", num(lt.stats?.queries)],
                ["OK", num(lt.stats?.ok)],
                ["Fallbacks", num(lt.stats?.fallbacks)],
                ["Avg / last", `${lt.stats?.avg_ms ?? "–"} / ${lt.stats?.last_ms ?? "–"} ms`],
              ]} />
            ) : !d.lightning?.length ? <Empty>No Lightning data.</Empty> : null}
            {lt?.stats?.last_error && <div className="mt-2 text-[12px] text-red">Last error: {lt.stats.last_error}</div>}
          </Card>
        </div>

        <Card title="Tableflow" sub="Iceberg tables kept for each topic" pad={false}>
          {d.tableflow ? (d.tableflow.length ? (
            <table className="tbl">
              <thead><tr><th>Topic</th><th>Status</th></tr></thead>
              <tbody>{d.tableflow.map((t) => <tr key={t.topic}><td className="font-mono text-[12px]">{t.topic}</td><td><Phase p={t.status} /></td></tr>)}</tbody>
            </table>
          ) : <Empty>No Tableflow topics.</Empty>) : <NotAvailable endpoint="/api/streamhouse" />}
        </Card>

        <Card title="Real-Time Context Engine" sub="MCP queryData calls from the Claude agents">
          {d.rtce || live?.rtce ? (
            <Stats items={[
              ["Calls", num(d.rtce?.calls ?? live?.rtce?.calls)],
              ["OK", num(d.rtce?.ok ?? live?.rtce?.ok)],
              ["Errors", num(live?.rtce?.errors)],
              ["Last call", `${d.rtce?.last_ms ?? live?.rtce?.last_ms ?? "–"} ms`],
              ["Endpoint configured", live?.rtce_url_set == null ? "–" : live.rtce_url_set ? "yes" : "no"],
            ]} />
          ) : <Empty>No Context Engine stats.</Empty>}
          {live?.rtce?.last_error && <div className="mt-2 text-[12px] text-red">Last error: {live.rtce.last_error}</div>}
          {Array.isArray(subjects) && subjects.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wider text-mute">Schema Registry subjects</div>
              <div className="flex flex-wrap gap-1">{subjects.map((s) => <Badge key={s} tone="gray">{s}</Badge>)}</div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="kv">
      {items.map(([k, v]) => [<span key={k + "k"} className="k">{k}</span>, <span key={k + "v"}>{v}</span>])}
    </div>
  );
}
