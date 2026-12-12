import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, Empty, Loading, StatusBadge } from "../../components/ui";
import { Icon } from "../../components/Icons";
import { useMeta, useSim } from "../../hooks";
import { ApiError, post, postForm } from "../../api";
import { useToast } from "../../context/toast";
import { useOverlays } from "../../context/overlays";

export default function Simulation() {
  const { data: meta } = useMeta();
  const sim = useSim();
  const toast = useToast();
  const qc = useQueryClient();
  const { openLightbox } = useOverlays();
  const [busy, setBusy] = useState<string | null>(null);

  const inject = async (scenario: string) => {
    setBusy(scenario);
    try {
      const r = await post<{ label: string; expect: string }>("/api/inject", { scenario });
      toast(<><b>Fault injected:</b> {r.label}<br /><span className="text-[12px] text-mute">Expect: {r.expect}</span></>, "warn");
    } catch (e) { toast(`Inject failed: ${(e as Error).message}`, "error"); }
    setBusy(null);
  };
  const sample = meta?.samples?.find((s) => s.startsWith("error_screen"));
  const unit = sample ? sample.replace(/^error_screen_/, "").replace(/\.[a-z]+$/i, "") : "";
  const screen = async () => {
    if (!sample) return;
    setBusy("screen");
    try {
      const fd = new FormData();
      fd.append("kind", "error_screen");
      fd.append("charger_id", unit);
      fd.append("sample", sample);
      await postForm("/api/photo", fd);
      toast("Screen photo sent: the Visual Inspector will read the codes and publish them to device_events.", "ok");
    } catch (e) { toast(`Screen photo failed: ${(e as Error).message}`, "error"); }
    setBusy(null);
  };
  const reset = async () => {
    if (!confirm("Reset the simulation? Open cases, offers and work orders from the scenario clock are cleared.")) return;
    setBusy("reset");
    try {
      await post("/api/sim/reset");
      toast("Simulation reset.", "ok");
      qc.invalidateQueries();
    } catch (e) {
      toast(e instanceof ApiError && e.notAvailable ? "Reset is not available yet" : `Reset failed: ${(e as Error).message}`, e instanceof ApiError && e.notAvailable ? "warn" : "error");
    }
    setBusy(null);
  };

  const scenarios = Object.entries(meta?.scenarios || {});
  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
      <Card title="Fault scenarios" sub="Each injects telemetry and events on the real Kafka topics; the agents react as they would in production" className="xl:col-span-2">
        {!meta ? <Loading /> : !scenarios.length ? <Empty>No scenarios.</Empty> : (
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            {scenarios.map(([k, v]) => (
              <div key={k} className="flex flex-col gap-2 rounded-xl border border-line bg-side px-3.5 py-3">
                <div className="font-medium">{v.label}</div>
                <div className="flex-1 text-[12.5px] text-mute">Expect: {v.expect}</div>
                <div><button className="btn primary sm" disabled={busy === k} onClick={() => inject(k)}><Icon name="bolt" size={13} />{busy === k ? "Injecting…" : "Inject"}</button></div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="flex flex-col gap-3">
        <Card title="Screen photo" sub="A charger that lost its backend connection">
          {sample ? (
            <>
              <img src={`/assets/photos/${sample}`} alt="charger error screen" className="mb-2 w-full cursor-zoom-in rounded-[10px] border border-line"
                onClick={() => openLightbox(`/assets/photos/${sample}`, null, `Display of ${unit}`)} />
              <div className="mb-2.5 text-[12.5px] text-mute">
                Send a photo of the display of <b className="font-mono text-ink">{unit}</b>. The Visual Inspector reads the codes and publishes them as charger events, so Sentinel can open a case without a log feed.
              </div>
              <button className="btn primary sm" disabled={busy === "screen"} onClick={screen}><Icon name="camera" size={14} />{busy === "screen" ? "Sending…" : "Send screen photo"}</button>
            </>
          ) : <Empty>No error_screen sample photo on the server.</Empty>}
        </Card>

        <Card title="Scenario clock" sub="Known beats and a one-command reset">
          {sim.data ? (
            <div className="kv mb-3">
              <span className="k">Status</span><span><StatusBadge s={sim.data.running ? "running" : "stopped"} /></span>
              <span className="k">Clock</span><span className="font-mono">{sim.data.clock != null ? String(sim.data.clock) : "–"}</span>
              <span className="k">Speed</span><span>{sim.data.speed != null ? `${sim.data.speed}×` : "–"}</span>
            </div>
          ) : (
            <div className="mb-3 text-[12.5px] text-dim">{sim.error ? "The scenario clock (/api/sim) is not available yet." : "Loading…"}</div>
          )}
          <button className="btn danger sm" disabled={busy === "reset"} onClick={reset}><Icon name="refresh" size={14} />{busy === "reset" ? "Resetting…" : "Reset simulation"}</button>
        </Card>
      </div>
    </div>
  );
}
