"""Generate the synthetic EV fast-charger world: data/world.json and data/event_templates.json.

Everything here is invented for the demo: two fictional charging operators, fictional charger makers (Kestrel, Tarang),
sites, people and values. Error codes are vendor-style names mapped to the public OCPP 1.6 StatusNotification
errorCode values (HighTemperature, GroundFailure, ...).

  .venv/bin/python scripts/generate_world.py
"""
import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "data"
R = random.Random(2612)
NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)

tenants = [
    {"operator": "voltara", "name": "Voltara Charging", "badge": "VLT"},
    {"operator": "nimbus", "name": "Nimbus EV Hubs", "badge": "NMB"},
]
facilities = [
    {"facility_id": "S-V1", "operator": "voltara", "name": "Andheri East Hub", "city": "Mumbai"},
    {"facility_id": "S-V2", "operator": "voltara", "name": "Expressway Food Plaza", "city": "Lonavala"},
    {"facility_id": "S-V3", "operator": "voltara", "name": "BKC Mall Basement P2", "city": "Mumbai"},
    {"facility_id": "S-N1", "operator": "nimbus", "name": "Hinjewadi Phase 2 Hub", "city": "Pune"},
    {"facility_id": "S-N2", "operator": "nimbus", "name": "Whitefield Tech Park", "city": "Bengaluru"},
    {"facility_id": "S-N3", "operator": "nimbus", "name": "Hosur Road Highway Plaza", "city": "Bengaluru"},
]
MODELS = {"Kestrel DC-60": ("Kestrel", 60), "Kestrel DC-120": ("Kestrel", 120), "Tarang HPC-240": ("Tarang", 240)}


def charger(cid, operator, fac, bay, model, fw, installed, cable_batch, cable_installed, module_batch):
    man, kw = MODELS[model]
    return {"charger_id": cid, "operator": operator, "facility_id": fac, "bay": bay, "manufacturer": man, "model": model, "max_kw": kw,
            "firmware": fw, "installed": installed, "connector": "CCS2", "cable_batch": cable_batch,
            "cable_installed": cable_installed, "module_batch": module_batch}


systems = [
    charger("VLT-MUM-0412", "voltara", "S-V1", "Bay 2", "Kestrel DC-120", "2.8.3", "2024-03-11", "CB-2291", "2024-09-02", "PM-0815"),
    charger("VLT-MUM-0418", "voltara", "S-V1", "Bay 4", "Kestrel DC-120", "2.8.3", "2024-03-11", "CB-2291", "2024-09-02", "PM-0815"),
    charger("VLT-MUM-0421", "voltara", "S-V1", "Bay 6", "Kestrel DC-60", "2.8.3", "2023-11-20", "CB-2240", "2023-11-20", "PM-0702"),
    charger("VLT-LNV-0107", "voltara", "S-V2", "Bay 1", "Kestrel DC-120", "2.8.3", "2024-08-15", "CB-2291", "2024-08-15", "PM-0815"),
    charger("VLT-LNV-0109", "voltara", "S-V2", "Bay 3", "Tarang HPC-240", "3.2.2", "2025-02-03", "CB-2305", "2025-02-03", "PM-0911"),
    charger("VLT-LNV-0111", "voltara", "S-V2", "Bay 5", "Tarang HPC-240", "3.2.2", "2025-02-03", "CB-2305", "2025-02-03", "PM-0911"),
    charger("VLT-BKC-0503", "voltara", "S-V3", "P2-07", "Kestrel DC-60", "2.7.9", "2023-06-01", "CB-2188", "2023-06-01", "PM-0640"),
    charger("VLT-BKC-0505", "voltara", "S-V3", "P2-09", "Kestrel DC-60", "2.8.3", "2023-06-01", "CB-2188", "2023-06-01", "PM-0640"),
    charger("VLT-BKC-0507", "voltara", "S-V3", "P2-11", "Kestrel DC-60", "2.8.3", "2024-01-22", "CB-2240", "2024-01-22", "PM-0702"),
    charger("NMB-PUN-0301", "nimbus", "S-N1", "Bay A", "Tarang HPC-240", "3.1.4", "2024-05-06", "CB-2305", "2024-05-06", "PM-0911"),
    charger("NMB-PUN-0305", "nimbus", "S-N1", "Bay C", "Tarang HPC-240", "3.1.4", "2024-05-06", "CB-2305", "2024-05-06", "PM-0911"),
    charger("NMB-PUN-0308", "nimbus", "S-N1", "Bay E", "Kestrel DC-120", "2.8.3", "2024-10-14", "CB-2291", "2024-10-14", "PM-0815"),
    charger("NMB-BLR-0221", "nimbus", "S-N2", "Bay 1", "Tarang HPC-240", "3.2.2", "2024-12-02", "CB-2305", "2024-12-02", "PM-0920"),
    charger("NMB-BLR-0224", "nimbus", "S-N2", "Bay 4", "Tarang HPC-240", "3.1.4", "2024-12-02", "CB-2305", "2024-12-02", "PM-0920"),
    charger("NMB-BLR-0226", "nimbus", "S-N2", "Bay 6", "Kestrel DC-60", "2.8.3", "2023-08-30", "CB-2240", "2023-08-30", "PM-0702"),
    charger("NMB-HSR-0610", "nimbus", "S-N3", "Bay 2", "Kestrel DC-120", "2.7.9", "2023-04-18", "CB-2188", "2023-04-18", "PM-0640"),
    charger("NMB-HSR-0612", "nimbus", "S-N3", "Bay 3", "Kestrel DC-120", "2.8.3", "2023-04-18", "CB-2188", "2023-04-18", "PM-0640"),
    charger("NMB-HSR-0615", "nimbus", "S-N3", "Bay 5", "Tarang HPC-240", "3.2.2", "2025-05-12", "CB-2305", "2025-05-12", "PM-0920"),
]

