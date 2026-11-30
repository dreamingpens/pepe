import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { paperSentences } from '../shared/sentences.mjs'
import type { PaperIndex } from './types'
import {
  bodyFontSize,
  focusPage,
  readingLines,
  readingPages,
  readingSentences,
  sentenceFocus,
  type FocusLine,
} from './readingFocus'

function anchorRect(rect: Pick<FocusLine, 'page' | 'x' | 'y' | 'width' | 'height'>) {
  return { page: rect.page, x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

export function useReadingFocus(
  pdf: PDFDocumentProxy,
  index: PaperIndex | null | undefined,
  enabled: boolean,
  anchor: () => { page: number; y: number },
  reveal: (line: FocusLine) => void,
  unit: 'line' | 'sentence' = 'line',
  bodyOnly = true,
) {
  const [line, setLine] = useState<FocusLine | null>(null)
  const [status, setStatus] = useState('')
  const current = useRef<FocusLine | null>(null)
  const generation = useRef(0)
  const wasEnabled = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const callbacks = useRef({ anchor, reveal, enabled })
  callbacks.current = { anchor, reveal, enabled }
  const sentenceCache = useMemo(() => {
    let pending: Promise<FocusLine[]> | undefined
    return () =>
      (pending ||= (async () => {
        const pages =
          index?.pages ||
          (await Promise.all(
            Array.from({ length: pdf.numPages }, async (_, i) =>
              focusPage(await pdf.getPage(i + 1)),
            ),
          ))
        return bodyOnly ? readingSentences(pages) : paperSentences(pages).map(sentenceFocus)
      })().catch((error) => {
        pending = undefined
        throw error
      }))
  }, [pdf, index, bodyOnly])
  const cache = useMemo(() => new Map<number, Promise<FocusLine[]>>(), [pdf, index, unit, bodyOnly])
  const font = useMemo(() => (index ? bodyFontSize(index.pages) : undefined), [index])
  const linesOnPage = useCallback(
    (page: number) => {
      if (!cache.has(page))
        cache.set(
          page,
          (async () => {
            if (unit === 'sentence')
              return (await sentenceCache()).filter((sentence) =>
                sentence.rects?.some((rect) => rect.page === page),
              )
            if (index && bodyOnly) return readingPages(index.pages)[page - 1]?.lines || []
            const data = index?.pages[page - 1] || (await focusPage(await pdf.getPage(page)))
            return readingLines(data, font)
          })().catch((error) => {
            cache.delete(page)
            throw error
          }),
        )
      return cache.get(page)!
    },
    [cache, font, index, pdf, unit, sentenceCache, bodyOnly],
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
        const next = lines.find((line) =>
          unit === 'sentence'
            ? line.rects?.some(
                (rect) =>
                  rect.page === page &&
                  (page !== position.page || rect.y + rect.height >= position.y),
              )
            : page !== position.page || line.y + line.height >= position.y,
        )
        if (next) {
          const rect = next.rects?.find(
            (rect) =>
              rect.page === page && (page !== position.page || rect.y + rect.height >= position.y),
          )
          select(rect ? { ...next, ...anchorRect(rect) } : next)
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
      if (unit === 'sentence') {
        const sentences = await sentenceCache()
        if (ticket !== generation.current) return
        const i = sentences.findIndex((sentence) => sentence.id === selected.id)
        const next = i >= 0 ? sentences[i + direction] : undefined
        if (next) select(next)
        else setStatus(direction === 1 ? 'End of body text.' : 'Start of body text.')
        return
      }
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
      const lines = unit === 'sentence' ? await sentenceCache() : await linesOnPage(page)
      if (ticket !== generation.current) return
      const candidates = lines.flatMap((line) =>
        (line.rects || [{ ...line }])
          .filter(
            (rect) =>
              rect.page === page &&
              y >= rect.y - rect.height * 0.2 &&
              y <= rect.y + rect.height * 1.2 &&
              x >= rect.x - 0.002 &&
              x <= rect.x + rect.width + 0.002,
          )
          .map((rect) => ({ line, rect })),
      )
      candidates.sort(
        (a, b) =>
          Math.abs(y - a.rect.y - a.rect.height / 2) - Math.abs(y - b.rect.y - b.rect.height / 2),
      )
      if (candidates[0]) select({ ...candidates[0].line, ...anchorRect(candidates[0].rect) })
      else if (!current.current) setStatus('Click a body-text line to begin.')
    })
  }
  const selectSentence = (id: string) => {
    generation.current++
    schedule(async (ticket) => {
      const next = (await sentenceCache()).find((line) => line.id === id)
      if (next && ticket === generation.current) select(next)
    })
  }
  const selectLine = (line: FocusLine) => {
    generation.current++
    schedule(async (ticket) => {
      const lines = unit === 'sentence' ? await sentenceCache() : await linesOnPage(line.page)
      const next = lines.find((candidate) => candidate.id === line.id)
      if (next && ticket === generation.current) select({ ...next, ...anchorRect(line) })
    })
  }
  const passage = async () => {
    await queue.current
    const selected = callbacks.current.enabled ? current.current : null
    return selected ? { text: selected.text, page: selected.page } : null
  }
  return {
    line: enabled ? line : null,
    status: enabled ? status : '',
    step,
    click,
    passage,
    jump,
    selectSentence,
    selectLine,
  }
}
