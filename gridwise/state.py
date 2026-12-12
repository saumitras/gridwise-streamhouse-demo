"""Live state built from the topics: the tables agents query while they reason.

In Confluent Cloud these are Lightning Tables over the same topics (device_state, open_cases, engineer_roster,
parts_inventory), kept fresh by Flink. In this process the same views are materialized by one consumer, so the
agents' tools behave the same in every mode.
"""
import threading
from collections import defaultdict, deque

from . import world
from .topics import TOPICS
from .world import iso, now, parse

SENSORS = tuple(world.SENSORS)


class State:
    def __init__(self):
        self.lock = threading.RLock()
        self.devices: dict[str, dict] = {}
        self.events: dict[str, deque] = defaultdict(lambda: deque(maxlen=400))   # recent events per system
        self.sensor_hist: dict[str, dict[str, deque]] = defaultdict(lambda: defaultdict(lambda: deque(maxlen=240)))
        self.cases: dict[str, dict] = {}
        self.roster: dict[str, dict] = {}
        self.inventory: dict[str, dict] = {}
        self.lessons: dict[str, dict] = {k: dict(v) for k, v in world.LESSONS.items()}
        self.traces: deque = deque(maxlen=600)
        # charging network (bay_state, reservations, charger_status, driver_offers, sessions)
        self.bays: dict[str, dict] = {}
        self.reservations: dict[str, dict] = {}
        self.charger_status: dict[str, dict] = {}
        self.offers: dict[str, dict] = {}
        self.driver_events: dict[str, deque] = defaultdict(lambda: deque(maxlen=40))
        self.sessions = {"started": 0, "stopped": 0, "interrupted": 0, "kwh": 0.0}
        self.agent_stats: dict[str, dict] = defaultdict(lambda: {"runs": 0, "steps": 0, "errors": 0, "tokens_in": 0, "tokens_out": 0, "last": None})
        self.audit: deque = deque(maxlen=500)
        self.counts: dict[str, int] = defaultdict(int)
        self.rates: dict[str, deque] = defaultdict(lambda: deque(maxlen=200))
        for s in world.SYSTEMS.values():
            self.devices[s["charger_id"]] = {**world.system_card(s["charger_id"]), "status": "ok", "last_seen": None,
                                         "sensors": dict(world.BASELINE.get(s["charger_id"], {})), "problem_events_15m": 0,
                                         "open_case": None, "watch": None}

    # ------------------------------------------------------------ apply one message
    def apply(self, name: str, m: dict):
        with self.lock:
            self.counts[name] += 1
            self.rates[name].append(now().timestamp())
            fn = getattr(self, f"_on_{name}", None)
            if fn:
                fn(m)

    def _on_device_events(self, m):
        d = self.devices.get(m["charger_id"])
        if not d:
            return
        self.events[m["charger_id"]].append(m)
        d["last_seen"] = m["ts"]
        d["last_event"] = {k: m.get(k) for k in ("code", "severity", "ts", "source")}
        d["problem_events_15m"] = self._problem_count(m["charger_id"], 15)
        if d["status"] in ("ok", "warning") and not d["open_case"]:
            d["status"] = "warning" if d["problem_events_15m"] >= 2 else "ok"

    def _on_bay_state(self, m):
        self.bays[m["bay_id"]] = m

    def _on_reservations(self, m):
        prev = self.reservations.get(m["reservation_id"])
        self.reservations[m["reservation_id"]] = m
        if not prev or prev.get("status") != m.get("status"):
            what = {"booked": f"{'Needs a charger now' if m.get('kind') == 'session' else 'Booked'} at {world.FACILITIES.get(m['site_id'], {}).get('name', m['site_id'])}",
                    "fulfilled": "Plugged in", "moved": "Booking moved", "expired": "Booking expired", "cancelled": "Booking cancelled"}.get(m.get("status"), m.get("status"))
            self.driver_events[m["driver_id"]].append({"ts": m.get("ts"), "text": what})

    def _on_charger_status(self, m):
        self.charger_status[m["charger_id"]] = m

    def _on_driver_offers(self, m):
        self.offers[m["offer_id"]] = m
        site = world.FACILITIES.get(m.get("site_id"), {}).get("name", m.get("site_id"))
        self.driver_events[m["driver_id"]].append({"ts": m.get("ts"), "text": f"Offer {m.get('rank')}: {site} ({m.get('status')}, {m.get('source')})"})

    def _on_sessions(self, m):
        ev = m.get("event")
        if ev == "start":
            self.sessions["started"] += 1
        elif ev in ("stop", "interrupted"):
            self.sessions["stopped" if ev == "stop" else "interrupted"] += 1
            self.sessions["kwh"] += float(m.get("kwh") or 0)
        if m.get("driver_id"):
            self.driver_events[m["driver_id"]].append({"ts": m.get("ts"), "text": {"start": "Session started", "stop": "Session finished",
                                                                                   "interrupted": "Session interrupted: charger fault"}.get(ev, ev)})

    def site_counts(self, site_id: str) -> dict:
        c = {"bays_total": 0, "bays_free": 0, "bays_charging": 0, "bays_faulted": 0, "bays_reserved": 0}
        for bid, b in world.BAYS.items():
            if b["site_id"] != site_id:
                continue
            c["bays_total"] += 1
            st = (self.bays.get(bid) or {}).get("status", "available")
            key = {"available": "bays_free", "charging": "bays_charging", "faulted": "bays_faulted", "reserved": "bays_reserved"}.get(st)
            if key:
                c[key] += 1
        return c

    def _on_anomalies(self, m):
        d = self.devices.get(m.get("charger_id"))
        if not d:
            return
        d.setdefault("anomalies", [])
        d["anomalies"] = (d["anomalies"] + [{k: m.get(k) for k in ("sensor", "actual", "expected", "upper_bound", "lower_bound", "fc_12s", "fc_24s", "fc_40s", "ts", "detected_at")}])[-8:]
        d["last_anomaly"] = d["anomalies"][-1]
        base = world.BASELINE.get(m["charger_id"], {}).get(m.get("sensor"))
        drift = {"connector_temp_c": 3.0, "cabinet_temp_c": 1.8, "fan_rpm": -400.0}.get(m.get("sensor"))
        real = isinstance(base, (int, float)) and drift is not None and isinstance(m.get("actual"), (int, float)) and \
            ((m["actual"] - base) >= drift if drift > 0 else (m["actual"] - base) <= drift)
        if real and d["status"] in ("ok", "warning") and not d["open_case"]:
            d["status"], d["anomaly_since"] = "anomaly", now().timestamp()

    def _on_sensor_readings(self, m):
        d = self.devices.get(m["charger_id"])
        if not d:
            return
        self.sensor_hist[m["charger_id"]][m["sensor"]].append((m["ts"], m["value"]))
        if d["status"] == "anomaly" and now().timestamp() - d.get("anomaly_since", 0) > 90 and not d["open_case"]:
            d["status"] = "ok"
        d["sensors"][m["sensor"]] = m["value"]
        d["last_seen"] = m["ts"]

    def _case(self, cid):
        return self.cases.setdefault(cid, {"case_id": cid, "timeline": [], "diagnoses": [], "critiques": [], "work_orders": [],
                                           "parts": [], "photos": [], "checks": [], "status": "open"})

    def _tl(self, c, kind, m, text):
        c["timeline"].append({"ts": m.get("ts") or iso(), "kind": kind, "text": text})

    def _on_cases(self, m):
        c = self._case(m["case_id"])
        first = "charger_id" not in c
        c.update({k: v for k, v in m.items() if k not in ("timeline",)})
        if first:
            self._tl(c, "case", m, f"{m.get('trigger')}: {m.get('title')}")
        else:
            self._tl(c, "case", m, f"Case updated: {m.get('status')}")
        d = self.devices.get(m.get("charger_id"))
        if d and m.get("status") not in ("closed", "resolved"):
            if m.get("trigger") == "fleet_watch":
                d["watch"] = m["case_id"]
                if d["status"] == "ok":
                    d["status"] = "watch"
            else:
                d["open_case"], d["status"] = m["case_id"], "fault"

    def _on_diagnoses(self, m):
        c = self._case(m["case_id"])
        c["diagnoses"] = [x for x in c["diagnoses"] if x.get("version") != m.get("version")] + [m]
        c["diagnoses"].sort(key=lambda x: x.get("version", 0))
        top = (m.get("causes") or [{}])[0]
        self._tl(c, "diagnosis", m, f"v{m.get('version')} {m.get('status')}: {top.get('name')} {round(100 * (m.get('top_confidence') or 0))}%")

    def _on_critiques(self, m):
        c = self._case(m["case_id"])
        c["critiques"].append(m)
        self._tl(c, "critique", m, f"Critic {m.get('verdict')} v{m.get('version')}")

    def _on_work_orders(self, m):
        c = self._case(m["case_id"])
        c["work_orders"] = [w for w in c["work_orders"] if w.get("wo_id") != m.get("wo_id")] + [m]
        who = world.PEOPLE.get(m.get("assignee") or "", {}).get("name", m.get("assignee"))
        self._tl(c, "work_order", m, f"Work order {m.get('status')}: {m.get('decision')} → {who}")

    def _on_parts_reservations(self, m):
        c = self._case(m["case_id"])
        c["parts"] = [p for p in c["parts"] if p.get("part") != m.get("part")] + [m]
        self._tl(c, "parts", m, f"Part {m.get('part')} {m.get('status')}")

    def _on_parts_inventory(self, m):
        self.inventory[m["part"]] = m

    def _on_engineer_roster(self, m):
        self.roster[m["user_id"]] = m

    def _on_inspection_photos(self, m):
        if m.get("case_id"):
            c = self._case(m["case_id"])
            c["photos"].append(m)
            self._tl(c, "photo", m, f"Photo for {m.get('check_id') or m.get('kind')}")

    def _on_check_results(self, m):
        c = self._case(m["case_id"])
        c["checks"] = [x for x in c["checks"] if not (x.get("check_id") == m.get("check_id") and x.get("photo_id") == m.get("photo_id"))] + [m]
        self._tl(c, "check", m, f"{m.get('check_id')} {m.get('result')} ({m.get('status')}, {m.get('source')})")

    def _on_resolutions(self, m):
        self.audit.append({"ts": m.get("ts"), "actor": m.get("resolved_by") or "technician", "actor_kind": "person", "action": "resolved",
                           "target": m["case_id"], "detail": {"root_cause": m.get("root_cause"), "fix": m.get("fix")}})
        c = self._case(m["case_id"])
        c["resolution"], c["status"] = m, "resolved"
        self._tl(c, "resolution", m, f"Resolved: {m.get('root_cause')} — {m.get('fix')}")
        d = self.devices.get(c.get("charger_id"))
        if d and d.get("open_case") == m["case_id"]:
            d["open_case"], d["status"] = None, "ok"

    def _on_lessons(self, m):
        self.lessons[m["lesson_id"]] = {**self.lessons.get(m["lesson_id"], {}), **m}
        if m.get("source_case") in self.cases:
            self._tl(self.cases[m["source_case"]], "lesson", m, f"Lesson {m['lesson_id']} {m.get('status')}")
        if m.get("status") == "approved" and m.get("case_record"):
            if not any(c["case_id"] == m["case_record"]["case_id"] for c in world.CASE_LIBRARY):
                world.CASE_LIBRARY.append(m["case_record"])

    def _on_agent_traces(self, m):
        self.traces.append(m)
        a = self.agent_stats[m.get("agent", "?")]
        a["steps"] += 1
        a["tokens_in"] += int(m.get("input_tokens") or 0)
        a["tokens_out"] += int(m.get("output_tokens") or 0)
        if m.get("step") in ("error", "llm_error"):
            a["errors"] += 1
        if m.get("step") == "start":
            a["runs"] += 1
        a["last"] = m.get("ts")
        if m.get("step") in ("case_opened", "escalated", "offers", "approved", "recalibrated") or m.get("tool") is None and m.get("step") == "submit":
            self.audit.append({"ts": m.get("ts"), "actor": m.get("agent"), "actor_kind": "agent", "action": m.get("step"),
                               "target": m.get("case_id"), "detail": {k: v for k, v in m.items() if k not in ("agent", "case_id", "ts", "step")}})

    # ------------------------------------------------------------ queries (the agents' "Lightning Table" reads)
    def _problem_count(self, charger_id, minutes):
        t0 = now().timestamp() - minutes * 60
        return sum(1 for e in self.events[charger_id] if e.get("severity") in world.PROBLEM_SEVERITIES and parse(e["ts"]).timestamp() >= t0)

    def problem_codes(self, charger_id: str, minutes: int = 24 * 60) -> dict:
        t0 = now().timestamp() - minutes * 60
        out = defaultdict(int)
        with self.lock:
            for e in self.events[charger_id]:
                if e.get("severity") in world.PROBLEM_SEVERITIES and parse(e["ts"]).timestamp() >= t0:
                    out[e["code"]] += 1
        return dict(out)

    def recent_events(self, charger_id: str, n: int = 20, problems_only: bool = True) -> list:
        with self.lock:
            ev = [e for e in self.events[charger_id] if not problems_only or e.get("severity") in world.PROBLEM_SEVERITIES]
        return [{k: e.get(k) for k in ("ts", "code", "severity", "subsystem", "evt_text", "source")} for e in ev[-n:]]

    def sensor_trend(self, charger_id: str) -> dict:
        """Hourly-style rows for the scorer: 7 days of baseline history, with the live readings as the latest hours."""
        base = world.BASELINE.get(charger_id, {})
        out = {}
        with self.lock:
            for s in SENSORS:
                if s not in base:
                    continue
                b = base[s]
                rows = [{"min": b, "max": b, "mean": b} for _ in range(168)]
                live = [v for _, v in self.sensor_hist[charger_id][s]]
                if live:
                    chunk = max(1, len(live) // 12)
                    hours = [live[i:i + chunk] for i in range(0, len(live), chunk)][-24:]
                    rows = rows[:168 - len(hours)] + [{"min": min(h), "max": max(h), "mean": round(sum(h) / len(h), 2)} for h in hours]
                out[s] = rows
        return out

    def sensor_summary(self, charger_id: str) -> dict:
        base = world.BASELINE.get(charger_id, {})
        out = {}
        with self.lock:
            for s in SENSORS:
                live = [v for _, v in self.sensor_hist[charger_id][s]][-60:]
                if s in base or live:
                    out[s] = {"baseline_7d": base.get(s), "latest": live[-1] if live else None,
                              "max_recent": max(live) if live else None, "min_recent": min(live) if live else None, "samples": len(live)}
        return out

    def device(self, charger_id: str) -> dict:
        with self.lock:
            d = dict(self.devices.get(charger_id) or {})
        if d:
            d["sensor_summary"] = self.sensor_summary(charger_id)
            d["problem_codes_24h"] = self.problem_codes(charger_id)
        return d

    def case(self, case_id: str) -> dict | None:
        with self.lock:
            c = self.cases.get(case_id)
            return None if c is None else {**c}

    def wait_case(self, case_id: str, timeout: float = 6.0, version: int | None = None) -> dict | None:
        """Agents consume the same topics as this materializer; wait briefly until the view has caught up."""
        import time as _t
        end = _t.time() + timeout
        while True:
            c = self.case(case_id)
            if c and c.get("charger_id") and (version is None or any(d.get("version") == version for d in c["diagnoses"])):
                return c
            if _t.time() > end:
                return c
            _t.sleep(0.1)

    def latest_diagnosis(self, case_id: str) -> dict | None:
        c = self.case(case_id)
        return c["diagnoses"][-1] if c and c["diagnoses"] else None

    def confirmed_checks(self, case_id: str) -> list:
        c = self.case(case_id) or {}
        return [{"check_id": x["check_id"], "result": x["result"]} for x in c.get("checks", [])
                if x.get("status") == "confirmed" and x.get("result") in ("pass", "fail")]

    def snapshot(self) -> dict:
        with self.lock:
            t = now().timestamp()
            return {"devices": list(self.devices.values()), "cases": list(self.cases.values()), "roster": list(self.roster.values()),
                    "inventory": list(self.inventory.values()), "lessons": list(self.lessons.values()),
                    "traces": list(self.traces)[-150:], "counts": dict(self.counts),
                    "rates": {k: sum(1 for x in v if x > t - 10) / 10 for k, v in self.rates.items()},
                    "topics": {k: v[3] for k, v in TOPICS.items()}}


STATE = State()
