"""ComfyUI entry point for ComfySwarm."""

import logging

WEB_DIRECTORY = "./web/js"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

try:
    from server import PromptServer
except ImportError:  # imported outside ComfyUI
    PromptServer = None

if PromptServer is not None and getattr(PromptServer, "instance", None) is not None:
    try:
        from .claude_swarm.routes import setup

        setup(PromptServer.instance)
    except Exception:
        logging.exception("[claude-swarm] failed to start; the Claude panel will not work")

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
