"""MCP server exposing the agents' tools over streamable HTTP, so Confluent Flink Streaming Agents can call them
(CREATE CONNECTION ... 'type'='mcp_server' + CREATE TOOL ... 'type'='mcp'). Runs inside the app process, so the tools
read the same live state. Protected by a bearer token (MCP_TOKEN in .env) when it is exposed through a tunnel."""
import json
import logging
import threading

from . import config, tools

log = logging.getLogger("gridwise.mcp")
EXPOSED = ["get_device_state", "get_recent_events", "lookup_code", "similar_cases", "graph_paths", "fleet_context", "score_causes",
           "next_best_check", "get_case", "find_engineers", "check_inventory", "fix_for", "find_fleet_peers"]


def build():
    from mcp.server.mcpserver import MCPServer

    srv = MCPServer("chargeops", instructions="Tools for EV fast-charger field service: live charger state (Lightning-Table views), "
                    "knowledge base, similar cases, knowledge graph, and the deterministic calibrated scorer score_causes.")
    for name in EXPOSED:
        fn, desc, _ = tools.SPECS[name]
        # register with the real signature so MCP derives the input schema from the type hints
        srv.tool(name=name, description=desc, structured_output=False)(fn)
    return srv


class BearerAuth:
    def __init__(self, app, token: str):
        self.app, self.token = app, token

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and self.token:
            hdrs = dict(scope.get("headers") or [])
            auth = hdrs.get(b"authorization", b"").decode()
            if auth != f"Bearer {self.token}":
                await send({"type": "http.response.start", "status": 401, "headers": [(b"content-type", b"text/plain")]})
                await send({"type": "http.response.body", "body": b"unauthorized"})
                return
        await self.app(scope, receive, send)


def start(port: int = 8765):
    import uvicorn
    from mcp.server.transport_security import TransportSecuritySettings

    app = build().streamable_http_app(stateless_http=True, json_response=True, host="0.0.0.0",
                                      transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
    app = BearerAuth(app, config.env("MCP_TOKEN"))
    server = uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=port, log_level="warning"))
    threading.Thread(target=server.run, daemon=True, name="mcp").start()
    log.info("MCP server on :%s/mcp", port)
    return server
