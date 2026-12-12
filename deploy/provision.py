"""Create (or find) this laptop's GridWise resources in Confluent Cloud with the Confluent CLI, and write them to .gridwise/cloud.env.

Runs on the host, standard library only, called by ./gridwise.sh:
  python3 deploy/provision.py up         environment, Standard Kafka cluster, Schema Registry, Flink pool, API keys
  python3 deploy/provision.py tableflow  turn on Tableflow (Iceberg) for the history topics (after the topics exist)
  python3 deploy/provision.py status     show what exists
  python3 deploy/provision.py destroy    delete the environment and the API keys (asks first)

Every step is safe to re-run: resources are found by name, and API keys are reused while they still exist.
Any failure stops with the CLI's error and a hint. Secrets are written only to .gridwise/cloud.env (mode 600), never printed.
"""
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE_DIR = ROOT / ".gridwise"
STATE = STATE_DIR / "cloud.env"

NAME = os.environ.get("GRIDWISE_NAME", "gridwise")          # environment, cluster and pool name
CLOUD = os.environ.get("GRIDWISE_CLOUD", "aws")
REGION = os.environ.get("GRIDWISE_REGION", "ap-south-1")    # where Flink ML, Streaming Agents and Lightning Tables were tested
MAX_CFU = os.environ.get("GRIDWISE_MAX_CFU", "20")
PREFIX = "ev."
TABLEFLOW_TOPICS = [f"{PREFIX}{t}" for t in ("case_history", "cases", "diagnoses", "work_orders", "resolutions")]


class Fail(Exception):
    def __init__(self, step: str, detail: str, hint: str = ""):
        super().__init__(step)
        self.step, self.detail, self.hint = step, detail, hint


def say(msg: str) -> None:
    print(f"  {msg}", flush=True)


def cli(*args: str, step: str, hint: str = "", as_json: bool = True):
    cmd = ["confluent", *args] + (["-o", "json"] if as_json else [])
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        raise Fail(step, f"`confluent {' '.join(args[:3])}` did not finish within 10 minutes", hint)
    if p.returncode != 0:
        err = (p.stderr or p.stdout).strip()
        if "not logged in" in err or "expired token" in err or "log in" in err.lower():
            hint = "Log in to Confluent Cloud first:  confluent login --save"
        raise Fail(step, err[:800], hint)
    if not as_json:
        return p.stdout
    out = p.stdout.strip()
    try:
        return json.loads(out) if out else None
    except ValueError:
        raise Fail(step, f"unexpected CLI output: {out[:300]}", "Update the Confluent CLI:  confluent update")


# ------------------------------------------------------------------ state file
def load_state() -> dict:
    if not STATE.exists():
        return {}
    out = {}
    for line in STATE.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def save_state(s: dict) -> None:
    STATE_DIR.mkdir(exist_ok=True)
    (STATE_DIR / ".gitignore").write_text("*\n")
    body = "# Written by deploy/provision.py. Holds API secrets: keep it private, never commit it.\n"
    body += "\n".join(f"{k}={v}" for k, v in s.items()) + "\n"
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(body)
    tmp.chmod(0o600)
    tmp.replace(STATE)


# ------------------------------------------------------------------ steps
def org() -> str:
    o = cli("organization", "describe", step="Confluent login",
            hint="Log in to Confluent Cloud first:  confluent login --save")
    return o["id"]


def environment() -> tuple[str, str]:
    envs = cli("environment", "list", step="List environments") or []
    for e in envs:
        if e.get("name") == NAME:
            say(f"✓ environment {NAME} ({e['id']}) already exists")
            return e["id"], NAME
    e = cli("environment", "create", NAME, "--governance-package", "essentials", step="Create environment",
            hint="Your Confluent user needs the OrganizationAdmin or EnvironmentAdmin role.")
    say(f"✓ created environment {NAME} ({e['id']})")
    return e["id"], NAME


def kafka_cluster(env_id: str) -> dict:
    found = next((c for c in (cli("kafka", "cluster", "list", "--environment", env_id, step="List Kafka clusters") or [])
                  if c.get("name") == NAME), None)
    if found:
        cid = found["id"]
        say(f"✓ Kafka cluster {NAME} ({cid}) already exists")
    else:
        c = cli("kafka", "cluster", "create", NAME, "--cloud", CLOUD, "--region", REGION, "--type", "standard",
                "--environment", env_id, step="Create Kafka cluster",
                hint=f"Check that Standard clusters are available in {CLOUD} {REGION} for your organization (GRIDWISE_REGION changes it).")
        cid = c["id"]
        say(f"✓ created Standard Kafka cluster {NAME} ({cid}) in {CLOUD} {REGION}")
    for i in range(120):   # Standard clusters are usually UP within a minute or two
        d = cli("kafka", "cluster", "describe", cid, "--environment", env_id, step="Describe Kafka cluster")
        st = str(d.get("status", "")).upper()
        if st == "UP" and d.get("endpoint"):
            return d
        if st == "FAILED":
            raise Fail("Kafka cluster", f"cluster {cid} is FAILED", "Delete it in the Confluent Cloud console and run again.")
        if i % 6 == 0:
            say(f"… waiting for the Kafka cluster ({st or 'provisioning'})")
        time.sleep(5)
    raise Fail("Kafka cluster", f"cluster {cid} was not UP after 10 minutes")


