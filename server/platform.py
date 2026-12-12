"""Enterprise API for the GridWise console (frontend/): network, incidents, driver recovery, field service, agents,
knowledge, policies, analytics, Streamhouse health and admin."""
import copy
import random
import statistics
import time
from collections import Counter, defaultdict
from datetime import timedelta

import httpx
from fastapi import APIRouter, Body, HTTPException

from gridwise import config, history, lightning, network, rtce, world
from gridwise.agents.recovery import at_risk_rows, candidates, free_bays
from gridwise.state import STATE
from gridwise.topics import FLINK_OWNED, TOPICS
from gridwise.world import iso, now, parse

router = APIRouter(prefix="/api")
CONTEXT: dict = {}   # set by server/app.py: agents, bus, sim
TARIFF = float(config.env("TARIFF_INR_PER_KWH", "24"))
UTIL = float(config.env("CHARGER_UTILISATION", "0.30"))
SLA = {"P1": 4, "P2": 8, "P3": 24}   # hours to restore
P = config.TOPIC_PREFIX
_cache: dict = {}


def cached(key, ttl, fn):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    try:
        val = fn()
    except Exception as e:  # never fail a page because a cloud API is slow
        val = hit[1] if hit else {"error": str(e)[:200]}
    _cache[key] = (time.time(), val)
    return val


def _ts(x):
    try:
        return parse(x).timestamp()
    except (TypeError, ValueError, AttributeError):
        return None


def _t(tenant, op):
    return not tenant or tenant == op


def charger_state(cid: str) -> str:
    cs = (STATE.charger_status.get(cid) or {}).get("status", "ok")
    if cs != "ok":
        return cs
    d = STATE.devices.get(cid) or {}
    return "warning" if d.get("status") in ("warning", "anomaly") else "ok"


RANK = {"fault": 3, "anomaly": 2, "warning": 1, "ok": 0}


def site_row(f):
    sid = f["facility_id"]
    chs = [s for s in world.SYSTEMS.values() if s["facility_id"] == sid]
    states = [charger_state(s["charger_id"]) for s in chs]
    worst = max(states, key=lambda x: RANK.get(x, 0)) if states else "ok"
    counts = STATE.site_counts(sid)
    down_kw = sum(s["max_kw"] for s in chs if charger_state(s["charger_id"]) == "fault")
    queue = sum(1 for r in STATE.reservations.values() if r.get("site_id") == sid and r.get("status") == "booked" and r.get("kind") == "session")
    return {"site_id": sid, "name": f["name"], "city": f["city"], "operator": f["operator"], "lat": f.get("lat"), "lon": f.get("lon"),
            "chargers": [s["charger_id"] for s in chs], **counts, "queue": queue, "status": worst,
            "open_cases": sorted({(STATE.charger_status.get(s["charger_id"]) or {}).get("case_id") for s in chs} - {None, ""}),
            "revenue_at_risk_inr_per_h": round(down_kw * UTIL * TARIFF)}


# ------------------------------------------------------------------ tenants and overview
@router.get("/tenants")
def tenants():
    out = []
    for op, t in world.TENANTS.items():
        sites = [f for f in world.FACILITIES.values() if f["operator"] == op]
        out.append({"id": op, "name": t["name"], "badge": t.get("badge"), "cities": sorted({f["city"] for f in sites}), "sites": len(sites),
                    "chargers": sum(1 for s in world.SYSTEMS.values() if s["operator"] == op), "sla_uptime": 0.97})
    return out


def driver_rows(tenant=""):
    by_driver: dict = {}
    risk = {r["driver_id"]: r for r in at_risk_rows()}
    offers = defaultdict(list)
    for o in STATE.offers.values():
        offers[o["driver_id"]].append(o)
    for d in set(risk) | set(offers):
        r = risk.get(d)
        if not r:  # rebooked drivers stay listed with their booking
            res = [x for x in STATE.reservations.values() if x.get("driver_id") == d]
            r = max(res, key=lambda x: x.get("ts") or "", default=None)
            if not r:
                continue
        site = world.FACILITIES.get(r.get("site_id"), {})
        if not _t(tenant, site.get("operator")):
            continue
        offs = sorted(offers.get(d, []), key=lambda o: o.get("rank", 9))
        st = "booked" if any(o["status"] == "booked" for o in offs) else "selected" if any(o["status"] == "selected" for o in offs) \
            else "offered" if offs else "at_risk"
        drv = world.DRIVERS.get(d, {})
        by_driver[d] = {"driver_id": d, "driver_name": drv.get("name"), "vehicle": drv.get("vehicle"), "kind": r.get("kind"),
                        "site_id": r.get("site_id"), "site_name": site.get("name"), "city": site.get("city"), "operator": site.get("operator"),
                        "charger_id": r.get("charger_id"), "bay_id": r.get("bay_id"), "risk": (risk.get(d) or {}).get("risk", "RESOLVED"),
                        "since": r.get("ts"), "status": st, "reservation_id": r.get("reservation_id"),
                        "case_id": (risk.get(d) or {}).get("case_id"), "offers": [offer_view(o) for o in offs]}
    return sorted(by_driver.values(), key=lambda x: ({"at_risk": 0, "offered": 1, "selected": 2, "booked": 3}[x["status"]], x["since"] or ""))


def offer_view(o):
    f = world.FACILITIES.get(o.get("site_id"), {})
    return {"offer_id": o["offer_id"], "rank": o.get("rank"), "site_id": o.get("site_id"), "site_name": f.get("name"), "city": f.get("city"),
            "distance_km": o.get("km"), "bays_free_live": STATE.site_counts(o["site_id"])["bays_free"] if o.get("site_id") else None,
            "credit_inr": o.get("credit_inr"), "status": o.get("status"), "reason": o.get("reason"), "source": o.get("source"), "ts": o.get("ts")}


