"""Bridges from Flink outputs back to the shared topics, used when an agent runs in Confluent Cloud Flink.

AGENT_SENTINEL=flink   : Flink SQL (flink/20_sentinel.sql) writes <prefix>sentinel_cases; this republishes them as cases.
AGENT_DIAGNOSIS=flink  : Flink Streaming Agents (drafter -> flink_drafts -> critic -> flink_reviews, AI_RUN_AGENT) write the
                         draft and the critic's review; this attaches the deterministic score_causes ranking (numbers never come from a
                         model) and publishes an approved diagnosis, so Dispatch, Parts and Fleet-watch carry on unchanged.
"""
import json
import time
import logging
import re

from .. import bus, config, world
from ..llm import trace
from ..state import STATE
from ..tools import score_causes
from ..world import iso, parse
from .base import Agent

log = logging.getLogger("gridwise.bridge")


SENSOR_LIMITS = {  # where the charger itself acts: derate or stop. The forecast says how soon a drifting sensor gets there.
    "connector_temp_c": ("rise", 70.0, "°C", "connector derate", "FM1", 3.0),   # last: min drift from baseline
    "cabinet_temp_c": ("rise", 50.0, "°C", "cabinet derate", "FM3", 1.8),
    "fan_rpm": ("drop", 1500.0, "rpm", "fan-failure alarm", "FM3", 400.0),
}


def eta_to_limit(sensor: str, m: dict) -> int | None:
    """Seconds until the Flink ML_FORECAST path crosses the sensor's limit (linear between forecast points), None if not within 40 s."""
    direction, limit = SENSOR_LIMITS[sensor][:2]
    pts = [(0, m.get("actual")), (12, m.get("fc_12s")), (24, m.get("fc_24s")), (40, m.get("fc_40s"))]
    pts = [(t, v) for t, v in pts if isinstance(v, (int, float))]
    beyond = (lambda v: v >= limit) if direction == "rise" else (lambda v: v <= limit)
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if beyond(v0):
            return t0
        if beyond(v1) and v1 != v0:
            return int(t0 + (t1 - t0) * (limit - v0) / (v1 - v0))
    return 0 if pts and beyond(pts[0][1]) else None


