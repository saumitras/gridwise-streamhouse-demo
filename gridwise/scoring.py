"""Deterministic scoring and calibration: evidence in, ranked causes with confidence out.

Domain-neutral: which sensor trend and which context signal support each failure mode comes from the payload's
`sensor_rules` and `context_rules` (data/world.json), so the same code scores any fleet. Standard library only, so the
function can also be deployed as a Flink or warehouse UDF unchanged.

Method: five weighted evidence factors per candidate cause -> raw score -> sharpened (raw^3) and normalised relative
probability -> piecewise-linear calibration table -> confidence. Candidates are visited in sorted order and the
sharpening uses products instead of pow(), so every runtime returns the same bits.
"""
import json


def calibrate(p, points):
    """Piecewise-linear calibration table: relative probability -> confidence."""
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x0 <= p <= x1:
            return round(y0 + (y1 - y0) * (p - x0) / (x1 - x0), 3)
    return round(points[-1][1], 3)


def sensor_factor(mode, trend, rules):
    rule = rules.get(mode)
    if not rule:
        return 0.5, "no sensor signal for this cause (neutral)"
    rows = trend.get(rule["sensor"], [])
    if not rows:
        return None, f"no {rule['sensor']} data"
    early = rows[:48] if len(rows) >= 48 else rows[:1]
    base = sum(r["mean"] for r in early) / len(early)
    if rule["direction"] == "rise":
        now = max(r["max"] for r in rows[-24:])
        delta = now - base
    else:
        now = min(r["min"] for r in rows[-24:])
        delta = base - now
    v = 1.0 if delta >= rule["strong"] else 0.6 if delta >= rule["weak"] else 0.15
    return v, f"{rule['sensor']} {base:.1f} → {now:.1f}"


def context_factor(mode, profile, fleet_rows, bulletins, rules):
    rule = rules.get(mode)
    if not rule:
        return 0.4, "no specific context"
    if rule["type"] == "fleet_pattern":
        hits = [r for r in fleet_rows if r.get("pattern_events_7d")]
        if len(hits) >= rule.get("min_systems", 2):
            return 1.0, f"fleet pattern: {len(hits)} units with the same events"
        if bulletins:
            return 0.8, f"service bulletin {bulletins[0]['bulletin_id']} matches firmware {profile.get('firmware')}"
        return 0.3, "no fleet pattern"
    if rule["type"] == "age_band":
        age = profile.get("age_months") or 0
        inside = rule["lo"] <= age <= rule["hi"]
        return (rule["in"] if inside else rule["out"]), f"{rule.get('label', 'unit')} {age} months old" + (" (typical failure age)" if inside else "")
    if rule["type"] == "fixed":
        return rule["value"], rule.get("note", "")
    return 0.4, "no specific context"


