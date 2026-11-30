import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { Paper } from './usePaper'
import type {
  Highlight,
  HighlightColor,
  HighlightSelection,
  PaperIndex,
  Source,
  Visual,
} from './types'
import { usePdfFind } from './usePdfFind'
import { readHighlightSelection } from './highlightSelection'
import { useReadingFocus } from './useReadingFocus'
import { KoreanReader } from './KoreanReader'
import type { FocusLine } from './readingFocus'
import { PdfPage } from './PdfPage'
import { KoreanPdfReader, type PdfScrollPosition } from './KoreanPdfReader'

export type ReaderHandle = {
  openFind: () => void
  documentId: string
  goToPage: (page: number) => void
  goToSource: (source: Source) => void
  focus: () => void
  focusedPassage: () => Promise<{ text: string; page: number } | null>
}
type Position = { page: number; fraction: number }
export type PaperInteraction =
  | { kind: 'citation'; referenceIds: string[]; x: number; y: number }
  | { kind: 'visual'; visual: Visual; x: number; y: number }
  | { kind: 'highlight'; highlightIds: string[]; x: number; y: number }

function pageAt(offsets: number[], top: number) {
  let low = 0,
    high = offsets.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (offsets[middle] <= top) low = middle
    else high = middle - 1
  }
  return low
}
export const PdfReader = forwardRef<
  ReaderHandle,
  {
    paper: Paper
    preferredWidth: number
    zoom: number
    onZoomBy: (factor: number) => void
    focusMode: boolean
    focusUnit?: 'line' | 'sentence'
    focusStyle?: 'dim' | 'box'
    bilingual?: boolean
    parallelPdf?: boolean
    onSentenceFocus?: () => void
    onPageChange: (page: number) => void
    index?: PaperIndex | null
    onInteraction?: (interaction: PaperInteraction) => void
    onExternalLink?: (url: string) => void
    highlights?: Highlight[]
    highlightVisibility?: Partial<Record<HighlightColor, boolean>>
    onSelection?: (selection: HighlightSelection | null) => void
  }