def schema_registry(env_id: str) -> dict:
    for i in range(60):   # Stream Governance Essentials comes with the environment; it can take a moment to appear
        try:
            d = cli("schema-registry", "cluster", "describe", "--environment", env_id, step="Schema Registry")
            if d and d.get("cluster") and d.get("endpoint_url"):
                return d
        except Fail as f:
            if i == 59:
                raise Fail("Schema Registry", f.detail, "Stream Governance must be enabled on the environment.")
        if i % 6 == 0:
            say("… waiting for Schema Registry")
        time.sleep(5)
    raise Fail("Schema Registry", "no Schema Registry cluster in the environment after 5 minutes")


def flink_pool(env_id: str) -> str:
    for p in cli("flink", "compute-pool", "list", "--environment", env_id, step="List Flink compute pools") or []:
        if p.get("name") == NAME:
            say(f"✓ Flink compute pool {NAME} ({p['id']}) already exists")
            return p["id"]
    p = cli("flink", "compute-pool", "create", NAME, "--cloud", CLOUD, "--region", REGION, "--max-cfu", MAX_CFU,
            "--environment", env_id, "--wait", "--timeout", "15m", step="Create Flink compute pool",
            hint=f"Check that Flink is available in {CLOUD} {REGION} for your organization.")
    say(f"✓ created Flink compute pool {NAME} ({p['id']}, up to {MAX_CFU} CFU)")
    return p["id"]


def api_key(state: dict, kind: str, resource: str, extra: list[str]) -> tuple[str, str]:
    """Reuse the key saved in the state file while it still exists in Confluent Cloud, else create one."""
    k, s = state.get(f"_KEY_{kind}"), state.get(f"_SECRET_{kind}")
    if k and s:
        keys = cli("api-key", "list", "--current-user", step=f"List {kind} API keys") or []   # list takes fewer flags than create
        if any(x.get("key") == k for x in keys):
            say(f"✓ {kind} API key {k} reused")
            return k, s
    r = cli("api-key", "create", "--resource", resource, *extra, "--description", f"{NAME} {kind} (gridwise.sh)",
            step=f"Create {kind} API key")
    k = r.get("api_key") or r.get("key")
    s = r.get("api_secret") or r.get("secret")
    if not (k and s):
        raise Fail(f"Create {kind} API key", "the CLI did not return a key and secret")
    state[f"_KEY_{kind}"], state[f"_SECRET_{kind}"] = k, s
    save_state(state)   # save at once: a secret can't be read back later
    say(f"✓ created {kind} API key {k}")
    return k, s


def up() -> None:
    print("Confluent Cloud resources")
    state = load_state()
    org_id = org()
    say(f"✓ logged in (organization {org_id})")
    env_id, env_name = environment()
    kc = kafka_cluster(env_id)
    sr = schema_registry(env_id)
    pool = flink_pool(env_id)
    kk, ks = api_key(state, "KAFKA", kc["id"], ["--environment", env_id])
    sk, ss = api_key(state, "SR", sr["cluster"], ["--environment", env_id])
    fk, fs = api_key(state, "FLINK", "flink", ["--cloud", CLOUD, "--region", REGION, "--environment", env_id])
    gk, gs = api_key(state, "GLOBAL", "global", [])
    bootstrap = re.sub(r"^\w+://", "", kc["endpoint"])
    state.update({
        "BUS": "kafka", "TOPIC_PREFIX": PREFIX, "APP_NAME": "GridWise",
        "CONFLUENT_ORG_ID": org_id, "CONFLUENT_ENV_ID": env_id, "FLINK_ENV_NAME": env_name, "CLOUD_REGION": REGION,
        "KAFKA_CLUSTER_ID": kc["id"], "KAFKA_CLUSTER_NAME": kc.get("name", NAME), "KAFKA_BOOTSTRAP": bootstrap,
        "KAFKA_API_KEY": kk, "KAFKA_API_SECRET": ks,
        "SCHEMA_REGISTRY_URL": sr["endpoint_url"], "SCHEMA_REGISTRY_API_KEY": sk, "SCHEMA_REGISTRY_API_SECRET": ss,
        "FLINK_COMPUTE_POOL": pool, "FLINK_REST": f"https://flink.{REGION}.{CLOUD}.confluent.cloud",
        "FLINK_API_KEY": fk, "FLINK_API_SECRET": fs,
        "LIGHTNING_SQL_URL": f"https://sql.{REGION}.{CLOUD}.confluent.cloud/query/v1",
        "LIGHTNING_API_KEY": gk, "LIGHTNING_API_SECRET": gs,
        "RTCE_MCP_URL": (f"https://mcp.{REGION}.{CLOUD}.confluent.cloud/mcp/v1/context-engine/organizations/{org_id}"
                         f"/environments/{env_id}/kafka-clusters/{kc['id']}"),
        "MCP_TOKEN": state.get("MCP_TOKEN") or secrets.token_urlsafe(32),
        "AGENT_RECOVERY": "flink",
    })
    save_state(state)
    say(f"✓ settings written to {STATE.relative_to(ROOT)}")