people = [
    {"user_id": "u-v-t1", "operator": "voltara", "name": "Arjun Mehta", "role": "service_engineer", "level": "L1", "certs": ["Kestrel", "Tarang"], "region": "Mumbai"},
    {"user_id": "u-v-t2", "operator": "voltara", "name": "Sneha Kulkarni", "role": "service_engineer", "level": "L1", "certs": ["Kestrel"], "region": "Mumbai"},
    {"user_id": "u-v-t3", "operator": "voltara", "name": "Rahul Deshpande", "role": "service_engineer", "level": "L1", "certs": ["Tarang"], "region": "Pune"},
    {"user_id": "u-v-t4", "operator": "voltara", "name": "Neha Joshi", "role": "service_engineer", "level": "L1", "certs": ["Kestrel", "Tarang"], "region": "Mumbai"},
    {"user_id": "u-v-s1", "operator": "voltara", "name": "Farah Shaikh", "role": "senior_engineer", "level": "L2", "certs": ["Kestrel", "Tarang"], "region": "Remote"},
    {"user_id": "u-v-a1", "operator": "voltara", "name": "Vikram Rao", "role": "admin", "level": "-", "certs": [], "region": "HQ"},
    {"user_id": "u-n-t1", "operator": "nimbus", "name": "Karthik Iyer", "role": "service_engineer", "level": "L1", "certs": ["Kestrel", "Tarang"], "region": "Bengaluru"},
    {"user_id": "u-n-t2", "operator": "nimbus", "name": "Divya Menon", "role": "service_engineer", "level": "L1", "certs": ["Tarang"], "region": "Bengaluru"},
    {"user_id": "u-n-t3", "operator": "nimbus", "name": "Imran Pasha", "role": "service_engineer", "level": "L1", "certs": ["Kestrel"], "region": "Pune"},
    {"user_id": "u-n-t4", "operator": "nimbus", "name": "Ananya Reddy", "role": "service_engineer", "level": "L1", "certs": ["Kestrel", "Tarang"], "region": "Pune"},
    {"user_id": "u-n-s1", "operator": "nimbus", "name": "Lakshmi Narayan", "role": "senior_engineer", "level": "L2", "certs": ["Kestrel", "Tarang"], "region": "Remote"},
    {"user_id": "u-n-a1", "operator": "nimbus", "name": "Suresh Pillai", "role": "admin", "level": "-", "certs": [], "region": "HQ"},
]

failure_modes = [
    {"mode": "FM1", "name": "Connector pin overheating", "component": "CCS2 cable and connector"},
    {"mode": "FM2", "name": "Power module fault", "component": "Rectifier power module"},
    {"mode": "FM3", "name": "Cabinet cooling failure", "component": "Fans, filters, liquid cooling"},
    {"mode": "FM4", "name": "DC contactor wear", "component": "DC contactors"},
    {"mode": "FM5", "name": "Insulation / ground fault", "component": "DC cable insulation, IMD"},
    {"mode": "FM6", "name": "Vehicle communication (PLC) fault", "component": "PLC modem / comms board"},
    {"mode": "FM7", "name": "Connector lock failure", "component": "Connector lock actuator"},
    {"mode": "FM8", "name": "Grid supply disturbance (no charger fault)", "component": "Site AC supply"},
    {"mode": "FM9", "name": "RFID / payment reader fault", "component": "Reader"},
    {"mode": "FM10", "name": "Controller firmware crash", "component": "Charger controller"},
]

