"""Run one Flink SQL statement through the Statements REST API and print its result rows.
  .venv/bin/python scripts/flink_sql.py "SHOW MODELS;"
"""
import sys, time
sys.path.insert(0, ".")
import httpx
from gridwise import config
base = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
auth = (config.FLINK_API_KEY, config.FLINK_API_SECRET)
name = f"gridwise-adhoc-{int(time.time())}"
body = {"name": name, "spec": {"statement": sys.argv[1], "compute_pool_id": config.FLINK_COMPUTE_POOL,
        "properties": {"sql.current-catalog": config.env("FLINK_ENV_NAME", "default"), "sql.current-database": config.KAFKA_CLUSTER_NAME}}}
r = httpx.post(base, json=body, auth=auth, timeout=30); r.raise_for_status()
for _ in range(60):
    st = httpx.get(f"{base}/{name}", auth=auth, timeout=30).json()
    ph = st["status"]["phase"]
    if ph in ("COMPLETED", "FAILED", "RUNNING"):
        break
    time.sleep(1)
print(ph, st["status"].get("detail", "")[:400])
cols = [c["name"] for c in (st["status"].get("traits", {}).get("schema", {}) or {}).get("columns", [])]
if ph != "FAILED":
    res = httpx.get(f"{base}/{name}/results", auth=auth, timeout=30).json()
    print(cols)
    for row in (res.get("results") or {}).get("data") or []:
        print(row.get("row"))
httpx.delete(f"{base}/{name}", auth=auth, timeout=30)
