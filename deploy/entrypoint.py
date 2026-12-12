"""Container entrypoint. Every step must succeed, or the container exits non-zero with the reason.

  python -m deploy.entrypoint bootstrap   wait for the new API keys, create topics + schemas, seed the case history (once)
  python -m deploy.entrypoint serve       quick tunnel for the MCP server, start the app, deploy Flink, turn on Lightning Tables

On SIGTERM (docker stop) it stops this app's Flink statements, so they stop using CFUs; the next `serve` resumes them.
Settings come from the environment (--env-file .gridwise/cloud.env). Secrets are never printed.
"""
import json
import os
import re
import signal
import subprocess
import sys
import time

import httpx

REQUIRED = ["ANTHROPIC_API_KEY", "CONFLUENT_ORG_ID", "CONFLUENT_ENV_ID", "FLINK_ENV_NAME", "KAFKA_CLUSTER_ID", "KAFKA_CLUSTER_NAME",
            "KAFKA_BOOTSTRAP", "KAFKA_API_KEY", "KAFKA_API_SECRET", "SCHEMA_REGISTRY_URL", "SCHEMA_REGISTRY_API_KEY",
            "SCHEMA_REGISTRY_API_SECRET", "FLINK_COMPUTE_POOL", "FLINK_REST", "FLINK_API_KEY", "FLINK_API_SECRET",
            "LIGHTNING_SQL_URL", "LIGHTNING_API_KEY", "LIGHTNING_API_SECRET", "RTCE_MCP_URL", "MCP_TOKEN"]
PORT, MCP_PORT = int(os.environ.get("PORT", "8088")), int(os.environ.get("MCP_PORT", "8765"))
P = os.environ.get("TOPIC_PREFIX", "ev.")
NP = P.strip(".").replace(".", "_") or "app"
LIGHTNING_TOPICS = ["device_state", "site_availability", "driver_risk", "bay_state", "reservations", "driver_offers", "charger_status",
                    "sites", "cases", "work_orders", "device_events", "anomalies", "parts_inventory", "engineer_roster"]
JOB_PHASES = ("RUNNING", "PENDING", "STOPPED", "STOPPING", "FAILED", "FAILING", "DEGRADED")
CHILDREN: list[subprocess.Popen] = []


class Fail(Exception):
    def __init__(self, step: str, detail: str, hint: str = ""):
        super().__init__(step)
        self.step, self.detail, self.hint = step, detail, hint


def log(msg: str) -> None:
    print(f"[gridwise] {msg}", flush=True)


def check_env(anthropic: bool = True) -> None:
    missing = [k for k in REQUIRED if not os.environ.get(k) and (anthropic or k != "ANTHROPIC_API_KEY")]
    if missing:
        raise Fail("Settings", "missing: " + ", ".join(missing), "Run ./gridwise.sh up, which writes .gridwise/cloud.env.")


def retry(step: str, fn, seconds: int, every: float = 5.0, hint: str = ""):
    """Call fn until it returns without raising, for up to `seconds` (new API keys can take a minute or two to work)."""
    end, last = time.time() + seconds, None
    while time.time() < end:
        try:
            return fn()
        except Fail:
            raise
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(every)
    raise Fail(step, f"{type(last).__name__}: {str(last)[:400]}", hint)


# ------------------------------------------------------------------ bootstrap: topics, schemas, seed
LIGHTNING_HINT = ("Lightning Tables (the Real-Time Context Engine) must be available to this Confluent organization in this region, "
                  "and the Global API key must be able to use them.")


