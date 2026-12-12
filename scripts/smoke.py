"""Headless end-to-end run on the in-process bus: inject a fault and print what flows through the topics."""
import json, sys, time, logging
logging.basicConfig(level=logging.WARNING)
from gridwise import bus, simulator
from gridwise.state import STATE
from gridwise.topics import TOPICS
from gridwise.agents.sentinel import Sentinel
from gridwise.agents.diagnosis import Diagnosis, Critic
from gridwise.agents.ops import Dispatch, Parts, FleetWatch, Learning
from gridwise.agents.inspector import Inspector

B = bus.get()
B.subscribe("state-tables", ["parts_inventory", "engineer_roster", "lessons"], STATE.apply, from_beginning=True)
B.subscribe("state-streams", [t for t in TOPICS if t not in ("parts_inventory", "engineer_roster", "lessons")], STATE.apply)
T0 = time.time()
def show(t, m):
    if t in ("sensor_readings",) or (t == "device_events" and m.get("severity") == "Info"):
        return
    if t == "agent_traces":
        if m["step"] in ("tool_call",):
            print(f"{time.time()-T0:6.1f}s   · {m['agent']:<10} tool {m.get('tool')} {m.get('input','')[:90]}")
        elif m["step"] == "model_turn":
            print(f"{time.time()-T0:6.1f}s   · {m['agent']:<10} turn {m.get('turn')} {m['ms']}ms -> {m.get('tool_calls')} {m.get('text','')[:80]!r}")
        else:
            print(f"{time.time()-T0:6.1f}s   · {m['agent']:<10} {m['step']} {json.dumps({k:v for k,v in m.items() if k not in ('agent','ts','step','case_id','ms')})[:160]}")
        return
    brief = {k: m.get(k) for k in ("case_id","charger_id","code","severity","version","status","verdict","top_mode","top_confidence","decision","assignee_name","part","result","trigger","priority","title","issues","requests","summary","finding","reason") if m.get(k) is not None}
    print(f"{time.time()-T0:6.1f}s {t:<18} {json.dumps(brief, ensure_ascii=False)[:400]}")
B.tap(show)
for a in [Sentinel(), Diagnosis(), Critic(), Dispatch(), Parts(), FleetWatch(), Inspector(), Learning()]:
    a.start()
sim = simulator.get(); sim.seed(); sim.start()
time.sleep(6)
print(sim.inject(sys.argv[1] if len(sys.argv) > 1 else "connector_overheat"))
time.sleep(float(sys.argv[2]) if len(sys.argv) > 2 else 150)
for c in STATE.cases.values():
    print("CASE", c["case_id"], c.get("charger_id"), c.get("status"), c.get("trigger"), [ (d["version"], d["status"], d["top_mode"], d["top_confidence"]) for d in c["diagnoses"]])
