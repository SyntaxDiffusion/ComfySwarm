import json

from claude_swarm.bridge import BridgeError
from claude_swarm.catalog import Catalog
from claude_swarm.regions import Region
from claude_swarm.tools import LEAD_ONLY, AgentContext, build_tools, tool_names

OBJECT_INFO = {
    "KSampler": {"input": {"required": {"seed": ["INT", {}]}}, "output": ["LATENT"]},
    "EmptyLatentImage": {"input": {}, "output": ["LATENT"]},
}


class FakeBridge:
    def __init__(self):
        self.calls = []
        self.next_id = 100

    async def call(self, agent, op, args):
        self.calls.append((agent["id"], op, args))
        if op == "add_node":
            self.next_id += 1
            return {"id": self.next_id, "type": args["type"]}
        if op == "fail":
            raise BridgeError("nope")
        return {"ok": True}


class FakeLead:
    def __init__(self):
        self.calls = []

    async def spawn_builder(self, name, task):
        self.calls.append(("spawn", name, task))
        return {"builder_id": "b1"}

    async def wait_builders(self, timeout):
        self.calls.append(("wait", timeout))
        return {"done": True, "builders": []}

    async def message_builder(self, lead, builder_id, message):
        self.calls.append(("message", builder_id, message))
        return {"delivered": True}

    async def stop_builder(self, builder_id):
        self.calls.append(("stop", builder_id))
        return {"stopped": builder_id}

    async def tidy_canvas(self, lead):
        self.calls.append(("tidy",))
        return {"order": ["A", "B"]}

    async def queue_workflow(self, lead):
        return {"prompt_id": "p1"}

    async def wait_result(self, prompt_id, timeout):
        return {"status": "success"}

    async def view_outputs(self, prompt_id, max_images):
        return [{"type": "text", "text": "9: a.png"}, {"type": "image", "data": "AAA", "mimeType": "image/png"}]


def catalog():
    async def loader():
        return OBJECT_INFO

    return Catalog(loader, lambda f: {"checkpoints": ["x.safetensors"]}[f], lambda name: [])


def ctx(role="builder"):
    return AgentContext(agent_id=role, name=role.title(), role=role, color="#f00", region=Region(1000, 0, 1050, 1100))


def tools_for(c, bridge=None, lead=None):
    return {t.name: t for t in build_tools(c, catalog(), bridge or FakeBridge(), lead)}


def payload(result):
    return json.loads(result["content"][0]["text"])


def test_builder_has_no_lead_tools():
    assert not set(tool_names("builder")) & LEAD_ONLY
    assert LEAD_ONLY <= set(tool_names("lead"))
    assert set(tools_for(ctx("builder"))) == set(tool_names("builder"))
    assert set(tools_for(ctx("lead"), lead=FakeLead())) == set(tool_names("lead"))


async def test_add_node_rejects_unknown_type_without_touching_browser():
    bridge = FakeBridge()
    result = await tools_for(ctx(), bridge)["add_node"].handler({"type": "Nope"})
    assert result["is_error"] is True
    assert "Unknown node type" in result["content"][0]["text"]
    assert bridge.calls == []


async def test_add_node_auto_places_and_records_ownership_and_log():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})
    await tools["add_node"].handler({"type": "KSampler", "pos": [0, 0], "widgets": {"seed": 5}})
    (_, op1, a1), (_, _, a2) = bridge.calls
    assert op1 == "add_node"
    assert a1["pos"] == c.region.slot(0)
    assert a2["pos"] == [1000.0, 0.0]  # clamped into region
    assert a2["widgets"] == {"seed": 5}
    assert c.owned == {101, 102}
    assert c.log == ["+ KSampler #101", "+ KSampler #102"]


async def test_builder_cannot_touch_foreign_nodes():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})
    result = await tools["set_widget"].handler({"node_id": 5, "name": "seed", "value": 1})
    assert result["is_error"] is True
    assert "own nodes" in result["content"][0]["text"]
    assert c.log[-1].startswith("✗ set_widget")
    ok = await tools["set_widget"].handler({"node_id": "101", "name": "seed", "value": 1})
    assert "is_error" not in ok
    assert bridge.calls[-1] == ("builder", "set_widget", {"node_id": 101, "name": "seed", "value": 1})


async def test_lead_can_touch_any_node():
    bridge = FakeBridge()
    tools = tools_for(ctx("lead"), bridge, FakeLead())
    result = await tools["connect"].handler({"from_node": 1, "from_slot": "LATENT", "to_node": 2, "to_slot": 0})
    assert "is_error" not in result
    assert bridge.calls[-1][1] == "connect"


async def test_remove_node_drops_ownership():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})
    await tools["remove_node"].handler({"node_id": 101})
    assert c.owned == set()


async def test_arrange_group_sends_region_origin_and_color_and_records_group():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})
    await tools["arrange_group"].handler({"title": "Sampling", "node_ids": [101]})
    assert bridge.calls[-1] == ("builder", "arrange_group",
                                {"title": "Sampling", "node_ids": [101], "color": "#f00", "origin": [1000, 0]})
    assert c.groups == ["Sampling"]
    denied = await tools["arrange_group"].handler({"title": "X", "node_ids": [7]})
    assert denied["is_error"] is True