# code: (severity, OCPP errorCode, subsystem, meaning, action, {mode: weight})
CODES = {
    "CONN_TEMP_DERATE": ("Warning", "HighTemperature", "Connector", "Connector temperature above 80 °C; output power derated.",
                         "Check connector pins for discolouration; inspect cable strain relief.", {"FM1": 0.9, "FM3": 0.3}),
    "CONN_OVERTEMP_STOP": ("Error", "HighTemperature", "Connector", "Connector over-temperature (>90 °C); session stopped.",
                           "Take charger out of service until the connector is inspected.", {"FM1": 0.8, "FM4": 0.2}),
    "CONN_TEMP_SENSOR_DEV": ("Warning", "OtherError", "Connector", "Connector temperature sensors T1/T2 disagree by more than 15 °C.",
                             "Check sensor wiring at the handle; compare with an IR thermometer.", {"FM1": 0.6}),
    "PM_FAULT": ("Error", "InternalError", "Power module", "Power module reported a fault and was isolated.",
                 "Run the module self-test from the service menu.", {"FM2": 0.9, "FM8": 0.2}),
    "PM_OUTPUT_LOW": ("Warning", "OtherError", "Power module", "Delivered power more than 20% below the vehicle's request.",
                      "Compare per-module current; check for derating events.", {"FM2": 0.6, "FM1": 0.3, "FM3": 0.3}),
    "DC_OVERVOLT": ("Error", "OverVoltage", "Power module", "DC output over-voltage detected.", "Run module self-test; check DC bus.", {"FM2": 0.6}),
    "FAN_RPM_LOW": ("Warning", "OtherError", "Cooling", "Cabinet fan speed below 2,000 rpm.", "Inspect fan tray and air filters.", {"FM3": 0.8}),
    "CABINET_OVERTEMP": ("Error", "HighTemperature", "Cooling", "Cabinet temperature above 65 °C.", "Check fans, filters and coolant loop.", {"FM3": 0.8}),
    "COOLANT_FLOW_LOW": ("Warning", "OtherError", "Cooling", "Cable coolant flow below 2 L/min.", "Check pump and coolant level.", {"FM3": 0.7}),
    "CONTACTOR_WELD": ("Error", "PowerSwitchFailure", "DC switching", "Contactor weld check failed at session end.",
                       "Isolate charger; test contactor resistance.", {"FM4": 0.9}),
    "CONTACTOR_FB_MISMATCH": ("Warning", "PowerSwitchFailure", "DC switching", "Contactor auxiliary feedback does not match command.",
                              "Check auxiliary contact wiring.", {"FM4": 0.8}),
    "IMD_FAULT": ("Error", "GroundFailure", "Insulation", "Insulation monitor: DC insulation resistance below limit.",
                  "Run insulation resistance test on the DC cable and vehicle side.", {"FM5": 0.9}),
    "GROUND_FAULT": ("Error", "GroundFailure", "Insulation", "Ground fault detected on DC output.", "Isolate charger; insulation test.", {"FM5": 0.8}),
    "EVCOMM_SLAC_FAIL": ("Warning", "EVCommunicationError", "Vehicle comms", "SLAC matching with the vehicle failed.",
                         "Test with reference vehicle or emulator.", {"FM6": 0.8}),
    "EVCOMM_TIMEOUT": ("Error", "EVCommunicationError", "Vehicle comms", "ISO 15118 / DIN 70121 message timeout.",
                       "Check PLC modem; collect session traces.", {"FM6": 0.8, "FM10": 0.2}),
    "LOCK_FAIL": ("Error", "ConnectorLockFailure", "Connector", "Connector lock failed to engage.", "Inspect latch and actuator.", {"FM7": 0.9}),
    "LOCK_FB_ERR": ("Warning", "ConnectorLockFailure", "Connector", "Lock position feedback invalid.", "Check actuator wiring.", {"FM7": 0.7}),
    "AC_UNDERVOLT": ("Warning", "UnderVoltage", "AC input", "AC input voltage below 360 V.", "Check site supply / meter log.", {"FM8": 0.8}),
    "AC_PHASE_LOSS": ("Error", "UnderVoltage", "AC input", "AC input phase loss.", "Check site supply and input breaker.", {"FM8": 0.7}),
    "RFID_READER_FAIL": ("Error", "ReaderFailure", "Payment", "RFID reader not responding.", "Reseat reader; test with service card.", {"FM9": 0.9}),
    "PAYMENT_TIMEOUT": ("Warning", "OtherError", "Payment", "Payment terminal authorisation timeout.", "Check terminal network.", {"FM9": 0.6}),
    "CTRL_WATCHDOG_RESET": ("Error", "ResetFailure", "Controller", "Controller watchdog reset.", "Check firmware against bulletins; pull logs.", {"FM10": 0.9}),
    "OCPP_WS_DISCONNECT": ("Warning", "WeakSignal", "Backend", "OCPP websocket to the backend lost.", "Check modem signal and backend.", {"FM10": 0.5}),
    "SESSION_START": ("Info", "NoError", "Session", "Charging session started.", "", {}),
    "SESSION_END": ("Info", "NoError", "Session", "Charging session ended normally.", "", {}),
    "AUTH_ACCEPTED": ("Info", "NoError", "Session", "Authorisation accepted.", "", {}),
}
kb = [{"code": c, "manufacturer": "any", "severity": v[0], "ocpp_error": v[1], "subsystem": v[2], "meaning": v[3], "action": v[4]}
      for c, v in CODES.items()]
