import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Rec, Region } from "../types";
import { Icon } from "../components/Icons";
import { PhotoBoxes } from "../components/Photo";
import { Drawer } from "../components/Drawer";
import { Humanized } from "../components/humanize";
import { useMeta } from "../hooks";
import { hhmmss } from "../format";

interface LB { url: string; regions?: Region[] | null; caption?: ReactNode }
interface Msg { topic: string; m: Rec }
interface OverlayCtx {
  openLightbox: (url: string, regions?: Region[] | null, caption?: ReactNode) => void;
  openMessage: (topic: string, m: Rec) => void;
  closeMessage: () => void;
  message: Msg | null;
}
const Ctx = createContext<OverlayCtx>({ openLightbox: () => {}, openMessage: () => {}, closeMessage: () => {}, message: null });

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [lb, setLb] = useState<LB | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);
  const { data: meta } = useMeta();
  const openLightbox = useCallback((url: string, regions?: Region[] | null, caption?: ReactNode) => setLb({ url, regions, caption }), []);
  const openMessage = useCallback((topic: string, m: Rec) => setMsg({ topic, m }), []);
  const closeMessage = useCallback(() => setMsg(null), []);
  useEffect(() => {
    if (!lb) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setLb(null); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [lb]);
  return (
    <Ctx.Provider value={{ openLightbox, openMessage, closeMessage, message: msg }}>
      {children}
      <Drawer open={!!msg} onClose={closeMessage}
        title={msg ? <MsgTitle topic={msg.topic} m={msg.m} /> : "Message"}
        sub={msg ? `${meta?.topic_prefix || ""}${msg.topic} · ${hhmmss(msg.m.ts)}` : ""}>
        {msg && <Humanized topic={msg.topic} m={msg.m} />}
      </Drawer>
      {lb && (
        <div data-lightbox-open className="fixed inset-0 z-[80] flex items-center justify-center bg-[rgba(17,20,24,.78)] p-10" onClick={(e) => { if (e.target === e.currentTarget) setLb(null); }}>
          <button className="btn sm absolute top-4 right-4 !px-1.5" onClick={() => setLb(null)} title="Close (Esc)"><Icon name="close" /></button>
          <div className="flex max-h-[90vh] max-w-[min(1100px,92vw)] flex-col gap-2.5 rounded-card bg-white p-3.5">
            <PhotoBoxes url={lb.url} regions={lb.regions} className="[&_img]:max-h-[calc(90vh-110px)] [&_img]:w-auto [&_img]:cursor-default" />
            {lb.caption && <div className="max-w-[900px] text-[13px]">{lb.caption}</div>}
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}
export const useOverlays = () => useContext(Ctx);

function MsgTitle({ topic, m }: { topic: string; m: Rec }) {
  // title only; the body is rendered by <Humanized>
  const { title } = useTitle(topic, m);
  return <>{title}</>;
}
function useTitle(topic: string, m: Rec) {
  const { data: meta } = useMeta();
  const SENSOR: Record<string, string> = { connector_temp_c: "Connector temperature", cabinet_temp_c: "Cabinet temperature", fan_rpm: "Fan speed", output_kw: "Output power" };
  switch (topic) {
    case "device_events": return { title: `${m.code} on ${m.charger_id}` };
    case "sensor_readings": return { title: `${SENSOR[m.sensor] || m.sensor} · ${m.charger_id}` };
    case "cases": return { title: `Case ${m.case_id}` };
    case "diagnoses": return { title: `Diagnosis v${m.version} · ${m.case_id}` };
    case "critiques": return { title: `Critic · ${m.case_id} v${m.version}` };
    case "work_orders": return { title: `Work order ${m.wo_id}` };
    case "parts_reservations": return { title: `Part ${m.part}` };
    case "parts_inventory": return { title: `Stock · ${m.part}` };
    case "engineer_roster": return { title: `Roster · ${m.name}` };
    case "inspection_photos": return { title: m.kind === "error_screen" ? `Screen photo · ${m.charger_id}` : `Inspection photo · ${m.case_id}` };
    case "check_results": return { title: `${m.check_id} · ${m.case_id}` };
    case "resolutions": return { title: `Resolved · ${m.case_id}` };
    case "lessons": return { title: `Lesson ${m.lesson_id}` };
    case "anomalies": return { title: `Anomaly · ${m.charger_id} ${m.sensor}` };
    case "agent_traces": return { title: m.step === "tool_call" ? `${m.agent} · ${m.tool}` : m.step === "model_turn" ? `${m.agent} · model turn ${m.turn}` : `${m.agent} · ${m.step}` };
    case "sessions": return { title: `Session · ${m.driver_name || m.driver_id || m.session_id || ""}` };
    case "reservations": return { title: `Reservation · ${m.driver_name || m.driver_id || ""}` };
    case "driver_offers": return { title: `Offer · ${m.driver_name || m.driver_id || ""}` };
    default: return { title: `${meta?.topic_prefix || ""}${topic}` };
  }
}
