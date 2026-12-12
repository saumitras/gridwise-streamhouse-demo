"""Keep drivers charging.

FleetState: turns the incident pipeline into an operational status per charger on <prefix>charger_status (compacted):
  early-warning case -> anomaly, fault case / escalation -> fault, resolution -> ok. The network simulator, the Flink
  driver_risk materialized table and the dashboard all read it.

Recovery: for every driver whose booking or session depends on a charger that is failing (fault: HIGH) or drifting
  (early warning: MEDIUM), publishes ranked offers on <prefix>driver_offers: the nearest site of the same operator with
  free bays (read live from the Lightning Table site_availability, or the stream), plus a credit.
  With AGENT_RECOVERY=flink the Flink Streaming Agent (ev_recovery) writes the offers and this agent only fills in for a
  driver the Flink agent has not answered within RECOVERY_FALLBACK_S.
"""
import threading
import time

from .. import config, lightning, network, world
from ..llm import trace
from ..state import STATE
from ..world import iso, now, parse
from .base import Agent

CREDIT = {("HIGH", "session"): 150, ("HIGH", "reservation"): 100, ("MEDIUM", "session"): 0, ("MEDIUM", "reservation"): 0}
FALLBACK_S = float(config.env("RECOVERY_FALLBACK_S", "60"))


def risk_of(charger_id: str) -> str | None:
    st = (STATE.charger_status.get(charger_id) or {}).get("status")
    return {"fault": "HIGH", "anomaly": "MEDIUM"}.get(st)


def at_risk_rows() -> list[dict]:
    """Every live booking or stranded session that depends on a failing or drifting charger."""
    rows = []
    for r in list(STATE.reservations.values()):
        if r.get("status") != "booked" or not r.get("charger_id"):
            continue
        risk = risk_of(r["charger_id"])
        if not risk:
            continue
        try:
            mins = (parse(r["at"]) - now()).total_seconds() / 60
        except (KeyError, ValueError, TypeError):
            mins = 0
        if r.get("kind") != "session" and mins > 90:
            continue
        rows.append({**r, "risk": risk, "case_id": (STATE.charger_status.get(r["charger_id"]) or {}).get("case_id")})
    return rows


def free_bays(site_id: str) -> tuple[int, str, int | None]:
    """Free bays at a site: (count, source, query ms). Lightning first; the stream view if Lightning has no fresh row."""
    if lightning.enabled():
        rows = lightning.query(f"SELECT site_id, bays_free, as_of FROM `{config.TOPIC_PREFIX}site_availability` "
                               f"WHERE site_id = '{site_id}' ORDER BY as_of DESC LIMIT 3", 3)
        if rows:
            r = rows[0]
            try:
                age = (now() - parse(str(r["as_of"]).replace(" ", "T") + ("" if "Z" in str(r["as_of"]) else "Z"))).total_seconds()
            except (ValueError, TypeError):
                age = 999
            stream = STATE.site_counts(site_id)["bays_free"]
            lt = int(r.get("bays_free") or 0)
            # Flink commits about once a minute, so the table can trail the bay events: never promise more than either says
            if stream >= lt:
                return lt, f"Lightning Table site_availability (row {int(age)} s old)", lightning.STATS["last_ms"]
            return stream, f"Lightning Table (row {int(age)} s old, {lt} free) + live bay events ({stream} free)", lightning.STATS["last_ms"]
    return STATE.site_counts(site_id)["bays_free"], "live bay events", None


def candidates(site_id: str, charger_id: str, exclude: set | None = None) -> list[dict]:
    """Same site (other healthy chargers) first, then the nearest sites of the same operator."""
    exclude = exclude or set()
    out = []
    f = world.FACILITIES[site_id]
    same_free = sum(1 for bid, b in world.BAYS.items() if b["site_id"] == site_id and b["charger_id"] != charger_id
                    and (STATE.bays.get(bid) or {}).get("status") == "available" and not risk_of(b["charger_id"]))
    if same_free and site_id not in exclude:
        out.append({"site_id": site_id, "km": 0.0, "free": same_free, "source": "live bay events"})
    for n in f.get("nearby", []):
        if n["facility_id"] in exclude:
            continue
        free, src, _ = free_bays(n["facility_id"])
        out.append({"site_id": n["facility_id"], "km": n["km"], "free": free, "source": src})
    out.sort(key=lambda c: (c["free"] <= 0, c["km"]))
    return out


