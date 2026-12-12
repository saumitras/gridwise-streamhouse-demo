"""Sentinel: watches the raw event stream and opens a case when a system shows a fault burst.
Deterministic (no LLM), so it is also expressed as a Flink SQL windowed query (flink/20_sentinel.sql).

Rule: within 15 minutes, >= 4 problem events of one failure mode's indicating codes, at least one of them Error-level
(a hard fault). Machines without a log feed: one Error-level code read from a screen photo opens a case at once."""
import time
from collections import defaultdict, deque

from .. import world
from ..llm import trace
from ..state import STATE
from ..world import iso, now, parse
from .base import Agent

WINDOW_S = 15 * 60
MIN_EVENTS, MIN_ERRORS = 4, 1


class Sentinel(Agent):
    name = "sentinel"
    topics = ["device_events"]
    workers = 1
    llm = False

    def __init__(self):
        super().__init__()
        self.win: dict[str, deque] = defaultdict(deque)
        self.opened: dict[str, float] = {}
        self.seq = int(time.time()) % 9000 + 1000
        self.escalated: set = set()

    def wants(self, topic, m):
        return m.get("severity") in world.PROBLEM_SEVERITIES

    def handle(self, topic, m):
        sid = m["charger_id"]
        if sid not in world.SYSTEMS:
            return
        w = self.win[sid]
        w.append(m)
        t = parse(m["ts"]).timestamp()
        while w and parse(w[0]["ts"]).timestamp() < t - WINDOW_S:
            w.popleft()
        dev = STATE.devices.get(sid, {})
        early = STATE.cases.get(dev.get("open_case") or "") or {}
        if early.get("trigger") == "anomaly" and early["case_id"] not in self.escalated:
            self._escalate(sid, w, early, t)
            return
        if dev.get("open_case") or time.time() - self.opened.get(sid, 0) < 120:
            return  # one open case per system
        man = world.SYSTEMS[sid]["manufacturer"]
        best = None
        for mode in world.MODES:
            codes = {c for c in world.codes_for_mode(mode, man)}
            hits = [e for e in w if e["code"] in codes]
            errs = [e for e in hits if e["severity"] == "Error"]
            if len(hits) >= MIN_EVENTS and len(errs) >= MIN_ERRORS and (not best or len(hits) > best[1]):
                best = (mode, len(hits), len(errs))
        from_screen = m.get("source") == "screen_photo" and m["severity"] == "Error"
        if not best and not from_screen:
            return
        self.seq += 1
        cid = f"C-{self.seq}"
        self.opened[sid] = time.time()
        counts = defaultdict(int)
        for e in w:
            counts[e["code"]] += 1
        top = ", ".join(f"{c} ×{n}" for c, n in sorted(counts.items(), key=lambda kv: -kv[1])[:3])
        mins = max(1, round((t - parse(w[0]["ts"]).timestamp()) / 60))
        s = world.SYSTEMS[sid]
        case = {"case_id": cid, "charger_id": sid, "operator": s["operator"], "ts": iso(), "priority": "P1",
                "trigger": "screen_photo" if from_screen and not best else "sentinel", "status": "open",
                "title": f"Fault burst on {s['model']} ({sid}): {len(w)} problem events in {mins} min — {top}",
                "codes": dict(counts), "window_minutes": mins, "rule": f">= {MIN_EVENTS} events of one failure mode's codes, >= {MIN_ERRORS} Error, 15 min"}
        self.publish("cases", case)
        trace(self.name, cid, "case_opened", rule=case["rule"], codes=dict(counts))

    def _escalate(self, sid, w, early, t):
        """The charger now reports the fault that Flink ML flagged earlier: escalate the early-warning case, don't open another."""
        man = world.SYSTEMS[sid]["manufacturer"]
        for mode in world.MODES:
            codes = set(world.codes_for_mode(mode, man))
            hits = [e for e in w if e["code"] in codes]
            if len(hits) >= MIN_EVENTS and any(e["severity"] == "Error" for e in hits):
                break
        else:
            return
        self.escalated.add(early["case_id"])
        counts = defaultdict(int)
        for e in w:
            counts[e["code"]] += 1
        lead = int(t - parse(early["ts"]).timestamp()) if early.get("ts") else None
        top = ", ".join(f"{c} ×{n}" for c, n in sorted(counts.items(), key=lambda kv: -kv[1])[:3])
        self.publish("cases", {"case_id": early["case_id"], "charger_id": sid, "operator": early.get("operator"), "ts": iso(),
                               "trigger": "anomaly+sentinel", "priority": "P1", "status": "open", "title": early.get("title"),
                               "codes": dict(counts), "escalated_by": "sentinel", "lead_s": lead,
                               "escalation": f"Fault codes arrived {lead} s after the Flink ML early warning: {top}"})
        trace(self.name, early["case_id"], "escalated", lead_s=lead, codes=dict(counts))