def lightning_access() -> None:
    """Prove Lightning Tables work before starting the app: turn one on (ev.sites) and query it.
    A new organization answers FE_CUSTOMER_NOT_FOUND until its first Lightning Table exists; that clears within a minute or so."""
    from gridwise import config
    auth = (config.env("LIGHTNING_API_KEY"), config.env("LIGHTNING_API_SECRET"))
    env_id, lkc = config.CONFLUENT_ENV_ID, config.env("KAFKA_CLUSTER_ID")
    api = "https://api.confluent.cloud/rtce/v1/rtce-topics"
    r = httpx.get(api, params={"environment": env_id, "spec.kafka_cluster": lkc}, auth=auth, timeout=20)
    if r.status_code >= 300:
        raise Fail("Lightning Tables", f"listing Lightning Tables: HTTP {r.status_code} {r.text[:300]}", LIGHTNING_HINT)
    if f"{P}sites" not in {t.get("spec", {}).get("topic_name") for t in r.json().get("data", [])}:
        r = httpx.post(api, auth=auth, timeout=30, json={"spec": {
            "cloud": "AWS", "region": config.env("CLOUD_REGION", "ap-south-1"), "topic_name": f"{P}sites", "description": "GridWise sites",
            "environment": {"id": env_id}, "kafka_cluster": {"id": lkc}}})
        if r.status_code >= 300 and r.status_code != 409:
            raise Fail("Lightning Tables", f"turning on {P}sites: HTTP {r.status_code} {r.text[:300]}", LIGHTNING_HINT)
    log("waiting for the first Lightning Table to answer (about a minute on a new organization)")

    def query():
        q = httpx.post(config.env("LIGHTNING_SQL_URL"), auth=auth, timeout=20,
                       json={"catalog_name": env_id, "database_name": lkc, "query": f"SELECT site_id FROM `{P}sites` LIMIT 1",
                             "options": {"max_result_rows": 1}})
        if q.status_code in (401, 403):
            raise Fail("Lightning Tables", f"query: HTTP {q.status_code} {q.text[:200]}", LIGHTNING_HINT)
        if q.status_code != 200 and "DP_TABLE_NOT_AVAILABLE" not in q.text:   # that one means: enabled, no data yet
            raise RuntimeError(q.text[:200])
    retry("Lightning Tables", query, 300, every=10, hint=LIGHTNING_HINT)
    log("✓ Lightning Tables answer queries")


def bootstrap() -> None:
    check_env(anthropic=False)
    from confluent_kafka.admin import AdminClient

    from gridwise import bus
    from gridwise.topics import FLINK_OWNED, TOPICS, topic
    b = bus.get()
    admin = AdminClient(b.base)
    log("connecting to Kafka (a new API key can take a minute or two to start working)")
    retry("Kafka connection", lambda: admin.list_topics(timeout=10), 300,
          hint="Check the cluster in the Confluent Cloud console; re-run ./gridwise.sh up to recreate the keys.")
    log("connecting to Schema Registry")
    retry("Schema Registry connection", lambda: b.sr.get_subjects(), 300)
    want = {topic(n) for n in TOPICS if n not in FLINK_OWNED}

    def topics_ready():
        b.ensure_topics()
        have = set(admin.list_topics(timeout=15).topics)
        subjects = set(b.sr.get_subjects())
        miss = sorted(want - have) + sorted(f"{t}-value" for t in want if f"{t}-value" not in subjects)
        if miss:
            raise RuntimeError("not created yet: " + ", ".join(miss[:8]))
    retry("Create topics and schemas", topics_ready, 180, every=10,
          hint="Your Kafka API key needs permission to create topics (it is created for your user, which normally has it).")
    log(f"✓ {len(want)} topics and their JSON schemas")
    lightning_access()

    from confluent_kafka import Consumer, TopicPartition
    c = Consumer({**b.base, "group.id": f"gridwise-seedcheck-{os.getpid()}", "enable.auto.commit": False})
    lo, hi = c.get_watermark_offsets(TopicPartition(topic("case_history"), 0), timeout=15)
    c.close()
    if hi > lo:
        log(f"✓ case history already seeded ({hi - lo} records)")
    else:
        from scripts.seed_history import rows
        rs = rows()
        for r in rs:
            b.publish("case_history", r)
        if b.producer.flush(30) != 0 or b.errors:
            raise Fail("Seed case history", "not every record was delivered")
        log(f"✓ seeded {len(rs)} resolved cases into {topic('case_history')}")


# ------------------------------------------------------------------ Flink
def flink_base() -> tuple[str, tuple]:
    from gridwise import config
    return (f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements",
            (config.FLINK_API_KEY, config.FLINK_API_SECRET))


def statements() -> list[dict]:
    base, auth = flink_base()
    out, url, params = [], base, {"page_size": 100}
    while url:
        r = httpx.get(url, auth=auth, params=params, timeout=30)
        if r.status_code == 401:
            raise Fail("Flink API", "HTTP 401: the Flink API key was not accepted", "Re-run ./gridwise.sh up to recreate it.")
        r.raise_for_status()
        j = r.json()
        out += [s for s in j.get("data", []) if s["name"].startswith(f"{NP}-")]
        url, params = (j.get("metadata") or {}).get("next") or None, None
    return out


