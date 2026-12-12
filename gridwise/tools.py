"""Tools the agents call. The same functions back the Python agents and the MCP server that Confluent Flink
Streaming Agents call (gridwise/mcp_server.py). Every tool reads live state (the Lightning-Table views) or reference data;
none of them lets a model set a number: confidence comes only from score_causes (scoring.py, deterministic)."""
import re

from . import config, scoring, world
from .state import STATE
from .world import iso, now

FACTORS = ("signature", "similar_cases", "graph", "sensor", "context")


def _words(t):
    return set(re.findall(r"[a-z]{4,}", (t or "").lower()))


def _case_or_system(case_id=None, charger_id=None):
    c = STATE.case(case_id) if case_id else None
    charger_id = charger_id or (c or {}).get("charger_id")
    return c, charger_id


# ---------------------------------------------------------------- evidence tools
def get_device_state(charger_id: str) -> dict:
    """Live device state: profile, status, latest sensors vs 7-day baseline, problem codes in the last 24 h."""
    d = STATE.device(charger_id)
    if not d:
        return {"error": f"unknown system {charger_id}"}
    from . import lightning
    lt = lightning.device_state(charger_id) if lightning.enabled() else None
    out = {k: d.get(k) for k in ("charger_id", "operator", "manufacturer", "model", "max_kw", "firmware", "facility", "city", "bay", "cable_batch",
                                  "module_batch", "age_months", "status", "open_case", "sensor_summary", "problem_codes_24h", "last_seen")}
    out["source"] = (f"Lightning Table {config.TOPIC_PREFIX}device_state (Confluent Cloud, {lightning.STATS['last_ms']} ms)"
                     if lt else "in-process materialized view (Lightning Table unavailable)")
    if lt:
        out["lightning_table_row"] = lt  # latest sensors as Flink keeps them in the upsert table
    return out


def get_recent_events(charger_id: str, limit: int = 15) -> dict:
    """The latest problem events (Warning/Error) for a system, newest last."""
    return {"charger_id": charger_id, "events": STATE.recent_events(charger_id, min(int(limit or 15), 40))}


def lookup_code(code: str) -> dict:
    """Knowledge-base entry for an event code and the failure modes it indicates (with link weights)."""
    k = world.KB.get(code)
    if not k:
        return {"code": code, "found": False}
    return {**k, "found": True, "indicates": [{"mode": r["mode"], "name": world.MODES[r["mode"]]["name"], "weight": r["weight"]}
                                               for r in world.modes_for_code(code)]}


def similar_cases(charger_id: str, codes: list | None = None, k: int = 5) -> dict:
    """Resolved cases of the same tenant with the most similar code signature (deterministic code overlap)."""
    s = world.SYSTEMS.get(charger_id)
    if not s:
        return {"error": f"unknown system {charger_id}"}
    codes = list(codes or STATE.problem_codes(charger_id).keys())
    qc = set(codes)
    hits = []
    for c in world.CASE_LIBRARY:
        if c["operator"] != s["operator"]:
            continue  # tenant data never crosses MPS boundaries
        cc = set(c["codes"])
        sc = round(0.8 * (len(qc & cc) / len(qc | cc) if qc | cc else 0), 3)
        if sc > 0:
            hits.append({"case_id": c["case_id"], "charger_id": c["charger_id"], "root_cause": c["root_cause"],
                         "cause_name": world.MODES[c["root_cause"]]["name"], "score": sc, "symptom": c["symptom"],
                         "fix": c["fix"], "notes": c.get("notes", "")[:160]})
    hits.sort(key=lambda h: -h["score"])
    return {"codes": codes, "hits": hits[:k]}


