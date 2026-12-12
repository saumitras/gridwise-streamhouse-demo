import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

type Kind = "info" | "ok" | "warn" | "error";
interface Toast { id: number; body: ReactNode; kind: Kind }
const Ctx = createContext<(body: ReactNode, kind?: Kind) => void>(() => {});
let seq = 0;

const BORDER: Record<Kind, string> = { info: "border-l-teal", ok: "border-l-green", warn: "border-l-amber", error: "border-l-red" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const toast = useCallback((body: ReactNode, kind: Kind = "info") => {
    const id = ++seq;
    setItems((xs) => [...xs.slice(-4), { id, body, kind }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 6000);
  }, []);
  return (
    <Ctx.Provider value={toast}>
      {children}
      <div className="fixed right-5 bottom-5 z-[90] flex flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}
            className={`toast-anim max-w-[420px] cursor-pointer rounded-[10px] border border-line border-l-[3px] bg-white px-3.5 py-2.5 text-[13px] shadow-card ${BORDER[t.kind]}`}>
            {t.body}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
export const useToast = () => useContext(Ctx);
