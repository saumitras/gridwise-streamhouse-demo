"""Operations agents that act on an approved diagnosis: Dispatch, Parts, Fleet-watch, and Learning on resolution.
Each one reads live tables through tools and writes its decision to a topic. Hard rules (70% routing threshold, stock,
tenant boundaries) are enforced in code; the model chooses within them and explains."""
import json

from .. import config, world
from ..llm import run, trace
from ..state import STATE
from ..tools import check_inventory
from ..world import iso
from .base import Agent


def _approved(m):
    return m.get("status") == "approved"


# ------------------------------------------------------------------------------------------------ Dispatch
DISPATCH_SYSTEM = """You are the Dispatch agent for EV charger field service. A diagnosis was approved. The routing decision is already
made by policy (route_to_engineer when the top cause is >= 70% confident, otherwise escalate to the senior L2 engineer).
Pick the assignee from find_engineers: for route_to_engineer an on-shift field technician certified for the charger maker, with the lowest load;
for escalate_l2 the operator's senior engineer. Write a short brief the technician reads on their phone: what is wrong, what to
check first, what parts are being reserved. Finish by calling submit_work_order."""
SUBMIT_WO = {"name": "submit_work_order", "description": "Create the work order.",
             "input_schema": {"type": "object", "additionalProperties": False, "required": ["assignee_user_id", "brief", "eta_minutes"],
                              "properties": {"assignee_user_id": {"type": "string"}, "brief": {"type": "string"}, "eta_minutes": {"type": "integer"}}}}


class Dispatch(Agent):
    name = "dispatch"
    topics = ["diagnoses"]

    def wants(self, topic, m):
        return _approved(m)

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c:
            return
        active = [w for w in c["work_orders"] if w.get("status") not in ("done", "cancelled")]
        decision = m["decision"] if m["decision"] != "provisional" else "escalate_l2"  # never route on partial evidence
        if active and active[-1].get("decision") == decision:
            return  # routing unchanged by this version
        fix = world.FIXES.get(m.get("top_mode") or "", {})
        ctx = {"case": {k: c.get(k) for k in ("case_id", "charger_id", "priority", "title")}, "decision": decision,
               "recommended_fix": {**fix, "note": "The Parts agent is reserving these parts in parallel."},
               "diagnosis": {"summary": m.get("summary"), "top": [{k: x[k] for k in ("name", "confidence")} for x in m["causes"]],
                             "next_check": m.get("next_check")}}
        final, calls = run(self.name, cid, DISPATCH_SYSTEM, json.dumps(ctx, default=str), ["find_engineers", "get_case"], SUBMIT_WO, max_turns=4)
        eng = [e for x in calls if x["name"] == "find_engineers" for e in x["output"].get("engineers", [])]
        want_role = "service_engineer" if decision == "route_to_engineer" else "senior_engineer"
        valid = {e["user_id"] for e in eng if e["role"] == want_role}
        pick = (final or {}).get("assignee_user_id")
        if pick not in valid:  # policy check: right tenant and role
            pick = next((e["user_id"] for e in eng if e["role"] == want_role and e["on_shift"]), None) or \
                next((p["user_id"] for p in world.PEOPLE.values() if p["operator"] == c["operator"] and p["role"] == want_role), None)
        for w in active:
            self.publish("work_orders", {**w, "ts": iso(), "status": "cancelled", "reason": "re-routed"})
        wo = {"case_id": cid, "wo_id": f"WO-{cid[2:]}-{len(c['work_orders']) + 1}", "ts": iso(), "status": "proposed", "assignee": pick,
              "assignee_name": world.PEOPLE.get(pick, {}).get("name"), "decision": decision,
              "brief": (final or {}).get("brief", ""), "eta_minutes": (final or {}).get("eta_minutes"), "diagnosis_version": m["version"],
              "priority": c.get("priority")}
        self.publish("work_orders", wo)
        r = STATE.roster.get(pick)
        if r:
            self.publish("engineer_roster", {**r, "ts": iso(), "active_cases": r.get("active_cases", 0) + 1})


