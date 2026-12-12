"""Data explorer API: what is on each topic, both as it sits on the wire (the Kafka record: partition, offset, key,
Schema Registry framing, raw JSON bytes) and as the agents read it (decoded columns + body), plus the topic schemas,
the Flink statements that read or write each topic, and the reference data behind the scoring."""
import json
import re
import time
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException

from gridwise import bus as busmod
from gridwise import config, world
from gridwise.state import STATE
from gridwise.topics import FLINK_OWNED, TOPICS, decode, encode, json_schema, topic

router = APIRouter(prefix="/api/explorer")
BUS = busmod.get()

PRODUCERS = {
    "device_events": ["fleet simulator (OCPP)", "Visual Inspector (codes read from screen photos)"],
    "sensor_readings": ["fleet simulator (telemetry)"],
    "cases": ["Sentinel", "Anomaly watch (Flink ML early warning)", "Fleet-watch (preventive)", "Flink bridge (Flink Sentinel)"],
    "diagnoses": ["Diagnosis (drafts, re-ranks)", "Critic (approved copy)", "Flink bridge"],
    "critiques": ["Critic", "Flink bridge"],
    "work_orders": ["Dispatch", "technician (dashboard)"],
    "parts_reservations": ["Parts"],
    "parts_inventory": ["seed", "Parts"],
    "engineer_roster": ["seed", "Dispatch"],
    "inspection_photos": ["technician (dashboard)"],
    "check_results": ["Visual Inspector (proposed)", "technician (confirm / reject)"],
    "resolutions": ["technician (dashboard)"],
    "lessons": ["Learning (proposed)", "senior engineer (approve)"],
    "agent_traces": ["every agent"],
    "sentinel_cases": ["Flink SQL statement ev-sentinel"],
    "flink_drafts": ["Flink Streaming Agent ev_drafter (job ev-drafter-job)"],
    "flink_reviews": ["Flink Streaming Agent ev_critic (job ev-critic-job)"],
    "device_state": ["Flink SQL statement ev-device-state"],
    "anomalies": ["Flink SQL statement ev-anomalies (ML_DETECT_ANOMALIES + ML_FORECAST)"],
    "case_history": ["scripts/seed_history.py (110 resolved cases)"],
}
FLINK_READERS = {"device_events": ["ev-sentinel"], "sensor_readings": ["ev-device-state", "ev-anomalies"], "cases": ["ev-drafter-job"],
                 "flink_drafts": ["ev-critic-job"]}
OCPP_RE = re.compile(r'(\w+)=("([^"]*)"|\S+)')


CONTEXT: dict = {"agents": [], "bridge": None}  # filled by server.app (it runs as __main__, so it is not imported here)


def consumers(name: str) -> list[str]:
    AGENTS, BRIDGE = CONTEXT["agents"], CONTEXT["bridge"]
    out = [a.name.capitalize() for a in AGENTS if name in a.topics and config.AGENT_RUNTIME.get(a.name) == "python"]
    if name in getattr(BRIDGE, "topics", []):
        out.append("Flink bridge")
    if name not in FLINK_OWNED:
        out.append("live-state view (Lightning-Table equivalent)")
    out += [f"Flink: {s}" for s in FLINK_READERS.get(name, [])]
    return out + ["dashboard (live stream)"]


@router.get("/topics")
def topics():
    out = []
    for n, (key, cols, compacted, desc) in TOPICS.items():
        out.append({"name": n, "topic": topic(n), "key": key, "columns": cols, "compacted": compacted, "description": desc,
                    "flink_owned": n in FLINK_OWNED, "seen": STATE.counts.get(n, 0),
                    "rate": round(sum(1 for x in STATE.rates.get(n, []) if x > time.time() - 10) / 10, 2),
                    "producers": PRODUCERS.get(n, []), "consumers": consumers(n)})
    return {"bus": BUS.label, "kind": BUS.kind, "prefix": config.TOPIC_PREFIX, "topics": out}


