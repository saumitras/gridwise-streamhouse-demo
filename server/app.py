"""The app process (APP_NAME, default GridWise) on Confluent Streamhouse.

Starts the bus, the live-state materializer, the agents hosted here, the fleet simulator and the MCP server, and serves
the operations dashboard (live stream over SSE). Engineers' actions in the dashboard are events on topics too.
Run:  .venv/bin/python -m server.app
"""
import asyncio
import json
import logging
import time
import uuid
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from gridwise import bus as busmod
from gridwise import config, lightning, mcp_server, simulator, world
from gridwise.agents.bridge import AnomalyWatch, FlinkBridge
from gridwise.agents.recovery import FleetState, Recovery
from gridwise.agents.diagnosis import Critic, Diagnosis
from gridwise.agents.inspector import Inspector
from gridwise.agents.ops import Dispatch, FleetWatch, Learning, Parts
from gridwise.agents.sentinel import Sentinel
from gridwise.state import STATE
from gridwise.topics import TOPICS
from gridwise.world import iso

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("gridwise.app")

app = FastAPI(title=f"{config.APP_NAME} on Streamhouse")
BUS = busmod.get()
FLEET_STATE, RECOVERY = FleetState(), Recovery()
AGENTS = [Sentinel(), AnomalyWatch(), Diagnosis(), Critic(), Dispatch(), Parts(), FleetWatch(), Inspector(), Learning(), FLEET_STATE, RECOVERY]
BRIDGE = FlinkBridge()
SIM = simulator.get()
CLIENTS: set[asyncio.Queue] = set()
LOOP: asyncio.AbstractEventLoop | None = None
STARTED = time.time()


def _fanout(topic: str, m: dict):
    if LOOP is None or not CLIENTS:
        return
    payload = json.dumps({"topic": topic, "m": m}, default=str)
    for q in list(CLIENTS):
        LOOP.call_soon_threadsafe(_put, q, payload)


def _put(q, payload):
    if q.qsize() < 2000:
        q.put_nowait(payload)


@app.on_event("startup")
async def startup():
    global LOOP
    LOOP = asyncio.get_running_loop()
    topics = BUS.ensure_topics()
    log.info("topics: %s", topics)
    # live state: compacted tables from the beginning, streams from now
    TABLES = ["parts_inventory", "engineer_roster", "lessons", "bay_state", "charger_status"]   # compacted: read the latest value per key
    BUS.subscribe("state-tables", TABLES, STATE.apply, from_beginning=True)
    from gridwise.topics import FLINK_OWNED
    BUS.subscribe("state-streams", [t for t in TOPICS if t not in TABLES and t not in FLINK_OWNED], STATE.apply)
    BUS.subscribe("state-anomalies", ["anomalies"], STATE.apply)  # Flink-owned, but the dashboard shows it
    BUS.tap(_fanout)
    for a in AGENTS:
        a.start()
    BRIDGE.start()
    await asyncio.sleep(1.0 if config.BUS == "kafka" else 0)
    SIM.seed()
    from gridwise import network
    FLEET_STATE.seed()
    await asyncio.sleep(1.5 if config.BUS == "kafka" else 0)
    network.get().seed()
    if config.env("SIM", "on") == "on":
        SIM.start()
        network.get().start()
    mcp_server.start(int(config.env("MCP_PORT", "8765")))
    lightning.start_poller()


# ------------------------------------------------------------------ pages and files
WEB = config.ROOT / "web"
app.mount("/web", StaticFiles(directory=WEB), name="web")
app.mount("/assets", StaticFiles(directory=config.ROOT / "assets"), name="assets")
app.mount("/uploads", StaticFiles(directory=config.UPLOADS), name="uploads")


DIST = config.ROOT / "frontend" / "dist"


NO_CACHE = {"Cache-Control": "no-cache"}   # always revalidate the page, so a redeploy's new chunk names are picked up


def page(f):
    return FileResponse(f, headers=NO_CACHE)


