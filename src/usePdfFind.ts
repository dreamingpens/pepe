import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PaperIndex, Line } from './types'
import { focusPage, type FocusPage } from './readingFocus'

export type FindMatch = { page: number; lines: Line[] }
export function findMatches(pages: FocusPage[], query: string): FindMatch[] {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
  const needle = normalize(query).trim()
  if (!needle) return []
  return pages.flatMap((page) => {
    let text = ''
    const spans = page.lines.map((line) => {
      const start = text.length
      text += normalize(line.text) + ' '
      return { line, start, end: text.length - 1 }
    })
    const matches: FindMatch[] = []
    for (
      let offset = text.indexOf(needle);
      offset !== -1;
      offset = text.indexOf(needle, offset + needle.length)
    ) {
      matches.push({
        page: page.number,
        lines: spans
          .filter((span) => span.start < offset + needle.length && span.end > offset)
          .map((span) => span.line),
      })
    }
    return matches
  })
}

export function usePdfFind(pdf: PDFDocumentProxy, index: PaperIndex | null | undefined) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [pages, setPages] = useState<FocusPage[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const cache = useMemo(() => new Map<number, FocusPage>(), [pdf])
  useEffect(() => {
    if (!open) return
    if (index) {
      setPages(index.pages)
      setBusy(false)
      setError('')
      return
    }
    let cancelled = false
    setBusy(true)
    setError('')
    void (async () => {
      try {
        for (let number = 1; number <= pdf.numPages; number++) {
          if (cancelled) return
          if (!cache.has(number)) cache.set(number, await focusPage(await pdf.getPage(number)))
        }
        if (!cancelled) setPages([...cache.values()])
      } catch {
        if (!cancelled) setError('Could not search this PDF. Close Find and try again.')
      } finally {
        if (!cancelled) setBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pdf, index, open, cache])
  const matches = useMemo(() => findMatches(pages, query), [pages, query])
  const selected = matches[active] || matches[0]
  const show = () => {
    setOpen(true)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
  }
  const move = (direction: number) =>
    setActive((current) =>
      matches.length ? (current + direction + matches.length) % matches.length : 0,
    )
  return {
    open,
    setOpen,
    query,
    setQuery: (value: string) => {
      setQuery(value)
      setActive(0)
    },
    busy,
    error,
    matches,
    selected,
    active,
    input,
    show,
    move,
  }
}
