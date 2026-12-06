import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CursorLayer, batchPace } from '../web/js/cursors.js'

function makeLayer() {
  let t = 0
  const frames = []
  const canvas = { ds: { scale: 2 }, dirty: 0, setDirty() { this.dirty++ } }
  const layer = new CursorLayer(canvas, { now: () => t, raf: (f) => frames.push(f) })
  const advance = (ms) => { t += ms; const f = frames.splice(0); f.forEach((fn) => fn()) }
  return { layer, canvas, advance }
}

const AGENT = { id: 'a', name: 'Loader', color: '#f00', region: [100, 100, 1000, 1000] }

test('ensure creates one cursor per agent above its region', () => {
  const { layer } = makeLayer()
  const c = layer.ensure(AGENT)
  assert.equal(layer.ensure(AGENT), c)
  assert.deepEqual([c.x, c.y], [600, 40])
})

test('moveTo tweens and resolves at the target', async () => {
  const { layer, advance } = makeLayer()
  const c = layer.ensure(AGENT)
  let done = false
  const p = layer.moveTo(c, 700, 300, 100).then(() => { done = true })
  advance(50)
  assert.ok(c.x > 600 && c.x < 700)
  advance(60)
  await p
  assert.ok(done)
  assert.deepEqual([c.x, c.y], [700, 300])
})

test('speed 0 is instant', async () => {
  const { layer } = makeLayer()
  layer.speed = 0
  const c = layer.ensure(AGENT)
  await layer.moveTo(c, 1, 2)
  assert.deepEqual([c.x, c.y], [1, 2])
})

test('draw uses graph-space ctx and scales chrome by 1/zoom', () => {
  const { layer } = makeLayer()
  layer.ensure(AGENT)
  const calls = []
  const props = { measureText: (s) => ({ width: s.length * 6 }) }
  const ctx = new Proxy({}, {
    get: (_, k) => (k in props ? props[k] : (...a) => calls.push([k, ...a])),
    set: (_, k, v) => { props[k] = v; return true },
  })
  layer.draw(ctx)
  assert.ok(calls.some(([k]) => k === 'fill'))
  assert.ok(calls.some(([k, s]) => k === 'fillText' && s === 'Loader'))
  assert.equal(props.font, '600 6px sans-serif')
})

test('animate drives an eased 0..1 value and resolves at 1', async () => {
  const { layer, advance } = makeLayer()
  const seen = []
  const p = layer.animate(100, (k) => seen.push(k))
  advance(50)
  advance(60)
  await p
  assert.ok(seen[0] > 0 && seen[0] < 1)
  assert.equal(seen.at(-1), 1)
  layer.speed = 0
  const instant = []
  await layer.animate(100, (k) => instant.push(k))
  assert.deepEqual(instant, [1])
})

test('clear removes cursors', () => {
  const { layer } = makeLayer()
  layer.ensure(AGENT)
  layer.clear()
  assert.equal(layer.cursors.size, 0)
})

test('batchPace keeps a few links readable and a big batch to about five seconds', () => {
  const few = batchPace(3)
  assert.equal(few.drag, 300)
  assert.ok(few.approach < few.drag)
  const many = batchPace(120)
  assert.ok(many.drag >= 25 && (many.drag + many.approach) * 120 <= 6000, JSON.stringify(many))
})
