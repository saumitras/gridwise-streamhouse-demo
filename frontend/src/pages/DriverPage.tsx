import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useDriver } from "../hooks";
import { post } from "../api";
import { usePageMeta } from "../context/page";
import { useToast } from "../context/toast";
import { Badge, Bar, Card, Empty, Q, StatusBadge } from "../components/ui";
import { Icon } from "../components/Icons";
import { ago, hhmmss, inr } from "../format";
import type { DriverDetail, Offer, OfferActionResult } from "../types";

interface Result extends OfferActionResult { action: "select" | "book"; at: number; site?: string }

export default function DriverPage() {
  const { driverId = "" } = useParams();
  const q = useDriver(driverId);
  const d = q.data?.driver;
  usePageMeta(d ? `Driver · ${d.name}` : `Driver ${driverId}`, d ? [d.vehicle, d.driver_id].filter(Boolean).join(" · ") : "Driver recovery");
  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12.5px]"><Link to="/drivers" className="link">← Driver recovery</Link></div>
      <Q q={q} endpoint={`/api/driver/${driverId}`}>{(data) => <Body data={data} driverId={driverId} />}</Q>
    </div>
  );
}

function Body({ data, driverId }: { data: DriverDetail; driverId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const { driver: d, risk_row: r } = data;
  const offers = [...(data.offers || [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));

  const act = async (o: Offer, action: "select" | "book") => {
    setBusy(o.offer_id + action);
    try {
      const res = await post<OfferActionResult>(`/api/driver/${encodeURIComponent(driverId)}/offer/${encodeURIComponent(o.offer_id)}/${action}`);
      setResult({ ...res, action, at: Date.now(), site: res.offer?.site_name || o.site_name });
      const ms = res.checked_ms != null ? ` (checked live in ${res.checked_ms} ms on Lightning Tables)` : "";
      if (res.swapped) toast(<><b>{res.swapped.from_site}</b> is full now — offering <b>{res.swapped.to_site}</b> instead{ms}</>, "warn");
      else toast(<>{action === "book" ? "Booked" : "Selected"} <b>{res.offer?.site_name || o.site_name}</b>{ms}</>, "ok");
    } catch (e) {
      toast(`${action === "book" ? "Book" : "Select"} failed: ${(e as Error).message}`, "error");
    }
    setBusy(null);
    qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith("/api/driver") });
  };

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <Card title={d.name} sub={d.vehicle}>
          <div className="kv">
            <span className="k">Driver ID</span><span className="font-mono">{d.driver_id}</span>
            {d.phone_masked && <><span className="k">Phone</span><span className="font-mono">{d.phone_masked}</span></>}
            {d.soc_pct != null && <><span className="k">Battery</span>
              <span className="flex items-center gap-2"><Bar value={d.soc_pct} max={100} tone={d.soc_pct < 20 ? "red" : d.soc_pct < 40 ? "amber" : "green"} h={7} /><b className="font-mono">{Math.round(d.soc_pct)}%</b></span></>}
          </div>
          {r && (
            <div className="mt-3 rounded-[10px] border border-red-100 bg-red-50 px-3 py-2 text-[12.5px]">
              <div className="mb-1 flex items-center gap-1.5"><Badge tone={r.risk === "HIGH" ? "red" : "amber"}>{r.risk} risk</Badge><StatusBadge s={r.status} /></div>
              {r.kind === "session" ? "Charging session interrupted" : r.kind === "reservation" ? "Reservation on a failing charger" : "Waiting in the queue"}
              {" at "}<b>{r.site_name || r.site_id}</b>{r.charger_id && <> on <span className="font-mono">{r.charger_id}</span></>}{r.bay_id && <> · {r.bay_id}</>}
              {r.since && <span className="text-mute"> · {ago(r.since)}</span>}
            </div>
          )}
        </Card>
        <Card title="Events" sub="What happened to this driver">
          {data.events?.length ? (
            <div className="flex flex-col">
              {[...data.events].reverse().map((e, i) => (
                <div key={i} className="grid grid-cols-[64px_1fr] gap-2 border-b border-dashed border-line py-1.5 text-[12.5px] last:border-0">
                  <span className="font-mono text-[11.5px] text-dim">{hhmmss(e.ts)}</span><span>{e.text}</span>
                </div>
              ))}
            </div>
          ) : <Empty>No events yet.</Empty>}
        </Card>
      </div>
      <div className="flex flex-col gap-4">
        {result && <ResultPanel r={result} onClose={() => setResult(null)} />}
        <Card title="Offers" sub="Nearest sites with free bays, from the Driver-recovery agent; every Select and Book re-checks the bays live">
          {offers.length ? (
            <div className="flex flex-col gap-2.5">
              {offers.map((o) => (
                <div key={o.offer_id} className={"flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-2.5 " + (o.status === "booked" ? "border-green-100 bg-green-50" : o.status === "selected" ? "border-teal-100 bg-teal-50" : o.status === "expired" || o.status === "swapped" ? "border-line bg-side opacity-70" : "border-line bg-white")}>
                  <div className="grid h-8 w-8 flex-none place-items-center rounded-full bg-soft font-mono text-[12px] font-bold text-mute">#{o.rank ?? "–"}</div>
                  <div className="min-w-[200px] flex-1">
                    <div className="flex flex-wrap items-center gap-2"><b>{o.site_name}</b><StatusBadge s={o.status} />
                      {o.source && <Badge tone={o.source.includes("flink") ? "violet" : "blue"}>{o.source}</Badge>}</div>
                    <div className="text-[12px] text-mute">
                      {o.distance_km != null && <>{o.distance_km.toFixed(1)} km · </>}
                      {o.bays_free_live != null && <><b className={o.bays_free_live > 0 ? "text-green" : "text-red"}>{o.bays_free_live}</b> bays free (live) · </>}
                      {o.credit_inr ? <>{inr(o.credit_inr)} credit</> : "no credit"}
                    </div>
                    {o.reason && <div className="text-[12px] text-mute">{o.reason}</div>}
                  </div>
                  <div className="flex flex-none gap-1.5">
                    <button className="btn sm" disabled={o.status !== "offered" || !!busy} onClick={() => act(o, "select")}>{busy === o.offer_id + "select" ? "Checking…" : "Select"}</button>
                    <button className="btn primary sm" disabled={o.status !== "selected" || !!busy} onClick={() => act(o, "book")}>{busy === o.offer_id + "book" ? "Checking…" : "Book"}</button>
                  </div>
                </div>
              ))}
            </div>
          ) : <Empty>No offers yet: the recovery agent is looking for free bays nearby.</Empty>}
        </Card>
      </div>
    </div>
  );
}