def graph_paths(codes: list) -> dict:
    """Knowledge-graph paths code -[INDICATES]-> failure mode, with the checks that confirm or rule out each mode."""
    rows = {}
    for c in codes or []:
        for r in world.modes_for_code(c):
            rows.setdefault(r["mode"], {"mode": r["mode"], "name": world.MODES[r["mode"]]["name"], "codes": []})["codes"].append(c)
    for m, r in rows.items():
        r["checks"] = [{"check_id": k, "name": v["name"], "relation": "confirms" if v["confirms"] == m else "rules_out"}
                       for k, v in world.CHECKS.items() if v["confirms"] == m or v.get("rules_out") == m]
        r["fix"] = world.FIXES.get(m)
    return {"rows": sorted(rows.values(), key=lambda r: -len(r["codes"]))}


def fleet_context(charger_id: str) -> dict:
    """Operator-wide context: units with the same firmware and their controller-reset events (live), matching bulletins."""
    s = world.SYSTEMS[charger_id]
    rows = []
    for o in world.SYSTEMS.values():
        if o["operator"] != s["operator"]:
            continue
        n = sum(v for c, v in STATE.problem_codes(o["charger_id"]).items() if c in world.PATTERN_CODES)
        if n or o["firmware"] == s["firmware"]:
            rows.append({"charger_id": o["charger_id"], "firmware": o["firmware"], "pattern_events_7d": n})
    codes = list(STATE.problem_codes(charger_id).keys())
    bulletins = [b for b in world.BULLETINS if (b.get("applies_to_software") and b["applies_to_software"] == s["firmware"]
                                                and b["manufacturer"] == s["manufacturer"])
                 or (s["cable_batch"] in b["text"] and any(c in b["text"] for c in codes))]
    return {"rows": rows, "bulletins": [{"bulletin_id": b["bulletin_id"], "title": b["title"]} for b in bulletins]}


# ---------------------------------------------------------------- deterministic score
def score_causes(case_id: str, factors: list | None = None) -> dict:
    """Deterministic, calibrated ranking of causes (scoring.py, calibration cal-v3, 70% routing threshold).
    `factors` limits the evidence gathered (a fast draft may use only the event-code signature); default: all five."""
    c = STATE.case(case_id)
    if not c:
        return {"error": f"unknown case {case_id}"}
    use = set(factors or FACTORS) & set(FACTORS)
    charger_id = c["charger_id"]
    codes = STATE.problem_codes(charger_id)
    if not codes and c.get("codes"):
        codes = dict(c["codes"])
    recent = STATE.problem_codes(charger_id, 30)
    sim = similar_cases(charger_id, list(codes)) if "similar_cases" in use else {"hits": []}
    paths = graph_paths(list(codes)) if "graph" in use else {"rows": []}
    trend = STATE.sensor_trend(charger_id) if "sensor" in use else {}
    card = world.system_card(charger_id)
    fleet = fleet_context(charger_id) if "context" in use else {"rows": [], "bulletins": []}
    lessons = [l for l in STATE.lessons.values() if l.get("status") == "approved" and l.get("operator") == c["operator"]]
    payload = {
        "issue": {"operator": c["operator"], "checks": STATE.confirmed_checks(case_id)},
        "codes": codes, "recent": recent or None,
        "cases": [{"case_id": h["case_id"], "root_cause": h["root_cause"], "score": h["score"]} for h in sim["hits"]],
        "paths": [{"mode": r["mode"], "codes": r["codes"]} for r in paths["rows"]],
        "trend": trend,
        "profile": {"firmware": card["firmware"], "age_months": card["age_months"]},
        "fleet_rows": [{"pattern_events_7d": r["pattern_events_7d"]} for r in fleet["rows"]],
        "bulletins": [{"bulletin_id": b["bulletin_id"]} for b in fleet["bulletins"]],
        "lessons": [{"lesson_id": l["lesson_id"], "status": l["status"], "operator": l["operator"], "covers": list(l.get("covers", []))} for l in lessons],
        "model": {"indicates": world.INDICATES,
                  "checks": {k: {"name": v["name"], "confirms": v["confirms"], "rules_out": v.get("rules_out")} for k, v in world.CHECKS.items()},
                  "modes": {k: m["name"] for k, m in world.MODES.items()}},
        "sensor_rules": world.SENSOR_RULES, "context_rules": world.CONTEXT_RULES,
        "weights": world.WEIGHTS, "factor_labels": world.FACTOR_LABELS, "recent_share": world.RECENT_SHARE,
        "calibration": world.CALIBRATION, "threshold": world.THRESHOLD,
    }
    r = scoring.score(payload)
    causes = [{"mode": x["mode"], "name": x["name"], "confidence": x["confidence"], "probability": x["probability"],
               "for": x["for"], "against": x["against"], "missing": x["missing"],
               "contributions": [{k: cc[k] for k in ("factor", "label", "weight", "value", "contribution", "note")} for cc in x["contributions"]]}
              for x in r["causes"]]
    missing = sorted(set(FACTORS) - use)
    # calibration cal-v3 was fitted on full evidence: a partial-evidence score is a ranking, not a calibrated confidence,
    # so it cannot route work (decision "provisional") until the full evidence is in
    return {"case_id": case_id, "factors_used": sorted(use), "factors_missing": missing, "provisional": bool(missing),
            "codes": codes, "causes": causes, "decision": "provisional" if missing else r["decision"], "threshold": r["threshold"],
            "calibration_version": r["calibration_version"], "checks_applied": payload["issue"]["checks"],
            "similar_case_ids": [h["case_id"] for h in sim["hits"]], "computed_at": iso()}


