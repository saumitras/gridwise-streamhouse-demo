"""Read the latest messages from Flink-owned topics (sentinel_cases, device_state) on Confluent Cloud."""
import sys, time, uuid
sys.path.insert(0, ".")
from confluent_kafka import Consumer
from gridwise import bus, config
from gridwise.topics import topic
b = bus.get()
names = sys.argv[1:] or ["sentinel_cases", "device_state"]
c = Consumer({**b.base, "group.id": f"gridwise-peek-{uuid.uuid4().hex[:6]}", "auto.offset.reset": "earliest"})
c.subscribe([topic(n) for n in names])
seen = {}
end = time.time() + 25
while time.time() < end:
    m = c.poll(1.0)
    if m is None or m.error():
        continue
    n = m.topic()
    seen.setdefault(n, []).append(b._decode(n[len(config.TOPIC_PREFIX):], m.value()))
c.close()
for n, rows in seen.items():
    print(n, len(rows), "messages; last:", rows[-1])
