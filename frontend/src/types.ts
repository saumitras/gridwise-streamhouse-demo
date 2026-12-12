// Types mirroring the backend's JSON responses. Fields the backend may omit are optional.
// Records on topics are loosely typed (Rec) because each topic has its own shape.

export type Rec = Record<string, any>;

// ------------------------------------------------------------------ meta
export interface Tenant { operator?: string; id?: string; name: string; badge?: string; [k: string]: any }
export interface AgentMeta { name: string; runtime: string; model: string; topics: string[]; handled: number; busy: number }
export interface ChargerCard {
  charger_id: string; operator: string; bay?: string; manufacturer?: string; model?: string; max_kw?: number; firmware?: string;
  installed?: string; connector?: string; cable_batch?: string; cable_installed?: string; module_batch?: string; software?: string;
  facility?: string; city?: string; age_months?: number; site_id?: string; lat?: number; lon?: number;
}
export interface CheckDef { check_id: string; name: string; confirms?: string; rules_out?: string; minutes?: number; [k: string]: any }
export interface KbCode { code: string; meaning?: string; severity?: string; subsystem?: string; ocpp_error?: string; action?: string; manufacturer?: string; [k: string]: any }
export interface PartDef { part: string; description?: string; cost?: number; lead_days?: number; batch?: string }
export interface Calibration { version: string; points: [number, number][]; source?: string; previous?: Calibration | null }
export interface Meta {
  app_name: string; topic_prefix: string; threshold: number; calibration: string; calibration_table: Calibration;
  bus: { kind: string; label: string; ok?: boolean; messages?: number; errors?: number };
  lightning: { enabled: boolean; avg_ms?: number | null; last_ms?: number | null; ok?: number; fallbacks?: number; queries?: number };
  agents: AgentMeta[]; scenarios: Record<string, { label: string; expect: string }>; systems: ChargerCard[];
  tenants: Record<string, Tenant>; modes: Record<string, string>; checks: Record<string, CheckDef>; kb: Record<string, KbCode>;
  people: Record<string, { name: string; role: string }>; parts: Record<string, PartDef>; samples: string[]; sensors?: string[];
  topics?: Record<string, { desc: string; compacted: boolean; columns: string[] }>; uptime_s?: number;
  scoring_weights?: Record<string, number>; weights?: Record<string, number>;
}
export interface TenantRow { id: string; name: string; cities?: string[]; sites?: number; chargers?: number; sla_uptime?: number }

