// Runs claude.op messages: animate the agent's cursor, mutate app.graph, post the result back.
import {
  OpError, addNode, allLinks, connect, connectMany, findGroup, getNode, graphBounds, groupBox, linksAmong, membersByGroup, moveNode, nodesInBox,
  removeNode, setGroupBox, setNodePos, setWidget, slotIndex, summarizeGraph, upsertGroup,
} from './graph_ops.js'
import { batchPace } from './cursors.js'
import { makeSizeOf } from './measure.js'
import { HEADER, PAD, TITLE_H, flowOrder, sectionLayout, tidyShifts } from './layout.js'

export class Executor {
  constructor({ app, api, LiteGraph, cursors }) {
    this.app = app
    this.api = api
    this.LiteGraph = LiteGraph
    this.cursors = cursors
    this.chains = new Map() // agent id -> promise; serial per agent, concurrent across agents
    this.sizeOf = makeSizeOf(app) // the size nodes are drawn at, not node.size
    this.members = new WeakMap() // group -> Set of node ids it was arranged with
  }

  get graph() {
    return this.app.canvas?.graph ?? this.app.graph
  }

  handle(msg) {
    const prev = this.chains.get(msg.agent.id) ?? Promise.resolve()
    const next = prev.then(() => this.run(msg))
    this.chains.set(msg.agent.id, next.catch(() => {}))
    return next
  }

