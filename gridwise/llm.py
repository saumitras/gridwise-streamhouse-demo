"""Claude tool-use loop shared by every agent. Each model turn and tool call is published to agent_traces, so the
dashboard shows the glass box: what the agent looked at, which tools it called and what they returned."""
import json
import logging
import time

import anthropic

from . import bus, config
from .tools import SPECS
from .world import iso

log = logging.getLogger("gridwise.llm")
_client = None


def client():
    global _client
    if _client is None:
        _client = anthropic.Anthropic(max_retries=3, timeout=120)
    return _client


def trace(agent: str, case_id: str | None, step: str, ms: int = 0, **detail):
    bus.get().publish("agent_traces", {"agent": agent, "case_id": case_id or "-", "ts": iso(), "step": step, "ms": int(ms), **detail})


def _summ(v, n=600):
    s = json.dumps(v, ensure_ascii=False, default=str)
    return s if len(s) <= n else s[:n] + "…"


def run(agent: str, case_id: str | None, system: str, user_content, tools: list[str], final_tool: dict,
        max_turns: int = 8, extra_tools: dict | None = None) -> tuple[dict | None, list]:
    """Run one agent turn-loop. `final_tool` = {"name","description","input_schema"}: the agent ends by calling it.
    Returns (final tool input or None, list of tool calls made [{name, input, output}])."""
    model = config.MODELS.get(agent, config.DEFAULT_MODEL)
    specs = {**{n: SPECS[n] for n in tools}, **(extra_tools or {})}
    tool_defs = [{"name": n, "description": d, "input_schema": s} for n, (f, d, s) in specs.items()]
    tool_defs.append({**final_tool, "strict": True})
    messages = [{"role": "user", "content": user_content}]
    calls = []
    kw = {}
    if model.startswith(("claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable")):
        kw = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    for turn in range(max_turns):
        t0 = time.time()
        try:
            resp = client().beta.messages.create(model=model, max_tokens=8000, system=system, tools=tool_defs,
                                                 messages=messages, output_config={"effort": config.EFFORT}, **kw)
        except anthropic.APIStatusError as e:
            trace(agent, case_id, "llm_error", (time.time() - t0) * 1000, error=f"{e.status_code}: {str(e)[:200]}")
            raise
        ms = (time.time() - t0) * 1000
        text = " ".join(b.text for b in resp.content if b.type == "text").strip()
        uses = [b for b in resp.content if b.type == "tool_use"]
        trace(agent, case_id, "model_turn", ms, model=resp.model, turn=turn + 1, text=text[:500],
              tool_calls=[u.name for u in uses], input_tokens=resp.usage.input_tokens, output_tokens=resp.usage.output_tokens,
              stop_reason=resp.stop_reason)
        if resp.stop_reason == "refusal":
            return None, calls
        if not uses:
            if turn < max_turns - 1:  # nudge it to finish through the submit tool
                messages.append({"role": "assistant", "content": resp.content})
                messages.append({"role": "user", "content": f"Finish by calling {final_tool['name']}."})
                continue
            return None, calls
        messages.append({"role": "assistant", "content": resp.content})
        results = []
        final = None
        for u in uses:
            if u.name == final_tool["name"]:
                final = dict(u.input)
                results.append({"type": "tool_result", "tool_use_id": u.id, "content": "submitted"})
                continue
            t1 = time.time()
            try:
                fn = specs[u.name][0]
                out = fn(**u.input)
                err = False
            except Exception as e:  # report tool errors to the model instead of crashing the agent
                out, err = {"error": f"{type(e).__name__}: {e}"}, True
            calls.append({"name": u.name, "input": u.input, "output": out})
            trace(agent, case_id, "tool_call", (time.time() - t1) * 1000, tool=u.name, input=_summ(u.input, 300), output=_summ(out))
            results.append({"type": "tool_result", "tool_use_id": u.id, "content": json.dumps(out, default=str)[:12000], "is_error": err})
        if final is not None:
            return final, calls
        messages.append({"role": "user", "content": results})
    return None, calls


def image_block(data: bytes, media_type: str) -> dict:
    import base64
    return {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(data).decode()}}