function ResultPanel({ r, onClose }: { r: Result; onClose: () => void }) {
  const ms = r.checked_ms != null ? `${r.checked_ms} ms` : "a few ms";
  const swapped = !!r.swapped;
  const via = r.checked_with || "Lightning Tables";
  const free = r.bays_free != null ? ` · ${r.bays_free} bay${r.bays_free === 1 ? "" : "s"} free now` : "";
  return (
    <div className={"flex items-start gap-3 rounded-card border px-4 py-3 shadow-card " + (swapped ? "border-amber-100 bg-amber-50" : r.ok === false ? "border-red-100 bg-red-50" : "border-green-100 bg-green-50")}>
      <div className={"mt-0.5 " + (swapped ? "text-amber" : "text-green")}><Icon name="bolt" size={18} /></div>
      <div className="min-w-0 flex-1 text-[13px]">
        {swapped ? (
          <>
            <div className="text-[14px] font-semibold text-amber"><b>{r.swapped!.from_site}</b> is full now — offering <b>{r.swapped!.to_site}</b> instead</div>
            <div className="text-mute">Checked live in <b>{ms}</b> on {via}{free}{r.swapped!.reason ? ` · ${r.swapped!.reason}` : ""}</div>
          </>
        ) : (
          <>
            <div className="font-semibold text-green">{r.action === "book" ? "Booked" : "Selected"} {r.site || ""}</div>
            <div className="text-mute">Bays re-checked live in <b>{ms}</b> on {via}{free}{r.ok === false ? " · the backend did not accept the action" : ""}</div>
          </>
        )}
      </div>
      <button className="btn ghost sm !px-1.5" onClick={onClose} title="Dismiss"><Icon name="close" /></button>
    </div>
  );
}
