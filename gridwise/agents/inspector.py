"""Visual Inspector: multimodal agent. A photo link arrives on inspection_photos (the image itself stays in object
storage); the agent sends the image to Claude vision together with the check's question, the reference description from
the troubleshooting guide and the device's live state, and publishes a proposed check result. A technician confirms or
rejects it with one tap; only confirmed results move the score.

Second use: a photo of an error screen on a machine without a log feed. The agent reads the codes off the screen and
publishes them as ordinary device events, so Sentinel and the whole pipeline run for that machine too."""
import json
import mimetypes
import re
from pathlib import Path
from urllib.parse import urlparse

import httpx

from .. import config, world
from ..llm import image_block, run, trace
from ..state import STATE
from ..world import iso
from .base import Agent

REFERENCE = {  # what "fail" looks like for photo-friendly checks (from the service guides, paraphrased)
    "CHK-01": "CCS2 connector face and cable: heat damage shows as brown or black discolouration around the large DC+ / DC- pins, "
              "pitted or blackened pin surfaces, melted or deformed plastic around a pin, soot streaks, or a cracked handle. "
              "A healthy connector has bright metal pins, uniformly coloured plastic and intact seals.",
    "CHK-03": "Cabinet fans and filters: failed cooling shows as clogged, dust-black filters, a stopped or broken fan, or heat marks.",
    "CHK-07": "Connector latch and lock actuator: a fault shows as a bent or broken latch, grit in the lock pin, or a missing pin.",
}

INSPECT_SYSTEM = """You are the Visual Inspector agent for EV charger field service. You look at a photo a technician took for a
specific troubleshooting check and decide whether it shows the fault the check looks for.
- result "fail" = the photo shows the problem (the check confirms the suspected cause); "pass" = the part looks healthy;
  "inconclusive" = the photo cannot answer the question (blurred, wrong part, too far away). Prefer inconclusive over guessing.
- Describe exactly what you see that supports the result, in one or two sentences a technician can verify.
- Mark the relevant areas with boxes in normalized coordinates (0-1, x/y = top-left corner).
- If the photo is synthetic or a stand-in part, still judge what it shows, and say so in the finding.
Finish by calling submit_finding."""
SUBMIT_FINDING = {"name": "submit_finding", "description": "Inspection result for the check.",
                  "input_schema": {"type": "object", "additionalProperties": False,
                                   "required": ["result", "finding", "confidence", "regions"],
                                   "properties": {"result": {"type": "string", "enum": ["fail", "pass", "inconclusive"]},
                                                  "finding": {"type": "string"}, "confidence": {"type": "number"},
                                                  "regions": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                                                                         "required": ["label", "x", "y", "w", "h"],
                                                                                         "properties": {"label": {"type": "string"}, "x": {"type": "number"},
                                                                                                        "y": {"type": "number"}, "w": {"type": "number"}, "h": {"type": "number"}}}}}}}

SCREEN_SYSTEM = """You read photos of EV charger display or service screens. Extract every error or warning code shown, with its
severity and message text exactly as displayed. Vendor error codes are UPPER_SNAKE_CASE names such as CONN_OVERTEMP_STOP; the screen
may also show the OCPP errorCode (e.g. HighTemperature). Report the vendor code. Also read the charger ID if visible. Do not invent codes that are not on the
screen. Finish by calling submit_screen_reading."""
SUBMIT_SCREEN = {"name": "submit_screen_reading", "description": "Codes read from the screen.",
                 "input_schema": {"type": "object", "additionalProperties": False, "required": ["system_id_seen", "codes", "note"],
                                  "properties": {"system_id_seen": {"type": "string"}, "note": {"type": "string"},
                                                 "codes": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                                                                      "required": ["code", "severity", "text"],
                                                                                      "properties": {"code": {"type": "string"}, "severity": {"type": "string"},
                                                                                                     "text": {"type": "string"}}}}}}}
CODE_RE = re.compile(r"^[A-Z][A-Z0-9_]{3,40}$")


def load_image(url: str) -> tuple[bytes, str]:
    """Photos live in object storage (here: runtime/uploads or assets/photos served by the app); fetch by link."""
    path = urlparse(url).path
    for prefix, root in (("/uploads/", config.UPLOADS), ("/assets/", config.ROOT / "assets")):
        if path.startswith(prefix):
            p = Path(root) / path[len(prefix):]
            if p.exists():
                return p.read_bytes(), mimetypes.guess_type(p.name)[0] or "image/png"
    r = httpx.get(url, timeout=20)
    r.raise_for_status()
    return r.content, r.headers.get("content-type", "image/jpeg").split(";")[0]


class Inspector(Agent):
    name = "inspector"
    topics = ["inspection_photos"]
    workers = 2

    def handle(self, topic, m):
        data, mt = load_image(m["url"])
        trace(self.name, m.get("case_id"), "photo_loaded", bytes=len(data), url=m["url"], kind=m.get("kind"))
        if m.get("kind") == "error_screen":
            return self.read_screen(m, data, mt)
        cid, chk = m["case_id"], world.CHECKS.get(m.get("check_id") or "", {})
        charger_id = m.get("charger_id") or (STATE.case(cid) or {}).get("charger_id")
        d = STATE.device(charger_id) if charger_id else {}
        text = json.dumps({"check": chk, "question": f"Does this photo show the fault that '{chk.get('name')}' looks for?",
                           "reference": REFERENCE.get(chk.get("check_id"), ""),
                           "device_live_state": {k: d.get(k) for k in ("charger_id", "model", "manufacturer", "sensor_summary", "problem_codes_24h")}},
                          default=str)
        final, _ = run(self.name, cid, INSPECT_SYSTEM, [image_block(data, mt), {"type": "text", "text": text}], [], SUBMIT_FINDING, max_turns=2)
        if not final:
            return
        self.publish("check_results", {"case_id": cid, "check_id": chk.get("check_id"), "ts": iso(), "result": final["result"],
                                       "status": "proposed", "source": "vision", "finding": final["finding"],
                                       "confidence": final["confidence"], "regions": final["regions"], "photo_id": m["photo_id"],
                                       "photo_url": m["url"], "model": config.MODELS[self.name]})

    def read_screen(self, m, data, mt):
        final, _ = run(self.name, m.get("case_id"), SCREEN_SYSTEM, [image_block(data, mt), {"type": "text", "text": "Read this screen."}],
                       [], SUBMIT_SCREEN, max_turns=2)
        if not final:
            return
        charger_id = m.get("charger_id") if m.get("charger_id") in world.SYSTEMS else final.get("system_id_seen")
        if charger_id not in world.SYSTEMS:
            trace(self.name, None, "screen_unmatched", seen=final.get("system_id_seen"))
            return
        s = world.SYSTEMS[charger_id]
        n = 0
        for c in final["codes"]:
            code = c["code"].strip().upper()
            if not CODE_RE.match(code) or code not in world.KB:  # only codes the knowledge base knows become events
                continue
            kb = world.KB.get(code, {})
            sev = kb.get("severity") or ("Error" if "err" in c["severity"].lower() else "Warning")
            self.publish("device_events", {"charger_id": charger_id, "operator": s["operator"], "ts": iso(), "code": code, "severity": sev,
                                           "subsystem": kb.get("subsystem", "screen"), "evt_text": c["text"][:300], "source": "screen_photo",
                                           "photo_id": m["photo_id"]})
            n += 1
        trace(self.name, None, "screen_read", charger_id=charger_id, codes=[c["code"] for c in final["codes"]], published=n, note=final.get("note", ""))
