// Pure LiteGraph operations. No DOM, no animation: shared by executor.js and the Node tests.

export class OpError extends Error {}

const nodesOf = (graph) => graph._nodes ?? graph.nodes ?? []

export function getNode(graph, id) {
  const node = graph.getNodeById(Number(id)) ?? graph.getNodeById(id)
  if (!node) throw new OpError(`No node with id ${id}`)
  return node
}

export function slotIndex(slots, key, kind, node) {
  const list = slots ?? []
  if (typeof key === 'number' || /^\d+$/.test(String(key))) {
    const i = Number(key)
    if (i >= 0 && i < list.length) return i
  } else {
    const i = list.findIndex((s) => s.name === key || s.label === key || s.localized_name === key)
    if (i >= 0) return i
  }
  const names = list.map((s, i) => `${i}:${s.name}(${s.type})`).join(', ')
  throw new OpError(`Node ${node.id} (${node.type}) has no ${kind} '${key}'. ${kind}s: ${names || 'none'}`)
}

export function widgetValues(node) {
  const out = {}
  for (const w of node.widgets ?? []) {
    if (!w.name || ['function', 'object'].includes(typeof w.value)) continue
    out[w.name] = w.value
  }
  return out
}

const storedSize = (n) => n.size

export function describeNode(node, sizeOf = storedSize) {
  const size = sizeOf(node)
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    pos: [Math.round(node.pos[0]), Math.round(node.pos[1])],
    size: [Math.round(size[0]), Math.round(size[1])],
    widgets: widgetValues(node),
    inputs: (node.inputs ?? []).map((s, i) => ({ index: i, name: s.name, type: s.type, linked: s.link != null, widget: !!s.widget })),
    outputs: (node.outputs ?? []).map((s, i) => ({ index: i, name: s.name, type: s.type, links: s.links?.length ?? 0 })),
  }
}

export function graphBounds(graph, sizeOf = storedSize) {
  const nodes = nodesOf(graph)
  if (!nodes.length) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const n of nodes) {
    const [w, h] = sizeOf(n)
    x0 = Math.min(x0, n.pos[0]); y0 = Math.min(y0, n.pos[1])
    x1 = Math.max(x1, n.pos[0] + w); y1 = Math.max(y1, n.pos[1] + h)
  }
  return [x0, y0, x1, y1]
}

function getLink(graph, id) {
  const links = graph.links ?? graph._links
  if (!links) return null
  return typeof links.get === 'function' ? links.get(id) : links[id]
}

export function serializeGraph(graph) {
  const links = []
  for (const n of nodesOf(graph)) {
    ;(n.inputs ?? []).forEach((inp, i) => {
      if (inp.link == null) return
      const l = getLink(graph, inp.link)
      if (l) links.push({ from_node: l.origin_id, from_slot: l.origin_slot, to_node: n.id, to_slot: i })
    })
  }
  return { nodes: nodesOf(graph).map((n) => describeNode(n)), links, bounds: graphBounds(graph) }
}

export function allLinks(graph) {
  return serializeGraph(graph).links.map((l) => ({ from: l.from_node, to: l.to_node }))
}

export function linksAmong(graph, ids) {
  return allLinks(graph).filter((l) => ids.has(l.from) && ids.has(l.to))
}

// Positions live in the frontend's layout store; only the setter commits them.
export function setNodePos(node, pos) {
  if (typeof node.setPos === 'function') node.setPos(pos[0], pos[1])
  else node.pos = [pos[0], pos[1]]
}

const groupsOf = (graph) => graph._groups ?? graph.groups ?? []

export function findGroup(graph, title) {
  return groupsOf(graph).filter((g) => g.title === title).at(-1) ?? null
}

export function groupBox(group) {
  return [group.pos[0], group.pos[1], group.size[0], group.size[1]]
}

export function setGroupBox(group, box) {
  if (typeof group.setBounds === 'function') group.setBounds(box[0], box[1], box[2], box[3])
  else { group.pos = [box[0], box[1]]; group.size = [box[2], box[3]] }
}

export function upsertGroup(LiteGraph, graph, { title, box, color }) {
  let group = findGroup(graph, title)
  if (!group) {
    group = new LiteGraph.LGraphGroup(title)
    graph.add(group)
  }
  setGroupBox(group, box)
  if (color) group.color = color
  return group
}

const inBox = (n, [x, y, w, h]) => n.pos[0] >= x && n.pos[0] < x + w && n.pos[1] >= y && n.pos[1] < y + h

export function nodesInBox(graph, box) {
  return nodesOf(graph).filter((n) => inBox(n, box))
}

