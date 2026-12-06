import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MILESTONES, activitySummary, countAmount, countKey, describeTool } from '../web/js/activity.js'

test('describes tools as short one-liners', () => {
  assert.equal(describeTool('add_node', { type: 'KSampler' }), '+ KSampler')
  assert.equal(describeTool('add_node', { type: 'CLIPTextEncode', title: 'Positive' }), '+ Positive')
  assert.equal(describeTool('connect', { from_node: 1, from_slot: 'MODEL', to_node: 5, to_slot: 'model' }), '1.MODEL → 5.model')
  assert.equal(describeTool('set_widget', { node_id: 5, name: 'text', value: 'x'.repeat(50) }), `5.text = ${'x'.repeat(29)}…`)
  assert.equal(describeTool('message_builder', { builder_id: 'b1', message: 'use euler' }, (id) => ({ b1: 'Sampling' })[id]),
    'Lead → Sampling: use euler')
})

test('milestones are the few calls worth their own line', () => {
  for (const n of ['spawn_builder', 'message_builder', 'queue_workflow', 'view_outputs']) assert.ok(MILESTONES.has(n))
  for (const n of ['connect', 'add_node', 'set_widget', 'wait_builders', 'search_nodes']) assert.ok(!MILESTONES.has(n))
})

test('activity summary counts what changed', () => {
  const c = { actions: 0, nodes: 0, links: 0, values: 0, errors: 0 }
  for (const n of ['add_node', 'add_node', 'connect', 'set_widget', 'search_nodes']) {
    c.actions++
    const k = countKey(n)
    if (k) c[k]++
  }
  assert.equal(activitySummary(c), '5 actions · 2 nodes · 1 link · 1 value')
  assert.equal(activitySummary({ ...c, actions: 1, errors: 2 }), '1 action · 2 nodes · 1 link · 1 value · 2 errors')
})

test('connect_many reads as one line and counts every link', () => {
  const links = [{}, {}, {}]
  assert.equal(describeTool('connect_many', { links }), '⇉ 3 links')
  assert.equal(countKey('connect_many'), 'links')
  assert.equal(countAmount('connect_many', { links }), 3)
  assert.equal(countAmount('connect', {}), 1)
})
