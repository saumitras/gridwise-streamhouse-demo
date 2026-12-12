import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

interface PageMeta { title?: ReactNode; subtitle?: ReactNode }
const Ctx = createContext<{ meta: PageMeta; set: (m: PageMeta) => void }>({ meta: {}, set: () => {} });

export function PageMetaProvider({ children }: { children: ReactNode }) {
  const [meta, set] = useState<PageMeta>({});
  return <Ctx.Provider value={{ meta, set }}>{children}</Ctx.Provider>;
}
export const usePageMetaValue = () => useContext(Ctx).meta;

/** Override the top-bar title/subtitle for detail pages (defaults come from the nav). Pass strings so the effect stays cheap. */
export function usePageMeta(title?: string, subtitle?: string) {
  const { set } = useContext(Ctx);
  useEffect(() => {
    set({ title, subtitle });
    return () => set({});
  }, [title, subtitle, set]);
}
