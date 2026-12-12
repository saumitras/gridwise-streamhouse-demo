# GridWise

GridWise spots failing EV chargers before they break, sends the right technician with the right part, and moves affected drivers to a working charger, in real time on Confluent Streamhouse.

[![Watch the GridWise demo video (3.5 min)](https://img.youtube.com/vi/6zOPmR_CH38/maxresdefault.jpg)](https://www.youtube.com/watch?v=6zOPmR_CH38)

- **Live demo:** https://gridwisedemo.saumitra.me (inject a fault and watch both loops run)
- **Demo video (3.5 min):** https://www.youtube.com/watch?v=6zOPmR_CH38

## The problem

Public EV chargers fail often, and drivers find out before operators do.

- In the US, 12% of public charging visits end without a charge ([J.D. Power 2026 EVX Public Charging Study](https://www.jdpower.com/business/press-releases/2026-u-s-electric-vehicle-experience-evx-public-charging-study)).
- Networks that report 98.7–99% uptime see only 71% of charging attempts succeed ([ChargerHelp 2025 EV Charging Reliability Report](https://www.businesswire.com/news/home/20250924845665/en)).
- In India, 71% of public stations funded under FAME-II were working in March 2026 ([Bolt.Earth analysis](https://bolt.earth/blog/indias-ev-charger-gap-only-71-public-ev-charging-stations-are-operational)), and 88% of EV owners say finding a safe, working charger is a major source of anxiety ([Exicom report, via Business Standard](https://www.business-standard.com/industry/auto/india-ev-sales-2026-charging-infrastructure-demand-gap-chargers-explained-126050900196_1.html)).

Uptime dashboards look fine while drivers are stranded. A charger usually drifts for a while before it reports a fault code. By the time an operator sees the failure, a driver is already standing at a dead charger, a technician has to be found, and the right part may not be in the van.

## What GridWise is

GridWise is an operations console for charge-point operators. It runs two loops on one stream of charger events:

**Fix the charger**
- Flink ML spots a drifting sensor and opens an early-warning case before the charger reports a fault code.
- Claude agents diagnose the fault. A Critic agent checks each draft against live data and sends weak ones back.
- A Dispatch agent sends a qualified technician, and a Parts agent reserves the right part.
- Fleet watch opens preventive cases on other chargers from the same batch.

**Keep drivers charging**
- Flink materialized tables find every driver whose session or booking depends on the failing charger.
- A Flink Streaming Agent offers each of them the nearest site with free bays.
- When a driver books, GridWise re-checks the site live. If it filled up in the meantime, it offers another one.

GridWise is built on Confluent Cloud utilizing streamhouse architecture:

| Confluent feature | What GridWise uses it for |
|---|---|
| Kafka and Schema Registry | Every charger event, case, diagnosis, work order and driver offer, with a schema per topic |
| Flink SQL | Fault detection per charger, and the latest state of every device |
| Flink ML | Anomaly detection and forecasts on charger temperatures, for early warnings |
| Flink materialized tables | Free bays per site, and drivers at risk |
| Streaming Agents | A drafter and a critic for diagnoses, and the driver recovery agent |
| Lightning Tables and the Real-Time Context Engine | Live lookups for the agents and the console, in tens of milliseconds |
| Tableflow | Case history as Iceberg tables, used to recalibrate the scorer |

The network is simulated: 3 operators, 33 sites, 118 chargers and 720 drivers. You can inject a fault from the console and watch both loops run.

## Commands to run it on your local

You need:
- Docker, running.
- The Confluent CLI, logged in as a user who can create environments:

  ```bash
  confluent login --save
  ```

- Python 3.9 or later.
- An Anthropic API key:

  ```bash
  export ANTHROPIC_API_KEY=your-key
  ```

Start GridWise:

```bash
./gridwise.sh up
```

Then open http://localhost:8088 and use **Inject fault** in the top bar. The first run creates a `gridwise` environment in your Confluent Cloud account (a Kafka cluster, Schema Registry, a Flink compute pool and API keys) and takes about 10 minutes.

| Command | What it does |
|---|---|
| `./gridwise.sh up` | Create or reuse the Confluent Cloud resources, then start the app. After `down`, it resumes the paused Flink jobs. |
| `./gridwise.sh down` | Stop the app and pause its Flink jobs, so they stop using Flink capacity. |
| `./gridwise.sh status` | Show what is running locally, and the Kafka cluster and Flink pool in Confluent Cloud. |
| `./gridwise.sh logs` | Follow the app's log. |
| `./gridwise.sh destroy` | Delete the `gridwise` environment and its API keys. It asks you to type the name first, and it cannot be undone. |

The Kafka cluster, Flink and the Streaming Agents are billed to your Confluent account, and the Claude agents use your Anthropic key. The Kafka cluster bills by the hour even after `down`, so run `./gridwise.sh destroy` when you are done.
