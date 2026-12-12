import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useRunRows } from "../useData";
import { useMeta } from "../hooks";
import { Card, Empty, Loading, TableWrap } from "../components/ui";
import { FallbackNote } from "../components/FallbackNote";
import { Drawer } from "../components/Drawer";
import { Humanized } from "../components/humanize";
import { hhmmss, num } from "../format";
import type { Trace } from "../types";

export default function Runs() {
  const { data: meta } = useMeta();
  const [agent, setAgent] = useState("");
  const [caseQ, setCaseQ] = useState("");
  const [step, setStep] = useState("");
  const [tool, setTool] = useState("");
  const [sel, setSel] = useState<Trace | null>(null);
  const runs = useRunRows({ agent: agent || undefined, case_id: caseQ.trim() || undefined, limit: 500 });
  const all = runs.data || [];
  const steps = useMemo(() => [...new Set(all.map((r) => r.step))].sort(), [all]);
  const agents = useMemo(() => [...new Set([...(meta?.agents || []).map((a) => a.name), ...all.map((r) => r.agent)])].sort(), [meta, all]);
  const rows = useMemo(() => {
    const c = caseQ.trim().toLowerCase(), t = tool.trim().toLowerCase();
    return all.filter((r) => (!agent || r.agent === agent) && (!step || r.step === step) && (!c || (r.case_id || "").toLowerCase().includes(c)) && (!t || (r.tool || "").toLowerCase().includes(t)))
      .sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
  }, [all, agent, step, caseQ, tool]);
  const tokIn = rows.reduce((a, r) => a + (r.input_tokens || 0), 0);
  const tokOut = rows.reduce((a, r) => a + (r.output_tokens || 0), 0);
  const ms = rows.reduce((a, r) => a + (r.ms || 0), 0);

  return (
    <div className="flex flex-col gap-4">
      <FallbackNote endpoint="/api/runs" show={runs.fallback} />
      <Card title="Agent traces" sub={`${num(rows.length)} rows · ${num(tokIn)} tokens in / ${num(tokOut)} out · ${(ms / 1000).toFixed(1)} s total`}
        right={<>
          <select className="select" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">All agents</option>{agents.map((a) => <option key={a} value={a}>{a}</option>)}</select>
          <select className="select" value={step} onChange={(e) => setStep(e.target.value)}><option value="">All steps</option>{steps.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select>
          <input className="input w-32" placeholder="Case" value={caseQ} onChange={(e) => setCaseQ(e.target.value)} />
          <input className="input w-36" placeholder="Tool" value={tool} onChange={(e) => setTool(e.target.value)} />
        </>} pad={false}>
        {runs.loading ? <Loading /> : rows.length ? (
          <TableWrap max="72vh">
            <table className="tbl">
              <thead><tr><th>Time</th><th>Agent</th><th>Case</th><th>Step</th><th>Tool</th><th className="num">ms</th><th className="num">Tokens in</th><th className="num">Tokens out</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={"click " + (sel === r ? "sel" : "")} onClick={() => setSel(r)}>
                    <td className="whitespace-nowrap font-mono text-[11.5px] text-mute">{hhmmss(r.ts)}</td>
                    <td className="font-semibold text-teal">{r.agent}</td>
                    <td>{r.case_id && r.case_id !== "-" ? <Link className="link font-mono text-[12px]" to={`/incidents/${encodeURIComponent(r.case_id)}`} onClick={(e) => e.stopPropagation()}>{r.case_id}</Link> : <span className="text-dim">–</span>}</td>
                    <td>{r.step.replace(/_/g, " ")}{r.step === "model_turn" && r.tool_calls?.length ? <span className="text-[11.5px] text-mute"> → {r.tool_calls.join(", ")}</span> : null}</td>
                    <td className="font-mono text-[12px] text-blue">{r.tool || ""}</td>
                    <td className="num font-mono text-[12px]">{r.ms ? num(r.ms) : ""}</td>
                    <td className="num font-mono text-[12px]">{r.input_tokens ? num(r.input_tokens) : ""}</td>
                    <td className="num font-mono text-[12px]">{r.output_tokens ? num(r.output_tokens) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : <Empty>No agent runs match the filters.</Empty>}
      </Card>
      <Drawer open={!!sel} onClose={() => setSel(null)} wide
        title={sel ? (sel.step === "tool_call" ? `${sel.agent} · ${sel.tool}` : `${sel.agent} · ${sel.step.replace(/_/g, " ")}`) : ""}
        sub={sel ? `${sel.case_id && sel.case_id !== "-" ? sel.case_id + " · " : ""}${hhmmss(sel.ts)}` : ""}>
        {sel && <Humanized topic="agent_traces" m={sel} />}
      </Drawer>
    </div>
  );
}