@router.get("/overview")
def overview(tenant: str = ""):
    from server.streamhouse import impact
    imp = impact()
    chs = [s for s in world.SYSTEMS.values() if _t(tenant, s["operator"])]
    states = Counter(charger_state(s["charger_id"]) for s in chs)
    drivers = driver_rows(tenant)
    booked = [d for d in drivers if d["status"] == "booked"]
    down_kw = sum(s["max_kw"] for s in chs if charger_state(s["charger_id"]) == "fault")
    inc = incidents(tenant)
    acts = [t for t in list(STATE.traces)[-400:] if t.get("step") in ("case_opened", "escalated", "offers", "start", "submit", "recalibrated")
            or t.get("step") == "tool_call"][-30:]
    return {"kpis": {"uptime_pct": round(100 * (1 - states["fault"] / max(1, len(chs))), 2), "sla_pct": 97.0, "chargers_total": len(chs),
                     "chargers_down": states["fault"], "chargers_warning": states["anomaly"] + states["warning"],
                     "sites_total": sum(1 for f in world.FACILITIES.values() if _t(tenant, f["operator"])),
                     "drivers_at_risk": sum(1 for d in drivers if d["status"] in ("at_risk", "offered", "selected")),
                     "drivers_rebooked": len(booked), "revenue_at_risk_inr_per_h": round(down_kw * UTIL * TARIFF),
                     "revenue_protected_inr_today": round(len(booked) * 30 * TARIFF), "sessions_today": STATE.sessions["started"],
                     "kwh_today": round(STATE.sessions["kwh"]), "fault_to_work_order_s": imp.get("fault_to_work_order_s"),
                     "early_warning_lead_s": imp.get("early_warning_lead_s"), "open_incidents": sum(1 for i in inc if i["status"] != "resolved")},
            "incidents": [i for i in inc if i["status"] != "resolved"][:12],
            "activity": [{"ts": t.get("ts"), "agent": t.get("agent"), "kind": t.get("step"), "case_id": t.get("case_id"),
                          "text": t.get("tool") or t.get("step")} for t in reversed(acts)],
            "timeline": sorted([{"ts": e["ts"], "text": f"{c['case_id']}: {e['text']}", "kind": e["kind"], "case_id": c["case_id"]}
                                for c in STATE.cases.values() for e in c.get("timeline", [])[-6:]], key=lambda e: e["ts"] or "", reverse=True)[:25]}


# ------------------------------------------------------------------ network
@router.get("/network")
def network_view(tenant: str = ""):
    return {"cities": list(world.CITIES.values()),
            "sites": [site_row(f) for f in world.FACILITIES.values() if _t(tenant, f["operator"])],
            "depots": [d for d in world.DEPOTS.values() if _t(tenant, d["operator"])]}


@router.get("/site/{site_id}")
def site(site_id: str):
    f = world.FACILITIES.get(site_id)
    if not f:
        raise HTTPException(404, "unknown site")
    chargers = []
    for s in [x for x in world.SYSTEMS.values() if x["facility_id"] == site_id]:
        d = STATE.devices.get(s["charger_id"]) or {}
        bays = []
        for bid, b in world.BAYS.items():
            if b["charger_id"] != s["charger_id"]:
                continue
            st = STATE.bays.get(bid) or {}
            drv = world.DRIVERS.get(st.get("driver_id") or "", {})
            res = next((r for r in STATE.reservations.values() if r.get("bay_id") == bid and r.get("status") == "booked"), None) or \
                next((r for r in STATE.reservations.values() if r.get("charger_id") == s["charger_id"] and r.get("status") == "booked"
                      and r.get("kind") != "session"), None)
            bays.append({"bay_id": bid, "connector": b["connector"], "status": st.get("status", "available"),
                         "session": {"session_id": st.get("session_id"), "driver_id": st.get("driver_id"), "driver_name": drv.get("name"),
                                     "vehicle": drv.get("vehicle"), "soc_pct": st.get("soc_pct"), "kw": st.get("kw"), "eta_min": st.get("eta_min")}
                         if st.get("status") in ("charging", "reserved") and st.get("driver_id") else None,
                         "reservation": {"reservation_id": res["reservation_id"], "driver_id": res["driver_id"],
                                         "driver_name": world.DRIVERS.get(res["driver_id"], {}).get("name"), "at": res["at"]} if res else None})
        chargers.append({"charger_id": s["charger_id"], "model": s["model"], "manufacturer": s["manufacturer"], "max_kw": s["max_kw"],
                         "firmware": s["firmware"], "cable_batch": s["cable_batch"], "module_batch": s["module_batch"], "status": charger_state(s["charger_id"]),
                         "open_case": (STATE.charger_status.get(s["charger_id"]) or {}).get("case_id") or d.get("open_case"),
                         "sensors": d.get("sensors", {}), "anomaly": d.get("last_anomaly"), "bays": bays})
    queue = [{"driver_id": r["driver_id"], "driver_name": world.DRIVERS.get(r["driver_id"], {}).get("name"),
              "vehicle": world.DRIVERS.get(r["driver_id"], {}).get("vehicle"), "arrived": r.get("ts"),
              "wait_min": round((now().timestamp() - (_ts(r.get("ts")) or now().timestamp())) / 60, 1)}
             for r in STATE.reservations.values() if r.get("site_id") == site_id and r.get("status") == "booked" and r.get("kind") == "session"]
    nearby = []
    for n in f.get("nearby", []):
        g = world.FACILITIES[n["facility_id"]]
        nearby.append({"site_id": g["facility_id"], "name": g["name"], "distance_km": n["km"], "bays_free": STATE.site_counts(g["facility_id"])["bays_free"]})
    return {"site": site_row(f), "chargers": chargers, "queue": queue,
            "drivers_at_risk": [d for d in driver_rows() if d["site_id"] == site_id], "nearby": nearby}


# ------------------------------------------------------------------ incidents and early warnings
def stage(c):
    if c.get("status") == "resolved":
        return "resolved"
    if c.get("trigger") == "fleet_watch":
        return "preventive"
    w = [x for x in c.get("work_orders", []) if x.get("status") != "cancelled"]
    if w:
        return f"work order {w[-1].get('status')}"
    d = c.get("diagnoses") or []
    if d:
        return f"diagnosis v{d[-1].get('version')} {d[-1].get('status')}"
    return "diagnosing"


