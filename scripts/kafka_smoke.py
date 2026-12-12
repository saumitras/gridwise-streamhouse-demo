"""Kafka-path smoke test: topics, produce/consume through KafkaBus, and the agent chain on a real broker."""
import os, sys
os.environ.update({"BUS": "kafka", "KAFKA_BOOTSTRAP": os.environ.get("KAFKA_BOOTSTRAP", "localhost:9092"), "KAFKA_API_KEY": "", "RUN_ID": os.environ.get("RUN_ID", "k1")})
sys.argv = [sys.argv[0], "connector_overheat", sys.argv[1] if len(sys.argv) > 1 else "110"]
from gridwise import bus
print(bus.get().label, bus.get().ensure_topics())
import runpy; runpy.run_module("scripts.smoke", run_name="__main__")
