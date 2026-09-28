import { randomUUID } from 'node:crypto'

export const highlightColors = ['yellow', 'green', 'blue', 'pink']
export function checkedColor(color) {
  if (!highlightColors.includes(color)) throw new Error('Choose a highlight color.')
  return color
}

export function manualHighlight(input, pageCount) {
  if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 20_000)
    throw new Error('Select a passage under 20,000 characters.')
  if (!Array.isArray(input.parts) || !input.parts.length || input.parts.length > 20)
    throw new Error('Select text on up to 20 pages at a time.')
  let count = 0
  const parts = input.parts.map(({ page, rects }) => {
    if (!Number.isInteger(page) || page < 1 || page > pageCount)
      throw new Error('Invalid highlight page.')
    if (!Array.isArray(rects) || !rects.length || (count += rects.length) > 1000)
      throw new Error('Invalid highlight area.')
    return {
      page,
      rects: rects.map(({ x, y, width, height }) => {
        if (
          ![x, y, width, height].every(Number.isFinite) ||
          x < 0 ||
          y < 0 ||
          width <= 0 ||
          height <= 0 ||
          x + width > 1.001 ||
          y + height > 1.001
        )
          throw new Error('Highlight must be inside the page.')
        return { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) }
      }),
    }
  })
  return {
    id: randomUUID(),
    origin: 'manual',
    color: checkedColor(input.color),
    text: input.text.trim(),
    parts,
    createdAt: Date.now(),
  }
}

// Keep a map back to the original characters while tolerating PDF whitespace,
// ligatures, and words hyphenated across lines. Quotes must still be verbatim.
function mappedText(text) {
  let normalized = ''
  const positions = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '-' && /^\s+\p{Ll}/u.test(text.slice(i + 1))) {
      while (/\s/.test(text[i + 1] || 'x')) i++
      continue
    }
    for (const char of text[i].normalize('NFKC')) {
      if (/\s/.test(char)) continue
      normalized += char
      positions.push(i)
    }
  }
  return { normalized, positions }
}

export function highlightCandidates(text) {
  let items
  try {
    const json = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    )
    items = json.highlights
  } catch {
    throw new Error('AI could not return valid highlights. Please try again.')
  }
  if (!Array.isArray(items))
    throw new Error('AI could not return valid highlights. Please try again.')
  return items
}

export function aiHighlights(text, index, color, suppliedContext, plan = {}) {
  checkedColor(color)
  const items = highlightCandidates(text)
  const results = [],
    seen = new Set(),
    groupCounts = new Map(),
    usedLines = new Map(),
    groups = new Map(
      (plan.groups || []).map((group) => [
        group.id,
        {
          ...group,
          lineIds: group.lines ? new Set(group.lines.map((line) => line.id)) : null,
        },
      ]),
    )
  const limit = plan.limit || 12
  for (const item of items.slice(0, Math.max(24, limit * 3))) {
    if (!item || typeof item !== 'object') continue
    const group = groups.get(item.groupId)
    if (groups.size && (!group || (groupCounts.get(group.id) || 0) >= plan.perGroup)) continue
    const page = index.pages.find((page) => page.number === item.page)
    if (
      !page ||
      typeof item.quote !== 'string' ||
      item.quote.length < 20 ||
      item.quote.length > 1500
    )
      continue
    const first = page.lines.findIndex((line) => line.id === item.startLine)
    const last = page.lines.findIndex((line) => line.id === item.endLine)
    if (first < 0 || last < first || last - first > 7) continue
    const lines = page.lines.slice(first, last + 1)
    if (lines.some((line) => !suppliedContext.includes(`[${line.id}]`))) continue
    if (group?.lineIds && lines.some((line) => !group.lineIds.has(line.id))) continue
    const passage = lines.map((line) => line.text).join(' ')
    const { normalized, positions } = mappedText(passage)
    const quote = mappedText(item.quote).normalized
    const offset = normalized.indexOf(quote)
    if (offset < 0 || !quote || seen.has(`${group?.id || ''}:${quote}`)) continue
    const start = positions[offset],
      end = positions[offset + quote.length - 1] + 1
    let cursor = 0
    const rects = []
    const ranges = []
    for (const line of lines) {
      const from = Math.max(0, start - cursor),
        to = Math.min(line.text.length, end - cursor)
      if (to > from) {
        ranges.push({ id: line.id, from, to })
        const x = Math.max(0, line.x + (line.width * from) / line.text.length)
        const y = Math.max(0, line.y)
        rects.push({
          x,
          y,
          width: Math.min(1 - x, (line.width * (to - from)) / line.text.length),
          height: Math.min(1 - y, line.height),
        })
      }
      cursor += line.text.length + 1
    }
    if (!rects.length) continue
    if (
      ranges.some((range) =>
        (usedLines.get(range.id) || []).some(
          (previous) => previous.from < range.to && previous.to > range.from,
        ),
      )
    )
      continue
    seen.add(`${group?.id || ''}:${quote}`)
    for (const range of ranges) usedLines.set(range.id, [...(usedLines.get(range.id) || []), range])
    if (group) groupCounts.set(group.id, (groupCounts.get(group.id) || 0) + 1)
    results.push({
      id: randomUUID(),
      origin: 'ai',
      color,
      text: passage.slice(start, end),
      reason: typeof item.reason === 'string' ? item.reason.slice(0, 250) : '',
      ...(group ? { basis: { mode: plan.mode, groupId: group.id, label: group.label } } : {}),
      parts: [{ page: page.number, line: item.startLine, rects }],
      createdAt: Date.now(),
    })
    if (results.length >= limit) break
  }
  if (!results.length && !plan.allowEmpty)
    throw new Error('No AI passages could be verified against this PDF. Please try again.')
  return results
}