@router.get("/incidents")
def incidents(tenant: str = ""):
    out = []
    drivers = Counter(r["charger_id"] for r in at_risk_rows())
    for c in STATE.cases.values():
        if not c.get("charger_id") or not _t(tenant, c.get("operator")):
            continue
        s = world.SYSTEMS.get(c["charger_id"], {})
        f = world.FACILITIES.get(s.get("facility_id"), {})
        opened = (c.get("timeline") or [{}])[0].get("ts") or c.get("ts")
        due = iso(parse(opened) + timedelta(hours=SLA.get(c.get("priority"), 24))) if opened else None
        d = (c.get("diagnoses") or [{}])[-1]
        w = [x for x in c.get("work_orders", []) if x.get("status") != "cancelled"]
        out.append({"case_id": c["case_id"], "charger_id": c["charger_id"], "site_id": s.get("facility_id"), "site_name": f.get("name"),
                    "city": f.get("city"), "operator": c.get("operator"), "trigger": c.get("trigger"), "priority": c.get("priority"),
                    "status": c.get("status"), "stage": stage(c), "title": c.get("title"), "opened": opened, "sla_due": due,
                    "sla_breached": bool(due and c.get("status") != "resolved" and _ts(due) < time.time()),
                    "owner": (w[-1].get("assignee_name") or world.PEOPLE.get(w[-1].get("assignee") or "", {}).get("name")) if w else None,
                    "top_mode": d.get("top_mode"), "top_confidence": d.get("top_confidence"), "drivers_affected": drivers.get(c["charger_id"], 0),
                    "lead_s": c.get("lead_s")})
    return sorted(out, key=lambda x: x["opened"] or "", reverse=True)


@router.get("/warnings")
def warnings(tenant: str = ""):
    from gridwise.agents.bridge import SENSOR_LIMITS, eta_to_limit
    out = []
    for cid, d in STATE.devices.items():
        s = world.SYSTEMS.get(cid, {})
        if not d.get("anomalies") or not _t(tenant, s.get("operator")):
            continue
        f = world.FACILITIES.get(s.get("facility_id"), {})
        for a in d["anomalies"][-3:]:
            lim = SENSOR_LIMITS.get(a.get("sensor"))
            out.append({"charger_id": cid, "site_id": f.get("facility_id"), "site_name": f.get("name"), "city": f.get("city"), **a,
                        "eta_to_limit_s": eta_to_limit(a["sensor"], a) if lim else None, "limit": lim[1] if lim else None,
                        "unit": lim[2] if lim else "", "case_id": (STATE.charger_status.get(cid) or {}).get("case_id") or d.get("open_case"),
                        "baseline": world.BASELINE.get(cid, {}).get(a.get("sensor"))})
    return sorted(out, key=lambda x: x.get("ts") or "", reverse=True)[:200]


# ------------------------------------------------------------------ driver recovery
@router.get("/drivers/at-risk")
def drivers_at_risk(tenant: str = ""):
    rows = driver_rows(tenant)
    c = Counter(r["status"] for r in rows)
    return {"counts": {"at_risk": c["at_risk"], "offered": c["offered"], "selected": c["selected"], "booked": c["booked"],
                       "credits_inr": sum(o["credit_inr"] or 0 for r in rows for o in r["offers"] if o["status"] == "booked")}, "rows": rows}


@router.get("/driver/{driver_id}")
def driver(driver_id: str):
    d = world.DRIVERS.get(driver_id)
    if not d:
        raise HTTPException(404, "unknown driver")
    row = next((r for r in driver_rows() if r["driver_id"] == driver_id), None)
    bay = next((b for b in STATE.bays.values() if b.get("driver_id") == driver_id), None)
    return {"driver": {"driver_id": driver_id, "name": d["name"], "vehicle": d["vehicle"], "battery_kwh": d["battery_kwh"], "city": d["city"],
                       "phone_masked": d.get("phone"), "soc_pct": (bay or {}).get("soc_pct")},
            "risk_row": row, "offers": (row or {}).get("offers", []), "events": list(STATE.driver_events.get(driver_id, []))[::-1]}


def _offer(driver_id, offer_id):
    o = STATE.offers.get(offer_id)
    if not o or o["driver_id"] != driver_id:
        raise HTTPException(404, "unknown offer")
    return o


def _publish_offer(o, **upd):
    o = {**o, **upd, "ts": iso()}
    CONTEXT["bus"].publish("driver_offers", o)
    STATE.apply("driver_offers", o)  # show it at once; the stream copy lands a moment later
    return o


def _recheck_and_swap(driver_id, o):
    t0 = time.time()
    free, src, ms = free_bays(o["site_id"])
    checked_ms = ms if ms is not None else int((time.time() - t0) * 1000)
    if free > 0:
        return o, None, checked_ms, src, free
    # the site filled up since the offer was made: the driver's next offer if it still has room, else the next site that does
    old = world.FACILITIES[o["site_id"]]["name"]
    for x in sorted([x for x in STATE.offers.values() if x["driver_id"] == driver_id and x["offer_id"] != o["offer_id"]
                     and x["status"] == "offered" and x["site_id"] != o["site_id"]], key=lambda x: x.get("rank") or 9):
        f2, src2, _ = free_bays(x["site_id"])
        if f2 > 0:
            _publish_offer(o, status="swapped", reason=f"{old} is full now ({src})")
            name = world.FACILITIES[x["site_id"]]["name"]
            return x, {"from_site": old, "to_site": name, "reason": f"{old} filled up after the offer was made; your offer #{x.get('rank')} "
                                                                      f"{name} still has {f2} free bay(s) ({src2})"}, checked_ms, src, f2
    tried = {x["site_id"] for x in STATE.offers.values() if x["driver_id"] == driver_id}
    res = STATE.reservations.get(o.get("reservation_id") or "") or {}
    base_site, base_charger = res.get("site_id", o["site_id"]), res.get("charger_id", "")
    alt = next((c for c in candidates(base_site, base_charger, exclude=tried) if c["free"] > 0), None)
    if not alt:
        alt = next((c for c in candidates(base_site, base_charger, exclude={o["site_id"]}) if c["free"] > 0), None)
    _publish_offer(o, status="swapped", reason=f"{old} is full now ({src})")
    if not alt:
        return None, {"from_site": old, "to_site": None, "reason": f"{old} is full and no nearby site has a free bay right now"}, checked_ms, src, 0
    new = _publish_offer({**o, "offer_id": f"{o['offer_id']}-R", "rank": (o.get("rank") or 1) + 2, "site_id": alt["site_id"], "km": alt["km"]},
                         status="offered", source="App re-check (Lightning)",
                         reason=f"{world.FACILITIES[alt['site_id']]['name']} has {alt['free']} free bay(s), {alt['km']} km away ({alt['source']})")
    return new, {"from_site": old, "to_site": world.FACILITIES[alt["site_id"]]["name"],
                 "reason": f"{old} filled up after the offer was made; {world.FACILITIES[alt['site_id']]['name']} has {alt['free']} free bay(s)"}, checked_ms, src, alt["free"]


