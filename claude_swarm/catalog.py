"""Server-side knowledge of node types and model files (no browser round-trip)."""

from __future__ import annotations

import difflib
import json
from typing import Awaitable, Callable

WIDGET_TYPES = {"INT", "FLOAT", "STRING", "BOOLEAN", "COMBO"}
MAX_OPTIONS = 60
NOTE_TYPES = {"Note", "MarkdownNote"}
SUBGRAPH_ENDS = {-10: "in", -20: "out"}

ObjectInfoLoader = Callable[[], Awaitable[dict]]
ModelLister = Callable[[str], list]
TemplateLoader = Callable[[str], object]  # "index" or a template name -> parsed JSON


class CatalogError(Exception):
    """A lookup failed; the message is written for Claude to act on."""


def describe_input(spec) -> dict:
    """Turn one object_info input spec into a compact description for Claude."""
    is_seq = isinstance(spec, (list, tuple))
    kind = spec[0] if is_seq and spec else spec
    opts = spec[1] if is_seq and len(spec) > 1 and isinstance(spec[1], dict) else {}
    options = None
    if isinstance(kind, (list, tuple)):
        options = list(kind)
        kind = "COMBO"
    elif kind == "COMBO":
        options = list(opts.get("options", []))
    out = {"type": kind, "widget": kind in WIDGET_TYPES}
    for key in ("default", "min", "max", "step", "multiline", "tooltip"):
        if key in opts:
            out[key] = opts[key]
    if options is not None:
        out["options"] = options[:MAX_OPTIONS]
        if len(options) > MAX_OPTIONS:
            out["options_truncated"] = len(options)
    return out


def widget_names(spec: dict) -> list:
    """Names for a node's widgets_values, in order; None marks a seed's control_after_generate value."""
    inputs = spec.get("input") or {}
    order = spec.get("input_order") or {section: list(inputs.get(section) or {}) for section in inputs}
    names = []
    for section in ("required", "optional"):
        for name in order.get(section) or []:
            s = (inputs.get(section) or {}).get(name)
            if s is None or not describe_input(s)["widget"]:
                continue
            names.append(name)
            if len(s) > 1 and isinstance(s[1], dict) and s[1].get("control_after_generate"):
                names.append(None)
    return names


def short(value, limit: int = 120) -> str:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return text if len(text) <= limit else text[:limit] + "…"


def describe_widgets(node: dict, names: list) -> str:
    values = node.get("widgets_values")
    if not values:
        return ""
    if isinstance(values, dict):
        return short(values, 300)
    if len(names) != len(values):  # dynamic or frontend-only widgets: show the raw values
        return "widgets_values=" + short(values, 300)
    return " ".join(f"{name}={short(v)}" for name, v in zip(names, values) if name)


