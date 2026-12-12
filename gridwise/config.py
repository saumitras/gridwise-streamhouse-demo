"""Settings from the environment (.env). Secrets stay in .env, never in code or logs."""
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


# ---------------------------------------------------------------- transport
# BUS=memory  : everything in one process, no Kafka (offline rehearsal)
# BUS=kafka   : Kafka protocol. Local Kafka (docker compose) or Confluent Cloud when KAFKA_API_KEY is set.
BUS = env("BUS", "memory")
KAFKA_BOOTSTRAP = env("KAFKA_BOOTSTRAP", "localhost:9092")
KAFKA_API_KEY = env("KAFKA_API_KEY")
KAFKA_API_SECRET = env("KAFKA_API_SECRET")
SR_URL = env("SCHEMA_REGISTRY_URL")
SR_API_KEY = env("SCHEMA_REGISTRY_API_KEY")
SR_API_SECRET = env("SCHEMA_REGISTRY_API_SECRET")
TOPIC_PREFIX = env("TOPIC_PREFIX", "ev.")
RUN_ID = env("RUN_ID", "demo")  # consumer-group suffix, so a restart can start clean

# ---------------------------------------------------------------- Flink (Confluent Cloud)
FLINK_API_KEY = env("FLINK_API_KEY")
FLINK_API_SECRET = env("FLINK_API_SECRET")
CONFLUENT_ORG_ID = env("CONFLUENT_ORG_ID")
CONFLUENT_ENV_ID = env("CONFLUENT_ENV_ID", "")
FLINK_COMPUTE_POOL = env("FLINK_COMPUTE_POOL")
FLINK_REST = env("FLINK_REST", "https://flink.ap-south-1.aws.confluent.cloud")
KAFKA_CLUSTER_NAME = env("KAFKA_CLUSTER_NAME", "cluster_0")

# ---------------------------------------------------------------- agents
# Which runtime hosts each agent: python (this process), flink (a Streaming Agent in Confluent Cloud), off.
AGENT_RUNTIME = {a: env(f"AGENT_{a.upper()}", "python") for a in
                 ("sentinel", "anomaly_watch", "diagnosis", "critic", "dispatch", "parts", "fleetwatch", "inspector", "learning",
                  "fleet_state", "recovery")}
DEFAULT_MODEL = env("GRIDWISE_MODEL", "claude-opus-5-5")
MODELS = {a: env(f"MODEL_{a.upper()}", DEFAULT_MODEL) for a in AGENT_RUNTIME}
EFFORT = env("GRIDWISE_EFFORT", "low")  # Opus 5.5 effort for agent turns (low keeps the demo snappy)
MAX_REVISIONS = int(env("MAX_REVISIONS", "2"))

# ---------------------------------------------------------------- app
APP_NAME = env("APP_NAME", "GridWise")
PORT = int(env("PORT", "8088"))
# photo links on topics point here; on a server, the public URL, so browsers can load the photos
PUBLIC_BASE_URL = (env("PUBLIC_BASE_URL") or env("PUBLIC_URL") or f"http://localhost:{PORT}").rstrip("/")
SIM_SPEED = float(env("SIM_SPEED", "1.0"))
UPLOADS = ROOT / "runtime" / "uploads"
UPLOADS.mkdir(parents=True, exist_ok=True)
