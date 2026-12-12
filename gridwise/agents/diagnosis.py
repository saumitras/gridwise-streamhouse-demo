"""Diagnosis agent (drafter) and Critic agent (reviewer): a reflection pair that talks through Kafka topics.

Diagnosis: on a new case it writes a fast first draft from the event-code signature; on a Critic "revise" it gathers
the evidence the Critic asked for; on a technician-confirmed check it re-ranks. Confidence numbers always come from
the deterministic score_causes tool, never from the model's text.
Critic: audits each draft against the live evidence and either approves it (downstream agents act) or sends it back.
"""
import json

from .. import config, world
from ..llm import run, trace
from ..state import STATE
from ..tools import FACTORS, score_causes
from ..world import iso
from .base import Agent

DIAG_SYSTEM = """You are the Diagnosis agent in a streaming service-operations system for a network of EV fast chargers.
A case arrives from the event stream. Rank the likely root causes and recommend the next best check for the field technician.

Rules:
- Confidence numbers come ONLY from the score_causes tool (deterministic, calibrated). Never invent or adjust a percentage.
- Ground every statement in tool results: cite event codes, sensor values, similar case IDs.
- Pick next_check_id from next_best_check or graph_paths; prefer checks the technician can do quickly or with a photo.
- Keep the summary to 2-3 plain sentences a field technician can act on.
Finish by calling submit_diagnosis."""

DRAFT_MODE = """MODE: FIRST DRAFT (fast). Latency matters: the fleet is live and a first answer is wanted within seconds.
Use at most 2 tool calls: score_causes with factors ["signature"] (event-code signature only), optionally lookup_code for the top code.
If the case trigger is "anomaly" (an early warning from Flink's built-in ML on telemetry, before any fault code), use
score_causes with factors ["signature", "sensor"] and say plainly that no fault code has arrived yet.
A Critic will review your draft against the full live evidence."""

REVISE_MODE = """MODE: REVISION. The Critic sent your draft back. Address every issue and request it raised:
gather the missing evidence (live readings with query_live_tables on the Lightning Tables through Confluent's Real-Time Context
Engine, sensor trend, similar cases, graph, fleet context) and call score_causes again with all
the factors the evidence supports. Say briefly what changed and why."""

RERANK_MODE = """MODE: RE-RANK. New evidence arrived: a technician confirmed a troubleshooting check result, or the charger's fault codes
arrived after an early warning (both are now part of the scoring payload).
Call score_causes (all factors) to re-rank, and explain in one or two sentences how the check moved the ranking. Recommend the next step."""

SUBMIT_DIAG = {"name": "submit_diagnosis", "description": "Submit the diagnosis for this case.",
               "input_schema": {"type": "object", "additionalProperties": False,
                                "required": ["summary", "reasoning", "next_check_id", "cited_codes", "changes"],
                                "properties": {"summary": {"type": "string"},
                                               "reasoning": {"type": "array", "items": {"type": "string"}},
                                               "next_check_id": {"type": "string"},
                                               "cited_codes": {"type": "array", "items": {"type": "string"}},
                                               "changes": {"type": "string", "description": "What changed vs the previous version (empty for v1)"}}}}

CRITIC_SYSTEM = """You are the Critic agent. You review a Diagnosis agent's draft for an EV charger fault case before
any technician is dispatched or parts are reserved. You are strict but fair.

Check:
1. Evidence completeness: which scoring factors were left out (factors_missing)? If live data exists for them (sensor trend,
   similar resolved cases, graph paths, fleet context), the draft must be revised to include them. Verify with your tools:
   read the charger's current sensors with query_live_tables (Lightning Table <prefix>device_state through Confluent's
   Real-Time Context Engine), e.g. SELECT * FROM `ev.device_state` WHERE charger_id = '...' ORDER BY last_reading DESC LIMIT 1.
2. Grounding: every claim must match tool results (codes, sensor values, cases). Flag anything unsupported.
3. Does the recommended next check actually separate the top causes?
The stream is live: sensor values and event counts keep moving between the draft and your review. Small drift in live
numbers is NOT a reason to revise; revise only for missing evidence, an unsupported claim, or a fact that would change
the ranking or the recommended check.
Approve only a draft that is complete and grounded. If you request a revision, list concrete requests (which evidence to add).
Finish by calling submit_verdict."""