indicates = [{"code": c, "mode": m, "weight": w} for c, v in CODES.items() for m, w in v[5].items()]

checks = [
    {"check_id": "CHK-01", "name": "Inspect connector pins and cable for heat damage (photo)", "confirms": "FM1", "rules_out": "FM2", "minutes": 20},
    {"check_id": "CHK-02", "name": "Run power module self-test from the service menu", "confirms": "FM2", "rules_out": "FM1", "minutes": 15},
    {"check_id": "CHK-03", "name": "Inspect cabinet fans and air filters (photo)", "confirms": "FM3", "rules_out": "FM2", "minutes": 15},
    {"check_id": "CHK-04", "name": "Contactor resistance test", "confirms": "FM4", "rules_out": "FM2", "minutes": 30},
    {"check_id": "CHK-05", "name": "Insulation resistance test on DC output", "confirms": "FM5", "rules_out": None, "minutes": 30},
    {"check_id": "CHK-06", "name": "Test session with reference EV / emulator", "confirms": "FM6", "rules_out": "FM10", "minutes": 20},
    {"check_id": "CHK-07", "name": "Inspect connector latch and lock actuator (photo)", "confirms": "FM7", "rules_out": None, "minutes": 10},
    {"check_id": "CHK-08", "name": "Review site supply log and meter for sags", "confirms": "FM8", "rules_out": "FM2", "minutes": 10},
    {"check_id": "CHK-09", "name": "Reseat RFID reader and test with service card", "confirms": "FM9", "rules_out": None, "minutes": 10},
    {"check_id": "CHK-10", "name": "Check firmware version against bulletins; pull controller logs", "confirms": "FM10", "rules_out": "FM6", "minutes": 10},
]
fixes = {
    "FM1": {"fix": "Replace CCS2 cable assembly; clean and re-torque DC terminal lugs", "parts": ["P-CBL-CCS2"], "labor_hours": 2.0},
    "FM2": {"fix": "Replace the failed power module", "parts": ["P-PM-30KW"], "labor_hours": 1.5},
    "FM3": {"fix": "Replace cabinet fan tray and clean air filters", "parts": ["P-FAN-TRAY"], "labor_hours": 1.0},
    "FM4": {"fix": "Replace DC contactor pair", "parts": ["P-DCCON-PAIR"], "labor_hours": 2.5},
    "FM5": {"fix": "Replace DC cable or IMD board after insulation test", "parts": ["P-IMD-BRD"], "labor_hours": 2.0},
    "FM6": {"fix": "Replace PLC communication board", "parts": ["P-PLC-BRD"], "labor_hours": 1.5},
    "FM7": {"fix": "Replace connector lock actuator", "parts": ["P-LOCK-ACT"], "labor_hours": 1.0},
    "FM8": {"fix": "No charger repair; raise with the site electrical contractor", "parts": [], "labor_hours": 0.5},
    "FM9": {"fix": "Replace RFID / payment reader", "parts": ["P-RFID"], "labor_hours": 0.5},
    "FM10": {"fix": "Update controller firmware to 3.2.2", "parts": [], "labor_hours": 0.5},
}
parts = [
    {"part": "P-CBL-CCS2", "description": "CCS2 liquid-cooled cable assembly, 5 m", "batch": "CB-2291", "cost": 1650, "lead_days": 2},
    {"part": "P-PM-30KW", "description": "30 kW rectifier power module", "batch": "PM-0815", "cost": 2900, "lead_days": 3},
    {"part": "P-FAN-TRAY", "description": "Cabinet fan tray with filters", "batch": "FT-0410", "cost": 240, "lead_days": 1},
    {"part": "P-DCCON-PAIR", "description": "DC contactor pair, 500 A", "batch": "DC-0333", "cost": 520, "lead_days": 2},
    {"part": "P-IMD-BRD", "description": "Insulation monitoring board", "batch": "IM-0212", "cost": 380, "lead_days": 2},
    {"part": "P-PLC-BRD", "description": "PLC communication board (ISO 15118)", "batch": "PL-0507", "cost": 310, "lead_days": 2},
    {"part": "P-LOCK-ACT", "description": "Connector lock actuator", "batch": "LA-0118", "cost": 95, "lead_days": 1},
    {"part": "P-RFID", "description": "RFID / payment reader", "batch": "RF-0901", "cost": 140, "lead_days": 1},
    {"part": "P-PIN-KIT", "description": "DC pin and seal kit with contact cleaner", "batch": "PK-0420", "cost": 60, "lead_days": 1},
]
bulletins = [
    {"bulletin_id": "SB-2026-11", "manufacturer": "Tarang", "title": "Firmware 3.1.4: controller may reset under concurrent sessions",
     "text": "Tarang HPC-240 on firmware 3.1.4 can raise CTRL_WATCHDOG_RESET when two vehicles charge at full power. Fixed in 3.2.2.",
     "applies_to_software": "3.1.4"},
    {"bulletin_id": "SB-2026-08", "manufacturer": "Kestrel", "title": "Cable batch CB-2291: check DC terminal torque at 12 months",
     "text": "Some CB-2291 cables left the factory with low DC terminal torque, which can raise CONN_TEMP_DERATE. Re-torque at the 12-month visit.",
     "applies_to_software": None},
]
SYMPTOMS = {
    "FM1": ["Sessions derate to 40 kW after 10 minutes", "Connector handle hot to touch, session stopped", "Customers report slow charging on bay"],
    "FM2": ["Charger delivers half the rated power", "Module fault on display, charging continues slowly", "Output drops mid-session"],
    "FM3": ["Charger shuts down on hot afternoons", "Fan noise then cabinet over-temperature", "Derating across all sessions at noon"],
    "FM4": ["Session cannot start: contactor check failed", "Clicking noise, charger faulted at session end"],
    "FM5": ["Charger refuses to start: insulation fault", "Ground fault after heavy rain"],
    "FM6": ["Some vehicles cannot start a session", "Handshake fails with one car model"],
    "FM7": ["Connector does not lock, session aborts", "Lock error, cable stuck in car"],
    "FM8": ["Several chargers at site faulted at once", "Undervoltage alarms during evening peak"],
    "FM9": ["RFID cards not read", "Payment fails, app start works"],
    "FM10": ["Charger reboots during sessions", "Charger offline intermittently"],
}
NOTES = {
    "FM1": ["DC+ pin discoloured, plastic around pin browned. Replaced cable, re-torqued lugs.", "IR camera showed 96 C at DC+ pin. Cable swapped."],
    "FM2": ["Module 3 failed self-test. Swapped module.", "Module isolated after DC_OVERVOLT, replaced."],
    "FM3": ["Filters clogged with dust, one fan seized. Replaced fan tray.", "Coolant low, pump weak. Topped up and replaced fan tray."],
    "FM4": ["Contactor resistance 4x spec. Replaced pair."],
    "FM5": ["Insulation 80 kOhm on DC- after rain ingress. Dried, replaced IMD board."],
    "FM6": ["PLC board replaced; SLAC fine after.", "Vehicle-side issue confirmed with emulator."],
    "FM7": ["Lock actuator jammed with grit. Replaced."],
    "FM8": ["Site supply sags recorded by meter. Escalated to site contractor."],
    "FM9": ["Reader cable loose; reader replaced."],
    "FM10": ["Firmware 3.1.4, updated to 3.2.2, no resets since."],
}
MIX = {"FM1": 22, "FM2": 14, "FM3": 12, "FM4": 7, "FM5": 7, "FM6": 10, "FM7": 8, "FM8": 6, "FM9": 6, "FM10": 8}
codes_by_mode = {}
for r in indicates:
    if r["weight"] >= 0.5:
        codes_by_mode.setdefault(r["mode"], []).append(r["code"])