def is_job(s: dict) -> bool:
    sql = "\n".join(l for l in s["spec"].get("statement", "").splitlines() if not l.strip().startswith("--")).lstrip().upper()
    return sql.startswith("INSERT") or "MATERIALIZED TABLE" in sql[:60]


def base_name(name: str) -> str:
    return re.sub(r"-\d+$", "", name)


def run_sql(sql: str) -> list:
    """One short statement (SHOW/DROP); returns result rows. Raises Fail when Flink rejects it."""
    from gridwise import config
    base, auth = flink_base()
    name = f"{NP}-adhoc-{int(time.time() * 1000) % 10**9}"
    body = {"name": name, "spec": {"statement": sql, "compute_pool_id": config.FLINK_COMPUTE_POOL,
            "properties": {"sql.current-catalog": config.env("FLINK_ENV_NAME"), "sql.current-database": config.KAFKA_CLUSTER_NAME}}}
    r = httpx.post(base, json=body, auth=auth, timeout=30)
    if r.status_code >= 300:
        raise Fail("Flink SQL", f"{sql} -> HTTP {r.status_code} {r.text[:300]}")
    st = {}
    for _ in range(90):
        st = httpx.get(f"{base}/{name}", auth=auth, timeout=30).json().get("status", {})
        if st.get("phase") in ("COMPLETED", "FAILED", "RUNNING"):
            break
        time.sleep(1)
    rows = []
    if st.get("phase") in ("COMPLETED", "RUNNING"):
        res = httpx.get(f"{base}/{name}/results", auth=auth, timeout=30).json()
        rows = [x.get("row") for x in ((res.get("results") or {}).get("data") or [])]
    httpx.delete(f"{base}/{name}", auth=auth, timeout=30)
    if st.get("phase") != "COMPLETED" and st.get("phase") != "RUNNING":
        raise Fail("Flink SQL", f"{sql} -> {st.get('phase')}: {st.get('detail', '')[:300]}")
    return rows


def materialized_tables() -> list[dict]:
    from gridwise import config
    url = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/materialized-tables"
    r = httpx.get(url, auth=flink_base()[1], timeout=30)
    r.raise_for_status()
    return [m for m in r.json().get("data", []) if m["name"].startswith(P)]


def set_mt_stopped(m: dict, stopped: bool) -> None:
    """Materialized tables run as background jobs, not statements: pause/resume them through their own API (a PUT)."""
    if m["spec"].get("stopped") == stopped:
        return
    body = {k: m[k] for k in ("api_version", "kind", "name", "organization_id", "environment_id", "metadata") if k in m}
    body["spec"] = dict(m["spec"], stopped=stopped)
    r = httpx.put(m["metadata"]["self"], json=body, auth=flink_base()[1], timeout=30)
    if r.status_code >= 300:
        raise Fail("Materialized table", f"{'stop' if stopped else 'resume'} {m['name']}: HTTP {r.status_code} {r.text[:300]}")
    log(f"{'stopped' if stopped else '✓ resumed'} materialized table {m['name']}")


def mt_statement(table: str) -> str:
    return f"{NP}-" + table[len(P):].replace("_", "-")     # ev.site_availability -> ev-site-availability (flink_deploy's name)


