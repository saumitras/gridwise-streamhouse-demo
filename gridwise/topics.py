"""Topic catalogue. Each topic has flat, typed columns (what Flink SQL, Tableflow and Lightning Tables see as table
columns) plus one `body` STRING column with the rest of the message as JSON. Python code works with plain dicts;
encode()/decode() move fields in and out of `body`, so the wire format stays Flink-friendly."""
import json

from .config import TOPIC_PREFIX

S, I, D, B = "string", "integer", "number", "boolean"

# name: (key field, {column: type}, compacted?, what it is)
TOPICS = {
    "device_events": ("charger_id", {"charger_id": S, "operator": S, "ts": S, "code": S, "severity": S, "subsystem": S, "evt_text": S, "source": S}, False,
                      "Charger status events (OCPP StatusNotification: errorCode + vendor code)"),
    "sensor_readings": ("charger_id", {"charger_id": S, "operator": S, "ts": S, "sensor": S, "value": D}, False,
                        "Charger telemetry: connector and cabinet temperature, fan speed, output power"),
    "cases": ("case_id", {"case_id": S, "charger_id": S, "operator": S, "ts": S, "trigger": S, "priority": S, "status": S, "title": S}, False,
              "Cases opened by Sentinel (fault detected), Fleet-watch (preventive) or screen photos"),
    "diagnoses": ("case_id", {"case_id": S, "version": I, "ts": S, "status": S, "top_mode": S, "top_confidence": D, "decision": S}, False,
                  "Ranked causes per case version; confidence from the deterministic score_causes tool"),
    "critiques": ("case_id", {"case_id": S, "version": I, "ts": S, "verdict": S}, False,
                  "Critic verdicts on diagnosis drafts (approve or revise, with reasons)"),
    "work_orders": ("case_id", {"case_id": S, "wo_id": S, "ts": S, "status": S, "assignee": S, "decision": S}, False,
                    "Dispatch decisions: route to an on-shift technician or escalate to L2"),
    "parts_reservations": ("case_id", {"case_id": S, "ts": S, "part": S, "qty": I, "status": S}, False,
                           "Parts reserved or released for a case"),
    "parts_inventory": ("part", {"part": S, "ts": S, "on_hand": I, "reserved": I}, True, "Live parts stock (compacted)"),
    "engineer_roster": ("user_id", {"user_id": S, "ts": S, "name": S, "operator": S, "on_shift": B, "active_cases": I, "region": S}, True,
                        "Engineer shift roster and load (compacted)"),
    "inspection_photos": ("case_id", {"photo_id": S, "case_id": S, "check_id": S, "charger_id": S, "ts": S, "url": S, "kind": S}, False,
                          "Photo links (the image stays in object storage; only the link travels on Kafka)"),
    "check_results": ("case_id", {"case_id": S, "check_id": S, "ts": S, "result": S, "status": S, "source": S}, False,
                      "Troubleshooting check results: proposed by the Visual Inspector, confirmed by a technician"),
    "resolutions": ("case_id", {"case_id": S, "ts": S, "root_cause": S, "fix": S}, False, "Engineer-confirmed root cause and fix"),
    "lessons": ("lesson_id", {"lesson_id": S, "ts": S, "status": S, "operator": S}, False, "Lessons drafted by the Learning agent; a senior engineer approves"),
    # -------------------------------------------------------------- charging network: sites, bays, drivers
    "sites": ("site_id", {"site_id": S, "operator": S, "name": S, "city": S, "lat": D, "lon": D, "bays_total": I, "nearby": S, "nearby_km": S}, True,
              "Charging sites with location and the nearest sites of the same operator (reference, compacted)"),
    "bay_state": ("bay_id", {"bay_id": S, "site_id": S, "charger_id": S, "operator": S, "connector": I, "status": S, "driver_id": S,
                             "session_id": S, "soc_pct": D, "kw": D, "eta_min": I, "ts": S}, True,
                  "Live state of every connector (bay): available, charging, reserved, faulted (compacted)"),
    "sessions": ("session_id", {"session_id": S, "bay_id": S, "site_id": S, "charger_id": S, "driver_id": S, "operator": S, "event": S,
                                "soc_pct": D, "kwh": D, "ts": S}, False,
                 "Charging session events: start, stop, interrupted (OCPP TransactionEvent)"),
    "reservations": ("reservation_id", {"reservation_id": S, "driver_id": S, "site_id": S, "charger_id": S, "bay_id": S, "operator": S,
                                        "kind": S, "at": S, "status": S, "ts": S}, True,
                     "Driver bookings and interrupted sessions waiting for a charger (compacted)"),
    "charger_status": ("charger_id", {"charger_id": S, "site_id": S, "operator": S, "status": S, "case_id": S, "since": S, "ts": S}, True,
                       "Operational status per charger from the incident pipeline: ok, anomaly, fault (compacted)"),
    "driver_offers": ("offer_id", {"offer_id": S, "driver_id": S, "rank": I, "site_id": S, "credit_inr": I, "status": S, "source": S,
                                   "reason": S, "ts": S}, True,
                      "Recovery offers per driver: where to charge instead, and the credit (compacted)"),
    "case_history": ("case_id", {"case_id": S, "charger_id": S, "operator": S, "manufacturer": S, "root_cause": S, "predicted_mode": S,
                                  "predicted_confidence": D, "correct": B, "labor_hours": D, "downtime_hours": D, "first_time_fix": B,
                                  "parts": S, "resolved_at": S}, False,
                     "Resolved cases with what was predicted and what was true; Tableflow lands it in Iceberg for calibration and KPIs"),
    # written by Confluent Cloud Flink (flink/*.sql), read by gridwise/agents/bridge.py; Flink creates these topics
    "sentinel_cases": ("case_id", {"case_id": S, "charger_id": S, "mode": S, "n_events": I, "n_errors": I, "detected_at": S}, False,
                       "Flink SQL Sentinel output (OVER window over device_events)"),
    "flink_drafts": ("case_id", {"case_id": S, "charger_id": S, "status": S, "response": S}, False,
                     "Flink Streaming Agent drafter output (AI_RUN_AGENT ev_drafter)"),
    "flink_reviews": ("case_id", {"case_id": S, "charger_id": S, "draft": S, "status": S, "critic": S}, False,
                      "Flink Streaming Agent critic output over each draft (AI_RUN_AGENT ev_critic)"),
    "device_state": ("charger_id", {"charger_id": S, "operator": S, "connector_temp_c": D, "cabinet_temp_c": D, "fan_rpm": D, "output_kw": D, "last_reading": S}, True,
                     "Latest sensors per charger, maintained by Flink; a Lightning Table for agents' point lookups"),
    "anomalies": ("charger_id", {"charger_id": S, "sensor": S, "ts": S, "actual": D, "expected": D, "lower_bound": D, "upper_bound": D,
                                 "fc_12s": D, "fc_24s": D, "fc_40s": D, "detected_at": S}, False,
                  "Flink ML_DETECT_ANOMALIES + ML_FORECAST per charger x sensor (flink/40_anomaly.sql): a reading outside the forecast band"),
    "site_availability": ("site_id", {"site_id": S, "bays_total": I, "bays_free": I, "bays_charging": I, "bays_faulted": I, "as_of": S}, True,
                          "Free / charging / faulted bays per site, a Flink materialized table over bay_state (a Lightning Table)"),
    "driver_risk": ("reservation_id", {"reservation_id": S, "driver_id": S, "site_id": S, "charger_id": S, "kind": S, "at": S,
                                       "charger_state": S, "risk": S, "case_id": S}, True,
                    "Drivers whose booking or session depends on a failing charger, a Flink materialized table (reservations x charger_status)"),
    "flink_offers": ("driver_id", {"driver_id": S, "reservation_id": S, "site_id": S, "status": S, "response": S}, False,
                     "Raw output of the Flink driver-recovery Streaming Agent (AI_RUN_AGENT ev_recovery)"),
    "agent_traces": ("case_id", {"agent": S, "case_id": S, "ts": S, "step": S, "ms": I}, False, "Every agent step and tool call, for the glass box"),
}


