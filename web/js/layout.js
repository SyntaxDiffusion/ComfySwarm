// Grid layout: columns by data-flow depth, rows ordered to keep links straight, everything on a 20px grid.

export const GRID = 20
export const PAD = 30 // group inner padding
export const HEADER = 50 // group title band
export const TITLE_H = 30 // node title bar, drawn above node.pos
export const GAP_X = 60
export const GAP_Y = 30
export const GROUP_GAP = 100

const snap = (v) => Math.round(v / GRID) * GRID

// Node types that grow an image preview under their widgets once the workflow has run.
export const PREVIEW_TYPES = new Set(['SaveImage', 'PreviewImage'])
export const PREVIEW_MIN = 220 // the frontend's minimum preview height

// The room a node takes on screen, as {w, h} in node.size terms (title bar excluded).
// node.size is not enough: the Vue node renderer draws many nodes wider and taller than it (VAEDecode is 225
// wide although node.size says 140), and Save/Preview Image grow a preview after a run that node.size never
// includes. drawn = the measured box when there is one; until a preview is actually drawn, reserve room for it.
export function layoutSize({ type, size, drawn, hasPreview = false }) {
  let w = size[0]
  let h = size[1]
  if (drawn) {
    w = Math.max(w, drawn[0])
    h = Math.max(h, drawn[1])
  }
  if (PREVIEW_TYPES.has(type) && !(drawn && hasPreview)) h += Math.max(PREVIEW_MIN, w)
  return { w: Math.ceil(w), h: Math.ceil(h) }
}

export function columns(ids, links) {
  const set = new Set(ids)
  const parents = new Map(ids.map((id) => [id, []]))
  const children = new Map(ids.map((id) => [id, []]))
  for (const l of links) {
    if (!set.has(l.from) || !set.has(l.to) || l.from === l.to) continue
    parents.get(l.to).push(l.from)
    children.get(l.from).push(l.to)
  }
  const depth = new Map()
  const visit = (id, seen) => {
    if (depth.has(id)) return depth.get(id)
    if (seen.has(id)) return 0
    seen.add(id)
    const ps = parents.get(id)
    const d = ps.length ? Math.max(...ps.map((p) => visit(p, seen) + 1)) : 0
    seen.delete(id)
    depth.set(id, d)
    return d
  }
  ids.forEach((id) => visit(id, new Set()))
  // Sources sit right before their nearest consumer (an Empty Latent next to its sampler, not with the loader).
  for (const id of ids) {
    const cs = children.get(id)
    if (!parents.get(id).length && cs.length) depth.set(id, Math.max(0, Math.min(...cs.map((c) => depth.get(c))) - 1))
  }
  const cols = []
  for (const id of ids) (cols[depth.get(id)] ??= []).push(id)
  const out = cols.filter(Boolean)
  const row = new Map()
  out.forEach((col, ci) => {
    if (ci > 0) {
      const key = new Map(col.map((id) => {
        const ps = parents.get(id).filter((p) => row.has(p))
        return [id, ps.length ? ps.reduce((s, p) => s + row.get(p), 0) / ps.length : 1e9]
      }))
      col.sort((a, b) => key.get(a) - key.get(b))
    }
    col.forEach((id, i) => row.set(id, i))
  })
  return out
}

// nodes: [{id, w, h}] -> { pos: Map(id -> [x, y]), box: [x, y, w, h] } for a group whose top-left is origin.
export function sectionLayout(nodes, links, origin) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const pos = new Map()
  let x = origin[0] + PAD
  let right = x
  let bottom = origin[1] + HEADER
  for (const col of columns(nodes.map((n) => n.id), links)) {
    const cx = snap(x)
    let y = origin[1] + HEADER + TITLE_H
    let w = 0
    for (const id of col) {
      const n = byId.get(id)
      const p = [cx, snap(y)]
      pos.set(id, p)
      y = p[1] + n.h + TITLE_H + GAP_Y
      w = Math.max(w, n.w)
      bottom = Math.max(bottom, p[1] + n.h)
    }
    right = Math.max(right, cx + w)
    x = cx + w + GAP_X
  }
  return { pos, box: [origin[0], origin[1], right + PAD - origin[0], bottom + PAD - origin[1]] }
}

// groups: [{key, ids: Set, x}] -> keys in data-flow order (links between groups), ties broken by x.
export function flowOrder(groups, links) {
  const owner = new Map()
  for (const g of groups) for (const id of g.ids) owner.set(id, g.key)
  const succ = new Map(groups.map((g) => [g.key, new Set()]))
  const indeg = new Map(groups.map((g) => [g.key, 0]))
  for (const l of links) {
    const a = owner.get(l.from), b = owner.get(l.to)
    if (a === undefined || b === undefined || a === b || succ.get(a).has(b)) continue
    succ.get(a).add(b)
    indeg.set(b, indeg.get(b) + 1)
  }
  const byX = [...groups].sort((p, q) => p.x - q.x).map((g) => g.key)
  const rank = (k) => byX.indexOf(k)
  const order = []
  const ready = byX.filter((k) => indeg.get(k) === 0)
  while (order.length < groups.length) {
    if (!ready.length) ready.push(byX.find((k) => !order.includes(k))) // cycle: take the leftmost
    ready.sort((a, b) => rank(a) - rank(b))
    const k = ready.shift()
    if (order.includes(k)) continue
    order.push(k)
    for (const s of succ.get(k)) {
      indeg.set(s, indeg.get(s) - 1)
      if (indeg.get(s) === 0) ready.push(s)
    }
  }
  return order
}

// boxes in display order -> [dx, dy] per box so they sit in one top-aligned row.
export function tidyShifts(boxes, gap = GROUP_GAP) {
  let x = Math.min(...boxes.map((b) => b[0]))
  const top = Math.min(...boxes.map((b) => b[1]))
  return boxes.map((b) => {
    const shift = [x - b[0], top - b[1]]
    x += b[2] + gap
    return shift
  })
}
