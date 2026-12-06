"""Per-agent MCP tools. Graph ops go to the browser; lookups are answered here.

Sandbox: agents get only these tools. Builders may only modify nodes they created
(wiring a shared node's output into their own input counts as modifying only their node);
the lead may modify any node. Positions are clamped into the agent's region.
Lead instructions queued in a builder's inbox are appended to its next tool result.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Protocol

from claude_agent_sdk import SdkMcpTool, ToolAnnotations, create_sdk_mcp_server, tool

from .bridge import BridgeError
from .catalog import Catalog, CatalogError
from .regions import Region

SERVER_NAME = "comfy"

COMMON = [
    "search_nodes", "get_node_schema", "list_models", "get_graph", "add_node",
    "connect", "connect_many", "set_widget", "move_node", "remove_node", "arrange_group",
]
LEAD_ONLY = {
    "spawn_builder", "wait_builders", "message_builder", "stop_builder", "tidy_canvas",
    "queue_workflow", "wait_result", "view_outputs", "find_templates", "read_template",
}


def tool_names(role: str) -> list[str]:
    return COMMON + (sorted(LEAD_ONLY) if role == "lead" else [])


@dataclass
class AgentContext:
    agent_id: str
    name: str
    role: str  # "lead" | "builder"
    color: str
    region: Region
    task: str = ""
    state: str = "idle"
    owned: set = field(default_factory=set)
    placed: int = 0
    log: list = field(default_factory=list)  # compact action history, read by the lead
    inbox: list = field(default_factory=list)  # lead instructions not yet delivered
    groups: list = field(default_factory=list)  # group titles this agent arranged

    def public(self) -> dict:
        return {"id": self.agent_id, "name": self.name, "role": self.role,
                "color": self.color, "region": self.region.as_list()}


class LeadOps(Protocol):
    async def spawn_builder(self, name: str, task: str) -> dict: ...
    async def wait_builders(self, timeout: float) -> dict: ...
    async def message_builder(self, lead: AgentContext, builder_id: str, message: str) -> dict: ...
    async def stop_builder(self, builder_id: str) -> dict: ...
    async def tidy_canvas(self, lead: AgentContext) -> dict: ...
    async def queue_workflow(self, lead: AgentContext) -> dict: ...
    async def wait_result(self, prompt_id: str, timeout: float) -> dict: ...
    async def view_outputs(self, prompt_id: str, max_images: int) -> list[dict]: ...


def ok(data: Any) -> dict:
    text = data if isinstance(data, str) else json.dumps(data, default=str)
    return {"content": [{"type": "text", "text": text}]}


def fail(message: str) -> dict:
    return {"content": [{"type": "text", "text": message}], "is_error": True}


def schema(properties: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": properties, "required": required}


NODE_ID = {"type": ["integer", "string"], "description": "Node id from add_node/get_graph"}
SLOT = {"type": ["integer", "string"], "description": "Slot index or slot name"}
POS = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2,
       "description": "[x, y] in graph units; clamped into your region"}
NODE_IDS = {"type": "array", "items": NODE_ID}
LINK = {"type": "object", "required": ["from_node", "from_slot", "to_node", "to_slot"],
        "properties": {"from_node": NODE_ID, "from_slot": SLOT, "to_node": NODE_ID, "to_slot": SLOT}}


def _nid(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return value


def build_tools(ctx: AgentContext, catalog: Catalog, bridge, lead_ops: LeadOps | None = None) -> list[SdkMcpTool]:
    def guarded(name):
        def wrap(fn):
            async def wrapper(args):
                try:
                    result = await fn(args)
                except (BridgeError, CatalogError, PermissionError, ValueError) as e:
                    ctx.log.append(f"✗ {name}: {str(e)[:120]}")
                    result = fail(str(e))
                if ctx.inbox:
                    result["content"] = list(result["content"]) + [
                        {"type": "text", "text": f"[Lead]: {m}"} for m in ctx.inbox
                    ]
                    ctx.inbox.clear()
                return result
            return wrapper
        return wrap

    async def send(op: str, args: dict) -> dict:
        return await bridge.call(ctx.public(), op, args)

    def check_owned(*node_ids) -> None:
        if ctx.role == "lead":
            return
        foreign = [n for n in node_ids if n not in ctx.owned]
        if foreign:
            raise PermissionError(
                f"{ctx.name} may only touch its own nodes {sorted(ctx.owned)}, not {foreign}. "
                "Leave cross-section wiring to the lead and list it in your summary."
            )

    @tool("search_nodes", "Find ComfyUI node types by keywords. Returns type names for get_node_schema/add_node.",
          schema({"query": {"type": "string"}, "limit": {"type": "integer"}}, ["query"]))
    @guarded("search_nodes")
    async def search_nodes(args):
        return ok(await catalog.search(args["query"], int(args.get("limit") or 15)))

    @tool("get_node_schema", "Inputs (widgets vs links, combo options, defaults) and outputs of a node type.",
          schema({"type": {"type": "string"}}, ["type"]))
    @guarded("get_node_schema")
    async def get_node_schema(args):
        return ok(await catalog.schema(args["type"]))

    @tool("list_models", "List model filenames in a folder (checkpoints, loras, vae, upscale_models, ...).",
          schema({"folder": {"type": "string"}}, ["folder"]))
    @guarded("list_models")
    async def list_models(args):
        return ok(catalog.models(args["folder"]))

    @tool("get_graph", "Canvas overview: totals, bounds, groups, and a compact row per node (id, type, title, pos, "
                       "group). type filters rows by a type/title substring (e.g. 'SaveImage'); node_ids returns full "
                       "detail (widgets, inputs, outputs, incoming links) for just those nodes.",
          schema({"type": {"type": "string"}, "node_ids": NODE_IDS}, []),
          annotations=ToolAnnotations(readOnlyHint=True, maxResultSizeChars=400_000))
    @guarded("get_graph")
    async def get_graph(args):
        query = {}
        if args.get("type"):
            query["type"] = args["type"]
        if args.get("node_ids"):
            query["node_ids"] = [_nid(n) for n in args["node_ids"]]
        return ok(await send("get_graph", query))

    @tool("add_node", "Add a node to the canvas (animated), with optional widget values and title. "
                      "Placement is automatic; arrange_group lays the section out afterwards.",
          schema({"type": {"type": "string"}, "pos": POS, "widgets": {"type": "object"}, "title": {"type": "string"}},
                 ["type"]))
    @guarded("add_node")
    async def add_node(args):
        await catalog.schema(args["type"])  # raises CatalogError for unknown types
        pos = ctx.region.clamp(args["pos"]) if args.get("pos") else ctx.region.slot(ctx.placed)
        ctx.placed += 1
        payload = {"type": args["type"], "pos": pos, "widgets": args.get("widgets") or {}}
        if args.get("title"):
            payload["title"] = args["title"]
        result = await send("add_node", payload)
        node_id = _nid(result.get("id"))
        ctx.owned.add(node_id)
        ctx.log.append(f"+ {args.get('title') or args['type']} #{node_id}")
        return ok(result)

    def link_args(link: dict) -> dict:
        return {"from_node": _nid(link["from_node"]), "from_slot": link["from_slot"],
                "to_node": _nid(link["to_node"]), "to_slot": link["to_slot"]}

    def check_targets(links: list[dict]) -> None:
        if ctx.role == "lead":
            return
        foreign = sorted({l["to_node"] for l in links if l["to_node"] not in ctx.owned}, key=str)
        if foreign:
            raise PermissionError(
                f"{ctx.name} may only wire into the inputs of its own nodes {sorted(ctx.owned)}, not {foreign}. "
                "Wiring a shared node's output into your own input is fine. Leave the rest to the lead."
            )

    @tool("connect", "Connect an output slot to an input slot (by index or name). Builders may wire any node's "
                     "output (e.g. a shared loader) into their own nodes' inputs. For 2+ links use connect_many.",
          schema({"from_node": NODE_ID, "from_slot": SLOT, "to_node": NODE_ID, "to_slot": SLOT},
                 ["from_node", "from_slot", "to_node", "to_slot"]))
    @guarded("connect")
    async def connect(args):
        link = link_args(args)
        check_targets([link])
        result = await send("connect", link)
        ctx.log.append(f"{link['from_node']}.{link['from_slot']} → {link['to_node']}.{link['to_slot']}")
        return ok(result)

    @tool("connect_many", "Make many links in one call (much faster than repeated connect). Returns how many "
                          "connected plus any per-link errors (by index); the other links still connect.",
          schema({"links": {"type": "array", "items": LINK, "minItems": 1}}, ["links"]))
    @guarded("connect_many")
    async def connect_many(args):
        links = [link_args(l) for l in args.get("links") or []]
        if not links:
            raise ValueError("connect_many needs at least one link.")
        check_targets(links)
        result = await send("connect_many", {"links": links})
        ctx.log.append(f"⇉ {len(links)} links")
        return ok(result)

    @tool("set_widget", "Set a widget value on a node (combo values must be one of the listed options).",
          schema({"node_id": NODE_ID, "name": {"type": "string"}, "value": {}}, ["node_id", "name", "value"]))
    @guarded("set_widget")
    async def set_widget(args):
        n = _nid(args["node_id"])
        check_owned(n)
        result = await send("set_widget", {"node_id": n, "name": args["name"], "value": args["value"]})
        ctx.log.append(f"{n}.{args['name']} = {str(args['value'])[:40]}")
        return ok(result)

    @tool("move_node", "Move a node (clamped into your region).",
          schema({"node_id": NODE_ID, "pos": POS}, ["node_id", "pos"]))
    @guarded("move_node")
    async def move_node(args):
        n = _nid(args["node_id"])
        check_owned(n)
        return ok(await send("move_node", {"node_id": n, "pos": ctx.region.clamp(args["pos"])}))

    @tool("remove_node", "Remove a node.", schema({"node_id": NODE_ID}, ["node_id"]))
    @guarded("remove_node")
    async def remove_node(args):
        n = _nid(args["node_id"])
        check_owned(n)
        result = await send("remove_node", {"node_id": n})
        ctx.owned.discard(n)
        ctx.log.append(f"- #{n}")
        return ok(result)

    @tool("arrange_group", "Lay nodes out on a clean left-to-right grid (columns by data flow) and wrap them in a "
                           "titled, colored group. Call it once per section when the section is built.",
          schema({"title": {"type": "string"}, "node_ids": NODE_IDS}, ["title", "node_ids"]))
    @guarded("arrange_group")
    async def arrange_group(args):
        ids = [_nid(n) for n in args["node_ids"]]
        check_owned(*ids)
        payload = {"title": args["title"], "node_ids": ids, "color": ctx.color}
        if ctx.role != "lead":
            payload["origin"] = [ctx.region.x, ctx.region.y]
        result = await send("arrange_group", payload)
        if args["title"] not in ctx.groups:
            ctx.groups.append(args["title"])
        ctx.log.append(f"▦ {args['title']}")
        return ok(result)

    tools = [search_nodes, get_node_schema, list_models, get_graph, add_node,
             connect, connect_many, set_widget, move_node, remove_node, arrange_group]
    if ctx.role != "lead":
        return tools
    if lead_ops is None:
        raise ValueError("the lead needs lead_ops")

    @tool("spawn_builder", "Start a builder agent that builds one section in parallel, in its own canvas region. "
                           "name = the section's group title in Title Case. Task must name exact node types, widget "
                           "values and model filenames, and which slots to leave open for you.",
          schema({"name": {"type": "string"}, "task": {"type": "string"}}, ["name", "task"]))
    @guarded("spawn_builder")
    async def spawn_builder(args):
        return ok(await lead_ops.spawn_builder(args["name"], args["task"]))

    @tool("wait_builders", "Watch the builders. Returns when all are done (with their summaries), or after timeout_s "
                           "(default 20) with a progress report per builder: state, nodes so far, recent actions, "
                           "errors. Call repeatedly; correct mistakes with message_builder.",
          schema({"timeout_s": {"type": "number"}}, []))
    @guarded("wait_builders")
    async def wait_builders(args):
        return ok(await lead_ops.wait_builders(float(args.get("timeout_s") or 20)))

    @tool("message_builder", "Send an instruction or correction to a running builder; it sees it on its next action.",
          schema({"builder_id": {"type": "string"}, "message": {"type": "string"}}, ["builder_id", "message"]))
    @guarded("message_builder")
    async def message_builder(args):
        return ok(await lead_ops.message_builder(ctx, args["builder_id"], args["message"]))

    @tool("stop_builder", "Stop a builder that is off track. Its nodes stay; fix or remove them yourself.",
          schema({"builder_id": {"type": "string"}}, ["builder_id"]))
    @guarded("stop_builder")
    async def stop_builder(args):
        return ok(await lead_ops.stop_builder(args["builder_id"]))

    @tool("tidy_canvas", "Line up every group made in this request left to right in data-flow order, top-aligned "
                         "and evenly spaced. Call after wiring the sections together.",
          schema({}, []))
    @guarded("tidy_canvas")
    async def tidy_canvas(args):
        return ok(await lead_ops.tidy_canvas(ctx))

    @tool("queue_workflow", "Queue the current canvas in the user's ComfyUI queue. Returns prompt_id and node_errors.",
          schema({}, []))
    @guarded("queue_workflow")
    async def queue_workflow(args):
        return ok(await lead_ops.queue_workflow(ctx))

    @tool("wait_result", "Wait for a queued prompt to finish; returns status, errors and output counts.",
          schema({"prompt_id": {"type": "string"}, "timeout_s": {"type": "number"}}, ["prompt_id"]))
    @guarded("wait_result")
    async def wait_result(args):
        return ok(await lead_ops.wait_result(args["prompt_id"], float(args.get("timeout_s") or 600)))

    @tool("view_outputs", "Look at the output images of a finished prompt.",
          schema({"prompt_id": {"type": "string"}, "max_images": {"type": "integer"}}, ["prompt_id"]))
    @guarded("view_outputs")
    async def view_outputs(args):
        blocks = await lead_ops.view_outputs(args["prompt_id"], int(args.get("max_images") or 2))
        return {"content": blocks} if blocks else fail("That prompt produced no images.")

    @tool("find_templates", "Search ComfyUI's official example workflows by model or task, e.g. 'qwen image 2.1' or "
                            "'wan 2.2 image to video'. Open a result with read_template.",
          schema({"query": {"type": "string"}}, ["query"]))
    @guarded("find_templates")
    async def find_templates(args):
        return ok(catalog.find_templates(args["query"]))

    @tool("read_template", "An official example workflow as nodes, widget values, links, model files and notes: the "
                           "reference loaders, text encoder, sampler, steps, cfg and size for its model.",
          schema({"name": {"type": "string"}}, ["name"]))
    @guarded("read_template")
    async def read_template(args):
        return ok(await catalog.read_template(args["name"]))

    return tools + [spawn_builder, wait_builders, message_builder, stop_builder, tidy_canvas,
                    queue_workflow, wait_result, view_outputs, find_templates, read_template]


def build_server(ctx: AgentContext, catalog: Catalog, bridge, lead_ops: LeadOps | None = None):
    return create_sdk_mcp_server(SERVER_NAME, tools=build_tools(ctx, catalog, bridge, lead_ops))
