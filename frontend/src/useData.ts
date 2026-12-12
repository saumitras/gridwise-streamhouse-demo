// Hooks that prefer a new endpoint and fall back to data derived from /api/state + /api/meta while it 404s.
import { useMemo } from "react";
import { useAppState, useIncidents, useMeta, useNetwork, useRuns, useWarnings, useWorkOrders } from "./hooks";
import { incidentsFromState, networkFromMeta, runsFromState, warningsFromState, workOrdersFromState } from "./derive";
import { matchTenant, useTenant } from "./context/tenant";
import type { IncidentRow, Network, Trace, Warning, WorkOrder } from "./types";

export interface WithFallback<T> { data: T | undefined; fallback: boolean; loading: boolean }

function pick<T>(q: { data?: T; error?: { notAvailable?: boolean } | null; isLoading: boolean }, derived: T | undefined): WithFallback<T> {
  if (q.data !== undefined) return { data: q.data, fallback: false, loading: false };
  if (q.error) return { data: derived, fallback: true, loading: derived === undefined };
  return { data: undefined, fallback: false, loading: true };
}

/** /api/network, or sites grouped from /api/meta systems by facility. Tenant-filtered client-side too. */
export function useNetworkData(): WithFallback<Network> {
  const q = useNetwork();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { tenant } = useTenant();
  const derived = useMemo(() => (q.data ? undefined : networkFromMeta(meta, state)), [q.data, meta, state]);
  const r = pick(q, derived);
  return useMemo(() => (r.data ? { ...r, data: { ...r.data, sites: r.data.sites.filter((s) => matchTenant(tenant, s)) } } : r), [r.data, r.fallback, r.loading, tenant]); // eslint-disable-line
}

export function useIncidentRows(): WithFallback<IncidentRow[]> {
  const q = useIncidents();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { tenant } = useTenant();
  const derived = useMemo(() => (q.data ? undefined : incidentsFromState(state, meta)), [q.data, state, meta]);
  const r = pick(q, derived);
  return { ...r, data: r.data?.filter((x) => matchTenant(tenant, x)) };
}

export function useWarningRows(): WithFallback<Warning[]> {
  const q = useWarnings();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { tenant } = useTenant();
  const sys = useMemo(() => new Map((meta?.systems || []).map((s) => [s.charger_id, s.operator])), [meta]);
  const derived = useMemo(() => (q.data ? undefined : warningsFromState(state, meta)), [q.data, state, meta]);
  const r = pick(q, derived);
  return { ...r, data: r.data?.filter((w) => !tenant || (sys.get(w.charger_id) ?? tenant) === tenant) };
}

export function useWorkOrderRows(): WithFallback<WorkOrder[]> {
  const q = useWorkOrders();
  const { data: meta } = useMeta();
  const { data: state } = useAppState();
  const { tenant } = useTenant();
  const sys = useMemo(() => new Map((meta?.systems || []).map((s) => [s.charger_id, s.operator])), [meta]);
  const derived = useMemo(() => (q.data ? undefined : workOrdersFromState(state, meta)), [q.data, state, meta]);
  const r = pick(q, derived);
  return { ...r, data: r.data?.filter((w) => !tenant || !w.charger_id || (sys.get(w.charger_id) ?? tenant) === tenant) };
}

export function useRunRows(params?: Record<string, string | number | undefined>): WithFallback<Trace[]> {
  const q = useRuns(params);
  const { data: state } = useAppState();
  const derived = useMemo(() => (q.data ? undefined : runsFromState(state)), [q.data, state]);
  return pick(q, derived);
}