def deploy_flink() -> None:
    """Fresh environment: create everything. Restart: resume the stopped jobs, and rebuild only what points at the old tunnel URL."""
    from scripts import flink_deploy
    base, auth = flink_base()
    existing = statements()
    # finished DDL statements are history; remove them so the list stays short
    for s in existing:
        if not is_job(s) and s["status"].get("phase") in ("COMPLETED", "FAILED"):
            httpx.delete(f"{base}/{s['name']}", auth=auth, timeout=30)
    jobs = [s for s in existing if is_job(s) and s["status"].get("phase") in JOB_PHASES]
    if jobs:
        log(f"restart: {len(jobs)} Flink jobs from an earlier run")
        # the drafter and critic reach this app's MCP server through the tunnel, whose URL is new on every start
        for s in jobs:
            if base_name(s["name"]) in (f"{NP}-drafter-job", f"{NP}-critic-job") or s["status"].get("phase") in ("FAILED", "FAILING"):
                httpx.delete(f"{base}/{s['name']}", auth=auth, timeout=30)
        for stmt in (f"DROP AGENT IF EXISTS `{NP}_drafter`", f"DROP AGENT IF EXISTS `{NP}_critic`", f"DROP TOOL IF EXISTS `{NP}_tools`"):
            run_sql(stmt)
        if any(f"{NP}_mcp" in json.dumps(r) for r in run_sql("SHOW CONNECTIONS")):
            run_sql(f"DROP CONNECTION `{NP}_mcp`")
        for s in jobs:
            if s["status"].get("phase") in ("STOPPED", "STOPPING") and base_name(s["name"]) not in (f"{NP}-drafter-job", f"{NP}-critic-job"):
                r = httpx.patch(f"{base}/{s['name']}", auth=auth, timeout=30, headers={"content-type": "application/json-patch+json"},
                                json=[{"op": "replace", "path": "/spec/stopped", "value": False}])
                if r.status_code >= 300:
                    raise Fail("Resume Flink job", f"{s['name']}: HTTP {r.status_code} {r.text[:300]}")
                log(f"✓ resumed {s['name']}")
    live = {base_name(s["name"]) for s in statements() if is_job(s) and s["status"].get("phase") in ("RUNNING", "PENDING", "STOPPED")}
    for m in materialized_tables():   # an existing materialized table keeps its state: resume it instead of re-creating it
        set_mt_stopped(m, False)
        live.add(mt_statement(m["name"]))
    log("deploying Flink SQL, Flink ML and Streaming Agents (groups 10-50)")
    if not flink_deploy.apply([], skip=live):
        raise Fail("Flink deploy", "a Flink statement failed (its error is printed above)",
                   "Streaming Agents, Flink ML and materialized tables must be available to your organization in this region.")


def stop_flink() -> None:
    try:
        base, auth = flink_base()
        for s in statements():
            if s["status"].get("phase") in ("RUNNING", "PENDING"):
                httpx.patch(f"{base}/{s['name']}", auth=auth, timeout=20, headers={"content-type": "application/json-patch+json"},
                            json=[{"op": "replace", "path": "/spec/stopped", "value": True}])
                log(f"stopped {s['name']}")
        for m in materialized_tables():
            set_mt_stopped(m, True)
    except Exception as e:  # noqa: BLE001
        log(f"could not stop the Flink statements: {e}. Stop them in the Confluent Cloud console to stop CFU charges.")


# ------------------------------------------------------------------ Lightning Tables
def lightning() -> None:
    from gridwise import config
    api = "https://api.confluent.cloud/rtce/v1/rtce-topics"
    auth = (config.env("LIGHTNING_API_KEY"), config.env("LIGHTNING_API_SECRET"))
    env_id, lkc = config.CONFLUENT_ENV_ID, config.env("KAFKA_CLUSTER_ID")

    def listing():
        r = httpx.get(api, params={"environment": env_id, "spec.kafka_cluster": lkc}, auth=auth, timeout=20)
        if r.status_code in (401, 403):
            raise Fail("Lightning Tables", f"HTTP {r.status_code}: {r.text[:300]}",
                       "The Global API key needs access, and Lightning Tables (Real-Time Context Engine) must be enabled for your organization.")
        r.raise_for_status()
        return {t.get("spec", {}).get("topic_name") for t in r.json().get("data", [])}
    have = retry("Lightning Tables", listing, 120)
    for n in LIGHTNING_TOPICS:
        t = f"{P}{n}"
        if t in have:
            continue
        body = {"spec": {"cloud": "AWS", "region": config.env("CLOUD_REGION", "ap-south-1"), "topic_name": t, "description": f"GridWise {n}",
                         "environment": {"id": env_id}, "kafka_cluster": {"id": lkc}}}

        def enable(body=body):
            r = httpx.post(api, json=body, auth=auth, timeout=30)
            if r.status_code in (400, 404) and "not found" in r.text.lower():
                raise RuntimeError(r.text[:200])   # a Flink-created topic may appear a few seconds late
            if r.status_code >= 300 and r.status_code != 409:
                raise Fail("Lightning Tables", f"{t}: HTTP {r.status_code} {r.text[:300]}",
                           "Lightning Tables (Real-Time Context Engine) must be enabled for your organization in this region.")
        retry(f"Lightning Table {t}", enable, 120)
        time.sleep(0.5)
    log(f"✓ Lightning Tables on {len(LIGHTNING_TOPICS)} topics")


