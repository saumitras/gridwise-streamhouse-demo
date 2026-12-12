"""Generate (and optionally run) the Confluent Cloud Flink SQL for the streaming agents (EV charger fleet).

  .venv/bin/python scripts/flink_deploy.py --write          # write flink/*.sql from the reference data (no network)
  .venv/bin/python scripts/flink_deploy.py --apply 10 20    # submit groups 10 and 20 through the Flink Statements REST API
  .venv/bin/python scripts/flink_deploy.py --status         # list this project's statements and their phase

Groups:
  10_device_state   Flink keeps the latest sensors per system in a compacted table -> enable it as a Lightning Table
  20_sentinel       Sentinel as pure Flink SQL: OVER window per system x failure mode over device_events
  30_agents         Streaming Agents: Claude model, MCP tools (this app's MCP server through a tunnel), drafter + critic +
                    reflection agent, and the AI_RUN_AGENT job that diagnoses every new case
Needs in .env: FLINK_API_KEY/SECRET, CONFLUENT_ORG_ID, CONFLUENT_ENV_ID, FLINK_COMPUTE_POOL, FLINK_ENV_NAME, KAFKA_CLUSTER_NAME;
for 30_agents also MCP_PUBLIC_URL and MCP_TOKEN. FLINK_MODEL picks the Confluent-managed Claude model (run SHOW MODELS).
"""
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import httpx

from gridwise import config, world
from gridwise.mcp_server import EXPOSED

# Flink agents read live data from the Real-Time Context Engine; this app's MCP server only serves knowledge and scoring.
KB_TOOLS = [t for t in EXPOSED if t in ("lookup_code", "similar_cases", "graph_paths", "fleet_context", "score_causes", "next_best_check", "fix_for")]

P = config.TOPIC_PREFIX
T = lambda n: f"`{P}{n}`"  # noqa: E731  topic-backed table name
FLINK_DIR = config.ROOT / "flink"
MODEL = config.env("FLINK_MODEL", "anthropic.claude-sonnet-4-6")
NP = P.strip(".").replace(".", "_") or "app"   # name prefix for Flink objects and statements, e.g. "ev"


def code_modes_case() -> str:
    """CASE expression: event code -> ARRAY of failure modes it indicates (weight >= 0.4), from the knowledge graph."""
    by = {}
    for r in world.INDICATES:
        if r["weight"] >= 0.4:
            by.setdefault(r["code"], []).append(r["mode"])
    whens = "\n      ".join(f"WHEN '{c}' THEN ARRAY[{', '.join(repr(m) for m in sorted(ms))}]" for c, ms in sorted(by.items()))
    return f"CASE `code`\n      {whens}\n      ELSE CAST(NULL AS ARRAY<STRING>) END"