  async run({ op_id, agent, op, args }) {
    let body
    try {
      body = { op_id, ok: true, result: await this.perform(agent, op, args) }
    } catch (e) {
      body = { op_id, ok: false, error: e?.message ?? String(e) }
    }
    await this.api.fetchApi('/claude/tool_result', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    return body
  }

  slotPos(node, isInput, index) {
    if (typeof node.getConnectionPos === 'function') {
      const p = node.getConnectionPos(isInput, index)
      return [p[0], p[1]]
    }
    return [node.pos[0] + (isInput ? 0 : node.size[0]), node.pos[1] + 14 + index * 20]
  }

  touch() {
    this.graph.setDirtyCanvas?.(true, true)
    this.graph.change?.()
  }

  // Group in place when the nodes already sit together; nodes scattered among others go to a clear spot right of the graph.
  groupOrigin(g, nodes, ids) {
    const [x0, y0, x1, y1] = graphBounds({ _nodes: nodes }, this.sizeOf)
    const crowded = nodesInBox(g, [x0, y0, x1 - x0 + 1, y1 - y0 + 1]).some((n) => !ids.has(n.id))
    if (!crowded) return [x0 - PAD, y0 - HEADER - TITLE_H]
    const b = graphBounds(g, this.sizeOf)
    return [b[2] + 150, b[1]]
  }

  // Slide nodes and groups to new positions together. moves: [{ item, to: [x, y], group?: true }]
  async glide(moves, ms = 450) {
    const plan = moves.map((m) => ({ ...m, from: [m.item.pos[0], m.item.pos[1]], size: [m.item.size[0], m.item.size[1]] }))
    await this.cursors.animate(ms, (k) => {
      for (const m of plan) {
        const p = [m.from[0] + (m.to[0] - m.from[0]) * k, m.from[1] + (m.to[1] - m.from[1]) * k]
        if (m.group) setGroupBox(m.item, [p[0], p[1], m.size[0], m.size[1]])
        else setNodePos(m.item, p)
      }
      this.graph.setDirtyCanvas?.(true, true)
    })
  }

  async perform(agent, op, args) {
    const g = this.graph
    const cur = this.cursors
    const c = cur.ensure(agent)
    switch (op) {
      case 'get_graph':
        return summarizeGraph(g, args, this.sizeOf)
      case 'add_node': {
        await cur.moveTo(c, args.pos[0] + 12, args.pos[1] + 12)
        cur.setLabel(c, `+ ${args.title ?? args.type}`)
        const r = addNode(this.LiteGraph, g, args)
        cur.flash(getNode(g, r.id), agent.color)
        this.touch()
        return r
      }
      case 'connect': {
        const a = getNode(g, args.from_node)
        const b = getNode(g, args.to_node)
        const o = slotIndex(a.outputs, args.from_slot, 'output', a)
        const i = slotIndex(b.inputs, args.to_slot, 'input', b)
        cur.setLabel(c, `${a.outputs[o].name} → ${b.inputs[i].name}`)
        await cur.dragLink(c, this.slotPos(a, false, o), this.slotPos(b, true, i))
        const r = connect(g, { from_node: a.id, from_slot: o, to_node: b.id, to_slot: i })
        this.touch()
        return r
      }
      case 'connect_many': {
        const pace = batchPace(args.links.length)
        const r = await connectMany(g, args.links, async (link) => {
          const a = getNode(g, link.from_node)
          const b = getNode(g, link.to_node)
          const o = slotIndex(a.outputs, link.from_slot, 'output', a)
          const i = slotIndex(b.inputs, link.to_slot, 'input', b)
          cur.setLabel(c, `⇉ ${a.outputs[o].name} → ${b.inputs[i].name}`)
          await cur.dragLink(c, this.slotPos(a, false, o), this.slotPos(b, true, i), pace.drag, pace.approach)
        })
        this.touch()
        return r
      }
      case 'set_widget': {
        const n = getNode(g, args.node_id)
        await cur.moveTo(c, n.pos[0] + n.size[0] * 0.6, n.pos[1] + Math.min(n.size[1] - 10, 40))
        await cur.type(c, `${args.name} = `, args.value)
        const r = setWidget(g, args)
        this.touch()
        return r
      }
      case 'move_node': {
        const n = getNode(g, args.node_id)
        await cur.moveTo(c, n.pos[0] + 12, n.pos[1] + 12, 300)
        cur.setLabel(c, 'move')
        const r = moveNode(g, args)
        await cur.moveTo(c, args.pos[0] + 12, args.pos[1] + 12, 300)
        this.touch()
        return r
      }
      case 'remove_node': {
        const n = getNode(g, args.node_id)
        await cur.moveTo(c, n.pos[0] + 12, n.pos[1] + 12)
        cur.setLabel(c, `✕ ${n.title}`)
        const r = removeNode(g, args)
        this.touch()
        return r
      }
      case 'arrange_group': {
        const nodes = args.node_ids.map((id) => getNode(g, id))
        const ids = new Set(nodes.map((n) => n.id))
        const origin = args.origin ?? this.groupOrigin(g, nodes, ids)
        const { pos, box } = sectionLayout(nodes.map((n) => { const [w, h] = this.sizeOf(n); return { id: n.id, w, h } }), linksAmong(g, ids), origin)
        await cur.moveTo(c, origin[0] + 24, origin[1] + 24)
        cur.setLabel(c, `▦ ${args.title}`)
        await this.glide(nodes.map((n) => ({ item: n, to: pos.get(n.id) })))
        const group = upsertGroup(this.LiteGraph, g, { title: args.title, box, color: args.color })
        this.members.set(group, new Set([...ids].map(String)))
        this.touch()
        return { title: args.title, node_ids: [...ids], box: box.map(Math.round) }
      }
      case 'tidy': {
        const groups = [...new Set(args.groups.map((t) => findGroup(g, t)).filter(Boolean))]
        if (!groups.length) throw new OpError('None of those groups are on the canvas.')
        const members = membersByGroup(g, groups, this.members)
        const info = groups.map((group) => {
          const box = groupBox(group)
          const nodes = members.get(group)
          return { key: group, box, x: box[0], nodes, ids: new Set(nodes.map((n) => n.id)) }
        })
        const order = flowOrder(info, allLinks(g)).map((k) => info.find((i) => i.key === k))
        const shifts = tidyShifts(order.map((i) => i.box))
        cur.setLabel(c, '▦ tidy')
        const moves = []
        order.forEach((i, n) => {
          const [dx, dy] = shifts[n]
          moves.push({ item: i.key, to: [i.box[0] + dx, i.box[1] + dy], group: true })
          for (const node of i.nodes) moves.push({ item: node, to: [node.pos[0] + dx, node.pos[1] + dy] })
        })
        await this.glide(moves, 600)
        this.touch()
        return { order: order.map((i) => i.key.title) }
      }
      case 'point':
        await cur.pointAt(c, args.target, args.region, args.label)
        return {}
      case 'queue': {
        cur.setLabel(c, '▶ queue')
        try {
          const prompt = await this.app.graphToPrompt()
          const res = await this.api.queuePrompt(0, prompt)
          return { prompt_id: res.prompt_id, number: res.number, node_errors: res.node_errors ?? {} }
        } catch (e) {
          const detail = e?.response ?? e?.message ?? String(e)
          throw new OpError(typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 4000))
        }
      }
      default:
        throw new OpError(`Unknown op '${op}'`)
    }
  }
}