# ------------------------------------------------------------------------------------------------ Parts
PARTS_SYSTEM = """You are the Parts agent. Reserve the parts the field technician will need so they arrive with the right kit on the
first visit. Use fix_for for the top cause (and the second cause if it is close, within 15 points), check_inventory for stock,
and any confirmed inspection finding (for example burnt, discoloured or pitted DC pins or melted connector plastic calls for the
DC pin and seal kit P-PIN-KIT as well as the cable assembly). Do not reserve parts already reserved for this case. Release parts that the
new evidence rules out. Finish by calling submit_parts."""
SUBMIT_PARTS = {"name": "submit_parts", "description": "Reserve and release parts for the case.",
                "input_schema": {"type": "object", "additionalProperties": False, "required": ["reserve", "release", "note"],
                                 "properties": {"reserve": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                                                                       "required": ["part", "qty", "reason"],
                                                                                       "properties": {"part": {"type": "string"}, "qty": {"type": "integer"}, "reason": {"type": "string"}}}},
                                                "release": {"type": "array", "items": {"type": "string"}}, "note": {"type": "string"}}}}


class Parts(Agent):
    name = "parts"
    topics = ["diagnoses"]
    workers = 2

    def wants(self, topic, m):
        return _approved(m) and (m.get("top_confidence") or 0) >= 0.4

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c:
            return
        have = {p["part"]: p for p in c["parts"] if p.get("status") == "reserved"}
        findings = [{k: x.get(k) for k in ("check_id", "result", "finding")} for x in c["checks"] if x.get("status") == "confirmed"]
        ctx = {"case_id": cid, "system": world.system_card(c["charger_id"]),
               "causes": [{k: x[k] for k in ("mode", "name", "confidence")} for x in m["causes"]],
               "already_reserved": list(have), "confirmed_findings": findings}
        final, calls = run(self.name, cid, PARTS_SYSTEM, json.dumps(ctx, default=str), ["fix_for", "check_inventory"], SUBMIT_PARTS, max_turns=5)
        if not final:
            return
        for r in final["reserve"]:
            p = r["part"]
            if p in have or p not in world.PARTS:
                continue
            inv = check_inventory([p])["parts"][0]
            qty = max(1, min(int(r.get("qty") or 1), 3))
            ok = inv["available"] >= qty
            self.publish("parts_reservations", {"case_id": cid, "ts": iso(), "part": p, "qty": qty, "status": "reserved" if ok else "backordered",
                                                "description": inv["description"], "reason": r["reason"], "lead_days": inv["lead_days"],
                                                "diagnosis_version": m["version"]})
            if ok:
                cur = STATE.inventory.get(p, {"part": p, "on_hand": 0, "reserved": 0})
                self.publish("parts_inventory", {**cur, "ts": iso(), "reserved": cur.get("reserved", 0) + qty})
        for p in final["release"]:
            if p in have:
                self.publish("parts_reservations", {**have[p], "ts": iso(), "status": "released", "reason": final.get("note", "")})
                cur = STATE.inventory.get(p)
                if cur:
                    self.publish("parts_inventory", {**cur, "ts": iso(), "reserved": max(0, cur.get("reserved", 0) - have[p].get("qty", 1))})


# ------------------------------------------------------------------------------------------------ Fleet-watch
FLEET_SYSTEM = """You are the Fleet-watch agent. A fault on one EV charger was diagnosed. Find other chargers of the same operator
that share the failing component's batch (find_fleet_peers) and decide, from their live state, which need a preventive case
before they fail. A peer with early symptoms (connector or cabinet temperature above its baseline, derating or related warning codes) gets priority P2; a peer with no
symptoms but the same batch gets P3 (inspect at the next planned visit). Do not open a case for a system that already has an open
case. If a preventive case already exists for a peer (watch_case), update it instead when there is new evidence such as a
confirmed inspection finding on the original system. Recommend a concrete check for each. Finish by calling submit_fleet_actions."""
SUBMIT_FLEET = {"name": "submit_fleet_actions", "description": "Preventive actions for peer systems.",
                "input_schema": {"type": "object", "additionalProperties": False, "required": ["actions", "summary"],
                                 "properties": {"summary": {"type": "string"}, "actions": {"type": "array", "items": {
                                     "type": "object", "additionalProperties": False,
                                     "required": ["charger_id", "action", "priority", "reason", "recommended_check_id"],
                                     "properties": {"charger_id": {"type": "string"}, "action": {"type": "string", "enum": ["open", "update", "none"]},
                                                    "priority": {"type": "string", "enum": ["P2", "P3"]}, "reason": {"type": "string"},
                                                    "recommended_check_id": {"type": "string"}}}}}}}
HARDWARE_MODES = {"FM1", "FM2", "FM3", "FM4", "FM5"}