# ------------------------------------------------------------------ tunnel and app
def start_tunnel() -> str:
    log("starting a Cloudflare quick tunnel for the MCP server (Streaming Agents call it from Confluent Cloud)")
    p = subprocess.Popen(["cloudflared", "tunnel", "--no-autoupdate", "--metrics", "127.0.0.1:20241", "--url", f"http://127.0.0.1:{MCP_PORT}"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    CHILDREN.append(p)

    def host():
        if p.poll() is not None:
            raise Fail("Tunnel", "cloudflared exited", "Outbound HTTPS to trycloudflare.com must be allowed on this network.")
        h = httpx.get("http://127.0.0.1:20241/quicktunnel", timeout=3).json().get("hostname")
        if not h:
            raise RuntimeError("no hostname yet")
        return h
    h = retry("Tunnel", host, 60, every=1, hint="Outbound HTTPS to trycloudflare.com must be allowed on this network.")
    return f"https://{h}"


def wait_public(url: str) -> None:
    """An MCP initialize call through the tunnel: proves DNS, the tunnel, the bearer token and the MCP server all work."""
    body = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "gridwise-check", "version": "1"}}}
    headers = {"Authorization": f"Bearer {os.environ['MCP_TOKEN']}", "Accept": "application/json, text/event-stream"}

    def ok():
        with httpx.stream("POST", f"{url}/mcp", json=body, headers=headers, timeout=15) as r:
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}")
    retry("Tunnel reachability", ok, 120, every=3, hint="The quick tunnel URL did not become reachable; try again in a minute.")
    log(f"✓ MCP server reachable at {url}/mcp")


def start_app(env: dict) -> subprocess.Popen:
    log("starting GridWise (agents, simulator, console)")
    p = subprocess.Popen([sys.executable, "-m", "server.app"], env=env)
    CHILDREN.append(p)

    def up():
        if p.poll() is not None:
            raise Fail("App start", f"the app exited with code {p.returncode} (its log is above)")
        httpx.get(f"http://127.0.0.1:{PORT}/api/meta", timeout=3).raise_for_status()
        httpx.get(f"http://127.0.0.1:{MCP_PORT}/mcp", timeout=3)
    retry("App start", up, 180, every=2)
    log("✓ app is answering")
    return p


def shutdown(code: int) -> None:
    for p in CHILDREN:
        if p.poll() is None:
            p.terminate()
    for p in CHILDREN:
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()
    sys.exit(code)


def serve() -> None:
    check_env()
    stopping = {"flag": False}

    def on_term(*_):
        if stopping["flag"]:
            return
        stopping["flag"] = True
        log("stopping: pausing this app's Flink statements so they stop using CFUs")
        stop_flink()
        shutdown(0)
    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)

    public = start_tunnel()
    os.environ["MCP_PUBLIC_URL"] = public
    os.environ.setdefault("RUN_ID", f"gw{int(time.time())}")   # fresh consumer groups each start
    app = start_app(dict(os.environ))
    wait_public(public)
    try:
        deploy_flink()
        lightning()
    except Fail:
        stop_flink()
        raise
    log("=" * 60)
    log(f"READY  GridWise is up at {os.environ.get('PUBLIC_URL') or 'http://localhost:' + str(os.environ.get('HOST_PORT', PORT))}")
    log("=" * 60)
    code = app.wait()
    if not stopping["flag"]:
        log(f"the app exited with code {code}")
        stop_flink()
        shutdown(code or 1)


if __name__ == "__main__":
    sys.path.insert(0, os.getcwd())
    cmd = sys.argv[1] if len(sys.argv) > 1 else "serve"
    fn = {"bootstrap": bootstrap, "serve": serve, "stop-flink": stop_flink}.get(cmd)
    if not fn:
        print(__doc__)
        sys.exit(2)
    try:
        fn()
    except Fail as f:
        log(f"✗ {f.step} failed: {f.detail}")
        if f.hint:
            log(f"  → {f.hint}")
        if cmd == "serve":
            shutdown(1)
        sys.exit(1)
