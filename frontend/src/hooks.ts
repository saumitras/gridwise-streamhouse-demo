import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { api, ApiError, withParams } from "./api";
import { useTenant } from "./context/tenant";
import type {
  AgentRow, AppState, AuditRow, Business, Case, DriverDetail, DriversAtRisk, History, Impact, IncidentRow, Kb, Live, Meta,
  Network, Overview, PartsData, Policies, Reliability, SimState, SiteDetail, Streamhouse, Technician, TenantRow,
  Trace, UserRow, Warning, WorkOrder,
} from "./types";

interface Opts { interval?: number | false; tenant?: boolean; enabled?: boolean; params?: Record<string, string | number | undefined> }

/** Polling JSON query. Keeps the previous data between refetches (no flicker); 404s are not retried but polling continues. */
export function useApi<T>(path: string, { interval = 5000, tenant = false, enabled = true, params }: Opts = {}): UseQueryResult<T, ApiError> {
  const { tenant: t } = useTenant();
  const full = withParams(path, { ...(tenant ? { tenant: t } : {}), ...(params || {}) });
  return useQuery<T, ApiError>({
    queryKey: [full],
    queryFn: () => api<T>(full),
    refetchInterval: interval,
    placeholderData: keepPreviousData,
    enabled,
    retry: (n, e) => !(e instanceof ApiError && e.notAvailable) && n < 2,
    refetchOnWindowFocus: false,
  });
}

// ------------------------------------------------------------------ existing endpoints
export const useMeta = () => useApi<Meta>("/api/meta", { interval: 10000 });
export const useAppState = () => useApi<AppState>("/api/state", { interval: 2500 });
export const useLive = () => useApi<Live>("/api/live", { interval: 3000 });
export const useImpact = () => useApi<Impact>("/api/impact", { interval: 4000 });
export const useCase = (id?: string) => useApi<Case>(`/api/case/${encodeURIComponent(id || "")}`, { interval: 2000, enabled: !!id });
export const useHistory = (interval: number | false = false) => useApi<History>("/api/history", { interval });

// ------------------------------------------------------------------ new endpoints (may 404 for a while)
export const useTenants = () => useApi<TenantRow[]>("/api/tenants", { interval: 30000 });
export const useOverview = () => useApi<Overview>("/api/overview", { interval: 4000, tenant: true });
export const useNetwork = () => useApi<Network>("/api/network", { interval: 5000, tenant: true });
export const useSite = (id?: string) => useApi<SiteDetail>(`/api/site/${encodeURIComponent(id || "")}`, { interval: 3000, enabled: !!id });
export const useIncidents = () => useApi<IncidentRow[]>("/api/incidents", { interval: 3000, tenant: true });
export const useWarnings = () => useApi<Warning[]>("/api/warnings", { interval: 3000, tenant: true });
export const useDriversAtRisk = () => useApi<DriversAtRisk>("/api/drivers/at-risk", { interval: 3000, tenant: true });
export const useDriver = (id?: string) => useApi<DriverDetail>(`/api/driver/${encodeURIComponent(id || "")}`, { interval: 3000, enabled: !!id });
export const useWorkOrders = () => useApi<WorkOrder[]>("/api/workorders", { interval: 4000, tenant: true });
export const useTechnicians = () => useApi<Technician[]>("/api/technicians", { interval: 5000, tenant: true });
export const useParts = () => useApi<PartsData>("/api/parts", { interval: 5000, tenant: true });
export const useAgents = () => useApi<AgentRow[]>("/api/agents", { interval: 4000, tenant: true });
export const useRuns = (params?: Record<string, string | number | undefined>) => useApi<Trace[]>("/api/runs", { interval: 4000, tenant: true, params });
export const useKb = () => useApi<Kb>("/api/kb", { interval: 10000, tenant: true });
export const usePolicies = () => useApi<Policies>("/api/policies", { interval: false, tenant: true });
export const useReliability = () => useApi<Reliability>("/api/reliability", { interval: 15000, tenant: true });
export const useBusiness = () => useApi<Business>("/api/business", { interval: 15000, tenant: true });
export const useWeeklyReport = () => useApi<{ markdown: string; generated?: string }>("/api/report/weekly", { interval: false, tenant: true });
export const useStreamhouse = () => useApi<Streamhouse>("/api/streamhouse", { interval: 5000 });
export const useUsers = () => useApi<UserRow[]>("/api/users", { interval: 15000, tenant: true });
export const useAudit = (limit = 200) => useApi<AuditRow[]>("/api/audit", { interval: 5000, tenant: true, params: { limit } });
export const useSim = () => useApi<SimState>("/api/sim", { interval: 5000 });

/** Endpoint missing (404 etc.) and no data has ever arrived. */
export const missing = (q: UseQueryResult<unknown, ApiError>) => !q.data && !!q.error && q.error.notAvailable;