def next_best_check(case_id: str) -> dict:
    """The quickest check that best separates the top causes, skipping checks already confirmed."""
    d = STATE.latest_diagnosis(case_id)
    done = {c["check_id"] for c in STATE.confirmed_checks(case_id)}
    modes = [c["mode"] for c in (d or {}).get("causes", [])] if d else []
    if not modes:
        sc = score_causes(case_id)
        modes = [c["mode"] for c in sc.get("causes", [])]
    best = []
    for k, v in world.CHECKS.items():
        if k in done:
            continue
        if v["confirms"] in modes[:2] or v.get("rules_out") in modes[:2]:
            rank = modes.index(v["confirms"]) if v["confirms"] in modes else 3
            best.append((rank, v["minutes"], k))
    best.sort()
    return {"checks": [{**world.CHECKS[k], "photo_friendly": "(photo)" in world.CHECKS[k]["name"]} for _, _, k in best[:3]]}


# ---------------------------------------------------------------- operations tools
def get_case(case_id: str) -> dict:
    c = STATE.case(case_id)
    if not c:
        return {"error": f"unknown case {case_id}"}
    d = c["diagnoses"][-1] if c["diagnoses"] else None
    return {"case_id": case_id, "charger_id": c.get("charger_id"), "operator": c.get("operator"), "priority": c.get("priority"), "title": c.get("title"),
            "trigger": c.get("trigger"), "status": c.get("status"),
            "diagnosis": {k: d.get(k) for k in ("version", "status", "decision", "top_mode", "top_confidence", "next_check")} | {
                "causes": [{k: x[k] for k in ("mode", "name", "confidence")} for x in d.get("causes", [])]} if d else None,
            "work_orders": [{k: w.get(k) for k in ("wo_id", "status", "assignee", "decision")} for w in c["work_orders"]],
            "parts": [{k: p.get(k) for k in ("part", "qty", "status")} for p in c["parts"]],
            "checks": [{k: x.get(k) for k in ("check_id", "result", "status", "source", "finding")} for x in c["checks"]]}


def find_engineers(case_id: str) -> dict:
    """On-shift technicians of the case's operator with the right certification, with their current load (live roster)."""
    c = STATE.case(case_id)
    if not c:
        return {"error": f"unknown case {case_id}"}
    s = world.SYSTEMS[c["charger_id"]]
    cert = s["manufacturer"]
    from . import lightning
    live = lightning.roster(c["operator"]) if lightning.enabled() else None
    out = []
    for p in world.PEOPLE.values():
        if p["operator"] != c["operator"] or p["role"] not in ("service_engineer", "senior_engineer"):
            continue
        r = STATE.roster.get(p["user_id"], {})
        lr = (live or {}).get(p["user_id"])
        if lr and str(lr.get("ts") or "") >= str(r.get("ts") or ""):
            r = lr
        out.append({"user_id": p["user_id"], "name": p["name"], "role": p["role"], "level": p["level"], "region": p["region"],
                    "certified": cert in p["certs"], "on_shift": r.get("on_shift", False), "active_cases": r.get("active_cases", 0)})
    out.sort(key=lambda e: (not e["certified"], not e["on_shift"], e["active_cases"]))
    return {"case_id": case_id, "needs_cert": cert, "facility": world.FACILITIES[s["facility_id"]]["name"], "engineers": out,
            "source": f"Lightning Table {config.TOPIC_PREFIX}engineer_roster" if live is not None else "in-process view"}