engineers = {t["operator"]: [p["name"] for p in people if p["operator"] == t["operator"] and p["role"] == "service_engineer"] for t in tenants}
noise = [c for c in CODES if CODES[c][0] != "Info"]
cases = []
n = 400
for operator in ("voltara", "nimbus"):
    chs = [s for s in systems if s["operator"] == operator]
    for mode, k in MIX.items():
        for _ in range(max(2, round(k * 0.55))):
            n += 1
            s = R.choice(chs)
            codes = R.sample(codes_by_mode[mode], min(len(codes_by_mode[mode]), R.choice([1, 2, 2, 3])))
            if R.random() < 0.45:
                codes.append(R.choice(noise))
            cases.append({"case_id": f"RC-{n}", "operator": operator, "charger_id": s["charger_id"], "manufacturer": s["manufacturer"],
                          "codes": sorted(set(codes)), "symptom": R.choice(SYMPTOMS[mode]), "root_cause": mode,
                          "fix": fixes[mode]["fix"], "parts": fixes[mode]["parts"], "labor_hours": fixes[mode]["labor_hours"],
                          "resolved_at": (NOW - timedelta(days=R.randint(20, 400), hours=R.randint(0, 23))).isoformat().replace("+00:00", "Z"),
                          "engineer": R.choice(engineers[operator]), "notes": R.choice(NOTES[mode])})