// Which nodes move with each group. Group boxes can overlap (a section wider than its builder's region spills
// into the next one), so a position test alone hands a node to two groups. Membership recorded when a group was
// arranged (group -> Set of ids) wins; a node nobody recorded goes to the first group whose box holds it.
// Every node belongs to one group at most. -> Map(group -> [node])
export function membersByGroup(graph, groups, recorded = new Map()) {
  const owner = new Map()
  for (const group of groups) for (const id of recorded.get(group) ?? []) if (!owner.has(String(id))) owner.set(String(id), group)
  const out = new Map(groups.map((group) => [group, []]))
  for (const n of nodesOf(graph)) {
    const group = owner.get(String(n.id)) ?? groups.find((q) => inBox(n, groupBox(q)))
    if (group) out.get(group).push(n)
  }
  return out
}

// What get_graph returns: small enough for huge canvases. Full detail only for node_ids.
export function summarizeGraph(graph, { type, node_ids } = {}, sizeOf = storedSize) {
  const links = serializeGraph(graph).links
  const groups = groupsOf(graph).map((g) => ({ title: g.title, box: groupBox(g).map(Math.round) }))
  const groupOf = (n) => groups.find((g) => inBox(n, g.box))?.title
  const detail = new Set((node_ids ?? []).map(Number))
  let nodes = nodesOf(graph)
  if (detail.size) nodes = nodes.filter((n) => detail.has(Number(n.id)))
  if (type) {
    const q = type.toLowerCase()
    nodes = nodes.filter((n) => n.type?.toLowerCase().includes(q) || n.title?.toLowerCase().includes(q))
  }
  const rows = nodes.map((n) => {
    const group = groupOf(n)
    if (detail.size) {
      const incoming = links.filter((l) => l.to_node === n.id).map((l) => ({ to_slot: l.to_slot, from_node: l.from_node, from_slot: l.from_slot }))
      return { ...describeNode(n, sizeOf), ...(group && { group }), incoming }
    }
    return {
      id: n.id,
      type: n.type,
      ...(n.title && n.title !== n.type && { title: n.title }),
      pos: [Math.round(n.pos[0]), Math.round(n.pos[1])],
      ...(group && { group }),
    }
  })
  return { total_nodes: nodesOf(graph).length, total_links: links.length, bounds: graphBounds(graph, sizeOf), groups, nodes: rows }
}

export function addNode(LiteGraph, graph, { type, pos, widgets, title }) {
  const node = LiteGraph.createNode(type)
  if (!node) throw new OpError(`Unknown node type '${type}'`)
  if (title) node.title = title
  graph.add(node)
  setNodePos(node, pos)
  for (const [name, value] of Object.entries(widgets ?? {})) setWidget(graph, { node_id: node.id, name, value })
  return describeNode(node)
}

export function setWidget(graph, { node_id, name, value }) {
  const node = getNode(graph, node_id)
  const w = (node.widgets ?? []).find((x) => x.name === name)
  if (!w) {
    const names = (node.widgets ?? []).map((x) => x.name).join(', ') || 'none'
    throw new OpError(`Node ${node.id} (${node.type}) has no widget '${name}'. Widgets: ${names}`)
  }
  const options = w.options?.values
  if (Array.isArray(options) && !options.includes(value)) {
    const shown = options.slice(0, 40).join(', ') + (options.length > 40 ? ', …' : '')
    throw new OpError(`'${value}' is not an option for ${name}. Options: ${shown}`)
  }
  w.value = value
  w.callback?.(w.value, undefined, node)
  node.onWidgetChanged?.(name, w.value, undefined, w)
  return { node_id: node.id, name, value: w.value }
}

export function connect(graph, { from_node, from_slot, to_node, to_slot }) {
  const a = getNode(graph, from_node)
  const b = getNode(graph, to_node)
  const o = slotIndex(a.outputs, from_slot, 'output', a)
  const i = slotIndex(b.inputs, to_slot, 'input', b)
  const link = a.connect(o, b, i)
  if (!link) {
    throw new OpError(`Could not connect ${a.type}.${a.outputs[o].name} (${a.outputs[o].type}) to ` +
      `${b.type}.${b.inputs[i].name} (${b.inputs[i].type}); the types are incompatible.`)
  }
  return { from_node: a.id, from_slot: o, to_node: b.id, to_slot: i }
}

// Wire a batch one link at a time; before(link) runs first (the cursor drag). A bad link is reported by index
// and does not stop the rest.
export async function connectMany(graph, links, before = async () => {}) {
  const errors = []
  let connected = 0
  for (const [index, link] of links.entries()) {
    try {
      await before(link, index)
      connect(graph, link)
      connected++
    } catch (e) {
      errors.push({ index, error: e.message })
    }
  }
  return { connected, errors }
}

export function moveNode(graph, { node_id, pos }) {
  const node = getNode(graph, node_id)
  setNodePos(node, pos)
  return { node_id: node.id, pos: [node.pos[0], node.pos[1]] }
}

export function removeNode(graph, { node_id }) {
  const node = getNode(graph, node_id)
  graph.remove(node)
  return { removed: node.id }
}