// ------------------------------------------------------------------ state and cases
export interface Device extends ChargerCard {
  status: string; last_seen?: string; sensors?: Record<string, number>; problem_events_15m?: number;
  open_case?: string | null; watch?: string | null; anomalies?: Anomaly[];
}
export interface Anomaly {
  charger_id?: string; sensor: string; actual: number; expected: number; upper_bound?: number; lower_bound?: number; band?: number;
  fc_12s?: number; fc_24s?: number; fc_40s?: number; eta_to_limit_s?: number | null; limit?: number; unit?: string; ts?: string; detected_at?: string; likely_mode?: string;
}
export interface Cause { mode: string; name: string; confidence: number; for?: string[]; against?: string[] }
export interface Diagnosis {
  case_id: string; version: number; ts: string; status: string; top_mode?: string | null; top_confidence?: number | null; decision?: string;
  causes?: Cause[]; factors_used?: string[]; factors_missing?: string[]; provisional?: boolean; summary?: string; reasoning?: string[];
  changes?: string; next_check?: { check_id: string; name: string; minutes?: number } | null; trigger_reason?: string; approved_by?: string;
  checks_applied?: Rec[]; similar_case_ids?: string[]; tools_used?: string[]; model?: string;
}
export interface Critique { case_id: string; version: number; ts: string; verdict: string; note?: string; issues?: string[]; requests?: string[] }
export interface WorkOrder {
  wo_id: string; case_id: string; ts?: string; created?: string; status: string; assignee?: string; assignee_name?: string; decision?: string;
  brief?: string; eta_minutes?: number; charger_id?: string; site_name?: string; city?: string; priority?: string; parts?: Rec[];
}
export interface PartRes { case_id: string; part: string; qty: number; status: string; description?: string; reason?: string; depot_id?: string; ts?: string; lead_days?: number }
export interface Photo { photo_id: string; url: string; check_id?: string; kind?: string; ts?: string }
export interface CheckResult {
  case_id: string; check_id: string; photo_id?: string; result: string; status: string; source?: string; confidence?: number;
  finding?: string; regions?: Region[]; photo_url?: string;
}
export interface Region { x: number; y: number; w: number; h: number; label?: string }
export interface Trace {
  ts: string; agent: string; case_id?: string; step: string; tool?: string; input?: any; output?: any; ms?: number;
  input_tokens?: number; output_tokens?: number; text?: string; tool_calls?: string[]; model?: string; turn?: number; [k: string]: any;
}
export interface Case {
  case_id: string; charger_id: string; operator?: string; ts?: string; status: string; trigger: string; priority: string; title: string;
  timeline?: { ts: string; kind: string; text: string }[]; diagnoses?: Diagnosis[]; critiques?: Critique[]; work_orders?: WorkOrder[];
  parts?: PartRes[]; photos?: Photo[]; checks?: CheckResult[]; traces?: Trace[]; anomaly?: Anomaly | null; lead_s?: number | null;
  escalation?: string | null; codes?: Record<string, number>; rule?: string; source_case?: string; reason?: string;
  recommended_check?: { check_id: string; name: string } | null; resolution?: { root_cause?: string; fix?: string; notes?: string } | null;
}
export interface Lesson { lesson_id: string; operator?: string; status: string; text: string; covers?: string[]; source_case?: string; source_issue?: string; approved_by?: string; ts?: string }
export interface RosterRow { user_id: string; name: string; operator?: string; on_shift: boolean; active_cases: number; region?: string; role?: string; level?: string; certs?: string[]; ts?: string }
export interface InventoryRow { part: string; on_hand: number; reserved: number; ts?: string; depot_id?: string }
export interface AppState {
  devices: Device[]; cases: Case[]; roster: RosterRow[]; inventory: InventoryRow[]; lessons: Lesson[]; traces: Trace[];
  counts: Record<string, number>; rates: Record<string, number>; topics: Record<string, string>;
}

// ------------------------------------------------------------------ overview / impact
export interface Journey { case_id: string; charger_id: string; trigger: string; steps: { step: string; t: number; note?: string }[] }
export interface Impact {
  fault_to_work_order_s?: number | null; fault_to_diagnosis_s?: number | null; early_warning_lead_s?: number | null; early_warnings?: number;
  chargers_down?: number; revenue_at_risk_inr_per_h?: number; preventive_cases?: number; parts_ready_rate?: number | null; work_orders?: number;
  history_downtime_h?: number | null; assumptions?: { tariff_inr_per_kwh: number; utilisation: number }; journeys?: Journey[];
}
export interface IncidentRow {
  case_id: string; charger_id: string; site_id?: string; site_name?: string; city?: string; operator?: string; trigger: string; priority: string;
  status: string; stage?: string; title: string; opened?: string; sla_due?: string; sla_breached?: boolean; owner?: string;
  top_mode?: string | null; top_confidence?: number | null; drivers_affected?: number; lead_s?: number | null;
}
export interface Overview {
  kpis: {
    uptime_pct?: number; sla_pct?: number; chargers_total?: number; chargers_down?: number; chargers_warning?: number; sites_total?: number;
    drivers_at_risk?: number; drivers_rebooked?: number; revenue_at_risk_inr_per_h?: number; revenue_protected_inr_today?: number;
    sessions_today?: number; fault_to_work_order_s?: number | null; early_warning_lead_s?: number | null;
  };
  incidents?: IncidentRow[]; activity?: { ts: string; agent: string; kind: string; text: string; case_id?: string }[]; timeline?: { ts: string; text: string; kind: string }[];
}
export interface Live {
  lightning: { enabled: boolean; updated?: number; ms?: number; device_state?: Record<string, Rec>; parts_inventory?: Rec; engineer_roster?: Rec;
    stats?: { queries?: number; ok?: number; fallbacks?: number; last_ms?: number; avg_ms?: number | null; last_error?: string | null } };
  rtce: { calls: number; ok: number; errors?: number; last_ms?: number | null; last_error?: string | null };
  rtce_url_set?: boolean;
}