@router.post("/driver/{driver_id}/offer/{offer_id}/select")
def select_offer(driver_id: str, offer_id: str):
    o = _offer(driver_id, offer_id)
    o2, swapped, ms, src, free = _recheck_and_swap(driver_id, o)
    if o2 and not swapped:
        o2 = _publish_offer(o2, status="selected")
    STATE.audit.append({"ts": iso(), "actor": "driver app", "actor_kind": "person", "action": "offer_selected", "target": driver_id,
                        "detail": {"offer": offer_id, "swapped": swapped, "source": src}})
    return {"ok": o2 is not None, "offer": offer_view(o2) if o2 else None, "swapped": swapped, "checked_ms": ms, "checked_with": src, "bays_free": free}


@router.post("/driver/{driver_id}/offer/{offer_id}/book")
def book_offer(driver_id: str, offer_id: str):
    o = _offer(driver_id, offer_id)
    o2, swapped, ms, src, free = _recheck_and_swap(driver_id, o)
    if not o2 or swapped:
        return {"ok": False, "offer": offer_view(o2) if o2 else None, "swapped": swapped, "checked_ms": ms, "checked_with": src, "bays_free": free}
    net = network.get()
    bay = net.take_bay(o2["site_id"], driver_id)
    if not bay:  # the last bay went between the check and the booking: treat it as full and swap
        alt = next((c for c in candidates(o2["site_id"], "", exclude={o2["site_id"]}) if c["free"] > 0), None)
        _publish_offer(o2, status="swapped", reason=f"{world.FACILITIES[o2['site_id']]['name']} filled up while booking")
        if alt:
            new = _publish_offer({**o2, "offer_id": f"{o2['offer_id']}-B", "site_id": alt["site_id"], "km": alt["km"]}, status="offered",
                                 source="App re-check (Lightning)", reason=f"{world.FACILITIES[alt['site_id']]['name']} has {alt['free']} free bay(s)")
            return {"ok": False, "offer": offer_view(new), "checked_ms": ms, "checked_with": src, "bays_free": 0,
                    "swapped": {"from_site": world.FACILITIES[o2["site_id"]]["name"], "to_site": world.FACILITIES[alt["site_id"]]["name"],
                                "reason": "the last bay was taken while booking"}}
        return {"ok": False, "offer": None, "checked_ms": ms, "checked_with": src, "bays_free": 0,
                "swapped": {"from_site": world.FACILITIES[o2["site_id"]]["name"], "to_site": None, "reason": "no free bay nearby right now"}}
    o2 = _publish_offer(o2, status="booked")
    for x in list(STATE.offers.values()):
        if x["driver_id"] == driver_id and x["offer_id"] != o2["offer_id"] and x["status"] in ("offered", "selected"):
            _publish_offer(x, status="closed")
    old = STATE.reservations.get(o2.get("reservation_id") or "")
    if old:
        CONTEXT["bus"].publish("reservations", {**old, "status": "moved", "ts": iso()})
    km = o2.get("km") or 0
    net.book(driver_id, o2["site_id"], world.BAYS.get(bay or "", {}).get("charger_id", ""), bay or "", minutes=max(1.0, km * 2), status="booked")
    STATE.audit.append({"ts": iso(), "actor": "driver app", "actor_kind": "person", "action": "offer_booked", "target": driver_id,
                        "detail": {"offer": o2["offer_id"], "site": o2["site_id"], "bay": bay, "credit_inr": o2.get("credit_inr")}})
    return {"ok": True, "offer": offer_view(o2), "swapped": None, "checked_ms": ms, "checked_with": src, "bays_free": free, "bay_id": bay}


# ------------------------------------------------------------------ field service and parts
@router.get("/workorders")
def workorders(tenant: str = ""):
    out = []
    for c in STATE.cases.values():
        if not _t(tenant, c.get("operator")):
            continue
        s = world.SYSTEMS.get(c.get("charger_id"), {})
        f = world.FACILITIES.get(s.get("facility_id"), {})
        for w in c.get("work_orders", []):
            out.append({"wo_id": w.get("wo_id"), "case_id": c["case_id"], "charger_id": c.get("charger_id"), "site_name": f.get("name"),
                        "city": f.get("city"), "status": w.get("status"), "decision": w.get("decision"), "assignee": w.get("assignee"),
                        "assignee_name": w.get("assignee_name") or world.PEOPLE.get(w.get("assignee") or "", {}).get("name"),
                        "eta_minutes": w.get("eta_minutes"), "created": w.get("ts"), "brief": w.get("brief"), "priority": c.get("priority"),
                        "parts": [p for p in c.get("parts", []) if p.get("status") == "reserved"]})
    return sorted(out, key=lambda x: x["created"] or "", reverse=True)


@router.get("/technicians")
def technicians(tenant: str = ""):
    out = []
    for p in world.PEOPLE.values():
        if p["role"] not in ("service_engineer", "senior_engineer") or not _t(tenant, p["operator"]):
            continue
        r = STATE.roster.get(p["user_id"], {})
        out.append({**p, "on_shift": r.get("on_shift", True), "active_cases": r.get("active_cases", 0)})
    return out


def _depot_stock():
    rng = random.Random(77)
    stock = {}
    for d in world.DEPOTS.values():
        for p in world.PARTS:
            stock[(p, d["depot_id"])] = rng.choice([0, 1, 2, 2, 3, 4, 6, 8]) if p != "P-PIN-KIT" else rng.choice([6, 10, 14])
    return stock


DEPOT_STOCK = _depot_stock()


