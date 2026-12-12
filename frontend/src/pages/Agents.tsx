import { useMemo } from "react";
import { useAgents, useMeta } from "../hooks";
import { Badge, Card, Dot, Empty, Loading } from "../components/ui";
import { AgentMesh } from "../components/AgentMesh";
import { FallbackNote } from "../components/FallbackNote";
import { num } from "../format";
import type { AgentMeta, AgentRow } from "../types";

const KIND: Record<string, { label: string; cls: string }> = {
  claude: { label: "Claude", cls: "bg-violet-50 text-violet border-violet-100" },
  "flink-agent": { label: "Flink Streaming Agent", cls: "bg-[#fbeef6] text-pink border-[#f1cde2]" },
  "flink-sql": { label: "Flink SQL", cls: "bg-blue-50 text-blue border-[#cfdcf6]" },
  "flink-ml": { label: "Flink ML", cls: "bg-amber-50 text-amber border-amber-100" },
  rules: { label: "Rules", cls: "bg-soft text-mute border-line" },
};

function fromMeta(a: AgentMeta): AgentRow {
  const kind = a.name === "anomaly_watch" ? "flink-ml" : a.name === "sentinel" ? "flink-sql" : a.runtime === "flink" ? "flink-agent" : a.model === "deterministic" ? "rules" : "claude";
  return { name: a.name, kind, runtime: a.runtime, model: a.model, topics_in: a.topics, handled: a.handled, busy: a.busy };
}

export default function Agents() {
  const q = useAgents();
  const { data: meta } = useMeta();
  const fallback = !q.data && !!q.error;
  const rows = useMemo(() => q.data || (fallback ? (meta?.agents || []).map(fromMeta) : undefined), [q.data, fallback, meta]);
  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/agents" show={fallback} />
      {!rows ? <Loading /> : rows.length ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">{rows.map((a) => <AgentCard key={a.name} a={a} />)}</div>
      ) : <Empty>No agents registered.</Empty>}
      <Card title="Agent mesh" sub="Agents talk only through Kafka topics">
        <AgentMesh />
      </Card>
    </div>
  );
}

function AgentCard({ a }: { a: AgentRow }) {
  const k = KIND[a.kind] || KIND.rules;
  const busy = (a.busy || 0) > 0;
  const stats: [string, string][] = [
    ["Runs", num(a.handled)], ["Busy", num(a.busy ?? 0)], ["Errors", num(a.errors ?? 0)],
    ["Tokens in", a.tokens_in != null ? num(a.tokens_in) : "–"], ["Tokens out", a.tokens_out != null ? num(a.tokens_out) : "–"], ["Cost", a.cost_usd != null ? `$${a.cost_usd.toFixed(2)}` : "–"],
  ];
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-card border border-line bg-white px-4 py-3.5 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><Dot tone={busy ? "amber" : "green"} live={busy} /><h3 className="m-0 truncate text-[14.5px] font-semibold">{a.label || a.name}</h3></div>
          <div className="font-mono text-[11.5px] text-dim">{a.name}</div>
        </div>
        <span className={"whitespace-nowrap rounded-md border px-1.5 py-px text-[11px] font-semibold " + k.cls}>{k.label}</span>
      </div>
      {a.description && <p className="m-0 text-[12.5px] text-mute">{a.description}</p>}
      <div className="kv">
        <span className="k">Model</span><span className="font-mono text-[12px]">{a.model || "–"}</span>
        <span className="k">Runtime</span><span>{a.runtime || "–"}</span>
      </div>
      {!!a.tools?.length && <div className="flex flex-wrap gap-1">{a.tools.map((t) => <Badge key={t} tone="blue">{t}</Badge>)}</div>}
      <div className="flex flex-wrap items-center gap-1 text-[11.5px]">
        {(a.topics_in || []).map((t) => <span key={"i" + t} className="rounded-md border border-teal-100 bg-teal-50 px-1.5 font-mono text-teal-d">{t}</span>)}
        {!a.topics_in?.length && <span className="text-dim">–</span>}
        <span className="px-1 text-mute">→</span>
        {(a.topics_out || []).map((t) => <span key={"o" + t} className="rounded-md border border-line bg-side px-1.5 font-mono text-ink">{t}</span>)}
        {!a.topics_out?.length && <span className="text-dim">–</span>}
      </div>
      <div className="mt-auto grid grid-cols-3 gap-1.5 border-t border-line pt-2.5">
        {stats.map(([l, v]) => (
          <div key={l}><div className={"font-mono text-[13px] font-semibold " + (l === "Errors" && (a.errors || 0) > 0 ? "text-red" : "")}>{v}</div><div className="text-[11px] text-mute">{l}</div></div>
        ))}
      </div>
    </section>
  );
}