SUBMIT_VERDICT = {"name": "submit_verdict", "description": "Approve the draft or send it back for revision.",
                  "input_schema": {"type": "object", "additionalProperties": False, "required": ["verdict", "issues", "requests", "note"],
                                   "properties": {"verdict": {"type": "string", "enum": ["approve", "revise"]},
                                                  "issues": {"type": "array", "items": {"type": "string"}},
                                                  "requests": {"type": "array", "items": {"type": "string"}},
                                                  "note": {"type": "string"}}}}


def _case_brief(c: dict) -> dict:
    return {k: c.get(k) for k in ("case_id", "charger_id", "operator", "priority", "trigger", "title", "codes")} | {
        "system": world.system_card(c["charger_id"])}


class Diagnosis(Agent):
    name = "diagnosis"
    topics = ["cases", "critiques", "check_results"]

    def wants(self, topic, m):
        if topic == "cases":
            return m.get("trigger") in ("sentinel", "screen_photo", "manual", "anomaly", "anomaly+sentinel") and m.get("status") == "open"
        if topic == "critiques":
            return m.get("verdict") == "revise"
        if topic == "check_results":
            return m.get("status") == "confirmed"
        return False

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c or c.get("status") == "resolved":
            return
        if topic == "check_results":  # make sure the view has the confirmed check before re-scoring
            import time as _t
            for _ in range(50):
                if any(x["check_id"] == m["check_id"] and x["result"] == m["result"] for x in STATE.confirmed_checks(cid)):
                    break
                _t.sleep(0.1)
        prev = STATE.latest_diagnosis(cid)
        escalation = topic == "cases" and m.get("trigger") == "anomaly+sentinel"
        if escalation and not prev:
            for _ in range(60):  # the early-warning draft is still running; re-rank after it lands
                import time as _t
                _t.sleep(0.5)
                prev = STATE.latest_diagnosis(cid)
                if prev:
                    break
        if topic == "cases" and prev and not escalation:
            return  # already diagnosed (replay)
        version = (prev or {}).get("version", 0) + 1
        if escalation:
            mode, tools, turns = RERANK_MODE, ["score_causes", "next_best_check", "query_live_tables", "get_recent_events"], 4
            ctx = {"case": _case_brief(c), "previous_diagnosis": _diag_brief(prev),
                   "new_evidence": {"fault_codes_now": m.get("codes"), "note": m.get("escalation")}}
        elif topic == "cases":
            mode, tools, turns = DRAFT_MODE, ["score_causes", "lookup_code"], 3
            ctx = {"case": _case_brief(c)}
        elif topic == "critiques":
            if m.get("version") != (prev or {}).get("version"):
                return
            mode, tools, turns = REVISE_MODE, ["query_live_tables", "get_device_state", "get_recent_events", "similar_cases", "graph_paths",
                                               "fleet_context", "lookup_code", "score_causes", "next_best_check"], 8
            ctx = {"case": _case_brief(c), "your_previous_draft": _diag_brief(prev), "critic": {k: m.get(k) for k in ("issues", "requests", "note")}}
        else:
            mode, tools, turns = RERANK_MODE, ["score_causes", "next_best_check", "get_device_state"], 4
            ctx = {"case": _case_brief(c), "previous_diagnosis": _diag_brief(prev),
                   "confirmed_check": {k: m.get(k) for k in ("check_id", "result", "finding", "source")}}
        trace(self.name, cid, "start", mode=mode.split(".")[0], version=version)
        final, calls = run(self.name, cid, DIAG_SYSTEM + "\n\n" + mode, json.dumps(ctx, default=str), tools, SUBMIT_DIAG, max_turns=turns)
        scores = [x["output"] for x in calls if x["name"] == "score_causes" and "causes" in x["output"]]
        if scores:
            score = scores[-1]
        else:  # the pipeline guarantees a deterministic score even if the model skipped the tool
            early = (c.get("trigger") == "anomaly")
            score = score_causes(cid, (["signature", "sensor"] if early else ["signature"]) if topic == "cases" and not escalation else None)
        final = final or {"summary": "Diagnosis agent returned no summary; ranking from score_causes.", "reasoning": [], "next_check_id": "",
                          "cited_codes": [], "changes": ""}
        top = score["causes"][0] if score["causes"] else {}
        nxt = world.CHECKS.get(final.get("next_check_id") or "")
        status = "approved" if topic == "check_results" else "draft"
        self.publish("diagnoses", {
            "case_id": cid, "version": version, "ts": iso(), "status": status, "top_mode": top.get("mode"),
            "top_confidence": top.get("confidence"), "decision": score["decision"], "causes": score["causes"],
            "factors_used": score["factors_used"], "factors_missing": score["factors_missing"], "provisional": score.get("provisional", False), "checks_applied": score["checks_applied"],
            "similar_case_ids": score["similar_case_ids"], "summary": final["summary"], "reasoning": final["reasoning"],
            "cited_codes": final["cited_codes"], "changes": final.get("changes", ""),
            "next_check": {"check_id": nxt["check_id"], "name": nxt["name"], "minutes": nxt["minutes"]} if nxt else None,
            "trigger_reason": "fault_codes_arrived" if escalation else {"cases": "first_draft", "critiques": "critic_revision", "check_results": "confirmed_check"}[topic],
            "tools_used": [x["name"] for x in calls], "model": config.MODELS[self.name]})


