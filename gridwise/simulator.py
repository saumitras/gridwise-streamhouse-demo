"""Fleet simulator: EV fast chargers at three operators streaming OCPP-style status events and telemetry, plus fault
scenarios for the demo. All data is synthetic (fictional operators, charger makers, sites and values)."""
import random
import threading
import time

from . import bus, config, world
from .world import iso

SENSOR_NOISE = {"connector_temp_c": 0.6, "cabinet_temp_c": 0.4, "fan_rpm": 35, "output_kw": 2.5}
INFO_CODES = {c for c, k in world.KB.items() if k["severity"] == "Info"}

# scenario -> list of (charger, mode, role). "lead" is the failing charger; "prodrome" shows early symptoms only.
SCENARIOS = {
    "connector_overheat": {"label": "Connector overheating on Kestrel DC-120 (VLT-MUM-0412, Andheri)",
                           "steps": [("VLT-MUM-0412", "FM1", "lead"), ("VLT-MUM-0418", "FM1", "prodrome")],
                           "expect": "Case opens; Critic sends back the fast draft; routes to a technician at ≥ 70%; Fleet-watch flags VLT-MUM-0418 and VLT-LNV-0107 (same cable batch)"},
    "cooling": {"label": "Cabinet cooling failure on Tarang HPC-240 (NMB-BLR-0221, Whitefield)", "steps": [("NMB-BLR-0221", "FM3", "lead")],
                "expect": "Case opens; cabinet temperature trend drives the score"},
    "power_module": {"label": "Power module fault on Kestrel DC-60 (VLT-BKC-0503, BKC Mall)", "steps": [("VLT-BKC-0503", "FM2", "lead")],
                     "expect": "Case opens; output power drop supports the power-module cause"},
    "firmware_resets": {"label": "Controller resets on Tarang HPC-240 firmware 3.1.4 (NMB-PUN-0305, Hinjewadi)",
                        "steps": [("NMB-PUN-0305", "FM10", "lead")],
                        "expect": "Firmware vs vehicle-comms ambiguity; bulletin SB-2026-11 and the fleet pattern decide"},
}


def _rise(amount):
    return lambda p, r, b: round(b + amount * p + r.uniform(0, amount * 0.06), 2)


def _drop(frac):
    return lambda p, r, b: round(b * (1 - frac * p) - r.uniform(0, b * 0.02), 2)


LEAD_S = float(config.env("SIM_LEAD_S", "45"))   # sensor drift starts this long before the first fault code
RAMP_S = float(config.env("SIM_RAMP_S", "90"))   # time for a drifting sensor to reach its full excursion

SIGNATURE = {  # mode -> [(sensor, fn(progress 0..1, rng, baseline) -> value)]
    "FM1": [("connector_temp_c", _rise(52)), ("output_kw", _drop(0.45))],
    "FM2": [("output_kw", _drop(0.55))],
    "FM3": [("cabinet_temp_c", _rise(28)), ("fan_rpm", _drop(0.6))],
}