// ------------------------------------------------------------------ network
export type SiteStatus = "ok" | "warning" | "anomaly" | "fault";
export interface Site {
  site_id: string; name: string; city: string; operator: string; lat: number; lon: number; chargers: string[];
  bays_total?: number; bays_free?: number; bays_charging?: number; bays_faulted?: number; bays_reserved?: number; queue?: number;
  status: SiteStatus | string; open_cases?: string[]; revenue_at_risk_inr_per_h?: number;
}
export interface Network { cities: { name: string; lat: number; lon: number }[]; sites: Site[]; depots: { depot_id: string; name: string; city: string; lat: number; lon: number }[] }
export interface BaySession { session_id: string; driver_id: string; driver_name: string; vehicle?: string; soc_pct?: number; kw?: number; kwh?: number; started?: string; eta_min?: number }
export interface Bay {
  bay_id: string; connector?: string; status: "available" | "charging" | "reserved" | "faulted" | "offline" | string;
  session?: BaySession | null; reservation?: { reservation_id: string; driver_id: string; driver_name: string; at?: string } | null;
}
export interface SiteCharger {
  charger_id: string; model?: string; manufacturer?: string; max_kw?: number; firmware?: string; cable_batch?: string; status: string;
  open_case?: string | null; sensors?: Record<string, number>; bays: Bay[];
}
export interface SiteDetail {
  site: Site; chargers: SiteCharger[]; queue: { driver_id: string; driver_name: string; vehicle?: string; arrived?: string; wait_min?: number }[];
  drivers_at_risk: DriverRiskRow[]; nearby: { site_id: string; name: string; distance_km: number; bays_free: number }[];
}

// ------------------------------------------------------------------ warnings and drivers
export interface Warning {
  charger_id: string; site_name?: string; city?: string; sensor: string; actual: number; expected: number; lower_bound?: number; upper_bound?: number;
  fc_12s?: number; fc_24s?: number; fc_40s?: number; eta_to_limit_s?: number | null; limit?: number; unit?: string; ts: string; case_id?: string | null; baseline?: number;
}
export interface Offer {
  offer_id: string; rank?: number; site_id: string; site_name: string; distance_km?: number; bays_free_live?: number; credit_inr?: number;
  status: "offered" | "selected" | "booked" | "expired" | "swapped" | string; reason?: string; source?: string;
}
export interface DriverRiskRow {
  driver_id: string; driver_name: string; vehicle?: string; kind: "session" | "reservation" | "queue" | string; site_id?: string; site_name?: string;
  charger_id?: string; bay_id?: string; risk: "HIGH" | "MEDIUM" | string; since?: string; status: string; offers?: Offer[];
}
export interface DriversAtRisk { counts: { at_risk?: number; offered?: number; booked?: number; expired?: number }; rows: DriverRiskRow[] }
export interface DriverDetail {
  driver: { driver_id: string; name: string; vehicle?: string; soc_pct?: number; phone_masked?: string };
  risk_row?: DriverRiskRow | null; offers: Offer[]; events: { ts: string; text: string }[];
}
export interface OfferActionResult { ok: boolean; offer?: Offer; swapped?: { from_site: string; to_site: string; reason?: string } | null; checked_ms?: number; checked_with?: string; bays_free?: number }