def _diag_brief(d: dict | None) -> dict | None:
    if not d:
        return None
    return {k: d.get(k) for k in ("version", "summary", "reasoning", "factors_used", "factors_missing", "decision", "next_check", "cited_codes")} | {
        "causes": [{"mode": c["mode"], "name": c["name"], "confidence": c["confidence"], "for": c["for"], "against": c["against"]} for c in d.get("causes", [])]}


class Critic(Agent):
    name = "critic"
    topics = ["diagnoses"]

    def wants(self, topic, m):
        return m.get("status") == "draft"

    def handle(self, topic, m):
        cid = m["case_id"]
        c = STATE.wait_case(cid, version=m.get("version") if topic == "diagnoses" else None)
        if not c:
            return
        v = m["version"]
        if v > config.MAX_REVISIONS:  # bounded loop: after N revisions the draft passes with a note for the engineer
            verdict = {"verdict": "approve", "issues": [], "requests": [], "note": f"Approved after {v - 1} revisions (revision limit)."}
            calls = []
        else:
            ctx = {"case": _case_brief(c), "draft": _diag_brief(m)}
            trace(self.name, cid, "start", version=v)
            verdict, calls = run(self.name, cid, CRITIC_SYSTEM, json.dumps(ctx, default=str),
                                 ["query_live_tables", "get_device_state", "get_recent_events", "similar_cases", "fleet_context", "lookup_code"],
                                 SUBMIT_VERDICT, max_turns=6)
            verdict = verdict or {"verdict": "approve", "issues": [], "requests": [], "note": "Critic returned no verdict."}
            # deterministic guardrail: a draft that left out scoring factors with live data cannot pass
            missing = [f for f in m.get("factors_missing", []) if f in FACTORS]
            if missing and verdict["verdict"] == "approve":
                verdict = {"verdict": "revise", "issues": verdict["issues"] + [f"Scoring left out: {', '.join(missing)}"],
                           "requests": verdict["requests"] + [f"Re-score with {', '.join(missing)} evidence"], "note": verdict["note"]}
        self.publish("critiques", {"case_id": cid, "version": v, "ts": iso(), **verdict, "tools_used": [x["name"] for x in calls]})
        if verdict["verdict"] == "approve":
            self.publish("diagnoses", {**m, "ts": iso(), "status": "approved", "approved_by": "critic", "critic_note": verdict.get("note")})
