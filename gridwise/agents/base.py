"""Common plumbing: an agent subscribes to topics with its own consumer group and handles messages on a small worker
pool, one case at a time (per-case lock), so a slow model call never blocks the stream."""
import logging
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from .. import bus, config
from ..llm import trace

log = logging.getLogger("gridwise.agents")


class Agent:
    name = "agent"
    topics: list[str] = []
    workers = 4
    llm = True

    def __init__(self):
        self.pool = ThreadPoolExecutor(self.workers, thread_name_prefix=self.name)
        self.locks = defaultdict(threading.Lock)
        self.bus = bus.get()
        self.handled = 0
        self.busy = 0

    def start(self):
        if config.AGENT_RUNTIME.get(self.name) != "python":
            log.info("%s runs in %s, not here", self.name, config.AGENT_RUNTIME.get(self.name))
            return
        self.bus.subscribe(self.name, self.topics, self._dispatch)

    def wants(self, topic: str, m: dict) -> bool:
        return True

    def _dispatch(self, topic, m):
        if not self.wants(topic, m):
            return
        self.pool.submit(self._run, topic, m)

    def _run(self, topic, m):
        key = m.get("case_id") or m.get("charger_id") or "-"
        with self.locks[key]:
            self.busy += 1
            try:
                self.handle(topic, m)
                self.handled += 1
            except Exception as e:
                log.exception("%s failed", self.name)
                trace(self.name, m.get("case_id"), "error", error=f"{type(e).__name__}: {e}"[:300])
            finally:
                self.busy -= 1

    def handle(self, topic: str, m: dict):
        raise NotImplementedError

    def publish(self, topic, value):
        self.bus.publish(topic, value)