FLINK_OWNED = {"sentinel_cases", "flink_drafts", "flink_reviews", "device_state", "anomalies", "site_availability", "driver_risk", "flink_offers"}


def topic(name: str) -> str:
    return TOPIC_PREFIX + name


def short(full: str) -> str:
    return full[len(TOPIC_PREFIX):] if full.startswith(TOPIC_PREFIX) else full


def encode(name: str, d: dict) -> dict:
    cols = TOPICS[name][1]
    out = {c: d.get(c) for c in cols}
    rest = {k: v for k, v in d.items() if k not in cols}
    out["body"] = json.dumps(rest, ensure_ascii=False, default=str) if rest else None
    return out


def decode(name: str, d: dict) -> dict:
    d = dict(d)
    if name in FLINK_OWNED:
        return d
    body = d.pop("body", None)
    if body:
        try:
            d.update(json.loads(body))
        except (TypeError, ValueError):
            d["body"] = body
    return d


def json_schema(name: str) -> dict:
    """JSON Schema for Schema Registry (Flink reads the topic as a table with these columns)."""
    cols = TOPICS[name][1]
    props = {c: {"type": ["null", t]} for c, t in cols.items()}
    props["body"] = {"type": ["null", "string"]}
    return {"$schema": "http://json-schema.org/draft-07/schema#", "title": name, "type": "object", "properties": props,
            "additionalProperties": False}
