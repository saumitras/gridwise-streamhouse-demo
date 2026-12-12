"""The event bus. Agents only talk to each other through topics.

MemoryBus: in-process topics with per-consumer-group delivery (offline rehearsal, tests).
KafkaBus:  Kafka protocol via confluent-kafka. With KAFKA_API_KEY set it talks to Confluent Cloud (SASL_SSL) and, with
           SCHEMA_REGISTRY_URL set, registers a JSON Schema per topic so Flink, Tableflow and Lightning Tables read the
           topics as typed tables.
"""
import json
import logging
import queue
import threading
import time
from collections import defaultdict
from typing import Callable

from . import config
from .topics import FLINK_OWNED, TOPICS, decode, encode, json_schema, short, topic

log = logging.getLogger("gridwise.bus")
Handler = Callable[[str, dict], None]  # (short topic name, decoded message)


class MemoryBus:
    kind = "memory"
    label = "In-process bus (offline mode)"

    def __init__(self):
        self.lock = threading.Lock()
        self.logs: dict[str, list] = defaultdict(list)
        self.subs: list[tuple[set, queue.Queue]] = []
        self.taps: list[Handler] = []

    def publish(self, name: str, value: dict, key: str | None = None):
        wire = encode(name, value)  # same shape as on Kafka
        msg = decode(name, json.loads(json.dumps(wire)))
        with self.lock:
            self.logs[name].append(msg)
            subs = [q for names, q in self.subs if name in names]
            taps = list(self.taps)
        for q in subs:
            q.put((name, msg))
        for t in taps:
            try:
                t(name, msg)
            except Exception:  # a UI tap must never break producers
                log.exception("tap failed")

    def subscribe(self, group: str, names: list[str], handler: Handler, from_beginning: bool = False):
        q: queue.Queue = queue.Queue()
        with self.lock:
            if from_beginning:
                for n in names:
                    for m in self.logs[n]:
                        q.put((n, m))
            self.subs.append((set(names), q))

        def run():
            while True:
                n, m = q.get()
                try:
                    handler(n, m)
                except Exception:
                    log.exception("%s failed on %s", group, n)
        threading.Thread(target=run, name=f"sub-{group}", daemon=True).start()

    def tap(self, handler: Handler):
        with self.lock:
            self.taps.append(handler)

    def ensure_topics(self):
        return {"created": [], "existing": list(TOPICS)}

    def health(self) -> dict:
        return {"ok": True, "detail": "in-process topics", "messages": sum(len(v) for v in self.logs.values())}