@router.get("/parts")
def parts(tenant: str = ""):
    depots = [d for d in world.DEPOTS.values() if _t(tenant, d["operator"])]
    reserved = Counter()
    resv = []
    for c in STATE.cases.values():
        city = world.FACILITIES.get(world.SYSTEMS.get(c.get("charger_id"), {}).get("facility_id"), {}).get("city")
        dep = next((d["depot_id"] for d in world.DEPOTS.values() if d["operator"] == c.get("operator") and d["city"] == city), None) or \
            next((d["depot_id"] for d in world.DEPOTS.values() if d["operator"] == c.get("operator")), None)
        for p in c.get("parts", []):
            if p.get("status") == "reserved":
                reserved[(p["part"], dep)] += int(p.get("qty") or 1)
            resv.append({"case_id": c["case_id"], "part": p.get("part"), "qty": p.get("qty"), "status": p.get("status"), "depot_id": dep, "ts": p.get("ts")})
    stock = [{"part": p, "description": world.PARTS[p]["description"], "depot_id": d["depot_id"], "on_hand": DEPOT_STOCK[(p, d["depot_id"])],
              "reserved": reserved[(p, d["depot_id"])], "available": DEPOT_STOCK[(p, d["depot_id"])] - reserved[(p, d["depot_id"])]}
             for d in depots for p in world.PARTS]
    return {"depots": depots, "stock": stock, "reservations": sorted(resv, key=lambda x: x["ts"] or "", reverse=True)}


# ------------------------------------------------------------------ intelligence
AGENT_INFO = {
    "sentinel": ("Sentinel", "rules", "Opens a case on a burst of fault codes (window rule); escalates an early-warning case when the codes arrive"),
    "anomaly_watch": ("Anomaly watch", "flink-ml", "Opens an early-warning case from Flink ML_DETECT_ANOMALIES + ML_FORECAST before any fault code"),
    "diagnosis": ("Diagnosis", "claude", "Ranks causes with the deterministic scorer; drafts, revises after the Critic, re-ranks on new evidence"),
    "critic": ("Critic", "claude", "Reviews every draft against live tables (Context Engine) and the evidence; approves or sends back"),
    "dispatch": ("Dispatch", "claude", "Routes an approved diagnosis to an on-shift, certified technician or escalates to L2"),
    "parts": ("Parts", "claude", "Reserves the parts the fix needs from live stock"),
    "fleetwatch": ("Fleet watch", "claude", "Opens preventive cases on chargers sharing the failing batch or firmware"),
    "inspector": ("Visual inspector", "claude", "Judges inspection photos and reads error screens (vision)"),
    "learning": ("Learning", "claude", "Drafts a lesson from every resolution for a senior engineer to approve"),
    "fleet_state": ("Fleet state", "rules", "Turns incidents into an operational status per charger (charger_status)"),
    "recovery": ("Driver recovery", "rules", "Finds drivers stranded or at risk and offers the nearest site with free bays plus a credit"),
}
TOOLS_OF = {"diagnosis": ["score_causes", "lookup_code", "query_live_tables", "get_device_state", "similar_cases", "graph_paths", "fleet_context",
                          "next_best_check"],
            "critic": ["query_live_tables", "get_device_state", "get_recent_events", "similar_cases", "fleet_context", "lookup_code"],
            "dispatch": ["find_engineers", "get_case"], "parts": ["fix_for", "check_inventory"], "fleetwatch": ["find_fleet_peers", "get_device_state"],
            "inspector": ["vision"], "learning": ["get_case"], "recovery": ["Lightning site_availability"]}
FLINK_AGENTS = [
    {"name": "ev_drafter", "label": "Flink drafter", "kind": "flink-agent", "runtime": "Confluent Cloud Flink", "model": "anthropic.claude-sonnet-4-6 (Confluent-hosted)",
     "tools": ["Real-Time Context Engine (queryData)", "GridWise MCP (score_causes, lookup_code, …)"], "topics_in": ["cases"], "topics_out": ["flink_drafts"],
     "description": "Streaming Agent: drafts a diagnosis for every new case with live data from the Context Engine", "statement": "ev-drafter-job"},
    {"name": "ev_critic", "label": "Flink critic", "kind": "flink-agent", "runtime": "Confluent Cloud Flink", "model": "anthropic.claude-sonnet-4-6 (Confluent-hosted)",
     "tools": ["Real-Time Context Engine (queryData)", "GridWise MCP"], "topics_in": ["flink_drafts"], "topics_out": ["flink_reviews"],
     "description": "Streaming Agent: reviews every Flink draft and approves or lists what is missing", "statement": "ev-critic-job"},
    {"name": "ev_recovery", "label": "Flink driver recovery", "kind": "flink-agent", "runtime": "Confluent Cloud Flink", "model": "anthropic.claude-sonnet-4-6 (Confluent-hosted)",
     "tools": ["Real-Time Context Engine (queryData)"], "topics_in": ["driver_risk (TO_CHANGELOG)"], "topics_out": ["flink_offers"],
     "description": "Streaming Agent: for each stranded driver, picks the nearest sites with free bays from the live site_availability table", "statement": "ev-recovery-job"},
    {"name": "ev-sentinel", "label": "Flink Sentinel", "kind": "flink-sql", "runtime": "Confluent Cloud Flink", "model": "-", "tools": [],
     "topics_in": ["device_events"], "topics_out": ["sentinel_cases"], "description": "OVER window per charger x failure mode", "statement": "ev-sentinel"},
    {"name": "ev-anomalies", "label": "Flink ML anomalies", "kind": "flink-ml", "runtime": "Confluent Cloud Flink", "model": "ARIMA (ML_DETECT_ANOMALIES, ML_FORECAST)",
     "tools": [], "topics_in": ["sensor_readings"], "topics_out": ["anomalies"], "description": "Anomaly band and 40 s forecast per charger x sensor", "statement": "ev-anomalies"},
    {"name": "ev-site-availability", "label": "Site availability", "kind": "flink-sql", "runtime": "Confluent Cloud Flink", "model": "-", "tools": [],
     "topics_in": ["bay_state"], "topics_out": ["site_availability"], "description": "Materialized table: free / charging / faulted bays per site", "statement": "ev-site-availability"},
    {"name": "ev-driver-risk", "label": "Driver risk", "kind": "flink-sql", "runtime": "Confluent Cloud Flink", "model": "-", "tools": [],
     "topics_in": ["reservations", "charger_status"], "topics_out": ["driver_risk"], "description": "Materialized table: bookings that depend on a failing charger",
     "statement": "ev-driver-risk"},
]


