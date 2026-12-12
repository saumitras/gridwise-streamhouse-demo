"""Publish the 110 resolved historical cases to <prefix>case_history (once), with what was predicted at the time and what was true.

The predictions follow the cal-v3 calibration, but the measured accuracy is a little lower in the middle band (the model was
over-confident there). That gap is what /api/history finds in the Iceberg table (Tableflow) and what recalibration fixes.
  .venv/bin/python -m scripts.seed_history
"""
import random
import time
from collections import defaultdict
from datetime import timedelta

from gridwise import bus, world
from gridwise.world import parse

TRUE_ACC = [(0.0, 0.0), (0.4, 0.33), (0.6, 0.5), (0.8, 0.71), (0.9, 0.84), (1.0, 0.92)]  # measured accuracy by predicted confidence


def interp(x, pts):
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x0 <= x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return pts[-1][1]


def rows():
    rng = random.Random(42)
    modes = list(world.MODES)
    out = []
    for c in [x for x in world.CASE_LIBRARY if str(x.get("case_id", "")).startswith("RC-")]:
        conf = round(rng.uniform(0.38, 0.97), 3)
        out.append({"case_id": c["case_id"], "charger_id": c["charger_id"], "operator": c["operator"], "manufacturer": c.get("manufacturer"),
                    "root_cause": c["root_cause"], "predicted_confidence": conf, "labor_hours": c.get("labor_hours"),
                    "downtime_hours": round(c.get("labor_hours", 2) + rng.uniform(6, 40), 1), "first_time_fix": rng.random() < 0.68,
                    "parts": ",".join(c.get("parts") or []), "resolved_at": c["resolved_at"]})
    by_bucket = defaultdict(list)  # stratify so each confidence band hits its measured accuracy exactly
    for r in out:
        by_bucket[min(4, int(r["predicted_confidence"] * 10) // 2)].append(r)
    for rs in by_bucket.values():
        acc = interp(sum(r["predicted_confidence"] for r in rs) / len(rs), TRUE_ACC)
        k = round(acc * len(rs))
        rng.shuffle(rs)
        for i, r in enumerate(rs):
            r["correct"] = i < k
            r["predicted_mode"] = r["root_cause"] if r["correct"] else rng.choice([m for m in modes if m != r["root_cause"]])
    return out


if __name__ == "__main__":
    b = bus.get()
    b.ensure_topics()
    rs = rows()
    for r in rs:
        b.publish("case_history", r)
    getattr(getattr(b, "producer", None), "flush", lambda *a: None)(15)
    print(f"published {len(rs)} rows to case_history; accuracy {sum(r['correct'] for r in rs) / len(rs):.0%}")