def check_inventory(parts: list) -> dict:
    """Live stock for parts (on hand, reserved, lead time if not in stock)."""
    from . import lightning
    live = lightning.inventory([p for p in parts or [] if p in world.PARTS]) if lightning.enabled() else None
    out = []
    for p in parts or []:
        ref = world.PARTS.get(p)
        inv = STATE.inventory.get(p, {})
        lr = (live or {}).get(p)
        if lr and str(lr.get("ts") or "") >= str(inv.get("ts") or ""):
            inv = lr
        if not ref:
            out.append({"part": p, "known": False})
            continue
        out.append({"part": p, "description": ref["description"], "batch": ref["batch"], "cost": ref["cost"], "lead_days": ref["lead_days"],
                    "on_hand": inv.get("on_hand", 0), "reserved": inv.get("reserved", 0),
                    "available": inv.get("on_hand", 0) - inv.get("reserved", 0)})
    return {"parts": out, "source": f"Lightning Table {config.TOPIC_PREFIX}parts_inventory" if live is not None else "in-process view"}


def fix_for(mode: str) -> dict:
    """Recommended fix, parts and labour for a failure mode."""
    f = world.FIXES.get(mode)
    return {"mode": mode, "name": world.MODES.get(mode, {}).get("name"), **(f or {}), "found": bool(f)}


def find_fleet_peers(charger_id: str) -> dict:
    """Other units of the same operator that share a component batch (cable, power module), with their live state."""
    s = world.SYSTEMS[charger_id]
    out = []
    for o in world.SYSTEMS.values():
        if o["charger_id"] == charger_id or o["operator"] != s["operator"]:
            continue
        shared = [f"{label} {o[k]}" for k, label in world.PEER_KEYS.items() if o.get(k) and o.get(k) == s.get(k)]
        if not shared:
            continue
        d = STATE.device(o["charger_id"])
        out.append({"charger_id": o["charger_id"], "model": o["model"], "facility": world.FACILITIES[o["facility_id"]]["name"], "shared": shared,
                    "status": d.get("status"), "open_case": d.get("open_case"), "watch_case": d.get("watch"),
                    "problem_codes_24h": d.get("problem_codes_24h"),
                    "sensors_recent": {k: (v or {}).get("max_recent") for k, v in (d.get("sensor_summary") or {}).items()}})
    return {"charger_id": charger_id, "peers": out}


def query_live_tables(topic_name: str, query: str, max_rows: int = 20) -> dict:
    """Read-only SQL on a Lightning Table through Confluent's Real-Time Context Engine (MCP queryData)."""
    from . import rtce
    # Lightning Tables are named after the whole topic, so `ev.device_state` must be quoted as one name.
    # Agents often write `ev`.`device_state` or a bare ev.device_state, which the engine reports as a missing table.
    p = re.escape(config.TOPIC_PREFIX.rstrip("."))
    query = re.sub(rf"`({p})`\s*\.\s*`(\w+)`", r"`\1.\2`", query)
    query = re.sub(rf"(?<![`\w.])({p})\.(\w+)(?![`\w])", r"`\1.\2`", query)
    r = rtce.query(topic_name, query, max_rows)
    rows = (r.get("rows") or {}) if isinstance(r, dict) else {}
    if isinstance(rows, dict) and "data" in rows:
        cols = [c.get("name") for c in (rows.get("schema") or {}).get("columns", [])]
        data = [dict(zip(cols, row.get("row", []) if isinstance(row, dict) else row)) for row in rows.get("data", [])]
        return {"source": "Confluent Real-Time Context Engine (MCP queryData)", "ms": rtce.STATS["last_ms"], "rows": data[:max_rows or 20]}
    return {"source": "Confluent Real-Time Context Engine (MCP queryData)", "ms": rtce.STATS["last_ms"], "result": r}