@app.get("/")
def index():
    """The enterprise console (frontend/, React) when built; otherwise the classic dashboard."""
    return page(DIST / "index.html" if (DIST / "index.html").exists() else WEB / "index.html")


@app.get("/classic")
def classic():
    return page(WEB / "index.html")


@app.get("/explorer")
def explorer_page():
    return page(WEB / "explorer.html")


# ------------------------------------------------------------------ read side
@app.get("/api/meta")
def meta():
    samples = sorted(p.name for p in (config.ROOT / "assets" / "photos").glob("*") if p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"))
    return {"app_name": config.APP_NAME, "domain": world.DOMAIN, "sensors": world.SENSORS,
            "bus": {"kind": BUS.kind, "label": BUS.label, **BUS.health()},
            "lightning": {"enabled": lightning.enabled(), **lightning.STATS},
            "calibration_table": world.CALIBRATION,
            "agents": [{"name": a.name, "runtime": config.AGENT_RUNTIME[a.name], "model": config.MODELS[a.name] if a.llm else "deterministic",
                        "topics": a.topics, "handled": a.handled, "busy": a.busy} for a in AGENTS],
            "scenarios": {k: {"label": v["label"], "expect": v["expect"]} for k, v in simulator.SCENARIOS.items()},
            "systems": [world.system_card(s) for s in world.SYSTEMS], "tenants": world.TENANTS,
            "modes": {k: v["name"] for k, v in world.MODES.items()}, "checks": world.CHECKS, "kb": world.KB,
            "people": {k: {"name": v["name"], "role": v["role"]} for k, v in world.PEOPLE.items()},
            "parts": world.PARTS, "samples": samples, "uptime_s": int(time.time() - STARTED),
            "topics": {k: {"desc": v[3], "compacted": v[2], "columns": list(v[1])} for k, v in TOPICS.items()},
            "topic_prefix": config.TOPIC_PREFIX, "threshold": world.THRESHOLD, "calibration": world.CALIBRATION.get("version")}


@app.get("/api/state")
def state():
    return STATE.snapshot()


@app.get("/api/case/{case_id}")
def case(case_id: str):
    c = STATE.case(case_id)
    if not c:
        raise HTTPException(404)
    return {**c, "traces": [t for t in STATE.traces if t.get("case_id") == case_id]}


@app.get("/api/stream")
async def stream(request: Request):
    q: asyncio.Queue = asyncio.Queue()
    CLIENTS.add(q)

    async def gen():
        try:
            yield "retry: 2000\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    item = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {item}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            CLIENTS.discard(q)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ------------------------------------------------------------------ write side: every action is an event on a topic
@app.post("/api/inject")
async def inject(body: dict):
    sc = body.get("scenario")
    if sc not in simulator.SCENARIOS:
        raise HTTPException(400, "unknown scenario")
    return SIM.inject(sc)


@app.post("/api/photo")
async def photo(case_id: str = Form(""), check_id: str = Form(""), kind: str = Form("inspection"), charger_id: str = Form(""),
                sample: str = Form(""), file: UploadFile | None = File(None)):
    pid = "PH-" + uuid.uuid4().hex[:8]
    if sample:
        p = config.ROOT / "assets" / "photos" / Path(sample).name
        if not p.exists():
            raise HTTPException(404, "no such sample")
        url = f"{config.PUBLIC_BASE_URL}/assets/photos/{p.name}"
    elif file is not None:
        ext = Path(file.filename or "photo.jpg").suffix.lower() or ".jpg"
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            raise HTTPException(400, "image files only")
        data = await file.read()
        if len(data) > 8 * 1024 * 1024:
            raise HTTPException(413, "max 8 MB")
        (config.UPLOADS / f"{pid}{ext}").write_bytes(data)
        url = f"{config.PUBLIC_BASE_URL}/uploads/{pid}{ext}"
    else:
        raise HTTPException(400, "file or sample required")
    if kind == "inspection" and not STATE.case(case_id):
        raise HTTPException(404, "unknown case")
    msg = {"photo_id": pid, "case_id": case_id or None, "check_id": check_id or None, "charger_id": charger_id or (STATE.case(case_id) or {}).get("charger_id"),
           "ts": iso(), "url": url, "kind": kind, "taken_by": "technician"}
    BUS.publish("inspection_photos", msg)
    return msg


@app.post("/api/check/{case_id}")
async def check_decision(case_id: str, body: dict):
    c = STATE.case(case_id)
    if not c:
        raise HTTPException(404)
    prop = next((x for x in reversed(c["checks"]) if x.get("photo_id") == body.get("photo_id") or
                 (not body.get("photo_id") and x.get("check_id") == body.get("check_id"))), None)
    decision = body.get("decision")
    if prop:
        res = {**prop, "ts": iso(), "status": "confirmed" if decision == "confirm" else "rejected", "confirmed_by": body.get("by", "engineer")}
    else:  # engineer records a check result by hand
        res = {"case_id": case_id, "check_id": body["check_id"], "ts": iso(), "result": body.get("result", "fail"), "status": "confirmed",
               "source": "engineer", "finding": body.get("finding", "")}
    BUS.publish("check_results", res)
    return res


@app.post("/api/workorder/{case_id}/{wo_id}")
async def wo_action(case_id: str, wo_id: str, body: dict):
    c = STATE.case(case_id)
    wo = next((w for w in (c or {}).get("work_orders", []) if w["wo_id"] == wo_id), None)
    if not wo:
        raise HTTPException(404)
    m = {**wo, "ts": iso(), "status": body.get("status", "accepted")}
    BUS.publish("work_orders", m)
    return m


@app.post("/api/resolve/{case_id}")
async def resolve(case_id: str, body: dict):
    c = STATE.case(case_id)
    if not c:
        raise HTTPException(404)
    mode = body.get("root_cause") or (c["diagnoses"][-1]["top_mode"] if c["diagnoses"] else None)
    m = {"case_id": case_id, "ts": iso(), "root_cause": mode, "fix": body.get("fix") or world.FIXES.get(mode, {}).get("fix", ""),
         "notes": body.get("notes", ""), "engineer": body.get("engineer", "")}
    BUS.publish("resolutions", m)
    for w in c["work_orders"]:
        if w.get("status") in ("proposed", "accepted"):
            BUS.publish("work_orders", {**w, "ts": iso(), "status": "done"})
    return m


@app.post("/api/lesson/{lesson_id}")
async def lesson(lesson_id: str, body: dict):
    lsn = STATE.lessons.get(lesson_id)
    if not lsn:
        raise HTTPException(404)
    m = {**lsn, "ts": iso(), "status": body.get("status", "approved"), "approved_by": body.get("by", "senior engineer")}
    BUS.publish("lessons", m)
    return m


from server.explorer import CONTEXT as EXPLORER_CONTEXT  # noqa: E402
from server.explorer import router as explorer_router  # noqa: E402

EXPLORER_CONTEXT.update(agents=AGENTS, bridge=BRIDGE)
app.include_router(explorer_router)
from server.streamhouse import router as streamhouse_router  # noqa: E402
app.include_router(streamhouse_router)
from server.platform import CONTEXT as PLATFORM_CONTEXT  # noqa: E402
from server.platform import router as platform_router  # noqa: E402
PLATFORM_CONTEXT.update(agents=AGENTS, bus=BUS, sim=SIM)
app.include_router(platform_router)

if (DIST / "static").exists():
    app.mount("/static", StaticFiles(directory=DIST / "static"), name="console-static")


@app.get("/{path:path}", include_in_schema=False)
def spa(path: str):
    """SPA fallback for the console's client-side routes (registered last, after every API route)."""
    if path.startswith(("api/", "assets/", "uploads/", "web/", "static/")):
        from fastapi import HTTPException
        raise HTTPException(404)
    f = DIST / path
    if f.is_file() and DIST in f.resolve().parents:
        return FileResponse(f)
    return page(DIST / "index.html" if (DIST / "index.html").exists() else WEB / "index.html")


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=config.PORT, log_level="warning")
