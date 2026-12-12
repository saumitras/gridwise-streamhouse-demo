"""Enable Lightning Tables (Real-Time Context Engine topics) on the demo topics and show their status.

  .venv/bin/python -m scripts.lightning_setup            # enable the default set, then list
  .venv/bin/python -m scripts.lightning_setup --list     # list only
  .venv/bin/python -m scripts.lightning_setup ev.anomalies   # enable specific topics

Uses the Global API key (LIGHTNING_API_KEY/SECRET). Compacted topics become upsert tables keyed by the Kafka key;
delete-policy topics become append tables.
"""
import json
import sys
import time

import httpx

from gridwise import config

API = "https://api.confluent.cloud/rtce/v1/rtce-topics"
AUTH = (config.env("LIGHTNING_API_KEY"), config.env("LIGHTNING_API_SECRET"))
ENV, LKC = config.env("CONFLUENT_ENV_ID", ""), config.env("KAFKA_CLUSTER_ID", "")
P = config.TOPIC_PREFIX
DEFAULT = {
    f"{P}device_state": "Latest telemetry per charger (Flink upsert table)",
    f"{P}parts_inventory": "Live parts stock per part number",
    f"{P}engineer_roster": "Engineer shift roster and current load",
    f"{P}cases": "Cases opened by Sentinel, anomaly detection, fleet watch or screen photos",
    f"{P}work_orders": "Dispatch decisions per case",
    f"{P}anomalies": "Flink ML anomaly and forecast alerts per charger sensor",
}


def listing() -> list[dict]:
    r = httpx.get(API, params={"environment": ENV, "spec.kafka_cluster": LKC}, auth=AUTH, timeout=20)
    r.raise_for_status()
    return r.json().get("data", [])


def enable(topic: str, desc: str) -> None:
    body = {"spec": {"cloud": "AWS", "region": config.env("CLOUD_REGION", "ap-south-1"), "topic_name": topic, "description": desc,
                     "environment": {"id": ENV}, "kafka_cluster": {"id": LKC}}}
    r = httpx.post(API, json=body, auth=AUTH, timeout=30)
    print(f"{topic}: HTTP {r.status_code} {r.text[:300] if r.status_code >= 300 else ''}")


def show() -> None:
    for t in listing():
        s, st = t.get("spec", {}), t.get("status", {})
        print(f"  {s.get('topic_name'):28} {json.dumps(st)[:160]}")


if __name__ == "__main__":
    args = sys.argv[1:]
    if args != ["--list"]:
        have = {t.get("spec", {}).get("topic_name") for t in listing()}
        todo = {a: DEFAULT.get(a, a) for a in args} if args else DEFAULT
        for topic, desc in todo.items():
            if topic not in have:
                enable(topic, desc)
                time.sleep(1)
    show()
