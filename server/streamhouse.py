"""Streamhouse endpoints: live context (Lightning Tables + Real-Time Context Engine), business impact, lakehouse history."""
import copy
import statistics
import threading
import time

from fastapi import APIRouter, HTTPException

from gridwise import config, history, lightning, rtce, world
from gridwise.state import STATE
from gridwise.world import parse

router = APIRouter(prefix="/api")
ORIGINAL_CALIBRATION = copy.deepcopy(world.CALIBRATION)
TARIFF_INR_PER_KWH = float(config.env("TARIFF_INR_PER_KWH", "24"))   # public DC fast-charging tariff
UTILISATION = float(config.env("CHARGER_UTILISATION", "0.30"))        # share of an hour a DC charger delivers energy


@router.get("/live")
def live():
    return {"lightning": lightning.snapshot(), "rtce": dict(rtce.STATS), "rtce_url_set": rtce.enabled()}


def _ts(x):
    try:
        return parse(x).timestamp()
    except (TypeError, ValueError):
        return None


@router.get("/impact")
def impact():
    with STATE.lock:
        cases = [dict(c) for c in STATE.cases.values() if c.get("charger_id")]
        devices = [dict(d) for d in STATE.devices.values()]
    to_wo, to_diag, leads, parts_first, journeys = [], [], [], [], []
    for c in cases:
        if c.get("trigger") == "fleet_watch":
            continue
        opened = _ts((c.get("timeline") or [{}])[0].get("ts"))
        wos = [w for w in c.get("work_orders") or [] if w.get("status") != "cancelled"]
        diags = c.get("diagnoses") or []
        if opened and diags:
            to_diag.append(_ts(diags[0].get("ts")) - opened)
        if opened and wos:
            t_wo = _ts(wos[0].get("ts"))
            to_wo.append(t_wo - opened)
            parts = [p for p in c.get("parts") or [] if p.get("status") == "reserved"]
            parts_first.append(bool(parts) and min(_ts(p.get("ts")) or 9e18 for p in parts) <= t_wo + 120)
        if c.get("lead_s"):
            leads.append(c["lead_s"])
        if opened:
            steps = [("opened", opened, "Flink ML early warning" if str(c.get("trigger", "")).startswith("anomaly") else c.get("trigger"))]
            if c.get("lead_s") and c.get("trigger") == "anomaly+sentinel":
                steps.append(("fault codes", opened + c["lead_s"], "sentinel"))
            if diags:
                steps.append(("first diagnosis", _ts(diags[0].get("ts")), diags[0].get("status")))
            appr = [d for d in diags if d.get("status") == "approved"]
            if appr:
                steps.append(("approved", _ts(appr[0].get("ts")), appr[0].get("approved_by")))
            if wos:
                steps.append(("work order", _ts(wos[0].get("ts")), wos[0].get("assignee_name") or wos[0].get("assignee")))
            journeys.append({"case_id": c["case_id"], "charger_id": c["charger_id"], "trigger": c.get("trigger"),
                             "steps": sorted([{"step": s, "t": round(t - opened, 1), "note": n} for s, t, n in steps if t], key=lambda x: x["t"])})
    down = [d for d in devices if d.get("status") == "fault"]
    kw = sum(float(d.get("max_kw") or 0) for d in down)
    hist = (history.CACHE.get("result") or {}).get("by_mode") or []
    base_h = (sum(r["downtime_h"] * r["n"] for r in hist) / sum(r["n"] for r in hist)) if hist else None
    return {
        "fault_to_work_order_s": round(statistics.median(to_wo), 1) if to_wo else None,
        "fault_to_diagnosis_s": round(statistics.median(to_diag), 1) if to_diag else None,
        "early_warning_lead_s": round(statistics.median(leads), 1) if leads else None,
        "early_warnings": sum(1 for c in cases if str(c.get("trigger", "")).startswith("anomaly")),
        "chargers_down": len(down), "revenue_at_risk_inr_per_h": round(kw * UTILISATION * TARIFF_INR_PER_KWH),
        "preventive_cases": sum(1 for c in cases if c.get("trigger") == "fleet_watch"),
        "parts_ready_rate": round(sum(parts_first) / len(parts_first), 2) if parts_first else None,
        "work_orders": len(to_wo), "history_downtime_h": round(base_h, 1) if base_h else None,
        "assumptions": {"tariff_inr_per_kwh": TARIFF_INR_PER_KWH, "utilisation": UTILISATION},
        "journeys": sorted(journeys, key=lambda j: -j["steps"][0]["t"])[-12:],
    }


@router.get("/history")
def get_history():
    return {"result": history.CACHE.get("result"), "running": history.CACHE.get("running"), "error": history.CACHE.get("error"),
            "calibration": world.CALIBRATION}


@router.post("/history/run")
def run_history():
    if not history.CACHE.get("running"):
        threading.Thread(target=lambda: _safe(history.run), daemon=True).start()
        time.sleep(0.2)
    return {"running": True}


def _safe(fn):
    try:
        fn()
    except Exception:
        pass


@router.post("/recalibrate")
def recalibrate():
    try:
        new = history.recalibrate()
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    from gridwise.llm import trace
    trace("learning", None, "recalibrated", version=new["version"], source=new["source"], points=new["points"])
    return new


@router.post("/calibration/reset")
def reset_calibration():
    world.CALIBRATION.clear()
    world.CALIBRATION.update(copy.deepcopy(ORIGINAL_CALIBRATION))
    return world.CALIBRATION
