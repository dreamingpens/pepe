import type { PDFPageProxy } from 'pdfjs-dist'
import type { Line, PageIndex } from './types'

export type FocusPage = Pick<PageIndex, 'number' | 'width' | 'height' | 'lines'>
export type FocusLine = Pick<Line, 'id' | 'text' | 'x' | 'y' | 'width' | 'height'> & {
  page: number
  lineIds: string[]
}
const words = (text: string) => text.match(/[\p{L}]{2,}/gu) || []
const caption = /^(?:fig(?:ure)?\.?|table|algorithm)\s*\d+(?:[a-z]|\([a-z]\))?[.:]/i
const heading = /^(?:\d+(?:\.\d+)*[.)]?\s+[\p{Lu}]|abstract$|references$|bibliography$)/iu
const math = /[=∑∫√≈≠≤≥⊕∈∂∇∏∀∃]/g
function prose(text: string) {
  const count = words(text).length
  const symbols = text.match(math)?.length || 0
  return (
    (count >= 4 || /[\p{Script=Han}\p{Script=Hangul}]{8,}/u.test(text)) &&
    text.length >= 25 &&
    (symbols < 2 || count >= 9)
  )
}

export function bodyFontSize(pages: FocusPage[]) {
  const sizes = new Map<number, number>()
  for (const page of pages)
    for (const line of page.lines) {
      if (
        !prose(line.text) ||
        line.text.length < 40 ||
        line.y < 0.06 ||
        line.y > 0.93 ||
        caption.test(line.text)
      )
        continue
      const size = Math.round(line.height * page.height * 2) / 2
      sizes.set(size, (sizes.get(size) || 0) + line.text.length)
    }
  return [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 10
}

// The desktop reuses its PDF index. Browser previews extract the same geometry
// lazily, only when focus mode needs a page; rendering never waits for this work.
export async function focusPage(pdfPage: PDFPageProxy): Promise<FocusPage> {
  const view = pdfPage.getViewport({ scale: 1 })
  const content = await pdfPage.getTextContent()
  const lines: Line[] = []
  let line: Line | null = null
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5])
    const height = Math.max(item.height, Math.abs(item.transform[3]), 4)
    const box = {
      x: x / view.width,
      y: (y - height) / view.height,
      width: item.width / view.width,
      height: height / view.height,
    }
    if (
      !line ||
      Math.abs(line.y - box.y) > 0.006 ||
      box.x < line.x - 0.02 ||
      box.x > line.x + line.width + 0.12
    ) {
      line = {
        id: `p${pdfPage.pageNumber}-l${lines.length + 1}`,
        text: item.str,
        ...box,
        citations: [],
      }
      lines.push(line)
    } else {
      line.text += `${item.str.startsWith(' ') || line.text.endsWith(' ') ? '' : ' '}${item.str}`
      line.width = Math.max(line.width, box.x + box.width - line.x)
      line.height = Math.max(line.height, box.height)
    }
    if (item.hasEOL) line = null
  }
  return { number: pdfPage.pageNumber, width: view.width, height: view.height, lines }
}