def score(p):
    """p: the scoring payload (gridwise/tools.py score_causes). Returns {"causes": top 3, "all": every candidate, "decision"}.
    recent: problem-event counts per code in the last 30 min; a fresh burst outweighs a chronic background pattern."""
    codes, cases, recent = p["codes"], p["cases"], p.get("recent") or {}
    weights, labels, model = p["weights"], p["factor_labels"], p["model"]
    srules, crules = p.get("sensor_rules", {}), p.get("context_rules", {})
    issue_mps, issue_checks = p["issue"].get("operator"), p["issue"].get("checks", [])
    observed = set(codes)
    links = {}
    for r in model["indicates"]:
        links.setdefault(r["mode"], {})[r["code"]] = r["weight"]
    candidates = {m for m, cw in links.items() if observed & set(cw)} | {c["root_cause"] for c in cases[:3]}
    # a sensor drift can name a candidate before any code arrives (early warning from the Flink ML anomaly job)
    candidates |= {m for m in srules if p.get("trend") and (sensor_factor(m, p["trend"], srules)[0] or 0) >= 0.6}
    rows = []
    for m in sorted(candidates):
        cw = links.get(m, {})
        tot = sum(cw.values()) or 1.0
        sig = sum(w * min(1.0, codes.get(c, 0) / 3) for c, w in cw.items()) / tot
        sig = min(1.0, sig * 1.6)
        rtot = sum(n for c, n in recent.items() if any(c in lw for lw in links.values()))
        if rtot:
            share = sum(n for c, n in recent.items() if c in cw) / rtot
            sig = (1 - p["recent_share"]) * sig + p["recent_share"] * share
        sim = sum(c["score"] for c in cases if c["root_cause"] == m) / max(1e-6, sum(c["score"] for c in cases)) if cases else 0
        gp = next((r for r in p["paths"] if r["mode"] == m), None)
        graph_v = min(1.0, (len(gp["codes"]) / 2) if gp else 0)
        sens_v, sens_note = sensor_factor(m, p["trend"], srules)
        ctx_v, ctx_note = context_factor(m, p["profile"], p["fleet_rows"], p["bulletins"], crules)
        missing = sens_v is None
        values = {"signature": sig, "similar_cases": sim, "graph": graph_v, "sensor": sens_v if sens_v is not None else 0.3, "context": ctx_v}
        raw = sum(weights[k] * v for k, v in values.items()) - (0.05 if missing else 0)
        check_notes = []  # recorded troubleshooting checks move the score
        for ch in issue_checks:
            spec = model["checks"].get(ch["check_id"])
            if not spec or ch.get("result") not in ("pass", "fail"):
                continue
            if spec["confirms"] == m:
                raw = raw + 0.35 if ch["result"] == "fail" else raw * 0.4
                check_notes.append(f"{spec['name']}: {'problem found' if ch['result'] == 'fail' else 'nothing found'}")
            elif spec.get("rules_out") == m and ch["result"] == "fail":
                raw *= 0.5
                check_notes.append(f"{spec['name']} points elsewhere")
        for l in p["lessons"]:
            if l["status"] == "approved" and l["operator"] == issue_mps and m in l["covers"] and observed & set(l["covers"]):
                raw += 0.08
                check_notes.append(f"Lesson {l['lesson_id']} applies")
        rows.append({"mode": m, "name": model["modes"][m], "raw": round(max(0.01, raw), 3), "values": values,
                     "notes": {"sensor": sens_note, "context": ctx_note, "graph": f"{len(gp['codes'])} codes link here" if gp else "no graph path",
                               "signature": ", ".join(f"{c} x{codes[c]}" for c in cw if c in codes) or "no signature codes",
                               "similar_cases": f"{sum(1 for c in cases if c['root_cause'] == m)} of {len(cases)} similar cases"},
                     "checks": check_notes, "missing": ["sensor"] if missing else []})
    z = sum(r["raw"] * r["raw"] * r["raw"] for r in rows) or 1
    for r in rows:
        r["probability"] = round(r["raw"] * r["raw"] * r["raw"] / z, 3)
        r["confidence"] = calibrate(r["probability"], p["calibration"]["points"])
        r["contributions"] = [{"factor": f, "label": labels[f], "weight": weights[f], "value": round(v, 3),
                               "contribution": round(weights[f] * v, 3), "note": r["notes"][f]} for f, v in r["values"].items()]
        r["for"] = [c["note"] for c in sorted(r["contributions"], key=lambda c: -c["contribution"]) if c["value"] >= 0.5][:3] + r["checks"]
        r["against"] = [c["note"] for c in r["contributions"] if c["value"] < 0.3 and c["factor"] in ("signature", "sensor", "similar_cases")][:2]
    rows.sort(key=lambda r: -r["confidence"])
    top = rows[0]["confidence"] if rows else 0
    return {"causes": rows[:3], "all": rows, "threshold": p["threshold"], "calibration_version": p["calibration"]["version"],
            "decision": "route_to_engineer" if rows and top >= p["threshold"] else "escalate_l2"}


def score_json(payload):
    """JSON string in, JSON string out (UDF signature)."""
    return json.dumps(score(json.loads(payload)), ensure_ascii=False, separators=(",", ":"))