class AnomalyWatch(Agent):
    """Opens an early-warning case from Flink's built-in ML (ML_DETECT_ANOMALIES + ML_FORECAST on <prefix>anomalies), before the
    charger reports any fault code. Two out-of-band readings of the same sensor in the drift direction within 30 s open the case,
    so a single noisy point never does. Sentinel escalates the same case when the error codes arrive."""
    name = "anomaly_watch"
    topics = ["anomalies"]
    llm = False
    workers = 1

    def __init__(self):
        super().__init__()
        self.hits: dict[tuple, list] = {}
        self.opened: dict[str, float] = {}
        self.seq = int(time.time()) % 9000 + 1000

    def wants(self, topic, m):
        return m.get("sensor") in SENSOR_LIMITS and m.get("charger_id") in world.SYSTEMS

    def handle(self, topic, m):
        sid, sensor = m["charger_id"], m["sensor"]
        try:
            age = time.time() - parse(m.get("detected_at") or m.get("ts")).timestamp()
        except (TypeError, ValueError):
            age = 0
        if age > 120:
            return  # replay of an old anomaly
        direction = SENSOR_LIMITS[sensor][0]
        act, exp = m.get("actual"), m.get("expected")
        if not isinstance(act, (int, float)) or not isinstance(exp, (int, float)) or (act > exp) != (direction == "rise"):
            return
        now_t = time.time()
        h = [t for t in self.hits.get((sid, sensor), []) if now_t - t < 30] + [now_t]
        self.hits[(sid, sensor)] = h
        base = world.BASELINE.get(sid, {}).get(sensor)
        if isinstance(base, (int, float)) and (act - base if direction == "rise" else base - act) < SENSOR_LIMITS[sensor][5]:
            return  # outside the forecast band but still close to this charger's normal: wait for a real drift
        dev = STATE.devices.get(sid, {})
        if len(h) < 2 or dev.get("open_case") or now_t - self.opened.get(sid, 0) < 180:
            return
        self.opened[sid] = now_t
        self.seq += 1
        cid = f"A-{self.seq}"
        s = world.SYSTEMS[sid]
        _, limit, unit, what, mode, _ = SENSOR_LIMITS[sensor]
        eta = eta_to_limit(sensor, m)
        band = m.get("upper_bound") if direction == "rise" else m.get("lower_bound")
        fc = f"; forecast reaches the {what} limit ({limit:g} {unit}) in ~{eta} s" if eta is not None else ""
        self.publish("cases", {
            "case_id": cid, "charger_id": sid, "operator": s["operator"], "ts": iso(), "trigger": "anomaly", "priority": "P2", "status": "open",
            "title": f"Early warning on {s['model']} ({sid}): {sensor} {act:.1f} {unit}, expected {exp:.1f} "
                     f"(band {'≤' if direction == 'rise' else '≥'} {band:.1f}){fc}. No fault code yet (Flink ML)",
            "codes": {}, "rule": "Flink ML_DETECT_ANOMALIES (ARIMA, 99.9% band) twice in 30 s + ML_FORECAST, flink/40_anomaly.sql",
            "anomaly": {"sensor": sensor, "actual": act, "expected": exp, "band": band, "fc_12s": m.get("fc_12s"), "fc_24s": m.get("fc_24s"),
                        "fc_40s": m.get("fc_40s"), "eta_to_limit_s": eta, "limit": limit, "unit": unit, "likely_mode": mode,
                        "detected_at": m.get("detected_at")}})
        trace(self.name, cid, "case_opened", sensor=sensor, actual=act, expected=exp, eta_to_limit_s=eta, runtime="flink ml")