lessons = [
    {"lesson_id": "L-07", "operator": "voltara", "status": "approved", "source_issue": "RC-412",
     "text": "When CONN_TEMP_DERATE repeats on one charger while cabinet temperature stays normal, prefer connector pin overheating (FM1) over cabinet cooling (FM3).",
     "covers": ["CONN_TEMP_DERATE", "FM1", "FM3"], "approved_by": "u-v-s1"},
    {"lesson_id": "L-08", "operator": "nimbus", "status": "approved", "source_issue": "RC-468",
     "text": "EVCOMM_TIMEOUT together with CTRL_WATCHDOG_RESET on firmware 3.1.4 points to the controller firmware (FM10), not the PLC board (FM6).",
     "covers": ["EVCOMM_TIMEOUT", "CTRL_WATCHDOG_RESET", "FM10", "FM6"], "approved_by": "u-n-s1"},
]

# ---------------------------------------------------------------- enterprise scale-up (separate RNG: the original
# 18 chargers, people and resolved cases above stay exactly as they were)
R2 = random.Random(9001)
tenants.append({"operator": "ampere", "name": "Ampere Highways", "badge": "AMP"})
CITIES = {
    "Mumbai": (19.076, 72.877), "Thane": (19.218, 72.978), "Navi Mumbai": (19.033, 73.030), "Lonavala": (18.754, 73.405),
    "Pune": (18.520, 73.856), "Bengaluru": (12.972, 77.594), "Hyderabad": (17.385, 78.487), "Delhi NCR": (28.613, 77.209),
    "Jaipur": (26.912, 75.787), "Chennai": (13.083, 80.270),
}
SITE_COORDS = {"S-V1": (19.115, 72.869), "S-V2": (18.757, 73.392), "S-V3": (19.066, 72.866), "S-N1": (18.591, 73.738),
               "S-N2": (12.969, 77.750), "S-N3": (12.888, 77.640)}
for f in facilities:
    f["lat"], f["lon"] = SITE_COORDS[f["facility_id"]]
NEW_SITES = {  # operator -> [(city, site name)]
    "voltara": [("Mumbai", "Powai Lakeside Hub"), ("Mumbai", "Lower Parel Mill Compound"), ("Mumbai", "Goregaon Film City Road"),
                ("Thane", "Ghodbunder Road Plaza"), ("Thane", "Viviana Mall P3"), ("Navi Mumbai", "Vashi Sector 17 Hub"),
                ("Navi Mumbai", "Palm Beach Road Charging Point"), ("Mumbai", "Andheri Metro Car Park"), ("Lonavala", "Khandala Ghat View Stop")],
    "nimbus": [("Pune", "Kharadi EON IT Park"), ("Pune", "Baner Highstreet"), ("Pune", "Magarpatta City Hub"), ("Bengaluru", "Koramangala 5th Block"),
               ("Bengaluru", "Hebbal Flyover Plaza"), ("Bengaluru", "Electronic City Phase 1"), ("Hyderabad", "HITEC City Cyber Towers"),
               ("Hyderabad", "Gachibowli DLF Hub"), ("Chennai", "OMR Sholinganallur Hub")],
    "ampere": [("Delhi NCR", "Gurugram Cyber Hub"), ("Delhi NCR", "Noida Sector 18 Plaza"), ("Delhi NCR", "Aerocity Hospitality District"),
               ("Delhi NCR", "NH48 Manesar Highway Stop"), ("Jaipur", "NH48 Shahpura Food Court"), ("Jaipur", "Jaipur Ajmer Road Hub"),
               ("Delhi NCR", "Dwarka Expressway Plaza"), ("Jaipur", "Neemrana Highway Stop"), ("Hyderabad", "ORR Shamshabad Stop")],
}
CITY_CODE = {"Mumbai": "MUM", "Thane": "THN", "Navi Mumbai": "NVM", "Lonavala": "LNV", "Pune": "PUN", "Bengaluru": "BLR", "Hyderabad": "HYD",
             "Delhi NCR": "DEL", "Jaipur": "JAI", "Chennai": "CHE"}