def flink_statements():
    base = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
    out, url = [], base
    for _ in range(5):
        r = httpx.get(url, auth=(config.FLINK_API_KEY, config.FLINK_API_SECRET), params={"page_size": 100} if url == base else None, timeout=15).json()
        out += [{"name": s["name"], "phase": s["status"].get("phase"), "detail": (s["status"].get("detail") or "")[:160],
                 "created": s.get("metadata", {}).get("created_at")} for s in r.get("data", []) if s["name"].startswith(f"{P.strip('.')}-")]
        url = (r.get("metadata") or {}).get("next")
        if not url:
            break
    return out


def latest_statements():
    rows = cached("flink", 30, flink_statements)
    if isinstance(rows, dict):
        return {}
    best = {}
    for s in rows:
        stem = s["name"].rsplit("-", 1)[0] if s["name"].rsplit("-", 1)[-1].isdigit() else s["name"]
        if stem not in best or (s.get("created") or "") > (best[stem].get("created") or ""):
            best[stem] = s
    return best


@router.get("/agents")
def agents():
    out = []
    for a in CONTEXT.get("agents", []):
        label, kind, desc = AGENT_INFO.get(a.name, (a.name, "claude" if a.llm else "rules", ""))
        st = STATE.agent_stats.get(a.name, {})
        out.append({"name": a.name, "label": label, "kind": kind, "runtime": config.AGENT_RUNTIME.get(a.name, "python"),
                    "model": config.MODELS.get(a.name, config.DEFAULT_MODEL) if a.llm else "deterministic", "tools": TOOLS_OF.get(a.name, []),
                    "topics_in": a.topics, "topics_out": [], "handled": a.handled, "busy": a.busy, "errors": st.get("errors", 0),
                    "runs": st.get("runs", 0), "tokens_in": st.get("tokens_in", 0), "tokens_out": st.get("tokens_out", 0),
                    "cost_usd": _cost(st), "last": st.get("last"), "description": desc})
    stmts = latest_statements()
    for f in FLINK_AGENTS:
        s = stmts.get(f["statement"]) or {}
        out.append({**f, "handled": None, "busy": 0, "errors": 1 if s.get("phase") == "FAILED" else 0, "runs": None, "tokens_in": None,
                    "tokens_out": None, "cost_usd": None, "phase": s.get("phase") or "not deployed", "detail": s.get("detail")})
    return out


def _cost(st):
    ci, co = config.env("COST_IN_PER_MTOK"), config.env("COST_OUT_PER_MTOK")
    if not ci or not co:
        return None
    return round(st.get("tokens_in", 0) / 1e6 * float(ci) + st.get("tokens_out", 0) / 1e6 * float(co), 4)


@router.get("/runs")
def runs(agent: str = "", case_id: str = "", limit: int = 300):
    rows = [t for t in list(STATE.traces) if (not agent or t.get("agent") == agent) and (not case_id or t.get("case_id") == case_id)]
    return rows[-limit:][::-1]


@router.get("/kb")
def kb():
    return {"codes": list(world.KB.values()),
            "modes": [{**m, "description": m.get("component"), "fix": world.FIXES.get(k, {}).get("fix")} for k, m in world.MODES.items()],
            "checks": list(world.CHECKS.values()), "fixes": [{"mode": k, **v} for k, v in world.FIXES.items()],
            "bulletins": world.BULLETINS, "lessons": list(STATE.lessons.values()), "parts": list(world.PARTS.values())}


POLICIES = {"routing_threshold": world.THRESHOLD, "sentinel": {"min_events": 4, "min_errors": 1, "window_min": 15},
            "anomaly": {"connector_c": 3.0, "cabinet_c": 1.8, "fan_rpm": 400.0},
            "hitl": [{"action": "Dispatch a technician", "requires": "none", "note": "only at ≥ routing threshold with full evidence"},
                     {"action": "Escalate to L2", "requires": "none", "note": "below threshold"},
                     {"action": "Reserve parts", "requires": "none", "note": "in stock only"},
                     {"action": "Change a diagnosis score from a photo", "requires": "technician", "note": "vision findings move the score only once confirmed"},
                     {"action": "Approve a lesson", "requires": "senior_engineer", "note": "lessons feed future scores"},
                     {"action": "Apply a new calibration", "requires": "ops_manager", "note": "from the lakehouse history"},
                     {"action": "Driver credit above ₹150", "requires": "ops_manager", "note": "recovery agent stays below it"}],
            "recovery": {"max_credit_inr": 150, "offers_per_driver": 2, "fallback_s": 60}}


@router.get("/policies")
def get_policies():
    return POLICIES


@router.put("/policies")
def put_policies(body: dict = Body(...)):
    from gridwise.agents import bridge, sentinel
    for k in ("routing_threshold", "sentinel", "anomaly", "hitl", "recovery"):
        if k in body:
            POLICIES[k] = body[k]
    world.THRESHOLD = float(POLICIES["routing_threshold"])
    sentinel.MIN_EVENTS = int(POLICIES["sentinel"]["min_events"])
    sentinel.MIN_ERRORS = int(POLICIES["sentinel"]["min_errors"])
    a = POLICIES["anomaly"]
    for sensor, v in (("connector_temp_c", a["connector_c"]), ("cabinet_temp_c", a["cabinet_c"]), ("fan_rpm", a["fan_rpm"])):
        t = list(bridge.SENSOR_LIMITS[sensor])
        t[5] = float(v)
        bridge.SENSOR_LIMITS[sensor] = tuple(t)
    STATE.audit.append({"ts": iso(), "actor": "ops manager", "actor_kind": "person", "action": "policies_updated", "target": "policies", "detail": body})
    return POLICIES


# ------------------------------------------------------------------ analytics
def _history_rows():
    from scripts.seed_history import rows
    return cached("hist_rows", 3600, rows)


