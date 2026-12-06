// How tool calls read in the chat: milestones get their own line, everything else folds into one activity line.

export const MILESTONES = new Set([
  'spawn_builder', 'message_builder', 'stop_builder', 'tidy_canvas', 'queue_workflow', 'wait_result', 'view_outputs',
])

const short = (v, n = 30) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

export function describeTool(name, i = {}, nameOf = (id) => id) {
  switch (name) {
    case 'add_node': return `+ ${i.title ?? i.type}`
    case 'connect': return `${i.from_node}.${i.from_slot} → ${i.to_node}.${i.to_slot}`
    case 'connect_many': return `⇉ ${i.links?.length ?? 0} links`
    case 'set_widget': return `${i.node_id}.${i.name} = ${short(i.value)}`
    case 'move_node': return `move #${i.node_id}`
    case 'remove_node': return `− #${i.node_id}`
    case 'arrange_group': return `▦ ${i.title}`
    case 'search_nodes': return `search “${i.query}”`
    case 'get_node_schema': return `schema ${i.type}`
    case 'list_models': return `models/${i.folder}`
    case 'get_graph': return 'read canvas'
    case 'wait_builders': return 'watching builders'
    case 'spawn_builder': return `Spawned ${i.name}`
    case 'message_builder': return `Lead → ${nameOf(i.builder_id) ?? i.builder_id}: ${i.message}`
    case 'stop_builder': return `Stopped ${nameOf(i.builder_id) ?? i.builder_id}`
    case 'tidy_canvas': return 'Tidied the layout'
    case 'queue_workflow': return 'Queued the workflow'
    case 'wait_result': return 'Waiting for the run'
    case 'view_outputs': return 'Reviewing the outputs'
    default: return name
  }
}

export function countKey(name) {
  return { add_node: 'nodes', connect: 'links', connect_many: 'links', set_widget: 'values' }[name] ?? null
}

// How much one call adds to its count: a batch counts every link in it.
export function countAmount(name, input = {}) {
  return name === 'connect_many' ? (input?.links?.length ?? 0) : 1
}

export function activitySummary(c) {
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
  const parts = [n(c.actions, 'action')]
  if (c.nodes) parts.push(n(c.nodes, 'node'))
  if (c.links) parts.push(n(c.links, 'link'))
  if (c.values) parts.push(n(c.values, 'value'))
  if (c.errors) parts.push(n(c.errors, 'error'))
  return parts.join(' · ')
}