// ------------------------------------------------------------------ field and parts
export interface Technician { user_id: string; name: string; operator?: string; region?: string; level?: string; certs?: string[]; on_shift: boolean; active_cases: number }
export interface PartsData {
  depots: { depot_id: string; name: string; city?: string }[];
  stock: { part: string; description?: string; depot_id: string; on_hand: number; reserved: number; available: number }[];
  reservations: { case_id: string; part: string; qty: number; status: string; depot_id?: string; ts?: string }[];
}

// ------------------------------------------------------------------ intelligence
export type AgentKind = "claude" | "flink-agent" | "flink-sql" | "flink-ml" | "rules";
export interface AgentRow {
  name: string; label?: string; kind: AgentKind | string; runtime?: string; model?: string; tools?: string[]; topics_in?: string[]; topics_out?: string[];
  handled?: number; busy?: number; errors?: number; tokens_in?: number; tokens_out?: number; cost_usd?: number; description?: string; phase?: string; detail?: string;
}
export interface CopilotStep { tool: string; input?: any; sql?: string; rows?: Rec[]; ms?: number }
export interface CopilotAnswer { answer: string; steps?: CopilotStep[]; ms?: number; model?: string }
export interface Kb { codes?: KbCode[]; modes?: Rec[]; checks?: Rec[]; fixes?: Rec[]; bulletins?: Rec[]; lessons?: Lesson[] }
export interface Policies {
  routing_threshold: number; sentinel: { min_events: number; min_errors: number; window_min: number };
  anomaly: { connector_c: number; cabinet_c: number; fan_rpm: number };
  hitl: { action: string; requires: "none" | "technician" | "senior_engineer" | "ops_manager" | string; note?: string }[];
  recovery: { max_credit_inr: number; offers_per_driver: number };
}
export interface HistoryResult {
  calibration: { band: number; n: number; predicted: number; measured: number }[];
  by_mode: { root_cause: string; name: string; n: number; downtime_h: number; labor_h: number; first_time_fix: number }[];
  live_cases: { trigger: string; n: number }[]; seconds?: number; sql: Record<string, string>; ran_at?: number;
}
export interface History { result: HistoryResult | null; running: boolean; error: string | null; calibration: Calibration }

// ------------------------------------------------------------------ analytics
export interface ReliabilityRow { key: string; chargers?: number; uptime_pct?: number; incidents?: number; mttr_h?: number }
export interface Reliability { by_model: ReliabilityRow[]; by_batch: ReliabilityRow[]; by_firmware: ReliabilityRow[]; by_site: ReliabilityRow[]; trend: { day: string; uptime_pct: number; incidents: number }[] }
export interface Business {
  today: { revenue_protected_inr?: number; sessions_saved?: number; credits_inr?: number; truck_rolls_avoided?: number };
  trend: { day: string; revenue_lost_inr: number; revenue_protected_inr: number; incidents: number }[];
  by_tenant: { tenant: string; revenue_lost_inr: number; incidents: number }[];
}

// ------------------------------------------------------------------ data and admin
export interface Streamhouse {
  kafka?: { bootstrap?: string; topics: { name: string; rate?: number; count?: number }[] };
  flink?: { name: string; phase: string; detail?: string }[]; lightning?: { topic: string; phase: string }[];
  tableflow?: { topic: string; status: string }[]; rtce?: { calls: number; ok: number; last_ms?: number | null }; schema_registry?: { subjects?: number | string[] };
}
export interface UserRow { user_id: string; name: string; email_masked?: string; role: string; tenant?: string; last_active?: string }
export interface AuditRow { ts: string; actor: string; actor_kind: "agent" | "person" | "system" | string; action: string; target?: string; detail?: string | Record<string, unknown> | null }
export interface SimState { clock?: string | number; running?: boolean; speed?: number; scenarios?: Rec }