@router.get("/reliability")
def reliability(tenant: str = ""):
    rows = [r for r in _history_rows() if _t(tenant, r["operator"])]

    def group(keyf):
        g = defaultdict(list)
        for r in rows:
            g[keyf(r)].append(r)
        out = []
        for k, rs in g.items():
            chargers = sum(1 for s in world.SYSTEMS.values() if keyf({**r, **{"charger_id": s["charger_id"]}}) == k and _t(tenant, s["operator"])) or 1
            down = sum(r["downtime_hours"] for r in rs)
            out.append({"key": k, "chargers": chargers, "incidents": len(rs), "downtime_h": round(down, 1),
                        "uptime_pct": round(100 * (1 - down / (chargers * 400 * 24)), 2), "mttr_h": round(down / len(rs), 1),
                        "first_time_fix_pct": round(100 * sum(r["first_time_fix"] for r in rs) / len(rs))})
        return sorted(out, key=lambda x: -x["incidents"])

    spec = lambda r: world.SYSTEMS.get(r["charger_id"], {})  # noqa: E731
    trend = defaultdict(lambda: {"incidents": 0, "downtime_h": 0.0})
    for r in rows:
        wk = (now() - parse(r["resolved_at"])).days // 28
        if wk < 14:
            trend[wk]["incidents"] += 1
            trend[wk]["downtime_h"] += r["downtime_hours"]
    n = sum(1 for s in world.SYSTEMS.values() if _t(tenant, s["operator"])) or 1
    return {"by_model": group(lambda r: spec(r).get("model")), "by_batch": group(lambda r: spec(r).get("cable_batch")),
            "by_firmware": group(lambda r: spec(r).get("firmware")),
            "by_site": group(lambda r: world.FACILITIES.get(spec(r).get("facility_id"), {}).get("name")),
            "by_mode": group(lambda r: f"{r['root_cause']} {world.MODES[r['root_cause']]['name']}"),
            "trend": [{"period": f"{(13 - k) * 4}w ago" if k else "last 4w", "incidents": v["incidents"],
                       "uptime_pct": round(100 * (1 - v["downtime_h"] / (n * 28 * 24)), 2)} for k, v in sorted(trend.items(), reverse=True)],
            "source": f"{P}case_history (Tableflow / Iceberg), {len(rows)} resolved incidents"}


@router.get("/business")
def business(tenant: str = ""):
    rows = [r for r in _history_rows() if _t(tenant, r["operator"])]
    kw = lambda r: world.SYSTEMS.get(r["charger_id"], {}).get("max_kw", 60)  # noqa: E731
    lost = lambda r: r["downtime_hours"] * kw(r) * UTIL * TARIFF  # noqa: E731
    trend = defaultdict(lambda: {"revenue_lost_inr": 0.0, "incidents": 0})
    for r in rows:
        k = (now() - parse(r["resolved_at"])).days // 28
        if k < 14:
            trend[k]["revenue_lost_inr"] += lost(r)
            trend[k]["incidents"] += 1
    drivers = driver_rows(tenant)
    booked = [d for d in drivers if d["status"] == "booked"]
    from server.streamhouse import impact
    imp = impact()
    by_t = defaultdict(lambda: {"revenue_lost_inr": 0.0, "incidents": 0})
    for r in rows:
        by_t[r["operator"]]["revenue_lost_inr"] += lost(r)
        by_t[r["operator"]]["incidents"] += 1
    return {"today": {"revenue_protected_inr": round(len(booked) * 30 * TARIFF), "sessions_saved": len(booked),
                      "credits_inr": sum(o["credit_inr"] or 0 for d in booked for o in d["offers"] if o["status"] == "booked"),
                      "truck_rolls_avoided": imp.get("preventive_cases", 0), "revenue_at_risk_inr_per_h": imp.get("revenue_at_risk_inr_per_h"),
                      "fault_to_work_order_s": imp.get("fault_to_work_order_s"), "parts_ready_rate": imp.get("parts_ready_rate")},
            "trend": [{"period": f"{(13 - k) * 4}w ago" if k else "last 4w", "revenue_lost_inr": round(v["revenue_lost_inr"]), "incidents": v["incidents"]}
                      for k, v in sorted(trend.items(), reverse=True)],
            "by_tenant": [{"tenant": world.TENANTS[k]["name"], **{kk: round(vv) for kk, vv in v.items()}} for k, v in by_t.items()],
            "assumptions": {"tariff_inr_per_kwh": TARIFF, "utilisation": UTIL, "session_kwh": 30}}


@router.get("/report/weekly")
def weekly(tenant: str = ""):
    o = overview(tenant)["kpis"]
    rel = reliability(tenant)
    b = business(tenant)["today"]
    name = world.TENANTS.get(tenant, {}).get("name", "All operators")
    worst = rel["by_model"][:3]
    md = [f"# Weekly operations report: {name}", f"_Generated {iso()} from live Kafka state, Lightning Tables and the Tableflow history._", "",
          "## Network", f"- Uptime now: **{o['uptime_pct']}%** against a {o['sla_pct']}% SLA; {o['chargers_down']} of {o['chargers_total']} chargers down, "
          f"{o['chargers_warning']} with an early warning.", f"- Sessions today: {o['sessions_today']} ({o['kwh_today']} kWh).",
          f"- Open incidents: {o['open_incidents']}; median fault → work order: {o['fault_to_work_order_s'] or '–'} s; early-warning lead: {o['early_warning_lead_s'] or '–'} s.",
          "", "## Drivers", f"- Drivers at risk now: {o['drivers_at_risk']}; rebooked: {o['drivers_rebooked']}; revenue protected: ₹{b['revenue_protected_inr']:,}; "
          f"credits issued: ₹{b['credits_inr']:,}.", "", "## Reliability (history)",
          *[f"- {w['key']}: {w['incidents']} incidents, MTTR {w['mttr_h']} h, first-time fix {w['first_time_fix_pct']}%" for w in worst],
          "", f"_Source: {rel['source']}._"]
    return {"markdown": "\n".join(md), "generated": iso()}


# ------------------------------------------------------------------ data and admin
def lightning_topics():
    from scripts.lightning_setup import listing
    return [{"topic": t.get("spec", {}).get("topic_name"), "phase": (t.get("status") or {}).get("phase")} for t in listing()]


def sr_subjects():
    r = httpx.get(f"{config.env('SCHEMA_REGISTRY_URL')}/subjects", auth=(config.env("SCHEMA_REGISTRY_API_KEY"), config.env("SCHEMA_REGISTRY_API_SECRET")), timeout=10)
    return [s for s in r.json() if s.startswith(P)]


TABLEFLOW = ["case_history", "cases", "diagnoses", "work_orders", "resolutions"]


