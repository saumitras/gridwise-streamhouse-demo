"""Check the Confluent Cloud wiring step by step and create the topics + schemas.

  .venv/bin/python scripts/cloud_check.py

1. Kafka: connect with KAFKA_API_KEY, list topics, create the ev.* topics (compacted where needed)
2. Schema Registry: register a JSON Schema per topic (so Flink, Tableflow and Lightning Tables see typed tables)
3. Round trip: produce one test event and read it back
4. Flink: list statements through the Statements REST API (FLINK_API_KEY)
5. Lightning Tables: one point lookup on ev.device_state (after flink/10_device_state.sql and enabling it)
Never prints secrets.
"""
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import httpx

from gridwise import config, lightning


def step(name, fn):
    t0 = time.time()
    try:
        out = fn()
        print(f"✓ {name} ({int((time.time() - t0) * 1000)} ms) {out or ''}")
        return True
    except Exception as e:
        print(f"✗ {name}: {type(e).__name__}: {str(e)[:300]}")
        return False


def kafka():
    if config.BUS != "kafka" or not config.KAFKA_API_KEY:
        raise RuntimeError("set BUS=kafka, KAFKA_BOOTSTRAP, KAFKA_API_KEY/SECRET in .env")
    from gridwise import bus
    b = bus.get()
    r = b.ensure_topics()
    return f"created {len(r['created'])}, existing {len(r['existing'])}; schemas {'registered' if b.sr else 'skipped (no SR config)'}"


def roundtrip():
    from confluent_kafka import Consumer

    from gridwise import bus
    from gridwise.topics import topic
    b = bus.get()
    marker = uuid.uuid4().hex[:8]
    c = Consumer({**b.base, "group.id": f"gridwise-check-{marker}", "auto.offset.reset": "latest"})
    c.subscribe([topic("agent_traces")])
    end = time.time() + 20
    while not c.assignment() and time.time() < end:
        c.poll(0.5)
    b.publish("agent_traces", {"agent": "cloud_check", "case_id": marker, "ts": "now", "step": "ping", "ms": 0})
    b.producer.flush(10)
    while time.time() < end:
        m = c.poll(1.0)
        if m and not m.error() and marker.encode() in (m.value() or b""):
            c.close()
            return f"produced and consumed on {topic('agent_traces')}"
    c.close()
    raise RuntimeError("did not read the test message back within 20 s")


def flink():
    if not config.FLINK_API_KEY:
        raise RuntimeError("set FLINK_API_KEY/SECRET, CONFLUENT_ORG_ID, FLINK_COMPUTE_POOL")
    base = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
    r = httpx.get(base, auth=(config.FLINK_API_KEY, config.FLINK_API_SECRET), params={"page_size": 50}, timeout=20)
    r.raise_for_status()
    names = [s["name"] for s in r.json().get("data", [])]
    return f"{len(names)} statements ({', '.join(n for n in names if n.startswith(config.TOPIC_PREFIX.strip('.') + '-'))[:200]})"


def lightning_check():
    if not lightning.enabled():
        raise RuntimeError("optional: set LIGHTNING_SQL_URL and LIGHTNING_API_KEY/SECRET")
    row = lightning.device_state("VLT-MUM-0412")
    if row is None:
        raise RuntimeError(f"no row (last error: {lightning.STATS['last_error']})")
    return f"{lightning.STATS['last_ms']} ms: {row}"


if __name__ == "__main__":
    ok = step("Kafka topics + Schema Registry", kafka)
    if ok:
        step("Produce/consume round trip", roundtrip)
    step("Flink Statements API", flink)
    step("Lightning Tables point lookup", lightning_check)
