import type { PDFPageProxy } from 'pdfjs-dist'
import type { Line, PageIndex } from './types'
import { paperSentences } from '../shared/sentences.mjs'

export type FocusPage = Pick<PageIndex, 'number' | 'width' | 'height' | 'lines'> & {
  visuals?: PageIndex['visuals']
}
export type FocusLine = Pick<Line, 'id' | 'text' | 'x' | 'y' | 'width' | 'height'> & {
  page: number
  rects?: import('../shared/sentences.mjs').SentenceRect[]
  lineIds: string[]
}
const words = (text: string) => text.match(/[\p{L}]{2,}/gu) || []
const caption =
  /^(?:\d+(?:\.\d+)?\s+){0,6}(?:fig(?:ure)?\.?|table|algorithm|그림|표|알고리즘)\s*\d+(?:[a-z]|\([a-z]\))?[.:]/i
const heading =
  /^(?:(?:\d{1,2}(?:\.\d+)*[.)]?|[A-Z](?:\.\d+)*[.)])\s+[\p{L}]|abstract$|초록$|references$|bibliography$|참고\s*문헌$|appendix$|supplementary material$|부록$)/iu
const bibliography = /^(?:references|bibliography|참고\s*문헌)\s*$/iu
const appendix =
  /^(?:appendix|appendices|supplementary(?: material)?|부록|보충\s*자료)(?:\s|$)|^[A-Z](?:\.\d+)*[.)]\s+/iu
