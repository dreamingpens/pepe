// Stable source IDs and geometry are shared by the PDF reader and translator.
export function paperSentences(pages, { scientific = false } = {}) {
  const sentences = []
  const bodyHeights = pages
    .flatMap((page) =>
      page.lines
        .filter((line) => line.text.length > 50)
        .map((line) => line.fontHeight || line.height),
    )
    .sort((a, b) => a - b)
  const bodyHeight = bodyHeights[Math.floor(bodyHeights.length / 2)] || 0
  let pending = []
  const flush = () => {
    if (!pending.length) return
    const first = pending[0]
    sentences.push({
      id: `${first.lineId}-s${first.start}`,
      text: pending
        .map((part) => part.text)
        .join(' ')
        .replace(/-\s+(?=[a-z])/g, ''),
      page: first.page,
      rects: pending.map(({ text, start, ...rect }) => rect),
    })
    pending = []
  }
  let previous
  for (const page of pages) {
    const lines = orderedPageLines(page)
    for (const line of lines) {
      if (!line.text.trim()) continue
      const sectionHeading =
        line.text.length < 130 &&
        (/^(?:abstract|references|bibliography)$/i.test(line.text) ||
          (/^(?:\d+(?:\.\d+)*\.?|[A-Z](?:\.\d+)*\.?)\s+[A-Z][A-Za-z]/.test(line.text) &&
            line.height > bodyHeight * 1.04))
      if (sectionHeading) flush()
      const fontHeight = line.fontHeight || line.height
      const previousFontHeight = previous?.fontHeight || previous?.height || fontHeight
      const sameVisualRow =
        previous &&
        previous.page === page.number &&
        Math.min(line.y + line.height, previous.y + previous.height) -
          Math.max(line.y, previous.y) >=
          Math.min(line.height, previous.height) * 0.35 &&
        Math.max(line.x, previous.x) - Math.min(line.x + line.width, previous.x + previous.width) <
          0.08
      if (
        previous &&
        previous.page === page.number &&
        ((line.y > previous.y &&
          line.y - previous.y > Math.max(line.height, previous.height) * 2.1) ||
          (!sameVisualRow && Math.abs(fontHeight - previousFontHeight) > previousFontHeight * 0.3))
      )
        flush()
      // Do not split decimal numbers, initials, or common scientific abbreviations.
      // PDF formula streams often insert spaces into decimals and ellipses.
      // Opt in for body focus; cached legacy translations keep their original IDs.
      const formulaDots = new Set()
      if (scientific)
        for (const match of line.text.matchAll(/\.(?:\s*\.){2,}|\d\s*\.\s*\d/g))
          for (let i = 0; i < match[0].length; i++)
            if (match[0][i] === '.') formulaDots.add(match.index + i)
      let start = 0
      for (let end = 1; end <= line.text.length; end++) {
        const prefix = line.text.slice(0, end)
        const terminator = prefix.match(/[.!?][”’"')\]]*$/)
        const boundary =
          terminator &&
          (end === line.text.length || /\s/.test(line.text[end])) &&
          (!scientific ||
            (!formulaDots.has(terminator.index) && !/\b(?:Eqns?|Secs?|Figs?)\.$/i.test(prefix))) &&
          !/(?:\b(?:e\.g|i\.e|et al|Fig|Figs|Eq|Eqs|Dr|Mr|Prof|vs|etc|Sec|No)|\b[A-Z])\.$/i.test(
            prefix,
          )
        if (!boundary && end !== line.text.length) continue
        const raw = line.text.slice(start, end)
        const leading = raw.length - raw.trimStart().length
        if (raw.trim())
          pending.push({
            text: raw.trim(),
            page: page.number,
            lineId: line.id,
            start: start + leading,
            x: line.x + (line.width * (start + leading)) / line.text.length,
            y: line.y,
            width: (line.width * raw.trim().length) / line.text.length,
            height: line.height,
          })
        start = end
        if (boundary) flush()
      }
      if (sectionHeading) flush()
      previous = { ...line, page: page.number }
    }
  }
  flush()
  return sentences
}

export function orderedPageLines(page) {
  // Most PDF streams are already in reading order. Sort separate columns when present.
  const twoColumns = [0, 1].every(
    (column) =>
      page.lines.filter(
        (line) =>
          line.width < 0.48 && (column ? line.x > 0.48 : line.x < 0.4) && line.text.length > 40,
      ).length >= 3,
  )
  let lines = page.lines
  if (twoColumns) {
    const wide = lines.filter((line) => line.width > 0.52).sort((a, b) => a.y - b.y)
    const narrow = lines.filter((line) => line.width <= 0.52)
    lines = []
    let top = -1
    for (const divider of [...wide, { y: 2 }]) {
      lines.push(
        ...narrow
          .filter((line) => line.y >= top && line.y < divider.y)
          .sort((a, b) => Number(a.x >= 0.5) - Number(b.x >= 0.5) || a.y - b.y || a.x - b.x),
      )
      if (divider.id) lines.push(divider)
      top = divider.y
    }
  }
  return lines
}
