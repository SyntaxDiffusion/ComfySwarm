"""Turn ComfyUI execution history into something Claude can read and see."""

from __future__ import annotations

import base64
import io


def summarize(entry: dict) -> dict:
    status = entry.get("status") or {}
    errors = []
    for msg in status.get("messages") or []:
        if isinstance(msg, (list, tuple)) and len(msg) == 2 and msg[0] == "execution_error":
            d = msg[1] or {}
            errors.append(
                {
                    "node_id": d.get("node_id"),
                    "node_type": d.get("node_type"),
                    "message": str(d.get("exception_message", "")).strip()[:2000],
                }
            )
    outputs = {
        node_id: {key: len(val) for key, val in out.items() if isinstance(val, list)}
        for node_id, out in (entry.get("outputs") or {}).items()
    }
    return {
        "status": status.get("status_str", "unknown"),
        "completed": bool(status.get("completed")),
        "errors": errors,
        "outputs": outputs,
    }


def output_images(entry: dict) -> list[dict]:
    refs = []
    for node_id, out in (entry.get("outputs") or {}).items():
        for img in out.get("images") or []:
            if isinstance(img, dict) and img.get("filename"):
                refs.append({"node_id": node_id, **img})
    return refs


def encode_image(path: str, max_side: int = 768) -> str:
    from PIL import Image

    with Image.open(path) as im:
        im = im.convert("RGB")
        im.thumbnail((max_side, max_side))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode("ascii")
