# GridWise data schema

GridWise runs on 29 Kafka topics in Confluent Cloud, all prefixed `ev.`. Each topic is also a Flink table, and its value schema is a JSON Schema in Schema Registry.

- **Typed columns** are what Flink SQL, Tableflow and Lightning Tables query.
- **`body STRING`**, on topics GridWise writes, holds any other fields of the message as JSON. Topics written by Flink have only typed columns.
- **Compacted** topics keep the latest value per key, so they work as live state.
- Timestamps (`ts`, `detected_at`, `as_of` and so on) are ISO 8601 strings.

The catalogue this page is generated from is [`gridwise/topics.py`](../gridwise/topics.py). The Flink statements are in [`flink/`](../flink).

## Ingest: chargers, network and photos

Written by the simulator, the stand-in for OCPP chargers, the network backend and technicians' photo uploads.

### `ev.device_events`

Charger status events (OCPP StatusNotification: errorCode + vendor code).

Key: `charger_id`

| Column | Type |
|---|---|
| `charger_id` | STRING |
| `operator` | STRING |
| `ts` | STRING |
| `code` | STRING |
| `severity` | STRING |
| `subsystem` | STRING |
| `evt_text` | STRING |
| `source` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.sensor_readings`

Charger telemetry: connector and cabinet temperature, fan speed, output power.

Key: `charger_id`

| Column | Type |
|---|---|
| `charger_id` | STRING |
| `operator` | STRING |
| `ts` | STRING |
| `sensor` | STRING |
| `value` | DOUBLE |
| `body` | STRING (JSON, other fields) |

### `ev.sites`

Charging sites with location and the nearest sites of the same operator (reference, compacted).

Key: `site_id` · compacted

| Column | Type |
|---|---|
| `site_id` | STRING |
| `operator` | STRING |
| `name` | STRING |
| `city` | STRING |
| `lat` | DOUBLE |
| `lon` | DOUBLE |
| `bays_total` | INT |
| `nearby` | STRING |
| `nearby_km` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.bay_state`

Live state of every connector (bay): available, charging, reserved, faulted (compacted).

Key: `bay_id` · compacted

| Column | Type |
|---|---|
| `bay_id` | STRING |
| `site_id` | STRING |
| `charger_id` | STRING |
| `operator` | STRING |
| `connector` | INT |
| `status` | STRING |
| `driver_id` | STRING |
| `session_id` | STRING |
| `soc_pct` | DOUBLE |
| `kw` | DOUBLE |
| `eta_min` | INT |
| `ts` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.sessions`

Charging session events: start, stop, interrupted (OCPP TransactionEvent).

Key: `session_id`

| Column | Type |
|---|---|
| `session_id` | STRING |
| `bay_id` | STRING |
| `site_id` | STRING |
| `charger_id` | STRING |
| `driver_id` | STRING |
| `operator` | STRING |
| `event` | STRING |
| `soc_pct` | DOUBLE |
| `kwh` | DOUBLE |
| `ts` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.reservations`

Driver bookings and interrupted sessions waiting for a charger (compacted).

Key: `reservation_id` · compacted

