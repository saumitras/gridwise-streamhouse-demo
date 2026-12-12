"""Wait until the first Sentinel case has an approved diagnosis and a work order, then print the case summary."""
import json, sys, time, urllib.request
end = time.time() + float(sys.argv[1] if len(sys.argv) > 1 else 180)
def state(): return json.load(urllib.request.urlopen("http://localhost:8088/api/state"))
while time.time() < end:
    st = state()
    cs = [c for c in st["cases"] if c.get("trigger") in ("sentinel", "screen_photo")]
    if cs and all(c["work_orders"] for c in cs):
        break
    time.sleep(3)
for c in state()["cases"]:
    print("CASE", c["case_id"], c.get("charger_id"), c.get("trigger"), c.get("status"),
          [(d["version"], d["status"], d["top_mode"], d["top_confidence"], d["decision"]) for d in c["diagnoses"]],
          [w["status"] + ":" + str(w.get("assignee_name")) for w in c["work_orders"]], [p["part"] + ":" + p["status"] for p in c["parts"]])