def _iso_ms(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _wire(raw: bytes | None) -> dict:
    """Describe the bytes of a key or value: Schema Registry framing (magic byte 0 + 4-byte schema id) or plain bytes."""
    if raw is None:
        return {"null": True}
    info = {"size": len(raw), "hex_head": raw[:24].hex(" ")}
    body = raw
    if raw[:1] == b"\x00" and len(raw) > 5:
        info.update({"framing": "Schema Registry wire format", "magic_byte": 0, "schema_id": int.from_bytes(raw[1:5], "big")})
        body = raw[5:]
    else:
        info["framing"] = "plain bytes"
    try:
        txt = body.decode("utf-8")
        info["text"] = txt[:6000]
        try:
            info["json"] = json.loads(txt)
        except ValueError:
            pass
    except UnicodeDecodeError:
        info["text"] = None
    return info


def parse_ocpp(line: str) -> dict | None:
    if not line or not line.startswith("StatusNotification"):
        return None
    return {"message": "StatusNotification", **{k: (q if q else v) for k, v, q in OCPP_RE.findall(line)}}


def _parsed_extra(name: str, d: dict) -> dict:
    extra = {}
    if name == "device_events":
        extra["ocpp"] = parse_ocpp(d.get("evt_text") or "")
        kb = world.KB.get(d.get("code") or "")
        if kb:
            extra["knowledge_base"] = {k: kb[k] for k in ("meaning", "ocpp_error", "subsystem", "action") if k in kb}
            extra["indicates"] = [{"mode": r["mode"], "name": world.MODES[r["mode"]]["name"], "weight": r["weight"]} for r in world.modes_for_code(d["code"])]
    return extra


@router.get("/messages")
def messages(name: str, limit: int = 40):
    if name not in TOPICS:
        raise HTTPException(404, "unknown topic")
    limit = max(1, min(limit, 200))
    if BUS.kind == "memory":
        rows = []
        for i, m in enumerate(BUS.logs.get(name, [])[-limit:]):
            wire = json.dumps(encode(name, m)).encode()
            rows.append({"partition": 0, "offset": i, "timestamp": m.get("ts"), "key": {"text": str(m.get(TOPICS[name][0]))},
                         "value": _wire(wire), "parsed": m, "extra": _parsed_extra(name, m)})
        return {"topic": topic(name), "source": "in-process bus (no Kafka record; value shown as encoded)", "rows": rows[::-1]}
    from confluent_kafka import Consumer, TopicPartition
    t = topic(name)
    c = Consumer({**BUS.base, "group.id": f"gridwise-explorer-{uuid.uuid4().hex[:8]}", "enable.auto.commit": False})
    try:
        md = c.list_topics(t, timeout=10)
        if t not in md.topics or md.topics[t].error:
            raise HTTPException(404, f"topic {t} not found on the cluster")
        tps, ends = [], {}
        for p in md.topics[t].partitions:
            lo, hi = c.get_watermark_offsets(TopicPartition(t, p), timeout=10)
            if hi > lo:
                tps.append(TopicPartition(t, p, max(lo, hi - limit)))
                ends[p] = hi
        rows = []
        if tps:
            c.assign(tps)
            done = set()
            deadline = time.time() + 12
            while len(done) < len(ends) and time.time() < deadline:
                msg = c.poll(0.5)
                if msg is None or msg.error():
                    continue
                if msg.offset() >= ends[msg.partition()] - 1:
                    done.add(msg.partition())
                try:
                    parsed = BUS._decode(name, msg.value())
                except Exception as e:  # show undecodable records too
                    parsed = {"decode_error": str(e)[:200]}
                rows.append({"partition": msg.partition(), "offset": msg.offset(), "timestamp": _iso_ms(msg.timestamp()[1]),
                             "key": _wire(msg.key()), "headers": [(k, (v or b"").decode("utf-8", "replace")) for k, v in (msg.headers() or [])],
                             "value": _wire(msg.value()), "parsed": parsed, "extra": _parsed_extra(name, parsed or {})})
        rows.sort(key=lambda r: (r["timestamp"], r["offset"]), reverse=True)
        return {"topic": t, "source": f"{BUS.label}: last {limit} records per partition, read directly from the cluster",
                "watermarks": {str(p): ends[p] for p in ends}, "rows": rows[:limit]}
    finally:
        c.close()


def flink_type(t):
    return {"string": "STRING", "integer": "BIGINT", "number": "DOUBLE", "boolean": "BOOLEAN"}.get(t, "STRING")


@router.get("/schema")
def schema(name: str):
    if name not in TOPICS:
        raise HTTPException(404, "unknown topic")
    t = topic(name)
    out = {"topic": t, "subject": f"{t}-value", "local_schema": json_schema(name), "registry": None}
    if getattr(BUS, "sr", None):
        for part in ("value", "key"):
            try:
                v = BUS.sr.get_latest_version(f"{t}-{part}")
                out.setdefault("registry_parts", {})[part] = {"subject": f"{t}-{part}", "schema_id": v.schema_id, "version": v.version,
                                                               "type": v.schema.schema_type, "schema": json.loads(v.schema.schema_str)}
            except Exception:
                pass
        out["registry"] = (out.get("registry_parts") or {}).get("value")
    cols = TOPICS[name][1]
    out["flink_table"] = (f"-- how Flink sees `{t}` (inferred from the registered schema)\n"
                          f"CREATE TABLE `{t}` (\n" + ",\n".join(f"  `{c}` {flink_type(ty)}" for c, ty in cols.items())
                          + (",\n  `body` STRING" if name not in FLINK_OWNED else "") + ",\n  `$rowtime` TIMESTAMP_LTZ(3) NOT NULL  -- Kafka record time\n)")
    try:
        from scripts.flink_deploy import groups
        out["flink_statements"] = [{"group": g, "name": n, "sql": sql} for g, stmts in groups().items() for n, sql in stmts
                                   if f"`{t}`" in sql and "CREATE CONNECTION" not in sql]
    except Exception as e:
        out["flink_statements"] = [{"group": "-", "name": "unavailable", "sql": str(e)}]
    return out


@router.get("/reference")
def reference():
    return {"chargers": [world.system_card(s) for s in world.SYSTEMS], "operators": list(world.TENANTS.values()),
            "sites": list(world.FACILITIES.values()), "kb": list(world.KB.values()), "failure_modes": list(world.MODES.values()),
            "links": [{**r, "name": world.MODES[r["mode"]]["name"]} for r in world.INDICATES], "checks": list(world.CHECKS.values()),
            "fixes": [{"mode": k, "name": world.MODES[k]["name"], **v} for k, v in world.FIXES.items()],
            "parts": list(world.PARTS.values()), "bulletins": world.BULLETINS, "cases": world.CASE_LIBRARY,
            "people": list(world.PEOPLE.values()), "lessons": list(STATE.lessons.values()),
            "sensor_rules": world.SENSOR_RULES, "context_rules": world.CONTEXT_RULES, "weights": world.WEIGHTS,
            "calibration": world.CALIBRATION, "threshold": world.THRESHOLD, "baseline": world.BASELINE}
