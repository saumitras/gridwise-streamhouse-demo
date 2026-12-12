"""Lightning Tables: low-latency SQL over topic-backed tables in Confluent Cloud (no extra database, no reverse-ETL).

  POST https://sql.<region>.aws.confluent.cloud/query/v1   (HTTP Basic, Global API key)
  {"catalog_name": <env id>, "database_name": <cluster id>, "query": "...", "options": {"max_result_rows": N}}

Every value comes back as a string. Upsert tables can return more than one version of a key, so callers order by a
timestamp column and keep the newest row per key. Joins and aggregates are not supported: do those in Flink.

A background poller (start_poller) keeps a small cache of the fleet's live tables for the dashboard, so the dashboard,
the Claude agents (tools.py) and the Flink Streaming Agents (through the Real-Time Context Engine) read the same tables.
"""
import logging
import threading
import time

import httpx

from . import config

log = logging.getLogger("gridwise.lightning")
URL = config.env("LIGHTNING_SQL_URL")  # e.g. https://sql.ap-south-1.aws.confluent.cloud/query/v1
KEY, SECRET = config.env("LIGHTNING_API_KEY"), config.env("LIGHTNING_API_SECRET")
ENV = config.env("CONFLUENT_ENV_ID", "")
CLUSTER = config.env("KAFKA_CLUSTER_ID", "")
P = config.TOPIC_PREFIX
STATS = {"queries": 0, "ok": 0, "fallbacks": 0, "last_ms": None, "avg_ms": None, "last_error": None, "last_sql": None}
CACHE: dict = {"device_state": {}, "parts_inventory": {}, "engineer_roster": {}, "updated": None, "ms": None}
_client = httpx.Client(timeout=4.0)
MISSING: dict[str, float] = {}   # table -> retry-after time


def enabled() -> bool:
    return bool(URL and KEY)


def _num(v):
    try:
        f = float(v)
        return int(f) if f.is_integer() and "." not in str(v) else f
    except (TypeError, ValueError):
        return {"true": True, "false": False}.get(str(v).lower(), v) if v is not None else None


def query(sql: str, max_rows: int = 100) -> list[dict] | None:
    """Run one Lightning query. Returns rows as dicts (numbers converted), [] if the table has no data yet, None on error."""
    if not enabled():
        return None
    import re as _re
    tbl = (_re.search(r"FROM `([^`]+)`", sql) or [None, None])[1]
    if tbl and MISSING.get(tbl, 0) > time.time():
        return None   # table not enabled (yet): don't hammer the API, callers fall back to the stream view
    STATS["queries"] += 1
    STATS["last_sql"] = sql
    t0 = time.time()
    try:
        r = _client.post(URL, auth=(KEY, SECRET), json={"catalog_name": ENV, "database_name": CLUSTER, "query": sql,
                                                         "options": {"max_result_rows": max_rows}})
        ms = int((time.time() - t0) * 1000)
        STATS["last_ms"] = ms
        STATS["avg_ms"] = ms if STATS["avg_ms"] is None else int(STATS["avg_ms"] * 0.8 + ms * 0.2)
        if r.status_code == 400 and "DP_TABLE_NOT_AVAILABLE" in r.text:
            return []
        if r.status_code != 200:
            if tbl and ("not found" in r.text or "Object '" in r.text):
                MISSING[tbl] = time.time() + 60
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
        res = r.json().get("result", {})
        cols = [c.get("name") for c in res.get("schema", {}).get("columns", [])]
        STATS["ok"] += 1
        return [{k: _num(v) for k, v in zip(cols, row) if k not in ("key", "body")} for row in res.get("data", [])]
    except Exception as e:
        STATS["fallbacks"] += 1
        STATS["last_error"] = str(e)[:200]
        log.warning("lightning query failed: %s", e)
        return None


def _q(s: str) -> str:
    return s.replace("'", "''")


def latest(rows: list[dict] | None, key: str, ts: str) -> dict:
    """Newest row per key (Lightning can return several versions of an upsert key)."""
    out: dict = {}
    for r in rows or []:
        k = r.get(key)
        if k is not None and (k not in out or str(r.get(ts) or "") >= str(out[k].get(ts) or "")):
            out[k] = r
    return out


def device_state(charger_id: str) -> dict | None:
    rows = query(f"SELECT * FROM `{P}device_state` WHERE charger_id = '{_q(charger_id)}' ORDER BY last_reading DESC LIMIT 3", 3)
    return rows[0] if rows else None


def inventory(parts: list[str]) -> dict | None:
    if not parts:
        return {}
    inlist = ", ".join(f"'{_q(p)}'" for p in parts)
    rows = query(f"SELECT part, on_hand, reserved, ts FROM `{P}parts_inventory` WHERE part IN ({inlist}) ORDER BY ts DESC LIMIT 100", 100)
    return None if rows is None else latest(rows, "part", "ts")


def roster(operator: str) -> dict | None:
    rows = query(f"SELECT user_id, name, on_shift, active_cases, region, ts FROM `{P}engineer_roster` WHERE operator = '{_q(operator)}' "
                 f"ORDER BY ts DESC LIMIT 100", 100)
    return None if rows is None else latest(rows, "user_id", "ts")


# ------------------------------------------------------------------ dashboard poller
def _poll_once():
    t0 = time.time()
    ds = query(f"SELECT * FROM `{P}device_state` ORDER BY last_reading DESC LIMIT 200", 200)
    inv = query(f"SELECT part, on_hand, reserved, ts FROM `{P}parts_inventory` ORDER BY ts DESC LIMIT 200", 200)
    ros = query(f"SELECT user_id, name, operator, on_shift, active_cases, ts FROM `{P}engineer_roster` ORDER BY ts DESC LIMIT 200", 200)
    if ds is not None:
        CACHE["device_state"] = latest(ds, "charger_id", "last_reading")
    if inv is not None:
        CACHE["parts_inventory"] = latest(inv, "part", "ts")
    if ros is not None:
        CACHE["engineer_roster"] = latest(ros, "user_id", "ts")
    if ds is not None:
        CACHE["updated"] = time.time()
        CACHE["ms"] = int((time.time() - t0) * 1000 / 3)


def start_poller(every: float = 3.0):
    if not enabled():
        return

    def loop():
        while True:
            try:
                _poll_once()
            except Exception as e:  # never kill the thread
                log.warning("lightning poll: %s", e)
            time.sleep(every)
    threading.Thread(target=loop, daemon=True, name="lightning-poller").start()


def snapshot() -> dict:
    return {"enabled": enabled(), "updated": CACHE["updated"], "ms": CACHE["ms"], "device_state": CACHE["device_state"],
            "parts_inventory": CACHE["parts_inventory"], "engineer_roster": CACHE["engineer_roster"],
            "stats": {k: STATS[k] for k in ("queries", "ok", "fallbacks", "last_ms", "avg_ms", "last_error")}}
