// Lakehouse (Tableflow) content: calibration predicted vs measured, by-mode table, live cases, SQL.
// Port of renderLake/loadLake/runLake from web/app.js.
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, post } from "../api";
import { useHistory, useMeta } from "../hooks";
import { useToast } from "../context/toast";
import type { Calibration, History } from "../types";
import { pct } from "../format";
import { Empty, Loading, Spinner, SubCard } from "./ui";
import { Icon } from "./Icons";

/** Run the Flink snapshot queries and poll /api/history until running=false. */
export function useLakehouse() {
  const q = useHistory(false);
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ["/api/history"] }), [qc]);
  const run = useCallback(async () => {
    setRunning(true);
    try {
      await post("/api/history/run");
      for (let i = 0; i < 90 && alive.current; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const h = await api<History>("/api/history");
        qc.setQueryData(["/api/history"], h);
        if (!h.running) break;
      }
    } finally {
      if (alive.current) setRunning(false);
      qc.invalidateQueries({ predicate: (x) => /^\/api\/(impact|meta)/.test(String(x.queryKey[0])) });
    }
  }, [qc]);
  return { q, running: running || !!q.data?.running, run, refresh };
}

export function CalibrationControls({ cal, onChange }: { cal?: Calibration; onChange: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const recal = async () => {
    setBusy(true);
    try { const n = await post<{ version: string }>("/api/recalibrate"); toast(<>Calibration <b>{n.version}</b> applied: score_causes now uses what the lakehouse measured.</>, "ok"); onChange(); }
    catch (e) { toast((e as Error).message, "error"); }
    setBusy(false);
  };
  const reset = async () => {
    setBusy(true);
    try { await post("/api/calibration/reset"); toast("Calibration reset.", "info"); onChange(); } catch (e) { toast((e as Error).message, "error"); }
    setBusy(false);
  };
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      <span className="text-[12.5px] text-mute">Scoring uses <b className="text-ink">{cal?.version || "–"}</b>{cal?.source ? ` (${cal.source})` : ""}: {(cal?.points || []).map((p) => `${p[0]}→${p[1]}`).join(" · ")}</span>
      <button className="btn primary sm" disabled={busy} onClick={recal}>Recalibrate from lakehouse</button>
      {cal?.previous && <button className="btn sm" disabled={busy} onClick={reset}>Reset to {cal.previous.version}</button>}
    </div>
  );
}

export function LakehouseView({ showSql = true }: { showSql?: boolean }) {
  const { data: meta } = useMeta();
  const { q, running, run, refresh } = useLakehouse();
  const h = q.data;
  const started = useRef(false);
  useEffect(() => {
    // first visit: run the queries if there is no result yet (like the classic drawer)
    if (h && !h.result && !h.running && !started.current) { started.current = true; run(); }
  }, [h, run]);
  const r = h?.result;
  const cal = h?.calibration;
  const p = meta?.topic_prefix || "";
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <button className="btn sm" disabled={running} onClick={run}>{running ? <Spinner /> : <Icon name="refresh" size={14} />}Run queries</button>
        {running && <span className="text-[12.5px] text-mute">Running Flink snapshot queries over the Tableflow tables…</span>}
        {!running && r?.ran_at && <span className="text-[12.5px] text-mute">Last run {new Date(r.ran_at * 1000).toLocaleTimeString([], { hour12: false })} · {r.seconds} s</span>}
      </div>
      {q.isLoading ? <Loading /> : !r ? (
        <Empty>{h?.error ? h.error : running ? "Running…" : "Run the queries to read the history from Iceberg (Tableflow) with Flink snapshot mode."}</Empty>
      ) : (
        <div className="grid grid-cols-1 gap-x-3.5 2xl:grid-cols-2">
          <div>
            <SubCard title="Is the confidence honest?" sub={`predicted vs measured accuracy per band · ${p}case_history`}>
              <div className="legend"><span><i style={{ background: "var(--color-line2)" }} />predicted</span><span><i style={{ background: "var(--color-teal)" }} />measured</span></div>
              <div className="cal">
                {r.calibration.map((x) => [
                  <span key={x.band + "a"}>{Math.round(x.band * 100)}–{Math.round(x.band * 100 + 20)}%</span>,
                  <div key={x.band + "b"} className="tr" title={`predicted ${pct(x.predicted)} · measured ${pct(x.measured)} · ${x.n} cases`}>
                    <div className="p" style={{ width: `${x.predicted * 100}%` }} /><div className="m" style={{ width: `${x.measured * 100}%` }} />
                  </div>,
                  <span key={x.band + "c"}>{pct(x.measured)} <span className="text-[11.5px] text-mute">n={x.n}</span></span>,
                ])}
              </div>
              <CalibrationControls cal={cal} onChange={refresh} />
            </SubCard>
            <SubCard title="Downtime and first-time fix by failure mode" sub="history before agents">
              <table className="tbl">
                <thead><tr><th>Mode</th><th>Failure</th><th className="num">Cases</th><th className="num">Downtime</th><th className="num">Labour</th><th className="num">First-time fix</th></tr></thead>
                <tbody>
                  {r.by_mode.map((x) => (
                    <tr key={x.root_cause}><td className="font-mono">{x.root_cause}</td><td>{x.name}</td><td className="num">{x.n}</td><td className="num">{x.downtime_h.toFixed(1)} h</td><td className="num">{x.labor_h.toFixed(1)} h</td><td className="num">{pct(x.first_time_fix)}</td></tr>
                  ))}
                </tbody>
              </table>
            </SubCard>
            <SubCard title="Live cases in the same lakehouse" sub={`${p}cases, Iceberg + newest Kafka records`}>
              <div className="flex flex-wrap gap-1.5">
                {r.live_cases.map((x) => <span key={x.trigger} className="rounded-full border border-line bg-soft px-2.5 py-0.5 text-[12px] text-mute"><b className="text-ink">{x.n}</b> {x.trigger}</span>)}
              </div>
            </SubCard>
          </div>
          {showSql && (
            <SubCard title="SQL" sub={`Flink, 'sql.snapshot.mode' = 'now' · ${r.seconds} s for all three`}>
              {Object.entries(r.sql || {}).map(([k, s]) => <div key={k}><div className="msg-sec !mt-1">{k}</div><pre className="sql">{s}</pre></div>)}
            </SubCard>
          )}
        </div>
      )}
    </div>
  );
}