def groups() -> dict[str, list[tuple[str, str]]]:
    g = {}
    cols = "\n".join(f"  `{x}` DOUBLE," for x in world.SENSORS)
    picks = "\n".join(f"       LAST_VALUE(CASE WHEN `sensor` = '{x}' THEN `value` END)," for x in world.SENSORS)
    g["10_device_state"] = [
        (f"{NP}-device-state-ddl", f"""CREATE TABLE IF NOT EXISTS {T('device_state')} (
  `charger_id` STRING NOT NULL,
  `operator` STRING,
{cols}
  `last_reading` STRING,
  PRIMARY KEY (`charger_id`) NOT ENFORCED
) DISTRIBUTED BY HASH(`charger_id`) INTO 1 BUCKETS
WITH ('changelog.mode' = 'upsert', 'kafka.cleanup-policy' = 'compact',
      'key.format' = 'json-registry', 'value.format' = 'json-registry');"""),
        (f"{NP}-device-state", f"""INSERT INTO {T('device_state')}
SELECT `charger_id`,
       LAST_VALUE(`operator`),
{picks}
       MAX(`ts`)
FROM {T('sensor_readings')}
GROUP BY `charger_id`;"""),
    ]
    g["20_sentinel"] = [
        (f"{NP}-sentinel-ddl", f"""CREATE TABLE IF NOT EXISTS {T('sentinel_cases')} (
  `case_id` STRING, `charger_id` STRING, `mode` STRING, `n_events` BIGINT, `n_errors` BIGINT, `detected_at` STRING
) DISTRIBUTED INTO 1 BUCKETS WITH ('value.format' = 'json-registry');"""),
        (f"{NP}-sentinel", f"""-- Sentinel: >= 4 problem events of one failure mode's codes within 15 minutes, at least one Error.
-- One case id per charger per 15-minute bucket; the bridge keeps the first emission and drops the rest.
INSERT INTO {T('sentinel_cases')}
SELECT CONCAT('F-', `charger_id`, '-', DATE_FORMAT(`$rowtime`, 'HH'), CAST(FLOOR(MINUTE(`$rowtime`) / 15) AS STRING)) AS `case_id`, `charger_id`, `mode`, `n_events`, `n_errors`,
       DATE_FORMAT(`$rowtime`, 'yyyy-MM-dd''T''HH:mm:ss''Z''') AS `detected_at`
FROM (
  SELECT `charger_id`, `mode`, `$rowtime`,
         COUNT(*) OVER w AS `n_events`,
         SUM(CASE WHEN `severity` = 'Error' THEN 1 ELSE 0 END) OVER w AS `n_errors`
  FROM (
    SELECT e.`charger_id`, e.`severity`, e.`$rowtime`, m.`mode`
    FROM {T('device_events')} AS e
    CROSS JOIN UNNEST({code_modes_case().replace('`code`', 'e.`code`')}) AS m(`mode`)
    WHERE e.`severity` IN ('Warning', 'Error')
  )
  WINDOW w AS (PARTITION BY `charger_id`, `mode` ORDER BY `$rowtime` RANGE BETWEEN INTERVAL '15' MINUTE PRECEDING AND CURRENT ROW)
)
WHERE `n_events` >= 4 AND `n_errors` >= 1;"""),
    ]
    mcp_url = config.env("MCP_PUBLIC_URL", "https://<your-tunnel>.trycloudflare.com").rstrip("/") + "/mcp"
    rtce_url = config.env("RTCE_MCP_URL", "https://mcp.<region>.aws.confluent.cloud/mcp/v1/context-engine/organizations/<org>/environments/<env>/kafka-clusters/<lkc>")
    live = (f"Live data comes from the Confluent Real-Time Context Engine: call queryData with arguments topic_name, query (a full SELECT) "
            f"and max_result_rows. Lightning Tables: `{P}device_state` (charger_id, connector_temp_c, cabinet_temp_c, fan_rpm, output_kw, "
            f"last_reading), `{P}device_events` (charger_id, ts, code, severity, evt_text), `{P}anomalies` (charger_id, sensor, actual, "
            f"expected, upper_bound, ts), `{P}parts_inventory` (part, on_hand, reserved, ts), `{P}engineer_roster` (user_id, name, on_shift, "
            f"active_cases, ts). Upsert tables can return several versions of a key: use the newest by its timestamp. Run the queries you are "
            f"given as written, without calling getMetadata first. Knowledge and math come from the GridWise tools: lookup_code, similar_cases, "
            f"graph_paths, fleet_context, next_best_check and score_causes. Confidence numbers come only from score_causes.")
    drafter = ("You are the Diagnosis drafter for EV fast-charger fault cases. " + live +
               " Reply with JSON only: {\"summary\": \"2-3 sentences for the field technician, citing the live readings\", \"reasoning\": [\"...\"], "
               "\"next_check_id\": \"CHK-..\", \"cited_codes\": [\"...\"]}")
    critic = ("You are the Critic. Check the draft diagnosis against the live evidence. " + live +
              " If it used every scoring factor and every claim matches the live tables and the tool results, reply APPROVED. "
              "Otherwise list what is missing or unsupported.")
    q = lambda s: s.replace("'", "''")  # noqa: E731

    def cq(col: str) -> str:
        """CONCAT arguments that spell out ready-to-run Lightning queries for one charger (quotes doubled for Flink SQL)."""
        c = f"COALESCE({col}, '')"
        return (f"'device_query=SELECT * FROM `{P}device_state` WHERE charger_id = ''', {c}, ''' ORDER BY last_reading DESC LIMIT 1', "
                f"'; events_query=SELECT ts, code, severity, evt_text FROM `{P}device_events` WHERE charger_id = ''', {c}, ''' ORDER BY ts DESC LIMIT 20', "
                f"'; anomaly_query=SELECT sensor, actual, expected, upper_bound, ts FROM `{P}anomalies` WHERE charger_id = ''', {c}, ''' ORDER BY ts DESC LIMIT 10'")
    g["30_agents"] = [
        (f"{NP}-model", f"""CREATE MODEL IF NOT EXISTS `{NP}_claude`
INPUT (`prompt` STRING) OUTPUT (`response` STRING)
WITH ('provider' = 'confluent', 'task' = 'text_generation', 'confluent.model' = '{MODEL}');"""),
        (f"{NP}-mcp-connection", f"""CREATE CONNECTION IF NOT EXISTS `{NP}_mcp`
WITH ('type' = 'mcp_server', 'endpoint' = '{mcp_url}', 'token' = '{config.env("MCP_TOKEN", "<MCP_TOKEN>")}',
      'transport-type' = 'STREAMABLE_HTTP');"""),
        (f"{NP}-tools", f"""CREATE TOOL IF NOT EXISTS `{NP}_tools` USING CONNECTION `{NP}_mcp`
WITH ('type' = 'mcp', 'allowed_tools' = '{",".join(KB_TOOLS)}', 'request_timeout' = '30');"""),
        # Real-Time Context Engine: Confluent's managed MCP server over the Lightning Tables (Global API key, HTTP Basic)
        (f"{NP}-rtce-connection", f"""CREATE CONNECTION IF NOT EXISTS `{NP}_rtce`
WITH ('type' = 'mcp_server', 'endpoint' = '{rtce_url}', 'username' = '{config.env("LIGHTNING_API_KEY", "<LIGHTNING_API_KEY>")}',
      'password' = '{config.env("LIGHTNING_API_SECRET", "<LIGHTNING_API_SECRET>")}', 'transport-type' = 'STREAMABLE_HTTP');"""),
        (f"{NP}-live-context", f"""CREATE TOOL IF NOT EXISTS `{NP}_live_context` USING CONNECTION `{NP}_rtce`
WITH ('type' = 'mcp', 'allowed_tools' = 'getMetadata,queryData', 'request_timeout' = '30');"""),
        (f"{NP}-drafter", f"""CREATE AGENT IF NOT EXISTS `{NP}_drafter` USING MODEL `{NP}_claude`
USING PROMPT '{q(drafter)}' USING TOOLS `{NP}_live_context`, `{NP}_tools` WITH ('max_iterations' = '12', 'handle_exception' = 'continue');"""),
        (f"{NP}-critic", f"""CREATE AGENT IF NOT EXISTS `{NP}_critic` USING MODEL `{NP}_claude`
USING PROMPT '{q(critic)}' USING TOOLS `{NP}_live_context`, `{NP}_tools` WITH ('max_iterations' = '8', 'handle_exception' = 'continue');"""),
        # The 'reflection' agent type is accepted by CREATE AGENT but AI_RUN_AGENT rejected it at runtime here
        # (Dec 2026, ap-south-1: "Unsupported agent type: reflection"), so drafter and critic are chained through a topic.
        (f"{NP}-agent-log", f"""CREATE TABLE IF NOT EXISTS `{NP}_agent_log` (
  `agent_name` STRING NOT NULL, `job_id` STRING NOT NULL, `request_id` STRING NOT NULL, `statement_name` STRING NOT NULL,
  `iteration` INT NOT NULL, `type` STRING NOT NULL, `data` STRING NOT NULL, `metrics` STRING
) WITH ('value.format' = 'avro-registry');"""),
        (f"{NP}-flink-drafts-ddl", f"""CREATE TABLE IF NOT EXISTS {T('flink_drafts')} (
  `case_id` STRING, `charger_id` STRING, `status` STRING, `response` STRING
) DISTRIBUTED INTO 1 BUCKETS WITH ('value.format' = 'json-registry');"""),
        (f"{NP}-flink-reviews-ddl", f"""CREATE TABLE IF NOT EXISTS {T('flink_reviews')} (
  `case_id` STRING, `charger_id` STRING, `draft` STRING, `status` STRING, `critic` STRING
) DISTRIBUTED INTO 1 BUCKETS WITH ('value.format' = 'json-registry');"""),
        (f"{NP}-drafter-job", f"""INSERT INTO {T('flink_drafts')}
SELECT c.`case_id`, c.`charger_id`, r.`status`, r.`response`
FROM {T('cases')} /*+ OPTIONS('scan.startup.mode' = 'latest-offset') */ AS c,
LATERAL TABLE(AI_RUN_AGENT('{NP}_drafter',
  CONCAT('New case ', COALESCE(c.`case_id`, ''), ' on charger ', COALESCE(c.`charger_id`, ''), ': ', COALESCE(c.`title`, ''),
         '. Live context queries to run with queryData: ', {cq('c.`charger_id`')},
         '. Then call score_causes with case_id ', COALESCE(c.`case_id`, ''), '.'),
  c.`case_id`, '{NP}_agent_log')) AS r(`status`, `response`)
WHERE c.`trigger` IN ('sentinel', 'screen_photo', 'anomaly') AND c.`status` = 'open';"""),
        (f"{NP}-critic-job", f"""INSERT INTO {T('flink_reviews')}
SELECT d.`case_id`, d.`charger_id`, d.`response`, r.`status`, r.`response`
FROM {T('flink_drafts')} /*+ OPTIONS('scan.startup.mode' = 'latest-offset') */ AS d,
LATERAL TABLE(AI_RUN_AGENT('{NP}_critic',
  CONCAT('Review this draft diagnosis for case ', COALESCE(d.`case_id`, ''), ' (charger ', COALESCE(d.`charger_id`, ''),
         '). Check it against the live tables (', {cq('d.`charger_id`')}, ') and the tools. Draft: ', COALESCE(d.`response`, '')),
  CONCAT(d.`case_id`, '-critic'), '{NP}_agent_log')) AS r(`status`, `response`)
WHERE d.`status` = 'SUCCESS';"""),
    ]
    # 40: built-in Flink ML (ARIMA) on every charger x sensor series. ML_DETECT_ANOMALIES flags a reading outside the forecast
    # band; ML_FORECAST projects the next 10 readings (4 s apart), so the app can say how soon a limit will be crossed.
    # The job starts 3 minutes back so each series has training data (15+ readings) without a backlog to chew through.
    watch = ", ".join(f"'{x}'" for x in ("connector_temp_c", "cabinet_temp_c"))
    start_ms = int(time.time() - 180) * 1000
    ad = "JSON_OBJECT('minTrainingSize' VALUE 12, 'maxTrainingSize' VALUE 30, 'confidencePercentage' VALUE 99.9, 'enableStl' VALUE false)"
    fc = "JSON_OBJECT('minTrainingSize' VALUE 12, 'maxTrainingSize' VALUE 30, 'horizon' VALUE 10, 'enableStl' VALUE false)"
    g["40_anomaly"] = [
        (f"{NP}-anomalies-ddl", f"""CREATE TABLE IF NOT EXISTS {T('anomalies')} (
  `charger_id` STRING, `sensor` STRING, `ts` STRING, `actual` DOUBLE, `expected` DOUBLE, `lower_bound` DOUBLE, `upper_bound` DOUBLE,
  `fc_12s` DOUBLE, `fc_24s` DOUBLE, `fc_40s` DOUBLE, `detected_at` STRING
) DISTRIBUTED INTO 1 BUCKETS WITH ('value.format' = 'json-registry');"""),
        (f"{NP}-anomalies", f"""INSERT INTO {T('anomalies')}
SELECT `charger_id`, `sensor`, `ts`, a.`actual_value`, a.`forecast_value`, a.`lower_bound`, a.`upper_bound`,
       f[3].`forecast_value`, f[6].`forecast_value`, f[10].`forecast_value`,
       DATE_FORMAT(`$rowtime`, 'yyyy-MM-dd''T''HH:mm:ss.SSS''Z''')
FROM (
  SELECT `charger_id`, `sensor`, `ts`, `$rowtime`,
         ML_DETECT_ANOMALIES(`value`, `$rowtime`, {ad}) OVER w AS a,
         ML_FORECAST(`value`, `$rowtime`, {fc}) OVER w AS f
  FROM {T('sensor_readings')} /*+ OPTIONS('scan.startup.mode' = 'timestamp', 'scan.startup.timestamp-millis' = '{start_ms}') */
  WHERE `sensor` IN ({watch})
  WINDOW w AS (PARTITION BY `charger_id`, `sensor` ORDER BY `$rowtime` RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
)
WHERE a.`is_anomaly` = TRUE;"""),
    ]
    # 50: keep drivers charging. Materialized tables keep live business state from joins (like the lab's passenger_state):
    # free bays per site, and every booking or stranded session that depends on a failing charger. TO_CHANGELOG turns the
    # first time a driver goes HIGH into one append-only request, and the recovery Streaming Agent answers it with live
    # site availability from the Real-Time Context Engine.
    mt = ("WITH ('changelog.mode' = 'upsert', 'kafka.cleanup-policy' = 'compact', 'key.format' = 'json-registry', "
          "'value.format' = 'json-registry')\nSTART_MODE = FROM_BEGINNING")
    app_ = ("WITH ('changelog.mode' = 'append', 'key.format' = 'json-registry', 'value.format' = 'json-registry')\nSTART_MODE = FROM_BEGINNING")
    recovery_prompt = ("You are the driver-recovery agent for an EV charging network. A driver's booking or charging session depends on a "
                       "charger that just failed. Run the availability query you are given with the queryData tool (arguments topic_name, "
                       "query, max_result_rows), on the Lightning Table site_availability. It can return several versions per site: use the "
                       "newest by as_of. Pick up to two sites with bays_free > 0: the driver's own site first if it still has a free bay, then "
                       "the nearby sites in the order given (nearest first). Credit: 150 for an interrupted session, 100 for a booking; the "
                       "second option gets 50 less. Reply with exactly one line and nothing else: "
                       "O1_SITE=<site_id>;O1_CREDIT=<number>;O2_SITE=<site_id or NONE>;O2_CREDIT=<number>;WHY=<one short sentence>")
    g["50_network"] = [
        (f"{NP}-site-availability", f"""CREATE OR ALTER MATERIALIZED TABLE {T('site_availability')} (
  `site_id` STRING NOT NULL, `bays_total` INT, `bays_free` INT, `bays_charging` INT, `bays_faulted` INT, `as_of` STRING,
  PRIMARY KEY (`site_id`) NOT ENFORCED
) DISTRIBUTED BY (`site_id`) INTO 1 BUCKETS
{mt}
AS SELECT COALESCE(`site_id`, '') AS `site_id`,
  CAST(COUNT(*) AS INT) AS `bays_total`,
  CAST(SUM(CASE WHEN `status` = 'available' THEN 1 ELSE 0 END) AS INT) AS `bays_free`,
  CAST(SUM(CASE WHEN `status` IN ('charging', 'reserved') THEN 1 ELSE 0 END) AS INT) AS `bays_charging`,
  CAST(SUM(CASE WHEN `status` = 'faulted' THEN 1 ELSE 0 END) AS INT) AS `bays_faulted`,
  MAX(`ts`) AS `as_of`
FROM (SELECT `bay_id`, LAST_VALUE(`site_id`) AS `site_id`, LAST_VALUE(`status`) AS `status`, MAX(`ts`) AS `ts`
      FROM {T('bay_state')} GROUP BY `bay_id`)
GROUP BY `site_id`;"""),
        (f"{NP}-driver-risk", f"""CREATE OR ALTER MATERIALIZED TABLE {T('driver_risk')} (
  `reservation_id` STRING NOT NULL, `driver_id` STRING, `site_id` STRING, `charger_id` STRING, `kind` STRING, `at` STRING,
  `charger_state` STRING, `risk` STRING, `case_id` STRING, `nearby` STRING,
  PRIMARY KEY (`reservation_id`) NOT ENFORCED
) DISTRIBUTED BY (`reservation_id`) INTO 1 BUCKETS
{mt}
AS SELECT COALESCE(r.`reservation_id`, '') AS `reservation_id`, r.`driver_id`, r.`site_id`, r.`charger_id`, r.`kind`, r.`at`, c.`status` AS `charger_state`,
  CASE WHEN c.`status` = 'fault' THEN 'HIGH' ELSE 'MEDIUM' END AS `risk`, c.`case_id`, s.`nearby`
FROM (SELECT `reservation_id`, LAST_VALUE(`driver_id`) AS `driver_id`, LAST_VALUE(`site_id`) AS `site_id`, LAST_VALUE(`charger_id`) AS `charger_id`,
             LAST_VALUE(`kind`) AS `kind`, LAST_VALUE(`at`) AS `at`, LAST_VALUE(`status`) AS `status`
      FROM {T('reservations')} GROUP BY `reservation_id`) r
JOIN (SELECT `charger_id`, LAST_VALUE(`status`) AS `status`, LAST_VALUE(`case_id`) AS `case_id`
      FROM {T('charger_status')} GROUP BY `charger_id`) c ON r.`charger_id` = c.`charger_id`
JOIN (SELECT `site_id`, LAST_VALUE(`nearby`) AS `nearby` FROM {T('sites')} GROUP BY `site_id`) s ON r.`site_id` = s.`site_id`
WHERE r.`status` = 'booked' AND c.`status` IN ('fault', 'anomaly');"""),
        # first time a booking goes HIGH -> one append-only request. Reading driver_risk uncommitted (as the lab reads
        # flight_impact) keeps Flink's once-a-minute transaction commit out of the recovery latency.
        (f"{NP}-recovery-queue", f"""CREATE OR ALTER MATERIALIZED TABLE {T('recovery_queue')} (
  `reservation_id` STRING NOT NULL, `driver_id` STRING, `site_id` STRING, `charger_id` STRING, `kind` STRING, `case_id` STRING,
  `nearby` STRING, `impacted_at` TIMESTAMP(3)
) DISTRIBUTED BY (`reservation_id`) INTO 1 BUCKETS
{app_}
AS WITH first_high AS (
  SELECT COALESCE(`reservation_id`, '') AS `reservation_id`, MIN(`driver_id`) AS `driver_id`, MIN(`site_id`) AS `site_id`,
         MIN(`charger_id`) AS `charger_id`, MIN(`kind`) AS `kind`, MIN(`case_id`) AS `case_id`, MIN(`nearby`) AS `nearby`,
         CAST(MIN(`$rowtime`) AS TIMESTAMP(3)) AS `impacted_at`
  FROM {T('driver_risk')} /*+ OPTIONS('kafka.consumer.isolation-level' = 'read-uncommitted') */
  WHERE `risk` = 'HIGH'
  GROUP BY `reservation_id`
)
SELECT `reservation_id`, `driver_id`, `site_id`, `charger_id`, `kind`, `case_id`, `nearby`, `impacted_at`
FROM TO_CHANGELOG(input => TABLE first_high PARTITION BY `reservation_id`, op_mapping => MAP['INSERT', 'FIRST_HIGH']);"""),
        (f"{NP}-recovery-agent", f"""CREATE AGENT IF NOT EXISTS `{NP}_recovery` USING MODEL `{NP}_claude`
USING PROMPT '{q(recovery_prompt)}' USING TOOLS `{NP}_live_context` WITH ('max_iterations' = '6', 'handle_exception' = 'continue');"""),
        (f"{NP}-flink-offers-ddl", f"""CREATE TABLE IF NOT EXISTS {T('flink_offers')} (
  `driver_id` STRING, `reservation_id` STRING, `site_id` STRING, `status` STRING, `response` STRING
) DISTRIBUTED INTO 1 BUCKETS WITH ('value.format' = 'json-registry');"""),
        (f"{NP}-recovery-job", f"""INSERT INTO {T('flink_offers')}
SELECT r.`driver_id`, r.`reservation_id`, r.`site_id`, a.`status`, a.`response`
FROM {T('recovery_queue')} /*+ OPTIONS('kafka.consumer.isolation-level' = 'read-uncommitted') */ AS r,
LATERAL TABLE(AI_RUN_AGENT('{NP}_recovery',
  CONCAT('driver=', COALESCE(r.`driver_id`, ''), '; kind=', COALESCE(r.`kind`, ''), '; failed_charger=', COALESCE(r.`charger_id`, ''),
         '; own_site=', COALESCE(r.`site_id`, ''), '; nearby_sites_nearest_first=', COALESCE(r.`nearby`, ''),
         '; availability_query=SELECT site_id, bays_free, bays_total, as_of FROM `{P}site_availability` WHERE site_id IN (''',
         COALESCE(r.`site_id`, ''), ''',''', REPLACE(COALESCE(r.`nearby`, ''), ',', ''','''), ''') ORDER BY as_of DESC LIMIT 40'),
  r.`reservation_id`, '{NP}_agent_log')) AS a(`status`, `response`);"""),
    ]
    return g


