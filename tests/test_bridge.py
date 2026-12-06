import asyncio

import pytest

from claude_swarm.bridge import BridgeError, BrowserBridge

AGENT = {"id": "lead", "name": "Lead", "color": "#fff", "region": [0, 0, 1, 1]}


def make_bridge(timeout=1.0):
    sent = []
    bridge = BrowserBridge(send=lambda event, data, sid: sent.append((event, data, sid)), timeout=timeout)
    return bridge, sent


async def test_call_without_tab_fails_fast():
    bridge, sent = make_bridge()
    with pytest.raises(BridgeError, match="No ComfyUI tab"):
        await bridge.call(AGENT, "get_graph", {})
    assert sent == []


async def test_call_round_trip():
    bridge, sent = make_bridge()
    bridge.attach("tab-1")
    task = asyncio.create_task(bridge.call(AGENT, "add_node", {"type": "KSampler"}))
    await asyncio.sleep(0)
    event, data, sid = sent[0]
    assert (event, sid) == ("claude.op", "tab-1")
    assert data["op"] == "add_node" and data["agent"] == AGENT and data["args"] == {"type": "KSampler"}
    assert bridge.resolve(data["op_id"], True, {"id": 7}) is True
    assert await task == {"id": 7}
    assert bridge.resolve(data["op_id"], True, {}) is False  # already settled


async def test_call_error_from_browser():
    bridge, sent = make_bridge()
    bridge.attach("tab-1")
    task = asyncio.create_task(bridge.call(AGENT, "connect", {}))
    await asyncio.sleep(0)
    bridge.resolve(sent[0][1]["op_id"], False, error="type mismatch")
    with pytest.raises(BridgeError, match="type mismatch"):
        await task


async def test_call_times_out():
    bridge, _ = make_bridge(timeout=0.05)
    bridge.attach("tab-1")
    with pytest.raises(BridgeError, match="did not answer"):
        await bridge.call(AGENT, "get_graph", {})


async def test_cancel_all_rejects_pending():
    bridge, _ = make_bridge()
    bridge.attach("tab-1")
    task = asyncio.create_task(bridge.call(AGENT, "get_graph", {}))
    await asyncio.sleep(0)
    bridge.cancel_all("Stopped by user")
    with pytest.raises(BridgeError, match="Stopped by user"):
        await task
