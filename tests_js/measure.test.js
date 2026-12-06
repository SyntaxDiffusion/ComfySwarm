import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TITLE_H } from '../web/js/layout.js'
import { makeSizeOf } from '../web/js/measure.js'

function fakeDoc(rects) {
  return { querySelector: (sel) => {
    const id = sel.match(/data-node-id="([^"]+)"/)?.[1]
    return rects[id] ? { getBoundingClientRect: () => rects[id] } : null
  } }
}

test('makeSizeOf converts the DOM box to graph units and drops the title bar', () => {
  const app = { canvas: { ds: { scale: 0.5 } } }
  // drawn 225 x (54 + title) graph units at scale 0.5
  const sizeOf = makeSizeOf(app, fakeDoc({ 7: { width: 112.5, height: (54 + TITLE_H) / 2 } }))
  assert.deepEqual(sizeOf({ id: 7, type: 'VAEDecode', size: [140, 46] }), [225, 54])
})

test('makeSizeOf falls back to node.size when the node is not in the DOM', () => {
  const sizeOf = makeSizeOf({ canvas: { ds: { scale: 1 } } }, fakeDoc({}))
  assert.deepEqual(sizeOf({ id: 3, type: 'KSampler', size: [270, 262] }), [270, 262])
  assert.deepEqual(makeSizeOf(null, undefined)({ id: 3, type: 'KSampler', size: [270, 262] }), [270, 262])
})

test('makeSizeOf measures a Save Image with its preview showing as is', () => {
  const sizeOf = makeSizeOf({ canvas: { ds: { scale: 1 } } }, fakeDoc({ 9: { width: 270, height: 332 } }))
  assert.deepEqual(sizeOf({ id: 9, type: 'SaveImage', size: [270, 58], imgs: [{}] }), [270, 332 - TITLE_H])
})
