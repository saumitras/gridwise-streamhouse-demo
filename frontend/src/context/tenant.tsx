import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

interface TenantCtx { tenant: string; setTenant: (t: string) => void }
const Ctx = createContext<TenantCtx>({ tenant: "", setTenant: () => {} });

/** Selected operator ("" = all operators). Passed as ?tenant= to list endpoints and used to filter client-side. */
export function TenantProvider({ children }: { children: ReactNode }) {
  const [tenant, setTenant] = useState<string>(() => localStorage.getItem("cf.tenant") || "");
  useEffect(() => localStorage.setItem("cf.tenant", tenant), [tenant]);
  return <Ctx.Provider value={{ tenant, setTenant }}>{children}</Ctx.Provider>;
}
export const useTenant = () => useContext(Ctx);

/** Client-side filter for records that carry an operator / tenant field. */
export function matchTenant(tenant: string, rec: { operator?: string; tenant?: string } | null | undefined) {
  if (!tenant || !rec) return true;
  const op = rec.operator ?? rec.tenant;
  return !op || op === tenant;
}
