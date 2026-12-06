// Agent cursors drawn inside LiteGraph's foreground pass, in graph coordinates.
// Sandboxed: nothing here touches the DOM; the canvas clips everything we draw.

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const ARROW = [[0, 0], [0, 17], [4.5, 13], [7.5, 20], [10, 19], [7, 12.5], [13, 12.5]]

// Per-link cursor timing for a batch: unhurried for a few links, about five seconds for a big batch.
export function batchPace(count) {
  const drag = Math.round(Math.max(25, Math.min(300, 3200 / Math.max(1, count))))
  return { approach: Math.round(drag * 0.5), drag }
}

export class CursorLayer {
  constructor(canvas, { now = () => performance.now(), raf = (f) => requestAnimationFrame(f) } = {}) {
    this.canvas = canvas
    this.now = now
    this.raf = raf
    this.cursors = new Map()
    this.flashes = []
    this.tasks = [] // animate() callbacks, eased 0..1
    this.speed = 1 // 0 = instant
    this._looping = false
  }

  duration(ms) {
    return this.speed === 0 ? 0 : ms / this.speed
  }

  ensure(agent) {
    let c = this.cursors.get(agent.id)
    if (!c) {
      const r = agent.region ?? [0, 0, 400, 400]
      c = { id: agent.id, x: r[0] + r[2] / 2, y: r[1] - 60, label: '', tween: null, link: null, wander: Math.random() * 6.28 }
      this.cursors.set(agent.id, c)
    }
    Object.assign(c, { name: agent.name, color: agent.color, region: agent.region ?? c.region })
    this._loop()
    return c
  }

  moveTo(c, x, y, ms = 450) {
    const d = this.duration(ms)
    if (!d) {
      c.x = x
      c.y = y
      this.redraw()
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      c.tween = { x0: c.x, y0: c.y, x1: x, y1: y, t0: this.now(), d, resolve }
      this._loop()
    })
  }

  animate(ms, onFrame) {
    const d = this.duration(ms)
    if (!d) {
      onFrame(1)
      this.redraw()
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.tasks.push({ t0: this.now(), d, onFrame, resolve })
      this._loop()
    })
  }

  async dragLink(c, from, to, ms = 550, approach = 300) {
    await this.moveTo(c, from[0], from[1], approach)
    c.link = { from }
    await this.moveTo(c, to[0], to[1], ms)
    c.link = null
  }

  async type(c, prefix, value, msPerChar = 28) {
    const text = String(value)
    const d = this.duration(msPerChar)
    if (!d || text.length > 80) {
      c.label = prefix + text
      this.redraw()
      return
    }
    for (let i = 1; i <= text.length; i++) {
      c.label = `${prefix}${text.slice(0, i)}▌`
      this.redraw()
      await new Promise((r) => setTimeout(r, d))
    }
    c.label = prefix + text
  }

  setLabel(c, text) {
    c.label = text
    this.redraw()
  }

  flash(node, color) {
    this.flashes.push({ node, color, t0: this.now(), d: 900 })
    this._loop()
  }

  remove(id) {
    this.cursors.delete(id)
    this.redraw()
  }

  clear() {
    this.cursors.clear()
    this.flashes = []
    this.redraw()
  }

  // Lead → builder pointing: fly next to the target cursor (or its region) with a speech label.
  async pointAt(c, target, region, label) {
    const t = this.cursors.get(target)
    const [x, y] = t ? [t.x - 40, t.y - 40] : [region[0] + 40, region[1] + 40]
    c.label = label
    await this.moveTo(c, x, y, 500)
  }

  redraw() {
    this.canvas?.setDirty?.(true, false)
  }

  step(t) {
    for (const c of this.cursors.values()) {
      if (c.tween) {
        const k = Math.min(1, (t - c.tween.t0) / c.tween.d)
        const e = ease(k)
        c.x = c.tween.x0 + (c.tween.x1 - c.tween.x0) * e
        c.y = c.tween.y0 + (c.tween.y1 - c.tween.y0) * e
        if (k >= 1) {
          const { resolve } = c.tween
          c.tween = null
          resolve()
        }
      } else if (!c.link) {
        c.wander += 0.03 // idle drift so waiting agents feel alive
        c.x += Math.cos(c.wander) * 0.2
        c.y += Math.sin(c.wander * 1.3) * 0.2
      }
    }
    this.tasks = this.tasks.filter((task) => {
      const k = Math.min(1, (t - task.t0) / task.d)
      task.onFrame(k >= 1 ? 1 : ease(k))
      if (k < 1) return true
      task.resolve()
      return false
    })
    this.flashes = this.flashes.filter((f) => t - f.t0 < f.d)
    return this.cursors.size > 0 || this.flashes.length > 0 || this.tasks.length > 0
  }

  _loop() {
    if (this._looping) return
    this._looping = true
    const tick = () => {
      const alive = this.step(this.now())
      this.redraw()
      if (alive) this.raf(tick)
      else this._looping = false
    }
    this.raf(tick)
  }

  // Called from LGraphCanvas.onDrawForeground: ctx is already transformed into graph space.
  draw(ctx) {
    const s = 1 / (this.canvas?.ds?.scale || 1)
    ctx.save()
    for (const f of this.flashes) {
      const a = Math.max(0, 1 - (this.now() - f.t0) / f.d)
      ctx.globalAlpha = a
      ctx.strokeStyle = f.color
      ctx.lineWidth = 3 * s
      ctx.strokeRect(f.node.pos[0] - 4, f.node.pos[1] - 34, f.node.size[0] + 8, f.node.size[1] + 38)
    }
    ctx.globalAlpha = 1
    for (const c of this.cursors.values()) {
      if (c.link) {
        const [fx, fy] = c.link.from
        const dx = Math.max(40, Math.abs(c.x - fx) * 0.5)
        ctx.strokeStyle = c.color
        ctx.lineWidth = 3 * s
        ctx.beginPath()
        ctx.moveTo(fx, fy)
        ctx.bezierCurveTo(fx + dx, fy, c.x - dx, c.y, c.x, c.y)
        ctx.stroke()
      }
      ctx.beginPath()
      ARROW.forEach(([px, py], i) => (i ? ctx.lineTo(c.x + px * s, c.y + py * s) : ctx.moveTo(c.x + px * s, c.y + py * s)))
      ctx.closePath()
      ctx.fillStyle = c.color
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1.5 * s
      ctx.stroke()

      ctx.font = `600 ${12 * s}px sans-serif`
      const tag = c.label ? `${c.name} · ${c.label}` : c.name
      const w = ctx.measureText(tag).width + 12 * s
      const tx = c.x + 14 * s, ty = c.y + 18 * s
      ctx.fillStyle = c.color
      ctx.beginPath()
      ctx.roundRect(tx, ty, w, 20 * s, 6 * s)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.textBaseline = 'middle'
      ctx.fillText(tag, tx + 6 * s, ty + 10 * s)
    }
    ctx.restore()
  }
}
