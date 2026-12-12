"""Stop (not delete) running Flink statements whose names start with a prefix. Stopped statements stop using CFUs
and can be resumed in the console.   .venv/bin/python scripts/flink_stop.py ev-"""
import sys
sys.path.insert(0, ".")
import httpx
from gridwise import config
prefix = sys.argv[1] if len(sys.argv) > 1 else "ev-"
base = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
auth = (config.FLINK_API_KEY, config.FLINK_API_SECRET)
for s in httpx.get(base, auth=auth, params={"page_size": 100}, timeout=30).json().get("data", []):
    if s["name"].startswith(prefix) and s["status"]["phase"] == "RUNNING":
        r = httpx.patch(f"{base}/{s['name']}", auth=auth, timeout=30, headers={"content-type": "application/json-patch+json"},
                        json=[{"op": "replace", "path": "/spec/stopped", "value": True}])
        print("stop", s["name"], r.status_code, r.text[:200] if r.status_code >= 300 else "")