| Column | Type |
|---|---|
| `reservation_id` | STRING |
| `driver_id` | STRING |
| `site_id` | STRING |
| `charger_id` | STRING |
| `bay_id` | STRING |
| `operator` | STRING |
| `kind` | STRING |
| `at` | STRING |
| `status` | STRING |
| `ts` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.inspection_photos`

Photo links (the image stays in object storage; only the link travels on Kafka).

Key: `case_id`

| Column | Type |
|---|---|
| `photo_id` | STRING |
| `case_id` | STRING |
| `check_id` | STRING |
| `charger_id` | STRING |
| `ts` | STRING |
| `url` | STRING |
| `kind` | STRING |
| `body` | STRING (JSON, other fields) |

## Flink SQL and Flink ML outputs

Written by Confluent Cloud Flink statements (`flink/*.sql`). Flink creates these topics.

### `ev.device_state`

Latest sensors per charger, maintained by Flink; a Lightning Table for agents' point lookups.

Key: `charger_id` · compacted

| Column | Type |
|---|---|
| `charger_id` | STRING |
| `operator` | STRING |
| `connector_temp_c` | DOUBLE |
| `cabinet_temp_c` | DOUBLE |
| `fan_rpm` | DOUBLE |
| `output_kw` | DOUBLE |
| `last_reading` | STRING |

### `ev.sentinel_cases`

Flink SQL Sentinel output (OVER window over device_events).

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `charger_id` | STRING |
| `mode` | STRING |
| `n_events` | INT |
| `n_errors` | INT |
| `detected_at` | STRING |

### `ev.anomalies`

Flink ML_DETECT_ANOMALIES + ML_FORECAST per charger x sensor (flink/40_anomaly.sql): a reading outside the forecast band.

Key: `charger_id`

| Column | Type |
|---|---|
| `charger_id` | STRING |
| `sensor` | STRING |
| `ts` | STRING |
| `actual` | DOUBLE |
| `expected` | DOUBLE |
| `lower_bound` | DOUBLE |
| `upper_bound` | DOUBLE |
| `fc_12s` | DOUBLE |
| `fc_24s` | DOUBLE |
| `fc_40s` | DOUBLE |
| `detected_at` | STRING |

### `ev.site_availability`

Free / charging / faulted bays per site, a Flink materialized table over bay_state (a Lightning Table).

Key: `site_id` · compacted

| Column | Type |
|---|---|
| `site_id` | STRING |
| `bays_total` | INT |
| `bays_free` | INT |
| `bays_charging` | INT |
| `bays_faulted` | INT |
| `as_of` | STRING |

### `ev.driver_risk`

Drivers whose booking or session depends on a failing charger, a Flink materialized table (reservations x charger_status).

Key: `reservation_id` · compacted

| Column | Type |
|---|---|
| `reservation_id` | STRING |
| `driver_id` | STRING |
| `site_id` | STRING |
| `charger_id` | STRING |
| `kind` | STRING |
| `at` | STRING |
| `charger_state` | STRING |
| `risk` | STRING |
| `case_id` | STRING |

## Flink Streaming Agents outputs

Written by `AI_RUN_AGENT` statements: the drafter, critic and driver-recovery agents.

### `ev.flink_drafts`

Flink Streaming Agent drafter output (AI_RUN_AGENT ev_drafter).

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `charger_id` | STRING |
| `status` | STRING |
| `response` | STRING |

### `ev.flink_reviews`

Flink Streaming Agent critic output over each draft (AI_RUN_AGENT ev_critic).

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `charger_id` | STRING |
| `draft` | STRING |
| `status` | STRING |
| `critic` | STRING |

### `ev.flink_offers`

Raw output of the Flink driver-recovery Streaming Agent (AI_RUN_AGENT ev_recovery).

Key: `driver_id`

| Column | Type |
|---|---|
| `driver_id` | STRING |
| `reservation_id` | STRING |
| `site_id` | STRING |
| `status` | STRING |
| `response` | STRING |

## Incident loop

Written by GridWise's agents as a case moves from detection to dispatch and resolution.

### `ev.cases`

Cases opened by Sentinel (fault detected), Fleet-watch (preventive) or screen photos.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `charger_id` | STRING |
| `operator` | STRING |
| `ts` | STRING |
| `trigger` | STRING |
| `priority` | STRING |
| `status` | STRING |
| `title` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.diagnoses`

Ranked causes per case version; confidence from the deterministic score_causes tool.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `version` | INT |
| `ts` | STRING |
| `status` | STRING |
| `top_mode` | STRING |
| `top_confidence` | DOUBLE |
| `decision` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.critiques`

Critic verdicts on diagnosis drafts (approve or revise, with reasons).

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `version` | INT |
| `ts` | STRING |
| `verdict` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.work_orders`

Dispatch decisions: route to an on-shift technician or escalate to L2.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `wo_id` | STRING |
| `ts` | STRING |
| `status` | STRING |
| `assignee` | STRING |
| `decision` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.parts_reservations`

Parts reserved or released for a case.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `ts` | STRING |
| `part` | STRING |
| `qty` | INT |
| `status` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.check_results`

Troubleshooting check results: proposed by the Visual Inspector, confirmed by a technician.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `check_id` | STRING |
| `ts` | STRING |
| `result` | STRING |
| `status` | STRING |
| `source` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.resolutions`

Engineer-confirmed root cause and fix.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `ts` | STRING |
| `root_cause` | STRING |
| `fix` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.lessons`

Lessons drafted by the Learning agent; a senior engineer approves.

Key: `lesson_id`

| Column | Type |
|---|---|
| `lesson_id` | STRING |
| `ts` | STRING |
| `status` | STRING |
| `operator` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.charger_status`

Operational status per charger from the incident pipeline: ok, anomaly, fault (compacted).

Key: `charger_id` · compacted

| Column | Type |
|---|---|
| `charger_id` | STRING |
| `site_id` | STRING |
| `operator` | STRING |
| `status` | STRING |
| `case_id` | STRING |
| `since` | STRING |
| `ts` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.driver_offers`

Recovery offers per driver: where to charge instead, and the credit (compacted).

Key: `offer_id` · compacted

| Column | Type |
|---|---|
| `offer_id` | STRING |
| `driver_id` | STRING |
| `rank` | INT |
| `site_id` | STRING |
| `credit_inr` | INT |
| `status` | STRING |
| `source` | STRING |
| `reason` | STRING |
| `ts` | STRING |
| `body` | STRING (JSON, other fields) |

### `ev.agent_traces`

Every agent step and tool call, for the glass box.

Key: `case_id`

| Column | Type |
|---|---|
| `agent` | STRING |
| `case_id` | STRING |
| `ts` | STRING |
| `step` | STRING |
| `ms` | INT |
| `body` | STRING (JSON, other fields) |

## Reference and state

Compacted topics that hold the current value per key.

### `ev.parts_inventory`

Live parts stock (compacted).

Key: `part` · compacted

| Column | Type |
|---|---|
| `part` | STRING |
| `ts` | STRING |
| `on_hand` | INT |
| `reserved` | INT |
| `body` | STRING (JSON, other fields) |

### `ev.engineer_roster`

Engineer shift roster and load (compacted).

Key: `user_id` · compacted

| Column | Type |
|---|---|
| `user_id` | STRING |
| `ts` | STRING |
| `name` | STRING |
| `operator` | STRING |
| `on_shift` | BOOLEAN |
| `active_cases` | INT |
| `region` | STRING |
| `body` | STRING (JSON, other fields) |

## History

Tableflow lands this topic in Iceberg for calibration and KPIs.

### `ev.case_history`

Resolved cases with what was predicted and what was true; Tableflow lands it in Iceberg for calibration and KPIs.

Key: `case_id`

| Column | Type |
|---|---|
| `case_id` | STRING |
| `charger_id` | STRING |
| `operator` | STRING |
| `manufacturer` | STRING |
| `root_cause` | STRING |
| `predicted_mode` | STRING |
| `predicted_confidence` | DOUBLE |
| `correct` | BOOLEAN |
| `labor_hours` | DOUBLE |
| `downtime_hours` | DOUBLE |
| `first_time_fix` | BOOLEAN |
| `parts` | STRING |
| `resolved_at` | STRING |
| `body` | STRING (JSON, other fields) |
