import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import { cx } from "./ui";

/** Right-hand slide-over panel (message inspector, run details). Esc closes. */
export function Drawer({ open, onClose, title, sub, children, wide, actions }: {
  open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; wide?: boolean; actions?: ReactNode;
}) {
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[data-lightbox-open]")) onClose(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [open, onClose]);
  return (
    <aside aria-hidden={!open}
      className={cx("fixed top-4 right-4 bottom-4 z-[60] flex flex-col rounded-card border border-line bg-white shadow-pop transition-transform duration-200",
        max ? "left-4" : wide ? "w-[min(720px,calc(100vw-32px))]" : "w-[min(500px,calc(100vw-32px))]",
        open ? "translate-x-0" : "invisible translate-x-[110%]")}>
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 pt-3 pb-2.5">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-[15px] font-semibold">{title}</h2>
          {sub && <p className="m-0 truncate text-[12px] text-mute">{sub}</p>}
        </div>
        <div className="flex flex-none items-center gap-1">
          {actions}
          <button className="btn ghost sm !px-1.5" title={max ? "Exit full screen" : "Full screen"} onClick={() => setMax(!max)}><Icon name={max ? "min" : "max"} /></button>
          <button className="btn ghost sm !px-1.5" title="Close (Esc)" onClick={onClose}><Icon name="close" /></button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3">{open && children}</div>
    </aside>
  );
}