BADGE = {t["operator"]: t["badge"] for t in tenants}
FW = {"Kestrel": ["2.8.3", "2.8.3", "2.7.9"], "Tarang": ["3.2.2", "3.2.2", "3.1.4"]}
CABLES = {"Kestrel": ["CB-2291", "CB-2240", "CB-2188", "CB-2310"], "Tarang": ["CB-2305", "CB-2320"]}
MODULES = {"Kestrel DC-60": ["PM-0702", "PM-0640"], "Kestrel DC-120": ["PM-0815", "PM-0840"], "Tarang HPC-240": ["PM-0911", "PM-0920"]}
seq = {}
for op, sites in NEW_SITES.items():
    for i, (city, name) in enumerate(sites, 1):
        fid = f"S-{op[0].upper()}{i + 10}"
        lat, lon = CITIES[city]
        facilities.append({"facility_id": fid, "operator": op, "name": name, "city": city,
                           "lat": round(lat + R2.uniform(-0.09, 0.09), 4), "lon": round(lon + R2.uniform(-0.09, 0.09), 4)})
        for b in range(R2.choice([2, 3, 3, 4, 4, 5])):
            model = R2.choice(["Kestrel DC-60", "Kestrel DC-120", "Kestrel DC-120", "Tarang HPC-240", "Tarang HPC-240"])
            man = MODELS[model][0]
            key = (op, city)
            seq[key] = seq.get(key, 100 * (len(seq) + 7)) + 1
            inst = (NOW - timedelta(days=R2.randint(60, 1100))).date().isoformat()
            systems.append(charger(f"{BADGE[op]}-{CITY_CODE[city]}-{seq[key]:04d}", op, fid, f"Bay {b + 1}", model, R2.choice(FW[man]), inst,
                                   R2.choice(CABLES[man]), inst, R2.choice(MODULES[model])))
for s in systems:  # connectors (bays) per charger: DC-60 has one gun, the others two
    s["connectors"] = 1 if s["model"] == "Kestrel DC-60" else 2


