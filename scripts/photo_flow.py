"""Send the burnt-connector sample for CHK-01 on the open Sentinel case, wait for the vision result, confirm it, wait for
the re-rank, then send the offline-charger screen photo. Prints what each step produced."""
import json, sys, time, urllib.request
import httpx
B = "http://localhost:8088"
def st(): return httpx.get(f"{B}/api/state").json()
def case(cid): return httpx.get(f"{B}/api/case/{cid}").json()
def wait(pred, t=150):
    end = time.time() + t
    while time.time() < end:
        r = pred()
        if r: return r
        time.sleep(3)
c = next(c for c in st()["cases"] if c.get("trigger") == "sentinel")
cid = c["case_id"]
ph = httpx.post(f"{B}/api/photo", data={"case_id": cid, "check_id": "CHK-01", "kind": "inspection", "sample": "ccs2_connector_burnt.png"}).json()
res = wait(lambda: next((x for x in case(cid)["checks"] if x.get("photo_id") == ph["photo_id"]), None))
print("VISION", res["result"], res["confidence"], res["finding"][:300], [r["label"] for r in res["regions"]])
nv = len(case(cid)["diagnoses"])
httpx.post(f"{B}/api/check/{cid}", json={"photo_id": ph["photo_id"], "decision": "confirm"})
wait(lambda: len(case(cid)["diagnoses"]) > nv)
time.sleep(25)
cc = case(cid)
d = cc["diagnoses"][-1]
print("RERANK", d["version"], d["trigger_reason"], [(x["mode"], x["confidence"]) for x in d["causes"]])
print("PARTS", [(p["part"], p["status"]) for p in cc["parts"]])
print("PREVENTIVE", [(x["case_id"], x["priority"], x.get("update"), (x.get("recommended_check") or {}).get("check_id")) for x in st()["cases"] if x.get("source_case") == cid])
scr = httpx.post(f"{B}/api/photo", data={"kind": "error_screen", "charger_id": "NMB-HSR-0610", "sample": "error_screen_NMB-HSR-0610.png"}).json()
sc = wait(lambda: next((x for x in st()["cases"] if x.get("charger_id") == "NMB-HSR-0610" and x.get("work_orders")), None), 200)
print("SCREEN CASE", sc and (sc["case_id"], sc["trigger"], [(d["version"], d["status"], d["top_mode"], d["top_confidence"], d["decision"]) for d in sc["diagnoses"]],
                          [w["status"] + ":" + str(w.get("assignee_name")) for w in sc["work_orders"]]))