async def test_lead_arrange_group_lets_browser_pick_origin():
    bridge = FakeBridge()
    tools = tools_for(ctx("lead"), bridge, FakeLead())
    await tools["arrange_group"].handler({"title": "Output", "node_ids": [3, 4]})
    assert "origin" not in bridge.calls[-1][2]


async def test_lead_messages_are_appended_to_the_next_tool_result():
    c = ctx()
    tools = tools_for(c)
    c.inbox.append("use dpmpp_2m, not euler")
    result = await tools["search_nodes"].handler({"query": "latent"})
    assert result["content"][-1] == {"type": "text", "text": "[Lead]: use dpmpp_2m, not euler"}
    assert c.inbox == []
    again = await tools["search_nodes"].handler({"query": "latent"})
    assert len(again["content"]) == 1


async def test_bridge_errors_become_tool_errors():
    class Failing(FakeBridge):
        async def call(self, agent, op, args):
            raise BridgeError("No ComfyUI tab is connected.")

    result = await tools_for(ctx("lead"), Failing(), FakeLead())["get_graph"].handler({})
    assert result == {"content": [{"type": "text", "text": "No ComfyUI tab is connected."}], "is_error": True}


async def test_list_models_and_search():
    tools = tools_for(ctx())
    assert payload(await tools["list_models"].handler({"folder": "checkpoints"})) == ["x.safetensors"]
    found = payload(await tools["search_nodes"].handler({"query": "latent"}))
    assert found[0]["type"] == "EmptyLatentImage"


async def test_lead_tools_delegate():
    lead = FakeLead()
    tools = tools_for(ctx("lead"), FakeBridge(), lead)
    assert payload(await tools["spawn_builder"].handler({"name": "Loader", "task": "load sdxl"})) == {"builder_id": "b1"}
    assert payload(await tools["wait_builders"].handler({})) == {"done": True, "builders": []}
    await tools["message_builder"].handler({"builder_id": "b1", "message": "use euler"})
    await tools["stop_builder"].handler({"builder_id": "b1"})
    assert payload(await tools["tidy_canvas"].handler({})) == {"order": ["A", "B"]}
    assert lead.calls == [("spawn", "Loader", "load sdxl"), ("wait", 20.0), ("message", "b1", "use euler"),
                          ("stop", "b1"), ("tidy",)]
    assert payload(await tools["queue_workflow"].handler({})) == {"prompt_id": "p1"}
    images = await tools["view_outputs"].handler({"prompt_id": "p1"})
    assert images["content"][1]["type"] == "image"


async def test_get_graph_passes_filters_through():
    bridge = FakeBridge()
    tools = tools_for(ctx("lead"), bridge, FakeLead())
    await tools["get_graph"].handler({})
    await tools["get_graph"].handler({"type": "SaveImage", "node_ids": ["7", 8]})
    assert bridge.calls[-2] == ("lead", "get_graph", {})
    assert bridge.calls[-1] == ("lead", "get_graph", {"type": "SaveImage", "node_ids": [7, 8]})


async def test_builder_may_wire_shared_nodes_into_its_own_inputs_but_not_out_of_them():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})  # 101
    into_own = await tools["connect"].handler({"from_node": 4, "from_slot": "MODEL", "to_node": 101, "to_slot": "model"})
    assert "is_error" not in into_own
    assert bridge.calls[-1] == ("builder", "connect",
                                {"from_node": 4, "from_slot": "MODEL", "to_node": 101, "to_slot": "model"})
    into_foreign = await tools["connect"].handler({"from_node": 101, "from_slot": 0, "to_node": 4, "to_slot": 0})
    assert into_foreign["is_error"] is True
    assert "inputs" in into_foreign["content"][0]["text"]


async def test_connect_many_sends_one_batch_and_logs_it():
    bridge, c = FakeBridge(), ctx("lead")
    tools = tools_for(c, bridge, FakeLead())
    links = [{"from_node": 1, "from_slot": "MODEL", "to_node": "2", "to_slot": "model"},
             {"from_node": "1", "from_slot": 1, "to_node": 3, "to_slot": 0}]
    result = await tools["connect_many"].handler({"links": links})
    assert "is_error" not in result
    assert bridge.calls == [("lead", "connect_many", {"links": [
        {"from_node": 1, "from_slot": "MODEL", "to_node": 2, "to_slot": "model"},
        {"from_node": 1, "from_slot": 1, "to_node": 3, "to_slot": 0}]})]
    assert c.log[-1] == "⇉ 2 links"


async def test_builder_connect_many_is_rejected_whole_if_any_target_is_foreign():
    bridge, c = FakeBridge(), ctx()
    tools = tools_for(c, bridge)
    await tools["add_node"].handler({"type": "KSampler"})  # 101
    links = [{"from_node": 4, "from_slot": 0, "to_node": 101, "to_slot": 0},
             {"from_node": 101, "from_slot": 0, "to_node": 9, "to_slot": 0}]
    result = await tools["connect_many"].handler({"links": links})
    assert result["is_error"] is True
    assert [call[1] for call in bridge.calls] == ["add_node"]


async def test_connect_many_rejects_an_empty_batch():
    result = await tools_for(ctx("lead"), FakeBridge(), FakeLead())["connect_many"].handler({"links": []})
    assert result["is_error"] is True