# tool specs for the Anthropic Messages API: name -> (function, description, input schema)
def _obj(props: dict, required: list) -> dict:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


STR = {"type": "string"}
SPECS = {
    "query_live_tables": (query_live_tables,
                          "Read-only SQL on Confluent Lightning Tables through the Real-Time Context Engine. Tables: `ev.device_state` "
                          "(charger_id, connector_temp_c, cabinet_temp_c, fan_rpm, output_kw, last_reading), `ev.device_events` (charger_id, ts, "
                          "code, severity, evt_text), `ev.anomalies` (charger_id, sensor, actual, expected, upper_bound, fc_40s, ts), "
                          "`ev.parts_inventory` (part, on_hand, reserved, ts), `ev.engineer_roster` (user_id, name, operator, on_shift, active_cases, ts). "
                          "Supports WHERE, ORDER BY, LIMIT; no joins or aggregates. Upsert tables may return several versions of a key: use the newest.",
                          _obj({"topic_name": STR, "query": STR, "max_rows": {"type": "integer"}}, ["topic_name", "query", "max_rows"])),
    "get_device_state": (get_device_state, "Live state of one charger: profile, status, sensors vs 7-day baseline, problem codes in the last 24 h.",
                         _obj({"charger_id": STR}, ["charger_id"])),
    "get_recent_events": (get_recent_events, "Latest Warning/Error events (OCPP StatusNotification) of one charger.",
                          _obj({"charger_id": STR, "limit": {"type": "integer"}}, ["charger_id"])),
    "lookup_code": (lookup_code, "Knowledge-base meaning of an event code and the failure modes it indicates.", _obj({"code": STR}, ["code"])),
    "similar_cases": (similar_cases, "Resolved cases of the same tenant with a similar event-code signature.",
                      _obj({"charger_id": STR, "codes": {"type": "array", "items": STR}}, ["charger_id"])),
    "graph_paths": (graph_paths, "Knowledge-graph paths from codes to failure modes, with confirming checks and fixes.",
                    _obj({"codes": {"type": "array", "items": STR}}, ["codes"])),
    "fleet_context": (fleet_context, "Operator fleet context: units on the same firmware with controller-reset events, and matching service bulletins.", _obj({"charger_id": STR}, ["charger_id"])),
    "score_causes": (score_causes, "Deterministic calibrated ranking of causes for a case. The ONLY source of confidence numbers. "
                  "factors: subset of signature, similar_cases, graph, sensor, context (default all).",
                  _obj({"case_id": STR, "factors": {"type": "array", "items": {"type": "string", "enum": list(FACTORS)}}}, ["case_id"])),
    "next_best_check": (next_best_check, "Quickest checks that best separate the top causes.", _obj({"case_id": STR}, ["case_id"])),
    "get_case": (get_case, "Current case record: diagnosis, work orders, parts, checks.", _obj({"case_id": STR}, ["case_id"])),
    "find_engineers": (find_engineers, "On-shift technicians of the case's operator, certification (charger maker) and current load.", _obj({"case_id": STR}, ["case_id"])),
    "check_inventory": (check_inventory, "Live stock for part numbers.", _obj({"parts": {"type": "array", "items": STR}}, ["parts"])),
    "fix_for": (fix_for, "Recommended fix, parts and labour hours for a failure mode (FM1..FM10).", _obj({"mode": STR}, ["mode"])),
    "find_fleet_peers": (find_fleet_peers, "Chargers of the same operator sharing a cable or power-module batch, with live state.", _obj({"charger_id": STR}, ["charger_id"])),
}
