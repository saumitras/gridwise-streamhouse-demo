"""Charging-network simulator: every connector (bay) at every site, drivers starting and finishing sessions, bookings, and
what happens to them when a charger fails. All synthetic (drivers, vehicles, sites are invented).

Time is compressed for the demo: a session lasts 2–4 minutes, bookings are 2–20 minutes ahead.
Publishes: sites (reference), bay_state (compacted), sessions (events), reservations (compacted).
Reads: STATE.charger_status (written by the FleetState agent from the incident pipeline).
"""
import logging
import random
import threading
import time
from datetime import timedelta

from . import bus, config, world
from .world import iso, now, parse

log = logging.getLogger("gridwise.network")
TICK = 5.0                      # seconds between simulation steps
ARRIVAL = 0.035                 # chance per free bay per tick that a driver plugs in (about 50% utilisation)
RESERVE = 0.35                  # chance per tick that someone books a charger
RUSH_DELAY = (18, 30)           # a busy site fills up this many seconds after it was offered to a stranded driver


def site_open(site_id: str) -> bool:
    return True


class NetworkSim:
    def __init__(self):
        self.bus = bus.get()
        self.rng = random.Random(11)
        self.bays: dict[str, dict] = {}
        self.res: dict[str, dict] = {}
        self.seq = int(time.time()) % 90000
        self.rushed: dict[str, float] = {}
        self.lock = threading.RLock()
        self.running = False

    # -------------------------------------------------------------- seeding
    def _reconcile(self):
        """Bookings left 'booked' by an earlier run would look stranded to Flink's driver_risk: cancel them at start."""
        if self.bus.kind != "kafka":
            return
        from confluent_kafka import Consumer, TopicPartition
        from .topics import topic
        c = Consumer({**self.bus.base, "group.id": f"reconcile-{time.time()}", "enable.auto.commit": False})
        latest = {}
        try:
            md = c.list_topics(topic("reservations"), timeout=10).topics[topic("reservations")]
            parts = []
            for p in md.partitions:
                lo, hi = c.get_watermark_offsets(TopicPartition(topic("reservations"), p), timeout=10)
                if hi > lo:
                    parts.append(TopicPartition(topic("reservations"), p, lo))
            if not parts:
                return
            c.assign(parts)
            idle = time.time()
            while time.time() - idle < 3:
                m = c.poll(0.5)
                if m is None or m.error():
                    continue
                idle = time.time()
                if m.value() is None:
                    continue
                v = self.bus._decode("reservations", m.value())
                latest[v["reservation_id"]] = v
        finally:
            c.close()
        stale = [r for r in latest.values() if r.get("status") == "booked"]
        for r in stale:
            self.bus.publish("reservations", {**r, "status": "cancelled", "ts": iso()})
        log.info("cancelled %d bookings left over from an earlier run", len(stale))

    def seed(self):
        try:
            self._reconcile()
        except Exception:
            log.exception("reconcile failed")
        for f in world.FACILITIES.values():
            near = f.get("nearby", [])
            self.bus.publish("sites", {"site_id": f["facility_id"], "operator": f["operator"], "name": f["name"], "city": f["city"],
                                       "lat": f.get("lat"), "lon": f.get("lon"),
                                       "bays_total": sum(1 for b in world.BAYS.values() if b["site_id"] == f["facility_id"]),
                                       "nearby": ",".join(n["facility_id"] for n in near), "nearby_km": ",".join(str(n["km"]) for n in near)})
        for bid, b in world.BAYS.items():
            busy = self.rng.random() < 0.45
            self.bays[bid] = {**b, "status": "available", "driver_id": None, "session_id": None, "soc_pct": None, "kw": None, "eta_min": None}
            if busy:
                self._start(bid, self._driver(b["site_id"]), publish=False)
            self._pub_bay(bid)

    def start(self):
        self.running = True
        threading.Thread(target=self._loop, daemon=True, name="sim-network").start()

    # -------------------------------------------------------------- helpers
    def _id(self, p):
        self.seq += 1
        return f"{p}-{self.seq}"

    def _driver(self, site_id):
        city = world.FACILITIES[site_id]["city"]
        busy = {b["driver_id"] for b in self.bays.values() if b.get("driver_id")} | {r["driver_id"] for r in self.res.values() if r["status"] == "booked"}
        pool = [d for d in world.DRIVERS.values() if d["city"] == city and d["driver_id"] not in busy] or \
               [d for d in world.DRIVERS.values() if d["driver_id"] not in busy]
        return self.rng.choice(pool)["driver_id"]

    def _pub_bay(self, bid):
        b = self.bays[bid]
        self.bus.publish("bay_state", {"bay_id": bid, "site_id": b["site_id"], "charger_id": b["charger_id"], "operator": b["operator"],
                                       "connector": b["connector"], "status": b["status"], "driver_id": b["driver_id"] or "",
                                       "session_id": b["session_id"] or "", "soc_pct": b["soc_pct"], "kw": b["kw"], "eta_min": b["eta_min"],
                                       "ts": iso()})

    def _pub_res(self, r):
        r["ts"] = iso()
        self.bus.publish("reservations", dict(r))

    def _charger_state(self, charger_id):
        from .state import STATE
        return (STATE.charger_status.get(charger_id) or {}).get("status", "ok")

    def _start(self, bid, driver_id, publish=True):
        b = self.bays[bid]
        d = world.DRIVERS[driver_id]
        s = world.SYSTEMS[b["charger_id"]]
        b.update(status="charging", driver_id=driver_id, session_id=self._id("SES"), soc_pct=round(self.rng.uniform(12, 45), 1),
                 kw=round(min(s["max_kw"] / s.get("connectors", 1) * self.rng.uniform(0.55, 0.9), d["battery_kwh"] * 2.2), 1))
        b["target"] = self.rng.choice([80, 80, 85, 90])
        b["eta_min"] = int((b["target"] - b["soc_pct"]) / 100 * d["battery_kwh"] / max(b["kw"], 5) * 60)
        if publish:
            self.bus.publish("sessions", {"session_id": b["session_id"], "bay_id": bid, "site_id": b["site_id"], "charger_id": b["charger_id"],
                                          "driver_id": driver_id, "operator": b["operator"], "event": "start", "soc_pct": b["soc_pct"],
                                          "kwh": 0.0, "ts": iso()})
            self._pub_bay(bid)

    def _stop(self, bid, event="stop", status="available"):
        b = self.bays[bid]
        if b["session_id"]:
            self.bus.publish("sessions", {"session_id": b["session_id"], "bay_id": bid, "site_id": b["site_id"], "charger_id": b["charger_id"],
                                          "driver_id": b["driver_id"] or "", "operator": b["operator"], "event": event, "soc_pct": b["soc_pct"],
                                          "kwh": round((b["soc_pct"] or 0) / 100 * world.DRIVERS.get(b["driver_id"] or "", {}).get("battery_kwh", 50), 1),
                                          "ts": iso()})
        b.update(status=status, driver_id=None, session_id=None, soc_pct=None, kw=None, eta_min=None)
        self._pub_bay(bid)

    def book(self, driver_id, site_id, charger_id="", bay_id="", kind="reservation", minutes=10.0, status="booked", rid=None):
        with self.lock:
            r = {"reservation_id": rid or self._id("RSV"), "driver_id": driver_id, "site_id": site_id, "charger_id": charger_id,
                 "bay_id": bay_id, "operator": world.FACILITIES[site_id]["operator"], "kind": kind,
                 "at": iso(now() + timedelta(minutes=minutes)), "status": status}
            self.res[r["reservation_id"]] = r
            self._pub_res(r)
            return r

    # -------------------------------------------------------------- the loop
    def _loop(self):
        while self.running:
            try:
                with self.lock:
                    self._step()
            except Exception:
                log.exception("network step failed")
            time.sleep(TICK / config.SIM_SPEED)

    def _step(self):
        t = now()
        for bid, b in self.bays.items():
            state = self._charger_state(b["charger_id"])
            if state == "fault":
                if b["status"] == "charging":
                    driver = b["driver_id"]
                    self._stop(bid, event="interrupted", status="faulted")
                    # the stranded driver now needs a charger: an urgent booking against the failed charger
                    self.book(driver, b["site_id"], b["charger_id"], bid, kind="session", minutes=0)
                elif b["status"] != "faulted":
                    b["status"] = "faulted"
                    self._pub_bay(bid)
                continue
            if b["status"] == "faulted":            # repaired
                b["status"] = "available"
                self._pub_bay(bid)
            if b["status"] == "reserved" and time.time() - b.get("reserved_ts", 0) > 25 / config.SIM_SPEED and b.get("driver_id"):
                self._start(bid, b["driver_id"])      # the rebooked driver arrives and plugs in
                continue
            if b["status"] == "charging":
                b["soc_pct"] = round(min(100, b["soc_pct"] + self.rng.uniform(1.6, 2.6) * config.SIM_SPEED), 1)
                b["eta_min"] = max(0, int((b["target"] - b["soc_pct"]) / 2.1 * TICK / 60 * 4))
                if b["soc_pct"] >= b["target"]:
                    self._stop(bid)
                elif self.rng.random() < 0.34:
                    self._pub_bay(bid)
            elif b["status"] == "available" and self.rng.random() < ARRIVAL and site_open(b["site_id"]):
                self._start(bid, self._driver(b["site_id"]))
        # bookings: new ones, due ones, stale ones
        if self.rng.random() < RESERVE:
            s = self.rng.choice(list(world.SYSTEMS.values()))
            self.book(self._driver(s["facility_id"]), s["facility_id"], s["charger_id"], minutes=self.rng.uniform(2, 20))
        for r in list(self.res.values()):
            if r["status"] != "booked" or r["kind"] == "session":
                continue
            at = parse(r["at"])
            if at <= t:
                free = [bid for bid, b in self.bays.items() if b["site_id"] == r["site_id"] and b["status"] == "available"
                        and (not r["charger_id"] or b["charger_id"] == r["charger_id"])]
                if free and self._charger_state(self.bays[free[0]]["charger_id"]) != "fault":
                    self._start(free[0], r["driver_id"])
                    r["status"] = "fulfilled"
                    self._pub_res(r)
                elif (t - at).total_seconds() > 300:
                    r["status"] = "expired"
                    self._pub_res(r)
        for rid in [k for k, r in self.res.items() if r["status"] in ("fulfilled", "expired", "cancelled", "moved")
                    and (t - parse(r["ts"])).total_seconds() > 1800]:
            self.res.pop(rid, None)

    # -------------------------------------------------------------- demo hooks
    def prepare_incident(self, charger_id: str):
        """Before a scripted fault: the charger's bays are busy and drivers have booked it, so the fault strands real people."""
        with self.lock:
            for bid, b in self.bays.items():
                if b["charger_id"] == charger_id and b["status"] != "charging":
                    self._start(bid, self._driver(b["site_id"]))
            site = world.SYSTEMS[charger_id]["facility_id"]
            for m in (4, 9, 16):
                self.book(self._driver(site), site, charger_id, minutes=m)

    def rush(self, site_id: str):
        """A site that was just offered to stranded drivers fills up with walk-in drivers (the 'sold out' moment)."""
        if time.time() - self.rushed.get(site_id, 0) < 600:
            return
        self.rushed[site_id] = time.time()

        def go():
            time.sleep(self.rng.uniform(*RUSH_DELAY) / config.SIM_SPEED)
            with self.lock:
                for bid, b in self.bays.items():
                    if b["site_id"] == site_id and b["status"] == "available":
                        self._start(bid, self._driver(site_id))
            log.info("site %s filled up (rush)", site_id)
        threading.Thread(target=go, daemon=True).start()

    def free_bays(self, site_id: str) -> int:
        return sum(1 for b in self.bays.values() if b["site_id"] == site_id and b["status"] == "available")

    def take_bay(self, site_id: str, driver_id: str) -> str | None:
        """Hold a free bay at the site for a driver who just booked it (status reserved)."""
        with self.lock:
            for bid, b in self.bays.items():
                if b["site_id"] == site_id and b["status"] == "available" and self._charger_state(b["charger_id"]) == "ok":
                    b.update(status="reserved", driver_id=driver_id, reserved_ts=time.time())
                    self._pub_bay(bid)
                    return bid
        return None


NET: NetworkSim | None = None


def get() -> NetworkSim:
    global NET
    if NET is None:
        NET = NetworkSim()
    return NET
