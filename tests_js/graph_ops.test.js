import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  OpError, addNode, allLinks, connect, connectMany, findGroup, graphBounds, groupBox, linksAmong, membersByGroup, moveNode, nodesInBox, removeNode,
  serializeGraph, setWidget, slotIndex, summarizeGraph, upsertGroup,
} from '../web/js/graph_ops.js'

class FakeNode {
  constructor(type, spec) {
    this.type = type
    this.title = type
    this.pos = [0, 0]
    this.size = [200, 100]
    this.setPosCalls = 0
    this.inputs = (spec.inputs ?? []).map(([name, type]) => ({ name, type, link: null }))
    this.outputs = (spec.outputs ?? []).map(([name, type]) => ({ name, type, links: [] }))
    this.widgets = (spec.widgets ?? []).map(([name, value, values]) => ({ name, value, options: values ? { values } : {} }))
  }
  setPos(x, y) { this.setPosCalls++; this.pos = [x, y] }
  connect(o, target, i) {
    const out = this.outputs[o], inp = target.inputs[i]
    if (out.type !== inp.type && inp.type !== '*') return null
    const id = this.graph.nextLink++
    this.graph.links.set(id, { id, origin_id: this.id, origin_slot: o, target_id: target.id, target_slot: i })
    inp.link = id
    out.links.push(id)
    return { id }
  }
}

const SPECS = {
  Loader: { outputs: [['MODEL', 'MODEL'], ['VAE', 'VAE']], widgets: [['ckpt_name', 'a.safetensors', ['a.safetensors', 'b.safetensors']]] },
  Sampler: { inputs: [['model', 'MODEL']], outputs: [['LATENT', 'LATENT']], widgets: [['seed', 0], ['steps', 20]] },
}

function makeEnv() {
  const graph = {
    _nodes: [], links: new Map(), nextLink: 1, nextId: 1, groups: [],
    add(item) {
      if (item instanceof FakeNode) { item.id = this.nextId++; item.graph = this; this._nodes.push(item) } else this.groups.push(item)
    },
    remove(node) { this._nodes = this._nodes.filter((n) => n !== node) },
    getNodeById(id) { return this._nodes.find((n) => n.id === id) ?? null },
  }
  class LGraphGroup {
    constructor(title) { this.title = title; this.pos = [0, 0]; this.size = [0, 0] }
    setBounds(x, y, w, h) { this.pos = [x, y]; this.size = [w, h] }
  }
  const LiteGraph = { createNode: (type) => (SPECS[type] ? new FakeNode(type, SPECS[type]) : null), LGraphGroup }
  return { graph, LiteGraph }
}

test('addNode places node, applies widgets and describes it', () => {
  const { graph, LiteGraph } = makeEnv()
  const r = addNode(LiteGraph, graph, { type: 'Sampler', pos: [100, 50], widgets: { seed: 7 }, title: 'S' })
  assert.equal(r.id, 1)
  assert.deepEqual(r.pos, [100, 50])
  assert.equal(r.title, 'S')
  assert.equal(r.widgets.seed, 7)
  assert.deepEqual(r.inputs[0], { index: 0, name: 'model', type: 'MODEL', linked: false, widget: false })
})

test('addNode rejects unknown types', () => {
  const { graph, LiteGraph } = makeEnv()
  assert.throws(() => addNode(LiteGraph, graph, { type: 'Nope', pos: [0, 0] }), /Unknown node type 'Nope'/)
})

test('connect by name and by index, with helpful errors', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [0, 0] })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [300, 0] })
  assert.deepEqual(connect(graph, { from_node: 1, from_slot: 'MODEL', to_node: 2, to_slot: 0 }),
    { from_node: 1, from_slot: 0, to_node: 2, to_slot: 0 })
  assert.throws(() => connect(graph, { from_node: 1, from_slot: 'CLIP', to_node: 2, to_slot: 0 }), /outputs: 0:MODEL\(MODEL\), 1:VAE\(VAE\)/)
  assert.throws(() => connect(graph, { from_node: 1, from_slot: 1, to_node: 2, to_slot: 'model' }), /incompatible/)
  assert.throws(() => connect(graph, { from_node: 9, from_slot: 0, to_node: 2, to_slot: 0 }), /No node with id 9/)
})

test('setWidget validates combo options and widget names', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [0, 0] })
  assert.deepEqual(setWidget(graph, { node_id: 1, name: 'ckpt_name', value: 'b.safetensors' }),
    { node_id: 1, name: 'ckpt_name', value: 'b.safetensors' })
  assert.throws(() => setWidget(graph, { node_id: 1, name: 'ckpt_name', value: 'z' }), /not an option.*a.safetensors/)
  assert.throws(() => setWidget(graph, { node_id: 1, name: 'nope', value: 1 }), /Widgets: ckpt_name/)
})

test('move, remove and serialize use the position setter', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [0, 0] })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [300, 0] })
  connect(graph, { from_node: 1, from_slot: 0, to_node: 2, to_slot: 0 })
  moveNode(graph, { node_id: 2, pos: [400, 20] })
  assert.ok(graph.getNodeById(2).setPosCalls >= 2)
  assert.deepEqual(graphBounds(graph), [0, 0, 600, 120])
  const s = serializeGraph(graph)
  assert.equal(s.nodes.length, 2)
  assert.deepEqual(s.links, [{ from_node: 1, from_slot: 0, to_node: 2, to_slot: 0 }])
  assert.deepEqual(allLinks(graph), [{ from: 1, to: 2 }])
  assert.deepEqual(linksAmong(graph, new Set([2])), [])
  assert.deepEqual(removeNode(graph, { node_id: 1 }), { removed: 1 })
  assert.equal(serializeGraph(graph).nodes.length, 1)
  assert.equal(graphBounds({ _nodes: [] }), null)
})