class FlinkBridge(Agent):
    name = "flink_bridge"
    llm = False
    workers = 2

    def __init__(self):
        super().__init__()
        self.topics = []
        if config.AGENT_RUNTIME["sentinel"] == "flink":
            self.topics.append("sentinel_cases")
        if config.AGENT_RUNTIME["diagnosis"] == "flink":
            self.topics.append("flink_reviews")
        if config.AGENT_RUNTIME.get("recovery") == "flink":
            self.topics.append("flink_offers")
        self.seen = set()

    def start(self):
        if self.topics:
            self.bus.subscribe(self.name, self.topics, self._dispatch)

    def handle(self, topic, m):
        if topic == "flink_offers":
            self._offers(m)
            return
        if topic == "sentinel_cases":
            cid = m.get("case_id")
            if not cid or cid in self.seen or cid in STATE.cases or (STATE.devices.get(m.get("charger_id")) or {}).get("open_case"):
                return  # the OVER window emits on every qualifying event; the first one opens the case
            self.seen.add(cid)
            s = world.SYSTEMS.get(m.get("charger_id"), {})
            self.publish("cases", {"case_id": cid, "charger_id": m["charger_id"], "operator": s.get("operator"), "ts": iso(), "trigger": "sentinel",
                                   "priority": "P1", "status": "open", "runtime": "flink",
                                   "title": f"Fault burst on {s.get('model')} ({m['charger_id']}): {m.get('n_events')} events of {m.get('mode')} codes in 15 min (Flink SQL)",
                                   "codes": STATE.problem_codes(m["charger_id"], 15), "rule": "Flink SQL OVER window, flink/20_sentinel.sql"})
            trace("sentinel", cid, "case_opened", runtime="flink")
        elif topic == "flink_reviews":
            cid = m.get("case_id")
            c = STATE.wait_case(cid)
            if not c:
                return
            text = m.get("draft") or ""
            critic = m.get("critic") or ""
            parsed = {}
            mt = re.search(r"\{.*\}", text, re.S)
            if mt:
                try:
                    parsed = json.loads(mt.group(0))
                except ValueError:
                    pass
            score = score_causes(cid)
            prev = STATE.latest_diagnosis(cid)
            top = score["causes"][0] if score["causes"] else {}
            nxt = world.CHECKS.get(parsed.get("next_check_id", ""))
            self.publish("diagnoses", {"case_id": cid, "version": (prev or {}).get("version", 0) + 1, "ts": iso(), "status": "approved",
                                       "approved_by": "flink critic agent", "critic_note": critic[:800], "top_mode": top.get("mode"),
                                       "top_confidence": top.get("confidence"), "decision": score["decision"], "causes": score["causes"],
                                       "factors_used": score["factors_used"], "factors_missing": score["factors_missing"], "provisional": False,
                                       "summary": parsed.get("summary") or text[:600], "reasoning": parsed.get("reasoning", []),
                                       "next_check": {"check_id": nxt["check_id"], "name": nxt["name"], "minutes": nxt["minutes"]} if nxt else None,
                                       "trigger_reason": "flink_streaming_agent", "runtime": "flink", "agent_status": m.get("status")})
            self.publish("critiques", {"case_id": cid, "version": (prev or {}).get("version", 0) + 1, "ts": iso(),
                                       "verdict": "approve" if "APPROVED" in critic.upper() else "revise",
                                       "issues": [] if "APPROVED" in critic.upper() else [critic[:600]], "requests": [],
                                       "note": "Flink Streaming Agent critic (ev_critic)", "runtime": "flink"})

    def _offers(self, m):
        """Flink recovery agent reply 'O1_SITE=..;O1_CREDIT=..;O2_SITE=..;O2_CREDIT=..;WHY=..' -> driver_offers."""
        from .recovery import risk_of
        text = m.get("response") or ""
        rid, driver = m.get("reservation_id"), m.get("driver_id")
        if not rid or not driver or (rid, "flink") in self.seen:
            return
        self.seen.add((rid, "flink"))
        why = (re.search(r"WHY=([^\n]+)", text) or [None, ""])[1].strip()
        res = STATE.reservations.get(rid) or {}
        risk = risk_of(res.get("charger_id", "")) or "HIGH"
        for rank in (1, 2):
            site = (re.search(rf"O{rank}_SITE=([^;\s]+)", text) or [None, None])[1]
            credit = (re.search(rf"O{rank}_CREDIT=(\d+)", text) or [None, "0"])[1]
            if not site or site.upper() == "NONE" or site not in world.FACILITIES:
                continue
            km = 0.0 if site == res.get("site_id") else next((n["km"] for n in world.FACILITIES.get(res.get("site_id"), {}).get("nearby", [])
                                                               if n["facility_id"] == site), None)
            # the agent picks the sites; the credit comes from policy (numbers never come from a model)
            from .recovery import CREDIT
            base = CREDIT.get((risk, "session" if res.get("kind") == "session" else "reservation"), 0)
            self.publish("driver_offers", {"offer_id": f"OF-{rid}-{rank}", "driver_id": driver, "rank": rank, "site_id": site,
                                           "credit_inr": base if rank == 1 else max(0, base - 50), "status": "offered",
                                           "source": "Flink Streaming Agent (ev_recovery)",
                                           "reason": why or f"{world.FACILITIES[site]['name']} has free bays (site_availability, Context Engine)",
                                           "ts": iso(), "reservation_id": rid, "risk": risk, "km": km})
        first = (re.search(r"O1_SITE=([^;\s]+)", text) or [None, None])[1]
        case = res.get("case_id") or (STATE.charger_status.get(res.get("charger_id", "")) or {}).get("case_id")
        if first in world.FACILITIES and risk == "HIGH" and ("rush", case) not in self.seen:
            self.seen.add(("rush", case))
            from .. import network
            network.get().rush(first)   # demo beat: the first stranded driver's top choice fills up before they book it
        trace("recovery", res.get("case_id") or None, "offers", driver_id=driver, source="Flink Streaming Agent (ev_recovery)",
              agent_status=m.get("status"), runtime="flink")
