"""Lakehouse side of the Streamhouse: Flink snapshot queries over Tableflow (Iceberg) tables plus the newest Kafka records.

Tableflow is enabled on <prefix>case_history, cases, diagnoses, work_orders and resolutions. A snapshot query
('sql.snapshot.mode' = 'now') is a bounded batch query, so GROUP BY / AVG work here (Lightning Tables don't aggregate).
The calibration query measures how often each confidence band was actually right; recalibrate() turns that into a new
calibration table for score_causes, so what happened in the lakehouse changes how the streaming agents score live cases.
"""
import json
import logging
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx

from . import config, world

log = logging.getLogger("gridwise.history")
P = config.TOPIC_PREFIX
BASE = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
AUTH = (config.FLINK_API_KEY, config.FLINK_API_SECRET)
CACHE: dict = {"result": None, "running": False, "error": None}
SAVED = config.ROOT / "runtime" / "history.json"   # last result, so the drawer opens instantly after a restart
try:
    CACHE["result"] = json.loads(SAVED.read_text())
except (OSError, ValueError):
    pass
_lock = threading.Lock()

QUERIES = {
    "calibration": f"""SELECT FLOOR(predicted_confidence * 5) / 5 AS band, COUNT(*) AS n, AVG(predicted_confidence) AS predicted,
  AVG(CASE WHEN correct THEN 1.0 ELSE 0.0 END) AS measured
FROM `{P}case_history` GROUP BY FLOOR(predicted_confidence * 5) / 5""",
    "by_mode": f"""SELECT root_cause, COUNT(*) AS n, AVG(downtime_hours) AS downtime_h, AVG(labor_hours) AS labor_h,
  AVG(CASE WHEN first_time_fix THEN 1.0 ELSE 0.0 END) AS first_time_fix
FROM `{P}case_history` GROUP BY root_cause""",
    "live_cases": f"""SELECT `trigger`, COUNT(*) AS n FROM `{P}cases` GROUP BY `trigger`""",
}


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return v


def snapshot_query(sql: str, timeout: float = 180) -> list[dict]:
    name = f"{P.strip('.')}-history-{uuid.uuid4().hex[:10]}"
    body = {"name": name, "spec": {"statement": sql, "compute_pool_id": config.FLINK_COMPUTE_POOL,
                                   "properties": {"sql.current-catalog": config.env("FLINK_ENV_NAME", "default"),
                                                  "sql.current-database": config.KAFKA_CLUSTER_NAME, "sql.snapshot.mode": "now"}}}
    r = httpx.post(BASE, json=body, auth=AUTH, timeout=30)
    r.raise_for_status()
    t0, st = time.time(), {}
    try:
        while time.time() - t0 < timeout:
            st = httpx.get(f"{BASE}/{name}", auth=AUTH, timeout=30).json().get("status", {})
            if st.get("phase") in ("COMPLETED", "FAILED"):
                break
            time.sleep(1.5)
        if st.get("phase") != "COMPLETED":
            raise RuntimeError(f"{st.get('phase')}: {st.get('detail', '')[:300]}")
        cols = [c["name"] for c in (st.get("traits", {}).get("schema", {}) or {}).get("columns", [])]
        rows, url = [], f"{BASE}/{name}/results"
        while url:
            res = httpx.get(url, auth=AUTH, timeout=30).json()
            rows += [dict(zip(cols, map(_num, d.get("row", [])))) for d in (res.get("results") or {}).get("data") or [] if d.get("op", 0) == 0]
            nxt = (res.get("metadata") or {}).get("next")
            url = nxt if nxt and nxt != url and (res.get("results") or {}).get("data") else None
        return rows
    finally:
        httpx.delete(f"{BASE}/{name}", auth=AUTH, timeout=30)


def run() -> dict:
    """Run every history query in parallel (each is a short Flink batch job)."""
    with _lock:
        if CACHE["running"]:
            return {"running": True}
        CACHE["running"] = True
    t0 = time.time()
    try:
        with ThreadPoolExecutor(len(QUERIES)) as ex:
            futs = {k: ex.submit(snapshot_query, q) for k, q in QUERIES.items()}
            out = {k: f.result() for k, f in futs.items()}
        out["calibration"].sort(key=lambda r: r["band"])
        out["by_mode"].sort(key=lambda r: -r["n"])
        for r in out["by_mode"]:
            r["name"] = world.MODES.get(r["root_cause"], {}).get("name", r["root_cause"])
        out["seconds"] = round(time.time() - t0, 1)
        out["ran_at"] = time.time()
        out["sql"] = QUERIES
        out["current_calibration"] = dict(world.CALIBRATION)
        CACHE.update(result=out, error=None)
        try:
            SAVED.parent.mkdir(exist_ok=True)
            SAVED.write_text(json.dumps(out))
        except OSError:
            pass
        return out
    except Exception as e:
        CACHE["error"] = str(e)[:300]
        log.warning("history query failed: %s", e)
        raise
    finally:
        CACHE["running"] = False


def _interp(x, pts):
    pts = sorted(pts)
    if x <= pts[0][0]:
        return pts[0][1] * (x / pts[0][0]) if pts[0][0] else pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x0 <= x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0) if x1 > x0 else y0
    return pts[-1][1]


def recalibrate(result: dict | None = None) -> dict:
    """New calibration table: raw score -> the accuracy actually measured at the confidence the old table gave it."""
    result = result or CACHE.get("result")
    if not result:
        raise RuntimeError("run the history queries first")
    bands = [(r["predicted"], r["measured"]) for r in result["calibration"] if r["n"] >= 5]
    if len(bands) < 2:
        raise RuntimeError("not enough resolved cases per band")
    old = world.CALIBRATION
    measured = [(0.0, 0.0)] + bands
    pts = [[x, round(min(0.99, max(0.0, _interp(y, measured))), 3)] for x, y in old["points"]]
    pts[0] = [0, 0]
    n = int(sum(r["n"] for r in result["calibration"]))
    major = int(str(old.get("version", "cal-v3")).split("v")[-1] or 3) + 1 if str(old.get("version", "")).startswith("cal-v") else 4
    new = {"version": f"cal-v{major}", "points": pts, "previous": {"version": old.get("version"), "points": old.get("points")},
           "source": f"Tableflow snapshot of {P}case_history ({n} resolved cases)", "at": time.time()}
    world.CALIBRATION.clear()
    world.CALIBRATION.update(new)
    return new
