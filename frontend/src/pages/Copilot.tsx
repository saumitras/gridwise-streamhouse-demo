import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, post, withParams } from "../api";
import { useTenant } from "../context/tenant";
import { Badge, Card, Spinner } from "../components/ui";
import { Icon } from "../components/Icons";
import type { CopilotAnswer, CopilotStep, Rec } from "../types";

interface ChatMsg { id: number; role: "user" | "assistant"; text: string; answer?: CopilotAnswer; error?: boolean }

const SUGGESTED = [
  "Which site is losing the most revenue right now?",
  "Which chargers in Mumbai are running hot?",
  "How many CCS2 cables are in stock and where?",
  "Which drivers still need a booking?",
];
const KEY = "cf.copilot";

export default function Copilot() {
  const { tenant } = useTenant();
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => { try { return JSON.parse(sessionStorage.getItem(KEY) || "[]"); } catch { return []; } });
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-40))); }, [msgs]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs.length, pending]);
  useEffect(() => {
    if (pending == null) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const ask = async (question: string) => {
    const qtext = question.trim();
    if (!qtext || pending != null) return;
    setInput("");
    setMsgs((m) => [...m, { id: Date.now(), role: "user", text: qtext }]);
    const started = Date.now();
    setPending(started);
    setNow(started);
    let reply: ChatMsg;
    try {
      const a = await post<CopilotAnswer>(withParams("/api/copilot", { tenant }), { question: qtext });
      reply = { id: Date.now(), role: "assistant", text: a.answer || "(no answer)", answer: a };
    } catch (e) {
      const na = e instanceof ApiError && e.notAvailable;
      reply = { id: Date.now(), role: "assistant", error: true,
        text: na ? "Copilot is not available yet: the backend endpoint /api/copilot is being built." : `Sorry, that failed: ${(e as Error).message}` };
    }
    setMsgs((m) => [...m, reply]);
    setPending(null);
  };

  return (
    <div className="mx-auto flex h-full max-w-[980px] flex-col gap-3">
      <Card className="flex min-h-0 flex-1 flex-col" bodyClass="flex min-h-0 flex-1 flex-col" pad={false}
        title="Ask the network" sub="Answered through the Real-Time Context Engine (MCP) over Lightning Tables; the SQL is shown"
        right={msgs.length ? <button className="btn ghost sm" onClick={() => setMsgs([])}>Clear</button> : undefined}>
        <div className="min-h-[300px] flex-1 overflow-auto px-4 py-4">
          {!msgs.length && (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <div className="grid h-11 w-11 place-items-center rounded-full bg-teal-50 text-teal"><Icon name="copilot" size={22} /></div>
              <div className="text-[15px] font-semibold">What do you want to know about the network?</div>
              <div className="max-w-md text-[12.5px] text-mute">Ask in plain language. Copilot queries the live tables through the Context Engine and shows every step it took.</div>
            </div>
          )}
          <div className="flex flex-col gap-3">
            {msgs.map((m) => m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[75%] whitespace-pre-wrap rounded-2xl rounded-br-md border border-teal-100 bg-teal-50 px-3.5 py-2 text-[13.5px]">{m.text}</div>
              </div>
            ) : <Answer key={m.id} m={m} />)}
            {pending != null && (
              <div className="flex">
                <div className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-line bg-white px-3.5 py-2 text-[13px] text-mute shadow-sm">
                  <Spinner /> Querying the live tables… {Math.round((now - pending) / 1000)} s
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        </div>
        <div className="border-t border-line px-4 py-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {SUGGESTED.map((s) => (
              <button key={s} className="cursor-pointer rounded-full border border-line bg-side px-2.5 py-1 text-[12px] text-ink hover:border-teal hover:bg-teal-50 disabled:opacity-50" disabled={pending != null} onClick={() => ask(s)}>{s}</button>
            ))}
          </div>
          <div className="flex gap-2">
            <input className="input flex-1 !py-2 text-[13.5px]" placeholder="Ask a question about chargers, sites, drivers, parts…" value={input}
              onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(input); } }} />
            <button className="btn primary" disabled={pending != null || !input.trim()} onClick={() => ask(input)}><Icon name="send" size={14} />Ask</button>
          </div>
        </div>
      </Card>
    </div>
  );
}

/** Answer text with newlines preserved and **bold** support. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <div className="whitespace-pre-wrap">
      {parts.map((p, i) => p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b>
        : p.startsWith("`") && p.endsWith("`") ? <code key={i} className="rounded bg-soft px-1 font-mono text-[12.5px]">{p.slice(1, -1)}</code>
        : <Fragment key={i}>{p}</Fragment>)}
    </div>
  );
}

function Answer({ m }: { m: ChatMsg }) {
  const a = m.answer;
  const steps = a?.steps || [];
  return (
    <div className="flex">
      <div className={"max-w-[88%] rounded-2xl rounded-bl-md border px-4 py-2.5 text-[13.5px] shadow-sm " + (m.error ? "border-amber-100 bg-amber-50" : "border-line bg-white")}>
        <RichText text={m.text} />
        {a && (a.model || a.ms != null) && (
          <div className="mt-1.5 text-[11.5px] text-dim">{[a.model, a.ms != null ? `${(a.ms / 1000).toFixed(1)} s` : null, steps.length ? `${steps.length} step${steps.length > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ")}</div>
        )}
        {!!steps.length && (
          <details className="mt-2 border-t border-line pt-2">
            <summary className="link cursor-pointer text-[12.5px]">How I got this</summary>
            <ol className="mt-2 flex flex-col gap-2.5">
              {steps.map((s, i) => <Step key={i} s={s} n={i + 1} />)}
            </ol>
          </details>
        )}
      </div>
    </div>
  );
}

function Step({ s, n }: { s: CopilotStep; n: number }) {
  const input: ReactNode = s.input == null || s.input === "" ? null
    : <pre className="raw !max-h-40">{typeof s.input === "string" ? s.input : JSON.stringify(s.input, null, 2)}</pre>;
  return (
    <li className="rounded-[10px] border border-line bg-side px-3 py-2">
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="font-mono text-dim">{n}.</span><Badge tone="blue">{s.tool}</Badge>
        {s.ms != null && <span className="text-[11.5px] text-dim">{s.ms} ms</span>}
        {s.rows && <span className="text-[11.5px] text-dim">{s.rows.length} row{s.rows.length === 1 ? "" : "s"}</span>}
      </div>
      {!s.sql && input}
      {s.sql && <pre className="sql">{s.sql}</pre>}
      {!!s.rows?.length && <RowsTable rows={s.rows} />}
    </li>
  );
}

function RowsTable({ rows }: { rows: Rec[] }) {
  const cols = [...new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r)))];
  return (
    <div className="mt-1 max-h-64 overflow-auto rounded-lg border border-line bg-white">
      <table className="tbl">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.slice(0, 20).map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c} className="whitespace-nowrap font-mono text-[11.5px]">{r[c] == null ? "" : typeof r[c] === "object" ? JSON.stringify(r[c]) : String(r[c])}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {rows.length > 20 && <div className="px-2 py-1 text-[11px] text-dim">{rows.length - 20} more rows not shown</div>}
    </div>
  );
}
