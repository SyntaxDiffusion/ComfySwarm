// Measure how big each node is drawn, in graph units. Sandboxed: reads the DOM, never changes it.
import { TITLE_H, layoutSize } from './layout.js'

// -> sizeOf(node) = [w, h] for layout and reports: the drawn box (Vue nodes) or node.size, plus preview room.
export function makeSizeOf(app, doc = globalThis.document) {
  return (node) => {
    let drawn = null
    const scale = app?.canvas?.ds?.scale
    const el = scale ? doc?.querySelector?.(`[data-node-id="${node.id}"]`) : null
    if (el) {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) drawn = [r.width / scale, r.height / scale - TITLE_H]
    }
    const s = layoutSize({ type: node.type, size: node.size, drawn, hasPreview: !!node.imgs?.length })
    return [s.w, s.h]
  }
}