>(function PdfReader(
  {
    paper,
    preferredWidth,
    zoom,
    onZoomBy,
    focusMode,
    focusUnit = 'line',
    focusStyle = 'dim',
    bilingual = false,
    parallelPdf = false,
    onSentenceFocus,
    onPageChange,
    index,
    onInteraction,
    onExternalLink,
    highlights = [],
    highlightVisibility,
    onSelection,
  },
  ref,
) {
  const find = usePdfFind(paper.pdf, index)
  const scrollRef = useRef<HTMLDivElement>(null)
  const position = useRef<Position>({ page: 1, fraction: 0 })
  const [linkedPosition, setLinkedPosition] = useState<PdfScrollPosition>({ page: 1, fraction: 0 })
  const expectedLinkedScroll = useRef<number | null>(null)
  const wheelAnchor = useRef<{
    page: number
    fraction: number
    x: number
    pointerX: number
    pointerY: number
  } | null>(null)
  const horizontalCenter = useRef(0.5)
  const [viewport, setViewport] = useState({ width: 960, height: 960, top: 0 })
  const [highlight, setHighlight] = useState<Source | null>(null)
  useEffect(() => {
    if (!onSelection) return
    let frame = 0
    const changed = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => onSelection(readHighlightSelection(scrollRef.current!)))
    }
    const scrolled = () => onSelection(null)
    document.addEventListener('selectionchange', changed)
    const root = scrollRef.current!
    root.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', changed)
      root.removeEventListener('scroll', scrolled)
    }
  }, [onSelection])
  const visibleHighlights = useMemo(
    () => highlights.filter((item) => !item.stale && highlightVisibility?.[item.color] !== false),
    [highlights, highlightVisibility],
  )
  const gutter = viewport.width < 620 ? 28 : 88
  const width = Math.max(260, Math.min(preferredWidth, viewport.width - gutter)) * zoom
  const stackWidth = Math.max(viewport.width, width + gutter)
  const sizes = useMemo(
    () =>
      Array.from({ length: paper.pdf.numPages }, (_, i) => index?.pages[i] || paper.firstPageSize),
    [index, paper.pdf, paper.firstPageSize],
  )
  const { offsets, heights, total } = useMemo(() => {
    let top = 24
    const heights = sizes.map((size) => (width * size.height) / size.width)
    const offsets = heights.map((height) => {
      const offset = top
      top += height + 22
      return offset
    })
    return { offsets, heights, total: top + 56 }
  }, [width, sizes])
  const first = Math.max(0, pageAt(offsets, viewport.top - viewport.height))
  const last = Math.min(paper.pdf.numPages - 1, pageAt(offsets, viewport.top + viewport.height * 2))

  const wheelState = useRef({ onZoomBy, zoom, offsets, heights, width, stackWidth })
  wheelState.current = { onZoomBy, zoom, offsets, heights, width, stackWidth }
  useEffect(() => {
    const root = scrollRef.current!
    let frame = 0
    let delta = 0
    const wheel = (event: WheelEvent) => {
      const { offsets, heights, width, stackWidth } = wheelState.current
      if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented) return
      const movement =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (!Number.isFinite(movement) || !movement) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1
      delta += Math.max(-100, Math.min(100, movement * unit))
      const box = root.getBoundingClientRect()
      const pointerX = event.clientX - box.left,
        pointerY = event.clientY - box.top
      const page = pageAt(offsets, root.scrollTop + pointerY)
      wheelAnchor.current = {
        page,
        fraction: (root.scrollTop + pointerY - offsets[page]) / heights[page],
        x: (root.scrollLeft + pointerX - (stackWidth - width) / 2) / width,
        pointerX,
        pointerY,
      }
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          const { zoom, onZoomBy } = wheelState.current
          const factor = Math.exp(-delta * 0.0015)
          const next = Math.max(0.5, Math.min(3, Math.round(zoom * factor * 1000) / 1000))
          if (next === zoom) wheelAnchor.current = null
          else onZoomBy(factor)
          delta = 0
        })
    }
    root.addEventListener('wheel', wheel, { passive: false })
    return () => {
      root.removeEventListener('wheel', wheel)
      cancelAnimationFrame(frame)
    }
  }, [])

  const revealFocus = (line: FocusLine) => {
    const root = scrollRef.current
    if (!root) return
    const top = offsets[line.page - 1] + heights[line.page - 1] * line.y
    const bottom = top + heights[line.page - 1] * line.height
    if (top < root.scrollTop + 30 || bottom > root.scrollTop + root.clientHeight - 35)
      root.scrollTop = Math.max(0, top - root.clientHeight * 0.35)
    const left = (stackWidth - width) / 2 + line.x * width
    const right = left + line.width * width
    if (left < root.scrollLeft + 15 || right > root.scrollLeft + root.clientWidth - 15)
      root.scrollLeft = Math.max(
        0,
        line.width * width > root.clientWidth - 30
          ? left - 15
          : (left + right - root.clientWidth) / 2,
      )
    setViewport((v) => ({ ...v, top: root.scrollTop }))
  }
  const readingFocus = useReadingFocus(
    paper.pdf,
    index,
    focusMode,
    () => ({ page: position.current.page, y: position.current.fraction }),
    revealFocus,
    parallelPdf || bilingual ? 'sentence' : focusUnit,
    !bilingual || parallelPdf,
  )

  useEffect(() => {
    if (parallelPdf) setLinkedPosition(position.current)
  }, [parallelPdf])

  const [pendingSentence, setPendingSentence] = useState<string | null>(null)
  useEffect(() => {
    if (pendingSentence && focusMode) {
      readingFocus.selectSentence(pendingSentence)
      setPendingSentence(null)
    }
  }, [pendingSentence, focusMode])

  useEffect(() => {
    if (!find.open || !find.selected?.lines.length) return
    const line = find.selected.lines[0]
    revealFocus({ ...line, page: find.selected.page, lineIds: [line.id] })
  }, [find.open, find.selected])
  useEffect(() => {
    if (!find.open) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      find.setOpen(false)
      scrollRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [find.open])

  const go = (number: number, fraction = 0) => {
    const root = scrollRef.current
    if (!root || number < 1 || number > offsets.length) return
    root.scrollTop = offsets[number - 1] + heights[number - 1] * fraction - 24
    setViewport((v) => ({ ...v, top: root.scrollTop }))
    position.current = { page: number, fraction }
    onPageChange(number)
    root.focus({ preventScroll: true })
  }
  useImperativeHandle(ref, () => ({
    openFind: find.show,
    documentId: paper.pdf.loadingTask.docId,
    goToPage: (number) => {
      go(number)
      if (focusMode && number >= 1 && number <= paper.pdf.numPages) readingFocus.jump(number)
    },
    goToSource: (source) => {
      go(source.page, Math.max(0, source.y - 0.08))
      setHighlight(source)
      if (focusMode) readingFocus.jump(source.page, source.y)
    },
    focus: () => scrollRef.current?.focus({ preventScroll: true }),
    focusedPassage: readingFocus.passage,
  }))
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 3500)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    const root = scrollRef.current!
    const observer = new ResizeObserver(([entry]) =>
      setViewport((v) => ({
        ...v,
        width: Math.floor(entry.contentRect.width),
        height: Math.floor(entry.contentRect.height),
      })),
    )
    observer.observe(root)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const root = scrollRef.current!
    const i = Math.min(position.current.page - 1, offsets.length - 1)
    root.scrollTop = Math.max(0, offsets[i] + heights[i] * position.current.fraction - 24)
    setViewport((v) => ({ ...v, top: root.scrollTop }))
  }, [offsets, heights])
  useLayoutEffect(() => {
    const root = scrollRef.current!
    root.scrollLeft = stackWidth * horizontalCenter.current - root.clientWidth / 2
  }, [stackWidth, viewport.width])
  useLayoutEffect(() => {
    if (readingFocus.line) revealFocus(readingFocus.line)
  }, [readingFocus.line, width, heights])
  useLayoutEffect(() => {
    const anchor = wheelAnchor.current
    if (!anchor) return
    wheelAnchor.current = null
    const root = scrollRef.current!
    root.scrollTop = offsets[anchor.page] + heights[anchor.page] * anchor.fraction - anchor.pointerY
    root.scrollLeft = (stackWidth - width) / 2 + width * anchor.x - anchor.pointerX
    setViewport((value) => ({ ...value, top: root.scrollTop }))
  }, [width, stackWidth, offsets, heights])
  useEffect(() => {
    const root = scrollRef.current!
    let frame = 0
    const update = () => {
      const top = root.scrollTop,
        i = pageAt(offsets, top + 25)
      position.current = {
        page: i + 1,
        fraction: Math.max(0, (top + 24 - offsets[i]) / heights[i]),
      }
      const linked = expectedLinkedScroll.current
      expectedLinkedScroll.current = null
      if (parallelPdf && (linked === null || Math.abs(linked - root.scrollTop) > 1))
        setLinkedPosition(position.current)
      horizontalCenter.current = (root.scrollLeft + root.clientWidth / 2) / root.scrollWidth
      setViewport((v) => ({ ...v, top }))
      onPageChange(i + 1)
    }
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      root.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [offsets, heights, onPageChange, parallelPdf])

  return (
    <>
      {find.open && (
        <div className="pdf-find" role="search" aria-label="Find in paper">
          <input
            ref={find.input}
            autoFocus
            aria-label="Find in paper"
            placeholder="Find in paper…"
            value={find.query}
            onChange={(event) => find.setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                find.move(event.shiftKey ? -1 : 1)
              }
            }}
          />
          <span role="status">
            {find.error ||
              (find.busy
                ? 'Searching…'
                : !find.query.trim()
                  ? ''
                  : find.matches.length
                    ? `${find.active + 1} / ${find.matches.length}`
                    : 'No matches')}
          </span>
          <button
            aria-label="Previous match"
            title="Previous match · Shift+Enter"
            disabled={!find.matches.length}
            onClick={() => find.move(-1)}
          >
            ↑
          </button>
          <button
            aria-label="Next match"
            title="Next match · Enter"
            disabled={!find.matches.length}
            onClick={() => find.move(1)}
          >
            ↓
          </button>
          <button
            aria-label="Close find"
            title="Close · Esc"
            onClick={() => {
              find.setOpen(false)
              scrollRef.current?.focus()
            }}
          >
            ×
          </button>
        </div>
      )}
      <div
        className={`reader-panes ${bilingual ? 'bilingual' : ''} ${parallelPdf ? 'parallel-pdf' : ''}`}
      >
        <main
          className="reader"
          data-focus-mode={focusMode || undefined}
          data-focus-style={focusStyle}
          data-scroll-page={pageAt(offsets, viewport.top + 25) + 1}
          data-scroll-fraction={
            (viewport.top + 24 - offsets[pageAt(offsets, viewport.top + 25)]) /
            heights[pageAt(offsets, viewport.top + 25)]
          }
          ref={scrollRef}
          tabIndex={0}
          aria-label={`${paper.title}, paper`}
          onKeyDown={(event) => {
            if (
              !focusMode ||
              event.altKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
            )
              return
            if (
              (event.target as HTMLElement).closest(
                'button, input, textarea, select, [contenteditable="true"]',
              )
            )
              return
            event.preventDefault()
            readingFocus.step(event.key === 'ArrowDown' ? 1 : -1)
          }}
        >
          {focusMode && readingFocus.status && (
            <div className="focus-status" role="status">
              {readingFocus.status}
            </div>
          )}
          {readingFocus.line && (
            <span className="visually-hidden" role="status" aria-live="polite">
              Reading focus · page {readingFocus.line.page}: {readingFocus.line.text}
            </span>
          )}
          <div className="virtual-paper-stack" style={{ height: total, width: stackWidth }}>
            {Array.from({ length: last - first + 1 }, (_, slot) => {
              const i = first + slot
              return (
                <div
                  key={i + 1}
                  className="virtual-page-slot"
                  style={{ top: offsets[i], width, height: heights[i] }}
                >
                  <PdfPage
                    pdf={paper.pdf}
                    number={i + 1}
                    width={width}
                    initialSize={sizes[i]}
                    scrollRoot={scrollRef}
                    pageIndex={index?.pages[i]}
                    fullIndex={index}
                    onInteraction={onInteraction}
                    onExternalLink={onExternalLink}
                    highlights={visibleHighlights}
                    onFocusClick={
                      focusMode
                        ? (page, x, y) => {
                            scrollRef.current?.focus({ preventScroll: true })
                            readingFocus.click(page, x, y)
                          }
                        : undefined
                    }
                  />
                  {find.open &&
                    find.matches
                      .filter((match) => match.page === i + 1)
                      .flatMap((match, matchIndex) =>
                        match.lines.map((line, lineIndex) => (
                          <div
                            key={`${matchIndex}-${lineIndex}`}
                            className={`find-highlight ${match === find.selected ? 'active' : ''}`}
                            aria-hidden="true"
                            style={{
                              left: `${line.x * 100}%`,
                              top: `${line.y * 100}%`,
                              width: `${line.width * 100}%`,
                              height: `${line.height * 100}%`,
                            }}
                          />
                        )),
                      )}
                  {highlight?.page === i + 1 && (
                    <div
                      className="source-highlight"
                      data-source-line={highlight.line}
                      style={{ top: `${highlight.y * 100}%` }}
                    />
                  )}
                  {focusMode &&
                    (() => {
                      const selected = readingFocus.line
                      const rects = selected?.rects?.filter((rect) => rect.page === i + 1) || []
                      if (
                        parallelPdf ||
                        bilingual ||
                        focusUnit === 'sentence' ||
                        focusStyle === 'box'
                      ) {
                        const boxes = selected?.rects
                          ? rects
                          : selected?.page === i + 1
                            ? [selected]
                            : []
                        return (
                          <svg
                            className="sentence-focus-overlay"
                            viewBox="0 0 1000 1000"
                            preserveAspectRatio="none"
                            aria-hidden="true"
                          >
                            {focusStyle === 'dim' && (
                              <>
                                <defs>
                                  <mask id={`sentence-mask-${i}`}>
                                    <rect width="1000" height="1000" fill="white" />
                                    {boxes.map((rect, j) => (
                                      <rect
                                        key={j}
                                        x={rect.x * 1000 - 2}
                                        y={rect.y * 1000 - 2}
                                        width={rect.width * 1000 + 4}
                                        height={rect.height * 1000 + 4}
                                        fill="black"
                                      />
                                    ))}
                                  </mask>
                                </defs>
                                <rect
                                  width="1000"
                                  height="1000"
                                  fill="var(--focus-shade, rgba(20, 20, 20, .5))"
                                  mask={`url(#sentence-mask-${i})`}
                                />
                              </>
                            )}
                            {boxes.map((rect, j) => (
                              <rect
                                key={j}
                                className={
                                  focusStyle === 'box'
                                    ? 'sentence-focus-box'
                                    : 'sentence-focus-window'
                                }
                                data-focus-line={selected?.id}
                                data-focus-sentence={
                                  parallelPdf || bilingual || focusUnit === 'sentence'
                                    ? selected?.id
                                    : undefined
                                }
                                data-focus-page={i + 1}
                                data-focus-text={selected?.text}
                                x={rect.x * 1000 - 2}
                                y={rect.y * 1000 - 2}
                                width={rect.width * 1000 + 4}
                                height={rect.height * 1000 + 4}
                              />
                            ))}
                          </svg>
                        )
                      }
                      const line = selected?.page === i + 1 ? selected : null
                      const top = line ? Math.max(0, line.y - line.height * 0.05) * 100 : 0
                      const bottom = line ? Math.min(1, line.y + line.height * 1.25) * 100 : 0
                      return (
                        <div className="reading-focus-mask" aria-hidden="true">
                          {line ? (
                            <>
                              <div className="focus-shade" style={{ top: 0, height: `${top}%` }} />
                              <div
                                className="focus-band"
                                data-focus-line={line.id}
                                data-focus-page={line.page}
                                data-focus-text={line.text}
                                style={{ top: `${top}%`, height: `${bottom - top}%` }}
                              />
                              <div
                                className="focus-shade"
                                style={{ top: `${bottom}%`, bottom: 0 }}
                              />
                            </>
                          ) : (
                            <div className="focus-shade" style={{ inset: 0 }} />
                          )}
                        </div>
                      )
                    })()}
                </div>
              )
            })}
          </div>
        </main>
        {parallelPdf && (
          <KoreanPdfReader
            key={paper.record?.id || paper.pdf.loadingTask.docId}
            paperId={paper.record?.id}
            sourceIndex={index}
            sourcePageCount={paper.pdf.numPages}
            preferredWidth={preferredWidth}
            zoom={zoom}
            onZoomBy={onZoomBy}
            position={linkedPosition}
            onPositionChange={(next) => {
              const root = scrollRef.current
              if (!root) return
              const i = Math.max(0, Math.min(offsets.length - 1, next.page - 1))
              root.scrollTop = Math.max(0, offsets[i] + heights[i] * next.fraction - 24)
              expectedLinkedScroll.current = root.scrollTop
              position.current = { page: i + 1, fraction: next.fraction }
              setLinkedPosition(position.current)
              setViewport((value) => ({ ...value, top: root.scrollTop }))
              onPageChange(i + 1)
            }}
            focused={readingFocus.line}
            focusMode={focusMode}
            focusStyle={focusStyle}
            onStep={readingFocus.step}
            onFocusSelect={readingFocus.selectLine}
            onExternalLink={onExternalLink}
          />
        )}
        {bilingual && !parallelPdf && (
          <KoreanReader
            key={paper.record?.id || paper.pdf.loadingTask.docId}
            paperId={paper.record?.id}
            focused={readingFocus.line}
            focusStyle={focusStyle}
            onStep={readingFocus.step}
            onSentenceSelect={(id) => {
              onSentenceFocus?.()
              setPendingSentence(id)
            }}
            onSectionSelect={(section) => {
              go(section.page, Math.max(0, section.y - 0.05))
              if (focusMode) readingFocus.jump(section.page, section.y)
            }}
          />
        )}
      </div>
    </>
  )
})
