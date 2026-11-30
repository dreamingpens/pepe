import { orderedPageLines, paperSentences } from './sentences.mjs'

// Headings define translation sections; long sections split at source-line boundaries.
export function paperSections(pages, maxCharacters = 10000) {
  const heights = pages
    .flatMap((page) =>
      page.lines.filter((line) => line.text.length > 50).map((line) => line.height),
    )
    .sort((a, b) => a - b)
  const bodyHeight = heights[Math.floor(heights.length / 2)] || 0
  const sections = []
  let current,
    title = 'Title and abstract',
    part = 0
  for (const page of pages) {
    for (const line of orderedPageLines(page)) {
      const text = line.text.trim()
      if (!text) continue
      const heading =
        text.length < 130 &&
        (/^(?:abstract|references|bibliography|acknowledg(?:e)?ments|appendix|supplementary material)$/i.test(
          text,
        ) ||
          (/^(?:\d+(?:\.\d+)*\.?|[A-Z](?:\.\d+)*\.?)\s+[A-Z][A-Za-z]/.test(text) &&
            line.height > bodyHeight * 1.04))
      if (heading) {
        title = text
        part = 0
        current = null
      }
      if (current && current.text.length + text.length + 1 > maxCharacters) current = null
      if (!current) {
        part++
        current = {
          id: `section-${line.id}`,
          title: title + (part > 1 ? ` (${part})` : ''),
          page: page.number,
          endPage: page.number,
          y: line.y,
          text: '',
          lineIds: [],
          sentences: [],
        }
        sections.push(current)
      }
      current.text += (current.text ? '\n' : '') + text
      current.lineIds.push(line.id)
      current.endPage = page.number
    }
  }
  const owners = new Map(sections.flatMap((section) => section.lineIds.map((id) => [id, section])))
  for (const sentence of paperSentences(pages)) {
    owners.get(sentence.rects[0].lineId)?.sentences.push(sentence)
  }
  return sections.filter((section) => section.sentences.length)
}
