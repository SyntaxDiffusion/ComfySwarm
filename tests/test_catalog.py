import pytest

from claude_swarm.catalog import Catalog, CatalogError, describe_input

OBJECT_INFO = {
    "KSampler": {
        "display_name": "KSampler",
        "category": "sampling",
        "description": "Denoises a latent.",
        "input": {
            "required": {
                "model": ["MODEL"],
                "seed": ["INT", {"default": 0, "min": 0, "max": 2**64}],
                "sampler_name": [["euler", "dpmpp_2m"]],
                "positive": ["CONDITIONING"],
            }
        },
        "output": ["LATENT"],
        "output_name": ["LATENT"],
    },
    "CheckpointLoaderSimple": {
        "display_name": "Load Checkpoint",
        "category": "loaders",
        "input": {"required": {"ckpt_name": ["COMBO", {"options": ["a.safetensors", "b.safetensors"]}]}},
        "output": ["MODEL", "CLIP", "VAE"],
        "output_name": ["MODEL", "CLIP", "VAE"],
    },
    "KSamplerAdvanced": {"display_name": "KSampler (Advanced)", "category": "sampling", "input": {}, "output": ["LATENT"]},
    "Steps": {
        "input": {"required": {"seed": ["INT", {"control_after_generate": True}], "steps": ["INT", {}],
                               "model": ["MODEL"], "sampler_name": [["euler"]]}},
        "input_order": {"required": ["seed", "steps", "model", "sampler_name"]},
        "output": ["LATENT"],
    },
}

TEMPLATES = {
    "index": [
        {"templates": [
            {"name": "image_qwen_t2i", "title": "Qwen Image: Text to Image", "description": "Qwen t2i.",
             "models": ["Qwen Image"], "tags": ["Text to Image"], "usage": 5},
            {"name": "image_qwen_edit", "title": "Qwen Image: Edit", "models": ["Qwen Image"], "usage": 50},
            {"name": "image_flux_t2i", "title": "Flux: Text to Image", "models": ["Flux"]},
        ]},
    ],
    "image_qwen_t2i": {
        "nodes": [
            {"id": 1, "type": "sg-1", "widgets_values": ["a cat"]},
            {"id": 2, "type": "MarkdownNote", "widgets_values": ["Use cfg 1."]},
        ],
        "links": [],
        "definitions": {"subgraphs": [{
            "id": "sg-1", "name": "Text to Image", "inputs": [{"name": "prompt", "label": "positive_prompt"}],
            "nodes": [
                {"id": 10, "type": "CheckpointLoaderSimple", "widgets_values": ["a.safetensors"],
                 "properties": {"models": [{"name": "a.safetensors", "directory": "checkpoints"}]}},
                {"id": 11, "type": "Steps", "widgets_values": [7, "fixed", 25, "euler"],
                 "inputs": [{"name": "model"}]},
                {"id": 12, "type": "Steps", "widgets_values": [7, 25]},
            ],
            "links": [{"origin_id": 10, "origin_slot": 0, "target_id": 11, "target_slot": 0},
                      {"origin_id": 11, "origin_slot": 0, "target_id": -20, "target_slot": 0}],
        }]},
    },
}


def make_catalog(models=None, calls=None):
    async def loader():
        if calls is not None:
            calls.append(1)
        return OBJECT_INFO

    def lister(folder):
        return (models or {})[folder]

    return Catalog(loader, lister, TEMPLATES.__getitem__)


async def test_search_ranks_exact_name_first():
    results = await make_catalog().search("ksampler")
    assert [r["type"] for r in results][:2] == ["KSampler", "KSamplerAdvanced"]


async def test_search_matches_display_name_and_category():
    results = await make_catalog().search("checkpoint")
    assert results[0] == {"type": "CheckpointLoaderSimple", "display_name": "Load Checkpoint", "category": "loaders"}


async def test_schema_marks_widgets_and_links():
    schema = await make_catalog().schema("KSampler")
    assert schema["inputs"]["model"] == {"section": "required", "type": "MODEL", "widget": False}
    assert schema["inputs"]["seed"]["widget"] is True
    assert schema["inputs"]["seed"]["default"] == 0
    assert schema["inputs"]["sampler_name"]["type"] == "COMBO"
    assert schema["inputs"]["sampler_name"]["options"] == ["euler", "dpmpp_2m"]
    assert schema["outputs"] == [{"index": 0, "type": "LATENT", "name": "LATENT"}]


async def test_schema_supports_new_combo_format():
    schema = await make_catalog().schema("CheckpointLoaderSimple")
    assert schema["inputs"]["ckpt_name"]["options"] == ["a.safetensors", "b.safetensors"]
    assert [o["name"] for o in schema["outputs"]] == ["MODEL", "CLIP", "VAE"]


async def test_unknown_type_suggests_close_matches():
    with pytest.raises(CatalogError, match="KSampler"):
        await make_catalog().schema("KSamplr")


async def test_object_info_is_cached():
    calls = []
    catalog = make_catalog(calls=calls)
    await catalog.search("a")
    await catalog.schema("KSampler")
    assert len(calls) == 1
    catalog.invalidate()
    await catalog.search("a")
    assert len(calls) == 2


def test_models_lists_folder_and_rejects_unknown():
    catalog = make_catalog(models={"checkpoints": ["sdxl.safetensors"]})
    assert catalog.models("checkpoints") == ["sdxl.safetensors"]
    with pytest.raises(CatalogError, match="Unknown model folder"):
        catalog.models("nope")


def test_describe_input_truncates_long_option_lists():
    out = describe_input([[f"m{i}" for i in range(100)]])
    assert len(out["options"]) == 60
    assert out["options_truncated"] == 100


def test_find_templates_ranks_by_matched_terms_then_usage():
    results = make_catalog().find_templates("qwen text to image")
    assert [r["name"] for r in results] == ["image_qwen_t2i", "image_flux_t2i", "image_qwen_edit"]
    assert results[0]["models"] == ["Qwen Image"]
    assert [r["name"] for r in make_catalog().find_templates("qwen")] == ["image_qwen_edit", "image_qwen_t2i"]


async def test_read_template_names_widgets_and_flattens_subgraphs():
    text = await make_catalog().read_template("image_qwen_t2i")
    assert "#1 subgraph 'Text to Image' positive_prompt=a cat" in text
    assert "#10 CheckpointLoaderSimple ckpt_name=a.safetensors" in text
    assert "#11 Steps seed=7 steps=25 sampler_name=euler" in text
    assert "#12 Steps widgets_values=[7, 25]" in text
    assert "links: 10.0→11.model, 11.0→out.0" in text
    assert "Model files: checkpoints/a.safetensors" in text
    assert "Use cfg 1." in text


async def test_read_template_rejects_unknown_names():
    with pytest.raises(CatalogError, match="image_qwen_t2i"):
        await make_catalog().read_template("image_qwen_t2")
