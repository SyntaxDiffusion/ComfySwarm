import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GAP_X, HEADER, PAD, TITLE_H, columns, flowOrder, layoutSize, sectionLayout, tidyShifts } from '../web/js/layout.js'

// ckpt(1) -> pos(2), neg(3) -> sampler(5) <- latent(4); sampler -> decode(6)
const LINKS = [
  { from: 1, to: 2 }, { from: 1, to: 3 }, { from: 1, to: 5 },
  { from: 2, to: 5 }, { from: 3, to: 5 }, { from: 4, to: 5 }, { from: 5, to: 6 },
]

test('columns follow data flow and pull sources next to their consumer', () => {
  assert.deepEqual(columns([1, 2, 3, 4, 5, 6], LINKS), [[1], [2, 3, 4], [5], [6]])
})

test('columns survive cycles and unlinked nodes', () => {
  assert.deepEqual(columns([1, 2, 3], [{ from: 1, to: 2 }, { from: 2, to: 1 }]).flat().sort(), [1, 2, 3])
})

test('sectionLayout stacks columns on a 20px grid inside a padded group box', () => {
  const nodes = [1, 2, 3, 4, 5, 6].map((id) => ({ id, w: 300, h: 100 }))
  const { pos, box } = sectionLayout(nodes, LINKS, [1000, 0])
  assert.deepEqual(pos.get(1), [1000 + PAD, HEADER + TITLE_H].map((v) => Math.round(v / 20) * 20))
  const [x2, y2] = pos.get(2), [, y3] = pos.get(3)
  assert.ok(x2 >= pos.get(1)[0] + 300 + GAP_X - 20)
  assert.ok(y3 >= y2 + 100 + TITLE_H)
  for (const p of pos.values()) assert.ok(p[0] % 20 === 0 && p[1] % 20 === 0)
  const [bx, by, bw, bh] = box
  assert.deepEqual([bx, by], [1000, 0])
  for (const [id, p] of pos) {
    assert.ok(p[0] + 300 <= bx + bw && p[1] + 100 <= by + bh, `node ${id} inside box`)
  }
})

test('flowOrder sorts groups by links between them, ties by x', () => {
  const groups = [
    { key: 'save', ids: new Set([6]), x: 0 },
    { key: 'model', ids: new Set([1, 2, 3]), x: 500 },
    { key: 'sample', ids: new Set([4, 5]), x: 100 },
    { key: 'notes', ids: new Set([9]), x: 50 },
  ]
  assert.deepEqual(flowOrder(groups, LINKS), ['notes', 'model', 'sample', 'save'])
})

test('tidyShifts lines boxes up left to right, top aligned', () => {
  const shifts = tidyShifts([[300, 50, 200, 100], [0, 400, 100, 100]], 80)
  assert.deepEqual(shifts, [[-300, 0], [280, -350]])
})

test('layoutSize uses the drawn size when the renderer draws a node bigger than node.size', () => {
  // Vue nodes draw VAEDecode 225 wide although node.size says 140.
  assert.deepEqual(layoutSize({ type: 'VAEDecode', size: [140, 46], drawn: [225, 54] }), { w: 225, h: 54 })
  assert.deepEqual(layoutSize({ type: 'KSampler', size: [270, 262], drawn: [270, 250] }), { w: 270, h: 262 })
  assert.deepEqual(layoutSize({ type: 'KSampler', size: [270, 262] }), { w: 270, h: 262 })
})

test('layoutSize reserves room for the image a Save/Preview Image grows after a run', () => {
  const before = layoutSize({ type: 'SaveImage', size: [270, 58], drawn: [270, 62] })
  assert.ok(before.h >= 62 + 220, JSON.stringify(before))
  // Once the preview is drawn, the measured box already holds it: no double count.
  assert.deepEqual(layoutSize({ type: 'SaveImage', size: [270, 58], drawn: [270, 302], hasPreview: true }), { w: 270, h: 302 })
  // No DOM to measure (classic canvas): still reserve, even with images loaded.
  assert.ok(layoutSize({ type: 'PreviewImage', size: [270, 58], hasPreview: true }).h >= 58 + 220)
})

test('a section laid out with layoutSize leaves no drawn overlaps for previews and wide nodes', () => {
  // decode(1) -> upscale(2) -> save(3..5) stacked in one column
  // Drawn at build time (no previews yet) and after the run (previews in).
  const before = { 1: [225, 54], 2: [234, 46], 3: [270, 62], 4: [270, 62], 5: [270, 62] }
  const drawn = { 1: [225, 54], 2: [234, 46], 3: [270, 302], 4: [270, 302], 5: [270, 302] }
  const types = { 1: 'VAEDecode', 2: 'ImageUpscaleWithModel', 3: 'SaveImage', 4: 'SaveImage', 5: 'SaveImage' }
  const stored = { 1: [140, 46], 2: [234, 46], 3: [270, 58], 4: [270, 58], 5: [270, 58] }
  const links = [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 2, to: 4 }, { from: 2, to: 5 }]
  const nodes = [1, 2, 3, 4, 5].map((id) => ({ id, ...layoutSize({ type: types[id], size: stored[id], drawn: before[id] }) }))
  const { pos } = sectionLayout(nodes, links, [0, 0])
  const boxes = [1, 2, 3, 4, 5].map((id) => [pos.get(id)[0], pos.get(id)[1] - TITLE_H, drawn[id][0], drawn[id][1] + TITLE_H])
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]]
    const overlap = Math.min(a[0] + a[2], b[0] + b[2]) > Math.max(a[0], b[0]) && Math.min(a[1] + a[3], b[1] + b[3]) > Math.max(a[1], b[1])
    assert.ok(!overlap, `nodes ${i + 1} and ${j + 1} overlap when drawn`)
  }
})