class FleetState(Agent):
    name = "fleet_state"
    topics = ["cases", "resolutions"]
    llm = False
    workers = 1

    def seed(self):
        for s in world.SYSTEMS.values():
            self._pub(s["charger_id"], "ok", "")

    def _pub(self, charger_id, status, case_id):
        s = world.SYSTEMS[charger_id]
        prev = STATE.charger_status.get(charger_id) or {}
        since = prev.get("since") if prev.get("status") == status else iso()
        self.publish("charger_status", {"charger_id": charger_id, "site_id": s["facility_id"], "operator": s["operator"], "status": status,
                                        "case_id": case_id or "", "since": since or iso(), "ts": iso()})

    def handle(self, topic, m):
        cid = m.get("charger_id") or (STATE.case(m.get("case_id")) or {}).get("charger_id")
        if not cid or cid not in world.SYSTEMS:
            return
        if topic == "resolutions":
            self._pub(cid, "ok", "")
            return
        trig, st = m.get("trigger"), m.get("status")
        if trig == "fleet_watch" or st in ("resolved", "closed"):
            return
        self._pub(cid, "anomaly" if trig == "anomaly" else "fault", m["case_id"])


class Recovery(Agent):
    name = "recovery"
    topics = ["charger_status", "reservations"]
    llm = False
    workers = 1

    def __init__(self):
        super().__init__()
        self.handled_res: set = set()
        self.rushed_cases: set = set()

    def start(self):
        # runs in every mode: with AGENT_RECOVERY=flink it only steps in for drivers the Flink agent hasn't answered
        self.bus.subscribe(self.name, self.topics, self._dispatch)

    def wants(self, topic, m):
        if topic == "charger_status":
            return m.get("status") in ("fault", "anomaly")
        return m.get("status") == "booked" and bool(risk_of(m.get("charger_id", "")))

    def handle(self, topic, m):
        time.sleep(1.0)  # let the simulator strand the sessions and the state view catch up
        for r in at_risk_rows():
            key = (r["reservation_id"], r["risk"])
            if key in self.handled_res:
                continue
            self.handled_res.add(key)
            if config.AGENT_RUNTIME.get("recovery") == "flink":
                threading.Thread(target=self._fallback, args=(r,), daemon=True).start()
            else:
                self.offer(r, source="Recovery agent (Python)")

    def _fallback(self, r):
        t0 = time.time()
        while time.time() - t0 < FALLBACK_S:
            if any(o["driver_id"] == r["driver_id"] and o.get("reservation_id", r["reservation_id"]) == r["reservation_id"]
                   for o in STATE.offers.values() if str(o.get("source", "")).startswith("Flink")):
                return
            time.sleep(2)
        self.offer(r, source="Recovery agent (Python fallback)")

    def offer(self, r, source: str, picks: list[dict] | None = None, reason: str = ""):
        picks = picks or candidates(r["site_id"], r["charger_id"])[:2]
        credit = CREDIT.get((r["risk"], "session" if r.get("kind") == "session" else "reservation"), 0)
        for rank, c in enumerate(picks, 1):
            f = world.FACILITIES[c["site_id"]]
            why = reason or (f"{f['name']} has {c['free']} free bay(s) {'at the same site' if c['km'] == 0 else f'{c["km"]} km away'}"
                             f" ({c['source']})")
            self.publish("driver_offers", {"offer_id": f"OF-{r['reservation_id']}-{rank}", "driver_id": r["driver_id"], "rank": rank,
                                           "site_id": c["site_id"], "credit_inr": credit if rank == 1 else max(0, credit - 50),
                                           "status": "offered", "source": source, "reason": why, "ts": iso(),
                                           "reservation_id": r["reservation_id"], "risk": r["risk"], "km": c["km"]})
        trace(self.name, r.get("case_id"), "offers", driver_id=r["driver_id"], risk=r["risk"],
              sites=[c["site_id"] for c in picks], source=source)
        # demo beat: the first stranded driver's top choice fills up before they can book it
        if picks and r["risk"] == "HIGH" and r.get("case_id") not in self.rushed_cases:
            self.rushed_cases.add(r.get("case_id"))
            network.get().rush(picks[0]["site_id"])