class Catalog:
    def __init__(self, loader: ObjectInfoLoader, model_lister: ModelLister, template_loader: TemplateLoader):
        self._loader = loader
        self._model_lister = model_lister
        self._template_loader = template_loader
        self._info: dict | None = None

    async def info(self) -> dict:
        if self._info is None:
            self._info = await self._loader()
        return self._info

    def invalidate(self) -> None:
        self._info = None

    async def search(self, query: str, limit: int = 15) -> list[dict]:
        info = await self.info()
        q = query.lower().strip()
        terms = q.split()
        scored = []
        for name, d in info.items():
            display = str(d.get("display_name") or name)
            hay = f"{name} {display} {d.get('category', '')} {d.get('description', '')}".lower()
            hits = sum(1 for t in terms if t in hay)
            if not hits:
                continue
            if q in (name.lower(), display.lower()):
                hits += 10
            elif q in name.lower() or q in display.lower():
                hits += 3
            scored.append((hits, name, display, d.get("category", "")))
        scored.sort(key=lambda s: (-s[0], s[1]))
        return [{"type": n, "display_name": disp, "category": cat} for _, n, disp, cat in scored[:limit]]

    async def schema(self, node_type: str) -> dict:
        info = await self.info()
        d = info.get(node_type)
        if d is None:
            close = difflib.get_close_matches(node_type, list(info), n=5, cutoff=0.5)
            hint = ", ".join(close) if close else "nothing close; use search_nodes"
            raise CatalogError(f"Unknown node type '{node_type}'. Did you mean: {hint}?")
        inputs = {}
        for section in ("required", "optional"):
            for name, spec in ((d.get("input") or {}).get(section) or {}).items():
                inputs[name] = {"section": section, **describe_input(spec)}
        names = d.get("output_name") or []
        outputs = [
            {"index": i, "type": t, "name": names[i] if i < len(names) else t}
            for i, t in enumerate(d.get("output") or [])
        ]
        return {
            "type": node_type,
            "display_name": d.get("display_name", node_type),
            "category": d.get("category", ""),
            "description": d.get("description", ""),
            "inputs": inputs,
            "outputs": outputs,
        }

    def models(self, folder: str) -> list[str]:
        try:
            return list(self._model_lister(folder))
        except KeyError:
            raise CatalogError(
                f"Unknown model folder '{folder}'. Try checkpoints, loras, vae, controlnet, "
                "upscale_models, clip, clip_vision, unet, diffusion_models, text_encoders, embeddings."
            ) from None

    def _template_index(self) -> list[dict]:
        return [t for category in self._template_loader("index") for t in category.get("templates") or []]

    def find_templates(self, query: str, limit: int = 8) -> list[dict]:
        terms = query.lower().split()
        scored = []
        for t in self._template_index():
            hay = " ".join([t["name"], t.get("title", ""), t.get("description", ""),
                            *t.get("models", []), *t.get("tags", [])]).lower()
            hits = sum(1 for term in terms if term in hay)
            if hits:
                scored.append((hits, t.get("usage") or 0, t))
        scored.sort(key=lambda s: (-s[0], -s[1]))
        return [{"name": t["name"], "title": t.get("title", ""), "models": t.get("models", []),
                 "description": short(t.get("description", ""), 200)} for _, _, t in scored[:limit]]

    async def read_template(self, name: str) -> str:
        names = [t["name"] for t in self._template_index()]
        if name not in names:
            close = difflib.get_close_matches(name, names, n=5, cutoff=0.5)
            hint = ", ".join(close) if close else "nothing close; use find_templates"
            raise CatalogError(f"Unknown template '{name}'. Did you mean: {hint}?")
        workflow = self._template_loader(name)
        info = await self.info()
        subgraphs = (workflow.get("definitions") or {}).get("subgraphs") or []
        by_id = {sg["id"]: sg for sg in subgraphs}
        lines, notes, models = [f"Template {name}"], [], []
        for title, graph in [("main graph", workflow)] + [(f"subgraph '{sg.get('name')}'", sg) for sg in subgraphs]:
            lines.append(f"\n## {title}")
            nodes = {n["id"]: n for n in graph.get("nodes") or []}
            for n in nodes.values():
                if n["type"] in NOTE_TYPES:
                    notes.append(short(" ".join(map(str, n.get("widgets_values") or [])), 600))
                    continue
                sg = by_id.get(n["type"])
                if sg:  # a subgraph's values follow its declared inputs
                    label = f"subgraph '{sg.get('name')}'"
                    names = [i.get("label") or i["name"] for i in sg.get("inputs") or []]
                else:
                    label = n["type"]
                    names = widget_names(info[n["type"]]) if n["type"] in info else []
                lines.append(f"#{n['id']} {label} {describe_widgets(n, names)}".rstrip())
                models += [f"{m.get('directory')}/{m.get('name')}" for m in (n.get("properties") or {}).get("models") or []]
            links = []
            for link in graph.get("links") or []:
                if isinstance(link, dict):
                    origin, slot, target, target_slot = (link["origin_id"], link["origin_slot"],
                                                         link["target_id"], link["target_slot"])
                else:
                    origin, slot, target, target_slot = link[1:5]
                inputs = (nodes.get(target) or {}).get("inputs") or []
                into = inputs[target_slot]["name"] if target_slot < len(inputs) else target_slot
                links.append(f"{SUBGRAPH_ENDS.get(origin, origin)}.{slot}→{SUBGRAPH_ENDS.get(target, target)}.{into}")
            if links:
                lines.append("links: " + ", ".join(links))
        if models:
            lines.append("\nModel files: " + ", ".join(dict.fromkeys(models)))
        if notes:
            lines.append("\nNotes:\n" + "\n---\n".join(notes))
        return "\n".join(lines)