def _km(a, b):
    import math
    dlat, dlon = math.radians(b[0] - a[0]), math.radians(b[1] - a[1])
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a[0])) * math.cos(math.radians(b[0])) * math.sin(dlon / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


for f in facilities:  # the four nearest sites of the same operator: where a driver can be sent instead
    others = sorted((_km((f["lat"], f["lon"]), (g["lat"], g["lon"])), g["facility_id"]) for g in facilities
                    if g["operator"] == f["operator"] and g["facility_id"] != f["facility_id"])
    f["nearby"] = [{"facility_id": fid, "km": round(km, 1)} for km, fid in others[:4]]
cities = [{"name": c, "lat": v[0], "lon": v[1]} for c, v in CITIES.items()]
depots = []
for op in [t["operator"] for t in tenants]:
    for city in sorted({f["city"] for f in facilities if f["operator"] == op}):
        if city in ("Lonavala", "Navi Mumbai", "Thane", "Chennai"):
            continue
        lat, lon = CITIES[city]
        depots.append({"depot_id": f"D-{BADGE[op]}-{CITY_CODE[city]}", "operator": op, "name": f"{city} spares depot", "city": city,
                       "lat": round(lat + 0.02, 4), "lon": round(lon - 0.02, 4)})
FIRST = ["Aarav", "Vivaan", "Aditya", "Ishaan", "Kabir", "Rohan", "Arnav", "Dhruv", "Meera", "Ananya", "Diya", "Saanvi", "Kavya", "Isha", "Riya",
         "Tara", "Zoya", "Nikhil", "Pranav", "Siddharth", "Aisha", "Fatima", "Harpreet", "Gurpreet", "Joseph", "Maria", "Arjun", "Lakshmi", "Venkat", "Deepa"]
LAST = ["Shah", "Patel", "Iyer", "Nair", "Rao", "Reddy", "Singh", "Kapoor", "Mehta", "Gupta", "Joshi", "Kulkarni", "Menon", "Das", "Khan", "Fernandes",
        "Bose", "Chopra", "Malhotra", "Pillai"]
VEHICLES = [("Tata Nexon EV", 45), ("Tata Punch EV", 35), ("MG ZS EV", 50), ("Hyundai Ioniq 5", 73), ("Mahindra XUV400", 40), ("BYD Atto 3", 60),
            ("Kia EV6", 77), ("Mahindra BE 6", 79), ("Tata Curvv EV", 55), ("BYD Seal", 82)]
drivers = []
for i in range(1, 721):
    v, kwh = R2.choice(VEHICLES)
    home = R2.choice([f["city"] for f in facilities])
    drivers.append({"driver_id": f"DRV-{i:04d}", "name": f"{R2.choice(FIRST)} {R2.choice(LAST)}", "vehicle": v, "battery_kwh": kwh, "city": home,
                    "phone": f"+91 9{R2.randint(10, 99)}xx xx{R2.randint(100, 999)}"})
for op, regions in {"voltara": ["Mumbai", "Thane", "Lonavala"], "nimbus": ["Pune", "Bengaluru", "Hyderabad", "Chennai"],
                    "ampere": ["Delhi NCR", "Jaipur", "Hyderabad"]}.items():
    have = {p["region"] for p in people if p["operator"] == op}
    k = 1
    for region in regions:
        for _ in range(2 if region not in have else 1):
            k += 1
            people.append({"user_id": f"u-{op[0]}-x{k}", "operator": op, "name": f"{R2.choice(FIRST)} {R2.choice(LAST)}", "role": "service_engineer",
                           "level": "L1", "certs": R2.choice([["Kestrel"], ["Tarang"], ["Kestrel", "Tarang"]]), "region": region})
people += [{"user_id": "u-a-s1", "operator": "ampere", "name": "Raghav Sethi", "role": "senior_engineer", "level": "L2", "certs": ["Kestrel", "Tarang"], "region": "Remote"},
           {"user_id": "u-a-a1", "operator": "ampere", "name": "Nandini Gupta", "role": "admin", "level": "-", "certs": [], "region": "HQ"}]

SENSORS = ["connector_temp_c", "cabinet_temp_c", "fan_rpm", "output_kw"]
baseline, background = {}, {}
for s in systems:
    baseline[s["charger_id"]] = {"connector_temp_c": round(R.uniform(41, 47), 1), "cabinet_temp_c": round(R.uniform(33, 39), 1),
                             "fan_rpm": float(R.randrange(3000, 3400, 10)), "output_kw": round(s["max_kw"] * R.uniform(0.55, 0.75), 1)}
    background[s["charger_id"]] = {"SESSION_START": R.randint(40, 80), "SESSION_END": R.randint(38, 78), "AUTH_ACCEPTED": R.randint(40, 80)}

# how sensors and context feed the deterministic score (scoring.py reads these rules)
sensor_rules = {
    "FM1": {"sensor": "connector_temp_c", "direction": "rise", "strong": 30, "weak": 15},
    "FM2": {"sensor": "output_kw", "direction": "drop", "strong": 35, "weak": 15},
    "FM3": {"sensor": "cabinet_temp_c", "direction": "rise", "strong": 15, "weak": 8},
}
context_rules = {
    "FM1": {"type": "age_band", "lo": 9, "hi": 36, "in": 0.7, "out": 0.35, "label": "cable"},
    "FM10": {"type": "fleet_pattern", "min_systems": 2},
    "FM8": {"type": "fixed", "value": 0.5, "note": "supply codes present; check the site meter log"},
}


def templates():
    out = {}
    for c, v in CODES.items():
        rows = []
        for i in range(3):
            if c.startswith("CONN"):
                info = f"T1={R.uniform(82, 97):.1f}C T2={R.uniform(80, 95):.1f}C I={R.randint(150, 260)}A"
            elif c.startswith("CAB") or c.startswith("FAN"):
                info = f"cabinet={R.uniform(55, 70):.1f}C fan={R.randint(900, 1900)}rpm"
            elif c.startswith("PM") or c.startswith("DC_"):
                info = f"module={R.randint(1, 4)} Vout={R.randint(380, 820)}V"
            elif c.startswith("SESSION") or c == "AUTH_ACCEPTED":
                info = f"txn={R.randint(100000, 999999)} idTag=****{R.randint(1000, 9999)}"
            else:
                info = f"seq={R.randint(1000, 9999)}"
            status = "Faulted" if v[0] == "Error" else ("Charging" if c != "SESSION_END" else "Finishing") if v[0] == "Info" else "SuspendedEVSE"
            rows.append({"evt_text": f"StatusNotification connectorId=1 status={status} errorCode={v[1]} vendorErrorCode={c} info=\"{info}\"",
                         "severity": v[0], "subsystem": v[2]})
        out[c] = rows
    return out


world = {"meta": {"name": "ev-chargers", "seed": 2612, "generated_for": NOW.isoformat(),
                  "note": "Synthetic demo data: fictional operators, charger makers, sites, people and values. "
                          "Error codes map to public OCPP 1.6 errorCode values."},
         "domain": {"asset": "charger", "assets": "chargers", "fleet": "EV fast-charger network", "technician": "field technician"},
         "tenants": tenants, "facilities": facilities, "people": people, "systems": systems, "kb": kb,
         "cities": cities, "depots": depots, "drivers": drivers,
         "failure_modes": failure_modes, "indicates": indicates, "checks": checks, "fixes": fixes, "parts": parts,
         "bulletins": bulletins, "cases": cases, "lessons": lessons, "sensors": SENSORS, "sensor_baseline": baseline,
         "background_mix": background, "sensor_rules": sensor_rules, "context_rules": context_rules,
         "pattern_codes": ["CTRL_WATCHDOG_RESET"],
         "calibration": {"version": "cal-v3", "points": [[0, 0], [0.3, 0.25], [0.6, 0.55], [0.85, 0.80], [1, 0.93]]}}
json.dump(world, open(OUT / "world.json", "w"), indent=1)
json.dump(templates(), open(OUT / "event_templates.json", "w"), indent=1)
print(f"{len(systems)} chargers, {len(kb)} codes, {len(cases)} resolved cases, {len(indicates)} code->cause links")