def tableflow() -> None:
    s = load_state()
    env_id, lkc = s.get("CONFLUENT_ENV_ID"), s.get("KAFKA_CLUSTER_ID")
    if not (env_id and lkc):
        raise Fail("Tableflow", "no environment in .gridwise/cloud.env", "Run ./gridwise.sh up")
    have = {t.get("name") or t.get("topic_name") for t in
            (cli("tableflow", "topic", "list", "--environment", env_id, "--cluster", lkc, step="List Tableflow topics") or [])}
    for t in TABLEFLOW_TOPICS:
        if t in have:
            say(f"✓ Tableflow on {t} already on")
            continue
        cli("tableflow", "topic", "enable", t, "--environment", env_id, "--cluster", lkc, "--storage-type", "MANAGED",
            "--table-formats", "ICEBERG", step=f"Enable Tableflow on {t}",
            hint="Tableflow needs a Standard (or larger) cluster and a schema on the topic.")
        say(f"✓ Tableflow on {t}")


def status() -> None:
    s = load_state()
    if not s.get("CONFLUENT_ENV_ID"):
        print("No GridWise environment yet (run ./gridwise.sh up).")
        return
    org()
    env_id = s["CONFLUENT_ENV_ID"]
    print(f"Environment {s.get('FLINK_ENV_NAME')} ({env_id}), region {s.get('CLOUD_REGION')}")
    for c in cli("kafka", "cluster", "list", "--environment", env_id, step="List Kafka clusters") or []:
        print(f"  Kafka cluster  {c.get('name')} ({c.get('id')}) {c.get('type')} {c.get('status', '')}")
    for p in cli("flink", "compute-pool", "list", "--environment", env_id, step="List Flink compute pools") or []:
        print(f"  Flink pool     {p.get('name')} ({p.get('id')}) {p.get('current_cfu', p.get('currrent_cfu', '?'))}/{p.get('max_cfu', '?')} CFU {p.get('status', '')}")


def destroy() -> None:
    s = load_state()
    env_id = s.get("CONFLUENT_ENV_ID")
    if not env_id:
        print("Nothing to delete: no GridWise environment in .gridwise/cloud.env.")
        return
    org()
    name = s.get("FLINK_ENV_NAME", NAME)
    print(f"This permanently deletes Confluent Cloud environment {name} ({env_id}) and everything in it:")
    print(f"  Kafka cluster {s.get('KAFKA_CLUSTER_ID')} and all its topics and data, Schema Registry schemas, Flink pool")
    print(f"  {s.get('FLINK_COMPUTE_POOL')} and its statements, Tableflow tables, plus the 4 GridWise API keys.")
    print("It cannot be undone.")
    if input(f"Type the environment name ({name}) to delete it: ").strip() != name:
        print("Not deleted.")
        sys.exit(1)
    cli("environment", "delete", env_id, "--force", step="Delete environment", as_json=False)
    print(f"  ✓ deleted environment {env_id}")
    for kind in ("KAFKA", "SR", "FLINK", "GLOBAL"):
        k = s.get(f"_KEY_{kind}")
        if k:
            try:
                cli("api-key", "delete", k, "--force", step=f"Delete {kind} API key", as_json=False)
                print(f"  ✓ deleted {kind} API key {k}")
            except Fail as f:   # keys scoped to the deleted cluster go with it
                print(f"  - {kind} API key {k}: {f.detail.splitlines()[0][:120]}")
    STATE.unlink(missing_ok=True)


if __name__ == "__main__":
    if not shutil.which("confluent"):
        print("✗ Confluent CLI not found. Install it: https://docs.confluent.io/confluent-cli/current/install.html", file=sys.stderr)
        sys.exit(2)
    fn = {"up": up, "tableflow": tableflow, "status": status, "destroy": destroy}.get(sys.argv[1] if len(sys.argv) > 1 else "up")
    if not fn:
        print(__doc__)
        sys.exit(2)
    try:
        fn()
    except Fail as f:
        print(f"\n✗ {f.step} failed:\n  {f.detail}", file=sys.stderr)
        if f.hint:
            print(f"  → {f.hint}", file=sys.stderr)
        sys.exit(1)
    except (KeyError, TypeError) as e:
        print(f"\n✗ Unexpected Confluent CLI output ({type(e).__name__}: {e}).\n  → Update the CLI (confluent update) and run again.",
              file=sys.stderr)
        sys.exit(1)