test('groups are created once per title and found by box', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [40, 80] })
  addNode(LiteGraph, graph, { type: 'Loader', pos: [900, 80] })
  const g = upsertGroup(LiteGraph, graph, { title: 'Model', box: [0, 0, 300, 250], color: '#abc' })
  assert.equal(upsertGroup(LiteGraph, graph, { title: 'Model', box: [10, 0, 300, 250] }), g)
  assert.equal(graph.groups.length, 1)
  assert.equal(g.color, '#abc')
  assert.deepEqual(groupBox(findGroup(graph, 'Model')), [10, 0, 300, 250])
  assert.equal(findGroup(graph, 'Nope'), null)
  assert.deepEqual(nodesInBox(graph, groupBox(g)).map((n) => n.id), [1])
})

test('slotIndex accepts numeric strings', () => {
  const node = { id: 1, type: 'X', outputs: [{ name: 'a', type: 'A' }, { name: 'b', type: 'B' }] }
  assert.equal(slotIndex(node.outputs, '1', 'output', node), 1)
  assert.throws(() => slotIndex(node.outputs, 5, 'output', node), OpError)
})

test('summarizeGraph is compact, filterable, and detailed only on request', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [40, 80] })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [400, 80], title: 'Main sampler' })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [900, 80] })
  connect(graph, { from_node: 1, from_slot: 0, to_node: 2, to_slot: 0 })
  upsertGroup(LiteGraph, graph, { title: 'Model', box: [0, 0, 300, 250] })

  const all = summarizeGraph(graph)
  assert.equal(all.total_nodes, 3)
  assert.equal(all.total_links, 1)
  assert.deepEqual(all.groups, [{ title: 'Model', box: [0, 0, 300, 250] }])
  assert.deepEqual(all.nodes[0], { id: 1, type: 'Loader', pos: [40, 80], group: 'Model' })
  assert.deepEqual(all.nodes[1], { id: 2, type: 'Sampler', title: 'Main sampler', pos: [400, 80] })

  assert.deepEqual(summarizeGraph(graph, { type: 'main' }).nodes.map((n) => n.id), [2])
  assert.deepEqual(summarizeGraph(graph, { type: 'sampler' }).nodes.map((n) => n.id), [2, 3])

  const detail = summarizeGraph(graph, { node_ids: [2] })
  assert.deepEqual(detail.nodes.map((n) => n.id), [2])
  assert.equal(detail.nodes[0].widgets.steps, 20)
  assert.deepEqual(detail.nodes[0].incoming, [{ to_slot: 0, from_node: 1, from_slot: 0 }])
})

test('connectMany wires what it can and reports per-link errors by index', async () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Loader', pos: [0, 0] })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [300, 0] })
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [300, 200] })
  const seen = []
  const r = await connectMany(graph, [
    { from_node: 1, from_slot: 'MODEL', to_node: 2, to_slot: 'model' },
    { from_node: 1, from_slot: 'VAE', to_node: 3, to_slot: 0 },
    { from_node: 1, from_slot: 0, to_node: 3, to_slot: 0 },
    { from_node: 9, from_slot: 0, to_node: 2, to_slot: 0 },
  ], async (link, index) => { seen.push([index, allLinks(graph).length]) })
  assert.deepEqual(seen, [[0, 0], [1, 1], [2, 1], [3, 2]]) // each link lands before the next drag starts
  assert.equal(r.connected, 2)
  assert.deepEqual(r.errors.map((e) => e.index), [1, 3])
  assert.match(r.errors[0].error, /incompatible/)
  assert.match(r.errors[1].error, /No node with id 9/)
  assert.equal(allLinks(graph).length, 2)
})

test('graphBounds and summarizeGraph report the size nodes are drawn at when given sizeOf', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [0, 0] }) // stored 200 x 100
  const sizeOf = () => [260, 400]
  assert.deepEqual(graphBounds(graph), [0, 0, 200, 100])
  assert.deepEqual(graphBounds(graph, sizeOf), [0, 0, 260, 400])
  const s = summarizeGraph(graph, { node_ids: [1] }, sizeOf)
  assert.deepEqual(s.bounds, [0, 0, 260, 400])
  assert.deepEqual(s.nodes[0].size, [260, 400])
})

test('membersByGroup keeps each node with the group it was arranged into when group boxes overlap', () => {
  const { graph, LiteGraph } = makeEnv()
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [100, 50] }) // 1: in A only
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [1300, 50] }) // 2: A's last column, inside B's box too
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [1500, 50] }) // 3: B's first column
  addNode(LiteGraph, graph, { type: 'Sampler', pos: [1600, 400] }) // 4: never arranged, inside B
  const A = upsertGroup(LiteGraph, graph, { title: 'A', box: [0, 0, 1700, 300] })
  const B = upsertGroup(LiteGraph, graph, { title: 'B', box: [1150, 0, 1700, 800] })
  const recorded = new Map([[A, new Set(['1', '2'])], [B, new Set(['3'])]])
  const ids = (m, k) => m.get(k).map((n) => n.id).sort()
  const m = membersByGroup(graph, [A, B], recorded)
  assert.deepEqual(ids(m, A), [1, 2])
  assert.deepEqual(ids(m, B), [3, 4])
  // Nothing recorded: position decides, but a node in two boxes still goes to one group only.
  const byBox = membersByGroup(graph, [A, B])
  assert.equal(ids(byBox, A).filter((id) => ids(byBox, B).includes(id)).length, 0)
})
