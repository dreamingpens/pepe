import type { HighlightRect, HighlightSelection } from './types'

export function readHighlightSelection(root: HTMLElement): HighlightSelection | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const text = selection.toString().trim()
  if (!text || text.length > 20_000) return null
  const parts = []
  let placement: DOMRect | null = null
  for (const page of root.querySelectorAll<HTMLElement>('.pdf-page')) {
    const layer = page.querySelector('.textLayer')
    if (!layer || !range.intersectsNode(layer)) continue
    const box = page.getBoundingClientRect()
    const rects: HighlightRect[] = []
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (!range.intersectsNode(node) || !node.textContent?.trim()) continue
      const part = document.createRange()
      part.selectNodeContents(node)
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
        part.setStart(range.startContainer, range.startOffset)
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
        part.setEnd(range.endContainer, range.endOffset)
      for (const rect of part.getClientRects()) {
        if (rect.width < 0.5 || rect.height < 0.5) continue
        const left = Math.max(box.left, rect.left),
          top = Math.max(box.top, rect.top)
        const right = Math.min(box.right, rect.right),
          bottom = Math.min(box.bottom, rect.bottom)
        if (right <= left || bottom <= top) continue
        if (rect.bottom > 48 && rect.top < window.innerHeight - 45) placement = rect
        const next = {
          x: (left - box.left) / box.width,
          y: (top - box.top) / box.height,
          width: (right - left) / box.width,
          height: (bottom - top) / box.height,
        }
        const previous = rects.at(-1)
        if (
          previous &&
          Math.abs(previous.y - next.y) < 0.002 &&
          Math.abs(previous.height - next.height) < 0.004 &&
          next.x >= previous.x &&
          next.x - (previous.x + previous.width) < 0.008
        ) {
          previous.width = Math.max(previous.width, next.x + next.width - previous.x)
        } else rects.push(next)
      }
    }
    if (rects.length) parts.push({ page: Number(page.dataset.pageNumber), rects })
  }
  return parts.length && placement ? { text, parts, x: placement.left, y: placement.bottom } : null
}
