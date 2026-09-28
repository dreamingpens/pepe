import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PaperIndex } from './types'
import { bodyFontSize, focusPage, readingLines, type FocusLine } from './readingFocus'

export function useReadingFocus(
  pdf: PDFDocumentProxy,
  index: PaperIndex | null | undefined,
  enabled: boolean,
  anchor: () => { page: number; y: number },
  reveal: (line: FocusLine) => void,
) {
  const [line, setLine] = useState<FocusLine | null>(null)
  const [status, setStatus] = useState('')
  const current = useRef<FocusLine | null>(null)
  const generation = useRef(0)
  const wasEnabled = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const callbacks = useRef({ anchor, reveal, enabled })
  callbacks.current = { anchor, reveal, enabled }
  const cache = useMemo(() => new Map<number, Promise<FocusLine[]>>(), [pdf, index])
  const font = useMemo(() => (index ? bodyFontSize(index.pages) : undefined), [index])
  const linesOnPage = useCallback(
    (page: number) => {
      if (!cache.has(page))
        cache.set(
          page,
          (async () => {
            const data = index?.pages[page - 1] || (await focusPage(await pdf.getPage(page)))
            return readingLines(data, font)
          })().catch((error) => {
            cache.delete(page)
            throw error
          }),
        )
      return cache.get(page)!
    },
    [cache, font, index, pdf],
  )
  const select = (next: FocusLine) => {
    current.current = next
    setLine(next)
    setStatus('')
    callbacks.current.reveal(next)
  }
  const schedule = (work: (ticket: number) => Promise<void>) => {
    const ticket = generation.current
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        if (ticket !== generation.current || !callbacks.current.enabled) return
        try {
          await work(ticket)
        } catch {
          if (ticket === generation.current)
            setStatus('Body text could not be read. Try turning focus mode off and on.')
        }
      })
  }
  const jump = (page: number, y = 0) => {
    generation.current++
    const position = { page, y }
    current.current = null
    setLine(null)
    setStatus('Finding body text…')
    schedule(async (ticket) => {
      for (let page = position.page; page <= pdf.numPages; page++) {
        const lines = await linesOnPage(page)
        if (ticket !== generation.current) return
        const next =
          page === position.page
            ? lines.find((line) => line.y + line.height >= position.y)
            : lines[0]
        if (next) {
          select(next)
          return
        }
      }
      setStatus(
        'No more body text here. Click a body-text line on an earlier page, or turn focus mode off.',
      )
    })
  }
  useEffect(() => {
    if (!enabled) {
      wasEnabled.current = false
      generation.current++
      setStatus('')
      return
    }
    const position =
      wasEnabled.current && current.current
        ? { page: current.current.page, y: current.current.y }
        : callbacks.current.anchor()
    wasEnabled.current = true
    jump(position.page, position.y)
    return () => {
      generation.current++
    }
  }, [enabled, pdf, linesOnPage])

  const step = (direction: -1 | 1) =>
    schedule(async (ticket) => {
      const selected = current.current
      if (!selected) return
      const lines = await linesOnPage(selected.page)
      if (ticket !== generation.current) return
      const i = lines.findIndex((line) => line.id === selected.id)
      if (lines[i + direction]) {
        select(lines[i + direction])
        return
      }
      for (
        let page = selected.page + direction;
        page >= 1 && page <= pdf.numPages;
        page += direction
      ) {
        const next = await linesOnPage(page)
        if (ticket !== generation.current) return
        if (next.length) {
          select(direction === 1 ? next[0] : next[next.length - 1])
          return
        }
      }
      setStatus(direction === 1 ? 'End of body text.' : 'Start of body text.')
    })
  const click = (page: number, x: number, y: number) => {
    generation.current++
    schedule(async (ticket) => {
      const lines = await linesOnPage(page)
      if (ticket !== generation.current) return
      const candidates = lines.filter(
        (line) =>
          y >= line.y - line.height * 0.2 &&
          y <= line.y + line.height * 1.2 &&
          x >= line.x - 0.025 &&
          x <= line.x + line.width + 0.025,
      )
      candidates.sort((a, b) => Math.abs(y - a.y - a.height / 2) - Math.abs(y - b.y - b.height / 2))
      if (candidates[0]) select(candidates[0])
      else if (!current.current) setStatus('Click a body-text line to begin.')
    })
  }
  const passage = async () => {
    await queue.current
    const selected = callbacks.current.enabled ? current.current : null
    return selected ? { text: selected.text, page: selected.page } : null
  }
  return { line: enabled ? line : null, status: enabled ? status : '', step, click, passage, jump }
}
