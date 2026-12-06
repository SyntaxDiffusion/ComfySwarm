# ComfySwarm

A chat panel for ComfyUI. A lead Claude agent and parallel builder agents build, run and iterate on
workflows live on your canvas. Each agent has its own cursor, drawn inside the LiteGraph canvas.

## Install

```
cd ComfyUI/custom_nodes
git clone https://github.com/SyntaxDiffusion/ComfySwarm
pip install -r ComfySwarm/requirements.txt   # with ComfyUI's Python
```

Requires ComfyUI ≥ 0.47 with frontend ≥ 1.60.

## Sign in

The agents run on Claude models only (Opus, Sonnet or Haiku, picked in the panel), through the
[Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview). They need one of:

- **An Anthropic API key**: set `ANTHROPIC_API_KEY` in the environment ComfyUI starts from. Usage is billed to that key.
- **Your Claude Code login**: if Claude Code is already signed in on this machine (`claude login`), the agents use it.

The panel's routes have no authentication of their own. Anyone who can reach your ComfyUI server can start agents
on your key or login, so keep ComfyUI on localhost or behind your own auth when you use `--listen`.

## Use

Open the **ComfySwarm** tab in the left sidebar, describe a workflow, press Ctrl+Enter.

- **Lead / Builders**: models for the lead agent and the builders.
- **Re-runs**: how many times the lead may re-queue to fix errors or improve results.
- **Cursor speed**: 1×, 2×, 4× or 0 (instant).
- **Stop** interrupts all agents. **Revert** restores the graph from before the last request. **New chat** starts a fresh lead session.

## Sandbox

Agents have no shell, file or web tools: only the ComfyUI graph tools in `claude_swarm/tools.py`.
When a run fails or looks wrong, the lead can read ComfyUI's bundled workflow templates for the model's reference settings.
Builders can only edit nodes they created, inside their own canvas region. Only the lead can queue.
Cursors are drawn in LiteGraph's foreground pass and never interact with the rest of the UI.

## Develop

```
python -m pytest -q   # with ComfyUI's Python
node --test tests_js/*.test.js
```

## License

[GPL-3.0](LICENSE)