class KafkaBus:
    kind = "kafka"

    def __init__(self):
        from confluent_kafka import Producer
        self.cloud = bool(config.KAFKA_API_KEY)
        self.label = "Confluent Cloud (Kafka, AWS ap-south-1)" if self.cloud else f"Kafka at {config.KAFKA_BOOTSTRAP}"
        self.base = {"bootstrap.servers": config.KAFKA_BOOTSTRAP}
        if self.cloud:
            self.base.update({"security.protocol": "SASL_SSL", "sasl.mechanisms": "PLAIN",
                              "sasl.username": config.KAFKA_API_KEY, "sasl.password": config.KAFKA_API_SECRET})
        self.producer = Producer({**self.base, "linger.ms": 20, "compression.type": "lz4", "client.id": "gridwise"})
        self.sr = None
        self.serializers, self.deserializers = {}, {}
        if config.SR_URL:
            from confluent_kafka.schema_registry import SchemaRegistryClient
            conf = {"url": config.SR_URL}
            if config.SR_API_KEY:
                conf["basic.auth.user.info"] = f"{config.SR_API_KEY}:{config.SR_API_SECRET}"
            self.sr = SchemaRegistryClient(conf)
        self.taps: list[Handler] = []
        self.sent = 0
        self.errors = 0
        threading.Thread(target=self._poll, daemon=True, name="producer-poll").start()

    # --- serialization: JSON Schema via Schema Registry when configured, plain JSON otherwise
    def _ser(self, name):
        if not self.sr:
            return None
        if name not in self.serializers:
            from confluent_kafka.schema_registry.json_schema import JSONSerializer
            self.serializers[name] = JSONSerializer(json.dumps(json_schema(name)), self.sr,
                                                    conf={"auto.register.schemas": True, "validate": False})
        return self.serializers[name]

    def _deser(self, name):
        if name not in self.deserializers:
            from confluent_kafka.schema_registry.json_schema import JSONDeserializer
            self.deserializers[name] = JSONDeserializer(None, schema_registry_client=self.sr) if self.sr else None
        return self.deserializers[name]

    def _poll(self):
        while True:
            self.producer.poll(0.2)

    def _delivered(self, err, msg):
        if err:
            self.errors += 1
            log.warning("delivery failed: %s", err)

    def publish(self, name: str, value: dict, key: str | None = None):
        from confluent_kafka.serialization import MessageField, SerializationContext
        wire = encode(name, value)
        k = key if key is not None else value.get(TOPICS[name][0])
        ser = self._ser(name)
        data = ser(wire, SerializationContext(topic(name), MessageField.VALUE)) if ser else json.dumps(wire).encode()
        for _ in range(3):
            try:
                self.producer.produce(topic(name), value=data, key=(str(k).encode() if k is not None else None),
                                      on_delivery=self._delivered)
                break
            except BufferError:
                self.producer.poll(0.5)
        self.sent += 1

    def _decode(self, name, raw: bytes):
        from confluent_kafka.serialization import MessageField, SerializationContext
        if raw is None:
            return None
        if raw[:1] == b"\x00":  # Schema Registry wire format
            de = self._deser(name)
            if de:
                return decode(name, de(raw, SerializationContext(topic(name), MessageField.VALUE)))
            return decode(name, json.loads(raw[5:]))
        return decode(name, json.loads(raw))

    def subscribe(self, group: str, names: list[str], handler: Handler, from_beginning: bool = False):
        from confluent_kafka import Consumer

        def run():
            # one group per process start: a restart never waits for the previous members' session to time out
            # Flink writes with transactions committed about once a minute; read its outputs uncommitted so an early warning
            # is seen in seconds (the agents treat them as signals and check the live tables before acting)
            flink = any(n in FLINK_OWNED for n in names)
            c = Consumer({**self.base, "group.id": f"gridwise-{group}-{config.RUN_ID}-{PROC}", "session.timeout.ms": 10000,
                          "auto.offset.reset": "earliest" if from_beginning else "latest", "enable.auto.commit": True,
                          **({"isolation.level": "read_uncommitted"} if flink else {})})
            c.subscribe([topic(n) for n in names])
            while True:
                m = c.poll(0.5)
                if m is None:
                    continue
                if m.error():
                    log.debug("consumer %s: %s", group, m.error())
                    continue
                n = short(m.topic())
                try:
                    handler(n, self._decode(n, m.value()))
                except Exception:
                    log.exception("%s failed on %s", group, n)
        threading.Thread(target=run, name=f"sub-{group}", daemon=True).start()

    def tap(self, handler: Handler):
        # the UI tap is its own consumer group from "latest": it shows what flows now
        import uuid
        self.subscribe(f"ui-{uuid.uuid4().hex[:6]}", list(TOPICS), handler)

    def ensure_topics(self) -> dict:
        from confluent_kafka.admin import AdminClient, NewTopic
        admin = AdminClient(self.base)
        existing = set(admin.list_topics(timeout=15).topics)
        new = []
        for n, (_, _, compacted, _) in TOPICS.items():
            if topic(n) in existing or n in FLINK_OWNED:
                continue
            cfg = {"cleanup.policy": "compact"} if compacted else {"retention.ms": str(7 * 24 * 3600 * 1000)}
            new.append(NewTopic(topic(n), num_partitions=1,
                                replication_factor=-1, config=cfg))
        created = []
        if new:
            for t, f in admin.create_topics(new).items():
                try:
                    f.result()
                    created.append(t)
                except Exception as e:
                    log.warning("create %s: %s", t, e)
        if self.sr:  # register schemas up front so Flink sees the tables before the first message
            for n in [t for t in TOPICS if t not in FLINK_OWNED]:
                self._ser(n)
                try:
                    from confluent_kafka.schema_registry import Schema
                    self.sr.register_schema(f"{topic(n)}-value", Schema(json.dumps(json_schema(n)), "JSON"))
                except Exception as e:
                    log.warning("schema %s: %s", n, e)
        return {"created": created, "existing": sorted(existing & {topic(n) for n in TOPICS})}

    def health(self) -> dict:
        return {"ok": self.errors == 0, "detail": self.label, "messages": self.sent, "errors": self.errors}


import uuid as _uuid

PROC = _uuid.uuid4().hex[:6]
_bus = None


def get():
    global _bus
    if _bus is None:
        _bus = KafkaBus() if config.BUS == "kafka" else MemoryBus()
    return _bus