class Simulator:
    def __init__(self):
        self.bus = bus.get()
        self.rng = random.Random(7)
        self.running = False
        self.overrides: dict[tuple, tuple] = {}  # (charger, sensor) -> (until_ts, fn, t0, duration)
        self.active: list[dict] = []

    # -------------------------------------------------------------- seeding (compacted topics)
    def seed(self):
        stock = {"P-CBL-CCS2": 3, "P-PM-30KW": 2, "P-FAN-TRAY": 4, "P-DCCON-PAIR": 2, "P-IMD-BRD": 2, "P-PLC-BRD": 3,
                 "P-LOCK-ACT": 6, "P-RFID": 5, "P-PIN-KIT": 10}
        for p, n in stock.items():
            self.bus.publish("parts_inventory", {"part": p, "ts": iso(), "on_hand": n, "reserved": 0})
        off = {"u-v-t3", "u-n-t3"}  # two technicians off shift, so the roster matters
        for p in world.PEOPLE.values():
            if p["role"] in ("service_engineer", "senior_engineer"):
                self.bus.publish("engineer_roster", {"user_id": p["user_id"], "ts": iso(), "name": p["name"], "operator": p["operator"],
                                                     "on_shift": p["user_id"] not in off, "active_cases": self.rng.choice([0, 1, 1, 2]),
                                                     "region": p["region"], "role": p["role"], "level": p["level"], "certs": p["certs"]})

    # -------------------------------------------------------------- background stream
    def start(self):
        self.running = True
        threading.Thread(target=self._events, daemon=True, name="sim-events").start()
        threading.Thread(target=self._sensors, daemon=True, name="sim-sensors").start()

    def _event(self, charger_id, code, source="ocpp", severity=None):
        s = world.SYSTEMS[charger_id]
        t = self.rng.choice(world.TEMPLATES.get(code) or [{}])
        kb = world.KB.get(code, {})
        self.bus.publish("device_events", {"charger_id": charger_id, "operator": s["operator"], "ts": iso(), "code": code,
                                           "severity": severity or t.get("severity") or kb.get("severity", "Info"),
                                           "subsystem": t.get("subsystem") or kb.get("subsystem", ""),
                                           "evt_text": (t.get("evt_text") or kb.get("meaning", ""))[:400], "source": source})

    def _events(self):
        systems = list(world.SYSTEMS)
        while self.running:
            sid = self.rng.choice(systems)
            mix = list(world.BACKGROUND.get(sid, {})) or list(INFO_CODES)
            self._event(sid, self.rng.choice(mix))
            time.sleep(self.rng.uniform(0.6, 1.4) / config.SIM_SPEED)

    def _sensors(self):
        core = {s["charger_id"] for s in world.W["systems"][:18]}   # the scenario chargers report every 4 s, the rest every 12 s
        tick = 0
        while self.running:
            now = time.time()
            tick += 1
            for sid, s in world.SYSTEMS.items():
                if sid not in core and tick % 3 and not any(k[0] == sid for k in self.overrides):
                    continue
                for sensor, base in world.BASELINE.get(sid, {}).items():
                    ov = self.overrides.get((sid, sensor))
                    if ov and now < ov[0]:
                        _, fn, t0, dur = ov
                        v = fn(min(1.0, (now - t0) / dur), self.rng, base)
                    else:
                        v = round(base + self.rng.gauss(0, SENSOR_NOISE.get(sensor, 0.3)), 2)
                    self.bus.publish("sensor_readings", {"charger_id": sid, "operator": s["operator"], "ts": iso(), "sensor": sensor, "value": float(v)})
            time.sleep(4 / config.SIM_SPEED)

    # -------------------------------------------------------------- faults
    def inject(self, scenario: str) -> dict:
        sc = SCENARIOS[scenario]
        from . import network
        for sid, mode, role in sc["steps"]:
            if role == "lead":
                network.get().prepare_incident(sid)   # drivers are charging on and have booked the charger that is about to fail
        for sid, mode, role in sc["steps"]:
            threading.Thread(target=self._burst, args=(sid, mode, role), daemon=True).start()
        rec = {"scenario": scenario, "label": sc["label"], "expect": sc["expect"], "ts": iso()}
        self.active.append(rec)
        return rec

    def _burst(self, sid, mode, role):
        codes = world.codes_for_mode(mode)
        drift = SIGNATURE.get(mode, [])
        for sensor, fn in drift:
            if role == "prodrome":  # early symptoms only: a quarter of the excursion
                fn = (lambda p, r, b, f=fn: f(p * 0.3, r, b))
            self.overrides[(sid, sensor)] = (time.time() + 1800, fn, time.time(), RAMP_S / config.SIM_SPEED)
        if role == "prodrome":
            time.sleep(6)
            self._event(sid, codes[0])  # one early warning, no burst
            return
        if drift:  # physics first: the sensors drift for a while before the charger's firmware raises a fault code
            time.sleep(LEAD_S / config.SIM_SPEED)
        warn = [c for c in codes if world.KB.get(c, {}).get("severity") == "Warning"] or codes
        err = [c for c in codes if world.KB.get(c, {}).get("severity") == "Error"] or codes
        plan = [self.rng.choice(warn) for _ in range(5)] + [self.rng.choice(err) for _ in range(3)] + [self.rng.choice(codes) for _ in range(3)]
        if mode == "FM10":  # controller resets also break the vehicle handshake now and then (the ambiguity)
            plan += ["EVCOMM_TIMEOUT", "OCPP_WS_DISCONNECT"]
        for code in plan:
            self._event(sid, code)
            time.sleep(self.rng.uniform(1.2, 2.4) / config.SIM_SPEED)


SIM = None


def get() -> Simulator:
    global SIM
    if SIM is None:
        SIM = Simulator()
    return SIM