const math = /[=∑∫√≈≠≤≥⊕∈∂∇∏∀∃]/g
function prose(text: string) {
  const count = words(text).length
  const symbols = text.match(math)?.length || 0
  return (
    (count >= 4 || (text.match(/[\p{Script=Han}\p{Script=Hangul}]/gu)?.length || 0) >= 8) &&
    text.length >= 25 &&
    (symbols < 2 || count >= 9 || (text.match(/[\p{Script=Hangul}]/gu)?.length || 0) >= 8)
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
  const regular = (line: FocusLine | Line) => {
    const height = 'fontHeight' in line ? Number(line.fontHeight) : line.height
    return height >= normalHeight * 0.78 && height <= normalHeight * 1.16
  }
  const seeds = page.lines.filter(
    (line) => regular(line) && prose(line.text) && !caption.test(line.text),
  )
  const twoColumns =
    seeds.filter((line) => line.x < 0.4 && line.width < 0.48).length >= 3 &&
    seeds.filter((line) => line.x > 0.48 && line.width < 0.48).length >= 3
  const column = (line: FocusLine | Line) =>
    !twoColumns || line.width > 0.52 ? -1 : line.x < 0.5 ? 0 : 1
  type Row = FocusLine & { baseline: number; fontHeight: number; parts: Line[] }
  const rows: Row[] = []
  const positions = new Map(page.lines.map((line, i) => [line.id, i]))
  const gap = (a: Pick<Line, 'x' | 'width'>, b: Pick<Line, 'x' | 'width'>) =>
    Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width)
  const rebuild = (row: Row) => {
    const sourceOrder = [...row.parts].sort((a, b) => positions.get(a.id)! - positions.get(b.id)!)
    // Geometry drives grouping; text follows source order for inline fractions,
    // roots, superscripts and PDF streams that emit math glyphs separately.
    row.id = sourceOrder[0].id
    row.lineIds = sourceOrder.map((part) => part.id)
    row.text = sourceOrder.map((part) => part.text).join(' ')
    row.x = Math.min(...row.parts.map((part) => part.x))
    row.y = Math.min(...row.parts.map((part) => part.y))
    row.width = Math.max(...row.parts.map((part) => part.x + part.width)) - row.x
    row.height = Math.max(...row.parts.map((part) => part.y + part.height)) - row.y
  }
  // Establish normal baselines before attaching small formula scripts. A tall
  // inline fraction must enlarge the bbox, not turn the whole row into non-body.
  const isScript = (line: Line) =>
    line.height < normalHeight * 0.8 &&
    line.width < 0.1 &&
    line.text.replace(/[^\p{L}\p{N}]/gu, '').length <= 6
  const ordinary = page.lines.filter((line) => !isScript(line))
  const small = page.lines.filter(isScript)
  for (const line of ordinary) {
    const row = rows.find(
      (candidate) =>
        column(candidate) === column(line) &&
        Math.abs(candidate.baseline - line.y - line.height) < normalHeight * 0.38 &&
        gap(candidate, line) < 0.075 &&
        // Repeated overlapping words from a hidden/OCR layer are not extra fragments.
        !(candidate.text === line.text && gap(candidate, line) < 0),
    )
    if (row) {
      row.parts.push(line)
      row.fontHeight = Math.max(row.fontHeight, line.height)
      rebuild(row)
    } else
      rows.push({
        ...line,
        page: page.number,
        lineIds: [line.id],
        baseline: line.y + line.height,
        fontHeight: line.height,
        parts: [line],
      })
  }
  for (const line of small) {
    const candidates = rows
      .filter(
        (row) =>
          column(row) === column(line) &&
          gap(row, line) < 0.025 &&
          line.y + line.height > row.baseline - normalHeight * 1.4 &&
          line.y < row.baseline + normalHeight * 0.45,
      )
      .sort(
        (a, b) =>
          Math.abs(a.baseline - line.y - line.height) - Math.abs(b.baseline - line.y - line.height),
      )
    const row = candidates[0]
    if (row) {
      row.parts.push(line)
      rebuild(row)
    } else
      rows.push({
        ...line,
        page: page.number,
        lineIds: [line.id],
        baseline: line.y + line.height,
        fontHeight: line.height,
        parts: [line],
      })
  }
  const excluded = new Set<string>()
  const abstract =
    page.number === 1 ? rows.find((row) => /^(?:abstract|초록)$/i.test(row.text.trim())) : null
  if (abstract)
    for (const row of rows)
      if (row.y + row.height < abstract.y || row === abstract) excluded.add(row.id)
  // PDF math can split an otherwise ordinary sentence into several text items.
  // Keep inline fragments when both neighboring items belong to the same row.
  const owners = new Map(rows.flatMap((row) => row.lineIds.map((id) => [id, row] as const)))
  for (let i = 1; i < page.lines.length - 1; i++) {
    const fragment = page.lines[i]
    const before = owners.get(page.lines[i - 1].id),
      after = owners.get(page.lines[i + 1].id),
      own = owners.get(fragment.id)
    if (
      before &&
      before === after &&
      own !== before &&
      own &&
      !prose(fragment.text) &&
      fragment.x >= before.x &&
      fragment.x <= before.x + before.width &&
      Math.abs(fragment.y - before.y) < normalHeight * 1.2
    ) {
      own.parts = own.parts.filter((part) => part.id !== fragment.id)
      if (own.parts.length) rebuild(own)
      else excluded.add(own.id)
      before.parts.push(fragment)
      rebuild(before)
      before.lineIds.sort((a, b) => positions.get(a)! - positions.get(b)!)
      before.text = before.lineIds.map((id) => page.lines[positions.get(id)!].text).join(' ')
      owners.set(fragment.id, before)
    }
  }
  // Captions may use the body font. Follow wrapped caption lines up to the
  // paragraph gap; do not mask a guessed large rectangle containing nearby prose.
  const captionRows = new Set(
    rows
      .filter((row) => {
        if (!caption.test(row.text)) return false
        // A wrapped prose reference can begin “Fig. 4. See ...”. Its preceding
        // body row distinguishes it from a freestanding caption under a figure.
        return !(
          /^fig\./i.test(row.text) &&
          row.fontHeight >= normalHeight * 0.94 &&
          rows.some(
            (previous) =>
              previous !== row &&
              prose(previous.text) &&
              !caption.test(previous.text) &&
              Math.abs(previous.x - row.x) < 0.035 &&
              row.baseline > previous.baseline &&
              row.baseline - previous.baseline < normalHeight * 1.65,
          )
        )
      })
      .map((row) => row.id),
  )
  for (const row of rows)
    if (captionRows.has(row.id)) {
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
          next.height > row.height * 1.1 ||
          (row.width > 0.52 &&
            next.width < row.width * 0.65 &&
            next.fontHeight >= normalHeight * 0.94)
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
      !captionRows.has(row.id) &&
      !bibliography.test(row.text.trim()) &&
      !/@/.test(row.text) &&
      !/^(?:[ht]*ps?:\/\/|www\.|arxiv:|[\w.-]+\.(?:com|org|edu|io)\/)/i.test(row.text.trim()) &&
      !(
        /^\[\d+\]/.test(row.text.trim()) &&
        !/^\[\d+\]\s+(?:and|or|to|for|in|on|as|with|is|are|we|using|which|that|while|및|와|과)\b/i.test(
          row.text.trim(),
        )
      ) &&
      !/^\s*(?:\(?\d+\)?|https?:\S+|arxiv:.*)\s*$/i.test(row.text) &&
      !(
        heading.test(row.text) &&
        (words(row.text).length < 8 || row.fontHeight > normalHeight * 1.04)
      ),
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
      (row.text.search(math) < 0 ||
        (words(row.text).length >= 2 &&
          /\b(?:where|and|with|for|is|are|respectively|we|using|the|training|inference|denotes)\b/i.test(
            row.text,
          ) &&
          !/\(\d+[a-z]?\)\s*$/.test(row.text))) &&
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

export type BodyFocusPage = Omit<FocusPage, 'lines'> & { lines: (Line & FocusLine)[] }
const bodyPageCache = new WeakMap<FocusPage[], BodyFocusPage[]>()

/** Body-only pages retain stable source line IDs and the original PDF coordinates. */
export function readingPages(pages: FocusPage[]): BodyFocusPage[] {
  const cached = bodyPageCache.get(pages)
  if (cached) return cached
  const font = bodyFontSize(pages)
  let inReferences = false
  const result = pages.map((page) => {
    const referenceHeading = page.lines.find((line) => bibliography.test(line.text.trim()))
    const appendixHeading = page.lines.find(
      (line) =>
        appendix.test(line.text.trim()) &&
        (!/^[A-Z][.)]\s/.test(line.text) || line.height * page.height > font * 1.03),
    )
    if (inReferences && appendixHeading) inReferences = false
    let lines = readingLines(page, font)
    if (inReferences) lines = []
    else if (referenceHeading) {
      // A references section can begin midway down the right column, after
      // ordinary prose in the left. Preserve that prose on the starting page.
      const right = referenceHeading.x >= 0.48
      lines = lines.filter(
        (line) => (right && line.x < 0.48) || line.y + line.height <= referenceHeading.y,
      )
      inReferences = true
    } else if (!appendixHeading) {
      // Also handle standalone continuation pages without their opening heading.
      const entries = page.lines.filter((line) => /^\[\d+\]\s/.test(line.text.trim()))
      if (entries.length >= 4 && entries.length >= page.lines.length * 0.08) lines = []
    }
    return { ...page, lines: lines.map((line) => ({ ...line, citations: [] })) }
  })
  bodyPageCache.set(pages, result)
  return result
}

type Paragraph = { lines: FocusLine[]; x: number; y: number; right: number; bottom: number }
const paragraphCache = new WeakMap<FocusPage[], Map<number, Paragraph[]>>()
function paragraphs(pages: FocusPage[]) {
  const cached = paragraphCache.get(pages)
  if (cached) return cached
  const result = new Map<number, Paragraph[]>()
  for (const page of readingPages(pages)) {
    const groups: Paragraph[] = []
    for (const row of page.lines as (Line & FocusLine)[]) {
      const last = groups.at(-1)
      const previous = last?.lines.at(-1)
      const sameColumn = last && Math.abs(last.x - row.x) < 0.06
      const baselineHeight = (line: FocusLine) =>
        'fontHeight' in line ? Number(line.fontHeight) : line.height
      const continuous =
        previous &&
        row.y >= previous.y &&
        row.y - previous.y < Math.max(baselineHeight(previous), baselineHeight(row)) * 1.55
      if (last && sameColumn && continuous) {
        last.lines.push(row)
        last.x = Math.min(last.x, row.x)
        last.right = Math.max(last.right, row.x + row.width)
        last.bottom = Math.max(last.bottom, row.y + row.height)
      } else
        groups.push({
          lines: [row],
          x: row.x,
          y: row.y,
          right: row.x + row.width,
          bottom: row.y + row.height,
        })
    }
    result.set(page.number, groups)
  }
  paragraphCache.set(pages, result)
  return result
}

const sentenceCache = new WeakMap<FocusPage[], FocusLine[]>()

/** Complete body sentences, with a separate box for every wrapped row.
 * Keep the first column run as the scroll anchor when a sentence continues
 * onto another column or page; its rects still cover the entire sentence.
 */
export function readingSentences(pages: FocusPage[]): FocusLine[] {
  const cached = sentenceCache.get(pages)
  if (cached) return cached
  const body = readingPages(pages)
  const rows = new Map(body.flatMap((page) => page.lines.map((row) => [row.id, row] as const)))
  const runs: BodyFocusPage[][] = []
  for (const page of body) {
    if (!page.lines.length) continue
    const last = runs.at(-1)
    if (last && last.at(-1)!.number === page.number - 1) last.push(page)
    else runs.push([page])
  }
  const result = runs.flatMap((run) =>
    paperSentences(run, { scientific: true })
      .filter((sentence) => !/^(?:https?:\/\/|www\.)\S+$/i.test(sentence.text))
      .map((sentence) => {
        const first = sentence.rects[0]
        const firstX = rows.get(first.lineId)?.x ?? first.x
        const anchor = []
        for (const rect of sentence.rects) {
          if (
            rect.page !== first.page ||
            Math.abs((rows.get(rect.lineId)?.x ?? rect.x) - firstX) > 0.2 ||
            rect.y < first.y - 0.006
          )
            break
          anchor.push(rect)
        }
        const x = Math.min(...anchor.map((rect) => rect.x))
        const y = Math.min(...anchor.map((rect) => rect.y))
        return {
          ...sentence,
          x,
          y,
          width: Math.max(...anchor.map((rect) => rect.x + rect.width)) - x,
          height: Math.max(...anchor.map((rect) => rect.y + rect.height)) - y,
          lineIds: [
            ...new Set(
              sentence.rects.flatMap((rect) => rows.get(rect.lineId)?.lineIds || [rect.lineId]),
            ),
          ],
        }
      }),
  )
  sentenceCache.set(pages, result)
  return result
}

function matchedParagraph(group: Paragraph, candidates: Paragraph[]) {
  return candidates
    .filter((other) => {
      const width = Math.min(group.right - group.x, other.right - other.x)
      const overlap = Math.min(group.right, other.right) - Math.max(group.x, other.x)
      const verticalGap = Math.max(group.y, other.y) - Math.min(group.bottom, other.bottom)
      return (
        overlap >= width * 0.55 &&
        Math.abs(group.x - other.x) < 0.07 &&
        verticalGap < 0.035 &&
        Math.abs(group.y - other.y) < 0.1
      )
    })
    .sort(
      (a, b) =>
        Math.abs(a.y - group.y) * 2 +
        Math.abs(a.bottom - group.bottom) -
        (Math.abs(b.y - group.y) * 2 + Math.abs(b.bottom - group.bottom)),
    )[0]
}

type SentenceGroup = { paragraph: Paragraph; sentences: FocusLine[] }
const sentenceGroupCache = new WeakMap<FocusPage[], Map<string, SentenceGroup>>()
function sentenceGroups(pages: FocusPage[]) {
  const cached = sentenceGroupCache.get(pages)
  if (cached) return cached
  const byRow = new Map<string, SentenceGroup>()
  for (const groups of paragraphs(pages).values())
    for (const paragraph of groups) {
      const group = { paragraph, sentences: [] as FocusLine[] }
      for (const line of paragraph.lines) byRow.set(line.id, group)
    }
  for (const sentence of readingSentences(pages)) {
    const touched = new Set(sentence.rects!.map((rect) => byRow.get(rect.lineId)))
    for (const group of touched) if (group) group.sentences.push(sentence)
  }
  sentenceGroupCache.set(pages, byRow)
  return byRow
}

/** Spatial sentence correspondence within the same body paragraph and column.
 * Translation may change sentence counts; use relative ordinal in that group.
 * Return the complete target sentence, including all wrapped and crosspage rows.
 */
export function mapFocusSentence(
  sentence: FocusLine,
  sourcePages: FocusPage[],
  targetPages: FocusPage[],
): FocusLine | null {
  const canonical = readingSentences(sourcePages).find((item) => item.id === sentence.id)
  const onPage = canonical?.rects?.filter((rect) => rect.page === sentence.page) || []
  const first =
    onPage.find(
      (rect) =>
        Math.abs(rect.y - sentence.y) < 0.002 &&
        sentence.x >= rect.x - 0.002 &&
        sentence.x <= rect.x + rect.width + 0.002,
    ) ||
    onPage[0] ||
    canonical?.rects?.[0]
  if (!canonical || !first) return null
  const source = sentenceGroups(sourcePages).get(first.lineId)
  if (!source) return null
  const matched = matchedParagraph(source.paragraph, paragraphs(targetPages).get(first.page) || [])
  if (!matched) return null
  const target = sentenceGroups(targetPages).get(matched.lines[0].id)
  if (!target?.sentences.length) return null
  const index = source.sentences.findIndex((item) => item.id === canonical.id)
  // A later translated split must not move early source sentences one ahead.
  // Compare start- and center-aligned ordinals using their visual start within
  // the paragraph, so a separate formula sentence does not absorb the next one.
  const location = (rect: import('../shared/sentences.mjs').SentenceRect, group: Paragraph) => {
    const rowIndex = group.lines.findIndex((row) => row.id === rect.lineId)
    const row = group.lines[rowIndex]
    return row
      ? (rowIndex + Math.max(0, Math.min(1, (rect.x - row.x) / row.width))) / group.lines.length
      : 0
  }
  const position = location(first, source.paragraph)
  const candidateIndexes = [
    ...new Set(
      [0, 0.5].map((offset) =>
        Math.min(
          target.sentences.length - 1,
          Math.floor(((index + offset) / source.sentences.length) * target.sentences.length),
        ),
      ),
    ),
  ]
  const candidates = candidateIndexes.map((i) => target.sentences[i])
  const targetRows = new Set(matched.lines.map((row) => row.id))
  return candidates.sort((a, b) => {
    const aRect = a.rects!.find((rect) => targetRows.has(rect.lineId))!
    const bRect = b.rects!.find((rect) => targetRows.has(rect.lineId))!
    return (
      Math.abs(location(aRect, matched) - position) - Math.abs(location(bRect, matched) - position)
    )
  })[0]
}

/** Match a visual body row within the corresponding paragraph/column.
 * Translation changes line breaks: this is spatial alignment, not word alignment.
 * No match is preferable to moving a box onto a nearby figure or another column.
 */
export function mapFocusLine(
  line: FocusLine,
  sourcePages: FocusPage[],
  targetPages: FocusPage[],
): FocusLine | null {
  const source = paragraphs(sourcePages).get(line.page) || []
  const target = paragraphs(targetPages).get(line.page) || []
  const group = source.find((group) =>
    group.lines.some(
      (row) => row.id === line.id || row.lineIds?.some((id) => line.lineIds?.includes(id)),
    ),
  )
  if (!group) return null
  const matched = matchedParagraph(group, target)
  if (!matched) return null
  const row = Math.max(
    0,
    group.lines.findIndex(
      (candidate) =>
        candidate.id === line.id || candidate.lineIds?.some((id) => line.lineIds?.includes(id)),
    ),
  )
  const position = (row + 0.5) / group.lines.length
  return matched.lines[
    Math.min(matched.lines.length - 1, Math.floor(position * matched.lines.length))
  ]
}

export function sentenceFocus(
  sentence: import('../shared/sentences.mjs').PaperSentence,
): FocusLine {
  const rects = sentence.rects.filter((rect) => rect.page === sentence.page)
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))
  return {
    ...sentence,
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
    lineIds: sentence.rects.map((rect) => rect.lineId),
  }
}