export function readingLines(page: FocusPage, fontSize = bodyFontSize([page])): FocusLine[] {
  const normalHeight = fontSize / page.height
  const regular = (line: FocusLine | Line) =>
    line.height >= normalHeight * 0.94 && line.height <= normalHeight * 1.12
  const seeds = page.lines.filter(
    (line) => regular(line) && prose(line.text) && !caption.test(line.text),
  )
  const twoColumns =
    seeds.filter((line) => line.x < 0.4 && line.width < 0.48).length >= 3 &&
    seeds.filter((line) => line.x > 0.48 && line.width < 0.48).length >= 3
  const column = (line: FocusLine | Line) =>
    !twoColumns || line.width > 0.52 ? -1 : line.x < 0.5 ? 0 : 1
  const rows: FocusLine[] = []
  // Combine fragments on the same visual row, without merging facing columns.
  for (const line of page.lines) {
    const row = rows.find(
      (row) =>
        column(row) === column(line) &&
        Math.abs(row.y + row.height - line.y - line.height) < normalHeight * 0.35 &&
        line.x >= row.x + row.width - 0.005 &&
        line.x <= row.x + row.width + 0.09,
    )
    if (row) {
      row.text += ` ${line.text}`
      row.lineIds.push(line.id)
      row.width = Math.max(row.width, line.x + line.width - row.x)
      const bottom = Math.max(row.y + row.height, line.y + line.height)
      row.y = Math.min(row.y, line.y)
      row.height = bottom - row.y
    } else rows.push({ ...line, page: page.number, lineIds: [line.id] })
  }
  const excluded = new Set<string>()
  const abstract =
    page.number === 1 ? rows.find((row) => /^abstract$/i.test(row.text.trim())) : null
  if (abstract) for (const row of rows) if (row.y <= abstract.y) excluded.add(row.id)
  // PDF math can split an otherwise ordinary sentence into several text items.
  // Keep inline fragments when both neighboring items belong to the same row.
  const owners = new Map(rows.flatMap((row) => row.lineIds.map((id) => [id, row] as const)))
  const positions = new Map(page.lines.map((line, i) => [line.id, i]))
  for (let i = 1; i < page.lines.length - 1; i++) {
    const fragment = page.lines[i]
    const before = owners.get(page.lines[i - 1].id),
      after = owners.get(page.lines[i + 1].id),
      own = owners.get(fragment.id)
    if (
      before &&
      before === after &&
      own !== before &&
      own?.lineIds.length === 1 &&
      !prose(fragment.text) &&
      fragment.x >= before.x &&
      fragment.x <= before.x + before.width &&
      Math.abs(fragment.y - before.y) < normalHeight * 1.2
    ) {
      before.lineIds.push(fragment.id)
      before.lineIds.sort((a, b) => positions.get(a)! - positions.get(b)!)
      before.text = before.lineIds.map((id) => page.lines[positions.get(id)!].text).join(' ')
      excluded.add(fragment.id)
    }
  }
  // Captions may use the body font. Follow wrapped caption lines up to the
  // paragraph gap; do not mask a guessed large rectangle containing nearby prose.
  for (const row of rows)
    if (caption.test(row.text)) {
      excluded.add(row.id)
      let previous = row
      const following = rows
        .filter(
          (next) =>
            next.y > row.y &&
            Math.abs(next.x - row.x) < 0.045 &&
            (column(row) === -1 || column(next) === column(row)),
        )
        .sort((a, b) => a.y - b.y)
      for (const next of following) {
        if (
          next.y - previous.y > Math.max(previous.height, normalHeight) * 1.8 ||
          heading.test(next.text) ||
          next.height > row.height * 1.1
        )
          break
        excluded.add(next.id)
        previous = next
      }
    }
  for (const row of rows)
    if (
      row.y > 0.65 &&
      /^(?:[†‡*∗]|\d{1,2})\s+/.test(row.text) &&
      words(row.text).length >= 8 &&
      row.height <= normalHeight * 1.02
    ) {
      for (const next of rows)
        if (next.y >= row.y && (column(row) === -1 || column(next) === column(row)))
          excluded.add(next.id)
    }
  const possible = rows.filter(
    (row) =>
      regular(row) &&
      row.y >= 0.06 &&
      row.y + row.height < 0.935 &&
      !excluded.has(row.id) &&
      !caption.test(row.text) &&
      !/^\s*(?:\(?\d+\)?|https?:\S+|arxiv:.*)\s*$/i.test(row.text) &&
      !(heading.test(row.text) && words(row.text).length < 8),
  )
  const anchors = possible.filter((row) => prose(row.text))
  const margins = new Map<number, number>()
  for (const col of [-1, 0, 1]) {
    const bins = new Map<number, number>()
    for (const row of anchors.filter((row) => column(row) === col)) {
      const bin = Math.round(row.x / 0.015)
      bins.set(bin, (bins.get(bin) || 0) + row.text.length)
    }
    margins.set(col, ([...bins].sort((a, b) => b[1] - a[1])[0]?.[0] || 0) * 0.015)
  }
  const body = possible.filter((row) => {
    const atMargin = Math.abs(row.x - (margins.get(column(row)) || 0)) < 0.035
    const adjacent = anchors.some(
      (other) =>
        other.id !== row.id &&
        column(other) === column(row) &&
        Math.abs(other.x - row.x) < 0.035 &&
        Math.abs(other.y - row.y) < normalHeight * 1.9,
    )
    if (twoColumns && column(row) === -1 && !adjacent) return false
    if (prose(row.text)) return adjacent || (atMargin && words(row.text).length >= 6)
    // Keep short paragraph endings, but not isolated formulas or diagram labels.
    return (
      adjacent &&
      atMargin &&
      words(row.text).length > 0 &&
      row.text.search(math) < 0 &&
      /[\p{L}]{3}/u.test(row.text)
    )
  })
  if (!twoColumns) return body.sort((a, b) => a.y - b.y || a.x - b.x)
  // Full-width text separates column regions. Within a region, finish the left
  // column before entering the right, regardless of PDF object stream order.
  const wide = body.filter((row) => column(row) === -1).sort((a, b) => a.y - b.y)
  const narrow = body.filter((row) => column(row) !== -1)
  const ordered: FocusLine[] = []
  let top = -1
  for (const divider of [...wide, { y: 2 }]) {
    ordered.push(
      ...narrow
        .filter((row) => row.y >= top && row.y < divider.y)
        .sort((a, b) => column(a) - column(b) || a.y - b.y),
    )
    if ('id' in divider) ordered.push(divider as FocusLine)
    top = divider.y
  }
  return ordered
}