@router.get("/streamhouse")
def streamhouse():
    snap = STATE.snapshot()
    stmts = cached("flink", 30, flink_statements)
    return {"kafka": {"bootstrap": config.env("KAFKA_BOOTSTRAP"), "cluster": config.env("KAFKA_CLUSTER_ID"),
                      "topics": [{"name": f"{P}{t}", "owner": "Flink" if t in FLINK_OWNED else "app", "compacted": TOPICS[t][2],
                                  "rate": round(snap["rates"].get(t, 0), 2), "count": snap["counts"].get(t, 0), "description": TOPICS[t][3]} for t in TOPICS]},
            # the latest version of each statement (deploys add a numeric suffix); the history stays in the Confluent console
            "flink": sorted(latest_statements().values(), key=lambda x: ({"RUNNING": 0, "PENDING": 1, "FAILED": 2}.get(x.get("phase"), 3), x["name"]))
                     if isinstance(stmts, list) else [],
            "lightning": cached("lt_topics", 60, lightning_topics), "lightning_stats": lightning.STATS,
            "tableflow": [{"topic": f"{P}{t}", "status": "enabled (Iceberg, Confluent storage)"} for t in TABLEFLOW],
            "rtce": rtce.STATS, "schema_registry": {"subjects": cached("sr", 120, sr_subjects)},
            "compute_pool": config.FLINK_COMPUTE_POOL, "region": "AWS ap-south-1"}


ROLE_NAME = {"service_engineer": "Field technician", "senior_engineer": "Senior engineer (L2)", "admin": "Operator admin"}


@router.get("/users")
def users(tenant: str = ""):
    out = [{"user_id": p["user_id"], "name": p["name"], "email_masked": f"{p['name'].split()[0].lower()}.***@{p['operator']}.example",
            "role": ROLE_NAME.get(p["role"], p["role"]), "tenant": world.TENANTS[p["operator"]]["name"], "region": p["region"],
            "last_active": (STATE.roster.get(p["user_id"]) or {}).get("ts")} for p in world.PEOPLE.values() if _t(tenant, p["operator"])]
    out += [{"user_id": "u-ops-1", "name": "Ops manager", "email_masked": "ops.***@gridwise.example", "role": "Operations manager",
             "tenant": "All operators", "region": "NOC", "last_active": iso()}]
    return out


@router.get("/audit")
def audit(limit: int = 200):
    return list(STATE.audit)[-limit:][::-1]


@router.get("/sim")
def sim():
    from gridwise import simulator
    s = CONTEXT.get("sim")
    return {"clock": iso(), "running": bool(s and s.running), "speed": config.SIM_SPEED, "active": (s.active if s else [])[-10:],
            "scenarios": {k: {"label": v["label"], "expect": v["expect"]} for k, v in simulator.SCENARIOS.items()}}


@router.post("/sim/reset")
def sim_reset():
    """Demo reset: clear injected drifts, mark every charger healthy, drop the cases, offers and bookings from the live view."""
    s = CONTEXT.get("sim")
    if s:
        s.overrides.clear()
        s.active.clear()
    for a in CONTEXT.get("agents", []):
        for attr in ("opened", "escalated", "hits", "handled_res", "rushed_cases"):
            if hasattr(a, attr):
                getattr(a, attr).clear()
    with STATE.lock:
        STATE.cases.clear()
        STATE.offers.clear()
        STATE.reservations.clear()
        for d in STATE.devices.values():
            d.update(open_case=None, watch=None, status="ok", anomalies=[], last_anomaly=None)
    fs = next((a for a in CONTEXT.get("agents", []) if a.name == "fleet_state"), None)
    if fs:
        fs.seed()
    net = network.get()
    with net.lock:
        net.res.clear()
        net.rushed.clear()
    STATE.audit.append({"ts": iso(), "actor": "admin", "actor_kind": "person", "action": "demo_reset", "target": "simulation", "detail": {}})
    return {"ok": True}


# ------------------------------------------------------------------ copilot (Context Engine + knowledge)
COPILOT_SYSTEM = f"""You are the GridWise copilot for an EV charging network operations centre. Answer questions about the live
network using query_live_tables (Confluent Lightning Tables through the Real-Time Context Engine) and the knowledge tools.
Live tables: `{P}device_state` (charger_id, connector_temp_c, cabinet_temp_c, fan_rpm, output_kw, last_reading),
`{P}site_availability` (site_id, bays_total, bays_free, bays_charging, bays_faulted, as_of), `{P}cases` (case_id, charger_id, trigger,
priority, status, title, ts), `{P}work_orders`, `{P}parts_inventory` (part, on_hand, reserved, ts), `{P}engineer_roster`,
`{P}anomalies` (charger_id, sensor, actual, expected, upper_bound, ts), `{P}driver_risk`, `{P}device_events` (charger_id, ts, code, severity).
Upsert tables can return several versions of a key: use the newest by its timestamp. No joins or aggregates: query, then reason.
Site ids map to names via get_sites. Be concise: lead with the answer in one or two sentences, then a short list if useful.
Quote numbers exactly as the tables return them. Finish by calling submit_answer."""


@router.post("/copilot")
def copilot(body: dict = Body(...)):
    from gridwise.llm import run
    q = (body.get("question") or "").strip()
    if not q:
        raise HTTPException(400, "Ask a question")
    sites = {"get_sites": (lambda city="": {"sites": [{"site_id": f["facility_id"], "name": f["name"], "city": f["city"], "operator": f["operator"]}
                                                      for f in world.FACILITIES.values() if not city or f["city"].lower() == city.lower()]},
                           "Site ids, names, cities and operators (reference data). Optional city filter.",
                           {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"], "additionalProperties": False})}
    final = {"name": "submit_answer", "description": "Submit the answer for the operator.",
             "input_schema": {"type": "object", "additionalProperties": False, "required": ["answer"],
                              "properties": {"answer": {"type": "string", "description": "Markdown answer"}}}}
    t0 = time.time()
    ans, calls = run("copilot", None, COPILOT_SYSTEM, q, ["query_live_tables", "lookup_code", "fleet_context", "check_inventory"], final,
                     max_turns=8, extra_tools=sites)
    steps = []
    for c in calls:
        out = c.get("output") or {}
        steps.append({"tool": c["name"], "input": c.get("input"), "sql": (c.get("input") or {}).get("query"),
                      "rows": (out.get("rows") if isinstance(out, dict) else None), "ms": out.get("ms") if isinstance(out, dict) else None})
    return {"answer": (ans or {}).get("answer") or "I couldn't find an answer.", "steps": steps, "ms": int((time.time() - t0) * 1000),
            "model": config.MODELS.get("copilot", config.DEFAULT_MODEL)}
