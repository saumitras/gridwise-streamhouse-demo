"""Real-Time Context Engine: Confluent's managed MCP server over the Lightning Tables.

The Claude agents in this app are "external agents" on the Context Engine: their query_live_tables tool calls the same MCP
endpoint (tools listTopics, getMetadata, queryData) that the Flink Streaming Agents use through CREATE CONNECTION ... mcp_server.
Plain JSON-RPC over streamable HTTP (initialize once, keep the Mcp-Session-Id), so it works from any worker thread.
"""
import json
import logging
import threading
import time

import httpx

from . import config

log = logging.getLogger("gridwise.rtce")
URL = config.env("RTCE_MCP_URL")
AUTH = (config.env("LIGHTNING_API_KEY"), config.env("LIGHTNING_API_SECRET"))
STATS = {"calls": 0, "ok": 0, "errors": 0, "last_ms": None, "last_error": None}
_lock = threading.Lock()
_session: dict = {"id": None, "n": 0}
_client = httpx.Client(timeout=25.0)
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


def enabled() -> bool:
    return bool(URL and AUTH[0])


def _parse(r: httpx.Response) -> dict:
    if "text/event-stream" in r.headers.get("content-type", ""):
        for line in r.text.splitlines():
            if line.startswith("data:"):
                d = json.loads(line[5:].strip())
                if "result" in d or "error" in d:
                    return d
        return {}
    return r.json() if r.content else {}


def _rpc(method: str, params: dict | None = None, notify: bool = False) -> dict:
    _session["n"] += 1
    body = {"jsonrpc": "2.0", "method": method, **({"params": params} if params is not None else {})}
    if not notify:
        body["id"] = _session["n"]
    h = dict(HEADERS)
    if _session["id"]:
        h["Mcp-Session-Id"] = _session["id"]
    r = _client.post(URL, auth=AUTH, headers=h, json=body)
    if r.status_code >= 300 and r.status_code != 202:
        raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
    if r.headers.get("mcp-session-id"):
        _session["id"] = r.headers["mcp-session-id"]
    return {} if notify else _parse(r)


def _ensure():
    if _session["id"]:
        return
    _rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": {"name": config.APP_NAME.lower(), "version": "1.0"}})
    _rpc("notifications/initialized", notify=True)


def call(tool: str, arguments: dict) -> dict:
    """Call one Context Engine tool; returns the decoded JSON payload (or {"error": ...})."""
    if not enabled():
        return {"error": "Real-Time Context Engine not configured"}
    STATS["calls"] += 1
    t0 = time.time()
    with _lock:
        for attempt in (1, 2):
            try:
                _ensure()
                d = _rpc("tools/call", {"name": tool, "arguments": arguments})
                if "error" in d:
                    raise RuntimeError(str(d["error"])[:300])
                res = d.get("result", {})
                text = "".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
                try:
                    out = json.loads(text) if text else res.get("structuredContent", {})
                except ValueError:
                    out = {"text": text[:4000]}
                STATS["ok"] += 1
                STATS["last_ms"] = int((time.time() - t0) * 1000)
                return out if isinstance(out, dict) else {"result": out}
            except Exception as e:
                _session["id"] = None  # session expired or broken: re-initialize once
                if attempt == 2:
                    STATS["errors"] += 1
                    STATS["last_error"] = str(e)[:200]
                    log.warning("rtce %s failed: %s", tool, e)
                    return {"error": str(e)[:300]}
    return {"error": "unreachable"}


def query(topic_name: str, sql: str, max_rows: int = 20) -> dict:
    return call("queryData", {"topic_name": topic_name, "query": sql, "max_result_rows": max(1, min(int(max_rows or 20), 200))})