def write():
    FLINK_DIR.mkdir(exist_ok=True)
    for name, stmts in groups().items():
        body = f"-- {name}: generated by scripts/flink_deploy.py from data/world.json. Run in the Flink SQL workspace\n" \
               f"-- (catalog = environment, database = cluster), or with: scripts/flink_deploy.py --apply {name[:2]}\n\n"
        body += "\n\n".join(f"-- statement: {n}\n{s}" for n, s in stmts) + "\n"
        if name == "30_agents":
            for k in ("MCP_TOKEN", "LIGHTNING_API_KEY", "LIGHTNING_API_SECRET"):  # never write credentials to a file
                if config.env(k):
                    body = body.replace(config.env(k), f"<{k} from .env>")
        (FLINK_DIR / f"{name}.sql").write_text(body)
        print("wrote", FLINK_DIR / f"{name}.sql")


def rest():
    base = f"{config.FLINK_REST}/sql/v1/organizations/{config.CONFLUENT_ORG_ID}/environments/{config.CONFLUENT_ENV_ID}/statements"
    return base, (config.FLINK_API_KEY, config.FLINK_API_SECRET)


def apply(prefixes, only=None, skip=()):
    """Submit the groups' statements in order. `skip` holds statement names already running (a restart resumes those)."""
    base, auth = rest()
    props = {"sql.current-catalog": config.env("FLINK_ENV_NAME", "default"), "sql.current-database": config.KAFKA_CLUSTER_NAME}
    for name, stmts in groups().items():
        if prefixes and name[:2] not in prefixes:
            continue
        for sname, sql in stmts:
            if only and sname not in only:
                continue
            if sname in skip:
                print(f"- {sname}: already running, kept")
                continue
            sql = "\n".join(l for l in sql.splitlines() if not l.strip().startswith("--"))
            for attempt in range(3):   # a job that reads a table Flink created seconds ago can fail with "Internal error"; retry it
                stmt = f"{sname}-{int(time.time()) % 100000}"
                body = {"name": stmt, "organization_id": config.CONFLUENT_ORG_ID, "environment_id": config.CONFLUENT_ENV_ID,
                        "spec": {"statement": sql, "compute_pool_id": config.FLINK_COMPUTE_POOL, "properties": props, "stopped": False}}
                r = httpx.post(base, json=body, auth=auth, timeout=30)
                if r.status_code >= 300:
                    print(f"✗ {stmt}: HTTP {r.status_code} {r.text[:400]}")
                    return False
                head = sql.lstrip().upper()
                # INSERT jobs, materialized tables and CREATE TABLE ... AS SELECT keep running; plain DDL must COMPLETE
                ddl = not (head.startswith("INSERT") or "MATERIALIZED TABLE" in head[:60] or (head.startswith("CREATE TABLE") and " AS SELECT" in head.replace("\n", " ")))
                for _ in range(90):  # DDL must COMPLETE; INSERT jobs reach RUNNING
                    st = httpx.get(f"{base}/{stmt}", auth=auth, timeout=30).json().get("status", {})
                    if st.get("phase") in (("COMPLETED", "FAILED") if ddl else ("COMPLETED", "RUNNING", "FAILED")):
                        break
                    time.sleep(2)
                print(f"{'✓' if st.get('phase') != 'FAILED' else '✗'} {stmt}: {st.get('phase')} {st.get('detail', '')[:300]}")
                if ddl and any(config.env(k) and config.env(k) in sql for k in ("MCP_TOKEN", "LIGHTNING_API_SECRET")):
                    httpx.delete(f"{base}/{stmt}", auth=auth, timeout=30)  # don't leave credentials in the statement history
                if st.get("phase") == "FAILED" and "Internal error" in st.get("detail", "") and attempt < 2:
                    httpx.delete(f"{base}/{stmt}", auth=auth, timeout=30)
                    print(f"  retrying {sname} in 30 s")
                    time.sleep(30)
                    continue
                break
            if st.get("phase") == "FAILED":
                return False
    return True


def status():
    base, auth = rest()
    r = httpx.get(base, auth=auth, params={"page_size": 100}, timeout=30).json()
    for s in r.get("data", []):
        if s["name"].startswith(f"{NP}-"):
            print(f"{s['name']:<40} {s['status'].get('phase'):<10} {s['status'].get('detail', '')[:120]}")


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--write" in args or not args:
        write()
    if "--apply" in args:
        only = next((a.split("=", 1)[1].split(",") for a in args if a.startswith("--only=")), None)
        ok = apply([a for a in args if re.fullmatch(r"\d\d", a)], only)
        sys.exit(0 if ok else 1)
    if "--status" in args:
        status()
