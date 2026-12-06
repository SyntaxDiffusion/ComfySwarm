// ComfyUI extension entry: ComfySwarm sidebar + agent cursors living inside the LiteGraph canvas.
import { app } from '../../scripts/app.js'
import { api } from '../../scripts/api.js'

import { CursorLayer } from './cursors.js'
import { Executor } from './executor.js'
import { SwarmPanel } from './sidebar.js'

app.registerExtension({
  name: 'claude.swarm',
  async setup() {
    const cursors = new CursorLayer(app.canvas)

    // Draw cursors in LiteGraph's foreground pass (graph space, clipped to the canvas).
    const prevDraw = app.canvas.onDrawForeground
    app.canvas.onDrawForeground = function (ctx, area) {
      prevDraw?.call(this, ctx, area)
      cursors.draw(ctx)
    }

    const executor = new Executor({ app, api, LiteGraph: window.LiteGraph, cursors })
    api.addEventListener('claude.op', (e) => executor.handle(e.detail))

    const panel = new SwarmPanel({ app, api, cursors })
    api.addEventListener('claude.event', (e) => panel.onEvent(e.detail))

    app.extensionManager.registerSidebarTab({
      id: 'claude-swarm',
      icon: 'pi pi-sparkles',
      title: 'Comfy\u00adSwarm', // soft hyphen: the narrow sidebar label breaks as Comfy-Swarm
      tooltip: 'ComfySwarm',
      type: 'custom',
      render: (el) => panel.mount(el),
    })
  },
})