class FleetWatch(Agent):
    name = "fleetwatch"
    topics = ["diagnoses"]
    workers = 2

    def __init__(self):
        super().__init__()
        self.seen: dict[str, set] = {}

    def wants(self, topic, m):
        return _approved(m) and m.get("top_mode") in HARDWARE_MODES and (m.get("top_confidence") or 0) >= 0.55

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c:
            return
        findings = [{k: x.get(k) for k in ("check_id", "result", "finding")} for x in c["checks"] if x.get("status") == "confirmed"]
        key = f"{m['top_mode']}|{len(findings)}"
        if key in self.seen.setdefault(cid, set()):
            return
        self.seen[cid].add(key)
        ctx = {"source_case": cid, "source_system": world.system_card(c["charger_id"]),
               "diagnosis": {"top": m["causes"][0]["name"], "confidence": m["top_confidence"], "summary": m.get("summary")},
               "confirmed_findings_on_source": findings}
        final, calls = run(self.name, cid, FLEET_SYSTEM, json.dumps(ctx, default=str), ["find_fleet_peers", "get_device_state"], SUBMIT_FLEET, max_turns=5)
        if not final:
            return
        peers = {p["charger_id"]: p for x in calls if x["name"] == "find_fleet_peers" for p in x["output"].get("peers", [])}
        for a in final["actions"]:
            p = peers.get(a["charger_id"])
            if a["action"] == "none" or not p or p.get("open_case"):
                continue
            chk = world.CHECKS.get(a["recommended_check_id"])
            existing = p.get("watch_case")
            case_id = existing or f"PV-{cid[2:]}-{a['charger_id'][-3:]}"
            s = world.SYSTEMS[a["charger_id"]]
            self.publish("cases", {"case_id": case_id, "charger_id": a["charger_id"], "operator": s["operator"], "ts": iso(), "trigger": "fleet_watch",
                                   "priority": a["priority"], "status": "preventive",
                                   "title": f"Preventive: {', '.join(p['shared'])} shared with {c['charger_id']} ({m['causes'][0]['name']})",
                                   "reason": a["reason"], "source_case": cid,
                                   "recommended_check": {"check_id": chk["check_id"], "name": chk["name"]} if chk else None,
                                   "update": bool(existing)})
        trace(self.name, cid, "summary", summary=final.get("summary", ""))


# ------------------------------------------------------------------------------------------------ Learning
LEARN_SYSTEM = """You are the Learning agent. A case was resolved with an engineer-confirmed root cause. Compare what the agents
predicted with what was confirmed (get_case, similar_cases) and draft ONE short, specific lesson that would help future
diagnoses on this tenant: which signals (codes, sensor patterns, inspection findings) should point to the confirmed cause.
Lessons are reviewed by a senior engineer before they affect scoring. Finish by calling submit_lesson."""
SUBMIT_LESSON = {"name": "submit_lesson", "description": "Draft lesson for senior-engineer approval.",
                 "input_schema": {"type": "object", "additionalProperties": False, "required": ["text", "covers", "agent_was_right"],
                                  "properties": {"text": {"type": "string"}, "covers": {"type": "array", "items": {"type": "string"}},
                                                 "agent_was_right": {"type": "boolean"}}}}


class Learning(Agent):
    name = "learning"
    topics = ["resolutions"]
    workers = 1

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c:
            return
        d = STATE.latest_diagnosis(cid) or {}
        ctx = {"resolution": {k: m.get(k) for k in ("root_cause", "fix", "notes")}, "predicted_top": (d.get("causes") or [{}])[0].get("mode"),
               "predicted_confidence": d.get("top_confidence")}
        final, _ = run(self.name, cid, LEARN_SYSTEM, json.dumps(ctx, default=str) + f"\nCase: {cid}, system {c['charger_id']}",
                       ["get_case", "similar_cases"], SUBMIT_LESSON, max_turns=4)
        if not final:
            return
        n = len(STATE.lessons) + 1
        codes = list((c.get("codes") or {}).keys())
        self.publish("lessons", {"lesson_id": f"L-{n + 20:02d}", "ts": iso(), "status": "proposed", "operator": c["operator"], "text": final["text"],
                                 "covers": final["covers"], "source_case": cid, "agent_was_right": final["agent_was_right"],
                                 "case_record": {"case_id": cid, "operator": c["operator"], "charger_id": c["charger_id"], "manufacturer": world.SYSTEMS[c["charger_id"]]["manufacturer"],
                                                 "codes": codes, "symptom": c.get("title", ""), "root_cause": m["root_cause"], "fix": m.get("fix", ""),
                                                 "parts": [p["part"] for p in c["parts"] if p.get("status") == "reserved"], "labor_hours": 3.0,
                                                 "resolved_at": m["ts"], "engineer": m.get("engineer", ""), "notes": m.get("notes", "")}})
