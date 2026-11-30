import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { invoke } from './api'
import { PdfPage } from './PdfPage'
import { mapFocusSentence, readingSentences, type FocusLine } from './readingFocus'
import type { PaperIndex } from './types'

export type PdfScrollPosition = { page: number; fraction: number }
type TranslationState = {
  status: 'idle' | 'working' | 'ready' | 'error'
  progress: number
  stage?: string
  error?: string
  url?: string
  documentVersion?: string
}
type TranslationDocument = { pdf: PDFDocumentProxy; index: PaperIndex }

function pageAt(offsets: number[], top: number) {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (offsets[middle] <= top) low = middle
    else high = middle - 1
  }
  return low
}
function assetUrl(path: string) {
  return new URL(`${import.meta.env.BASE_URL}${path}`, window.location.href).href
}

export function KoreanPdfReader({
  paperId,
  sourceIndex,
  sourcePageCount,
  preferredWidth,
  zoom,
  onZoomBy,
  position,
  onPositionChange,
  focused,
  focusMode,
  focusStyle,
  onStep,
  onFocusSelect,
  onExternalLink,
}: {
  paperId?: string
  sourceIndex?: PaperIndex | null
  sourcePageCount: number
  preferredWidth: number
  zoom: number
  onZoomBy: (factor: number) => void
  position: PdfScrollPosition
  onPositionChange: (position: PdfScrollPosition) => void
  focused: FocusLine | null
  focusMode: boolean
  focusStyle: 'box' | 'dim'
  onStep: (direction: -1 | 1) => void
  onFocusSelect: (line: FocusLine) => void
  onExternalLink?: (url: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const requests = useRef(0)
  const [state, setState] = useState<TranslationState | null>(null)
  const [translated, setTranslated] = useState<TranslationDocument | null>(null)
  const [failure, setFailure] = useState('')
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const [clickedMatch, setClickedMatch] = useState<{ sourceId: string; target: FocusLine } | null>(
    null,
  )
  const [viewport, setViewport] = useState({ width: 600, height: 960, top: 0 })
  const expectedScroll = useRef<number | null>(null)
  const callbacks = useRef({ onPositionChange, onZoomBy })
  callbacks.current = { onPositionChange, onZoomBy }
  const wheelAnchor = useRef<{
    page: number
    fraction: number
    x: number
    pointerX: number
    pointerY: number
  } | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!paperId) return
    const ticket = ++requests.current
    let disposed = false
    void invoke<TranslationState>('paper/pdf-translation', { id: paperId })
      .then((value) => {
        if (!disposed && ticket === requests.current) {
          setState(value)
          setFailure(value.error || '')
        }
      })
      .catch((cause) => {
        if (!disposed && ticket === requests.current) setFailure((cause as Error).message)
      })
    return () => {
      disposed = true
    }
  }, [paperId, retry])
  useEffect(() => {
    if (!paperId || state?.status !== 'working') return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = await invoke<TranslationState>('paper/pdf-translation', { id: paperId })
        if (disposed) return
        setState(value)
        setFailure(value.error || '')
        if (value.status === 'working') timer = setTimeout(poll, 1200)
      } catch (cause) {
        if (!disposed) {
          setFailure((cause as Error).message)
          setState((value) => (value ? { ...value, status: 'error' } : value))
        }
      }
    }
    timer = setTimeout(poll, 500)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [paperId, state?.status])
  useEffect(() => {
    setTranslated(null)
    setLoading(false)
    if (!paperId || state?.status !== 'ready' || !state.url) return
    let disposed = false
    let task: PDFDocumentLoadingTask | undefined
    setLoading(true)
    setFailure('')
    void (async () => {
      try {
        const { getDocument, VerbosityLevel } = await import('./pdf')
        if (disposed) return
        task = getDocument({
          url: state.url,
          verbosity: VerbosityLevel.ERRORS,
          cMapUrl: assetUrl('pdfjs/cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: assetUrl('pdfjs/standard_fonts/'),
          wasmUrl: assetUrl('pdfjs/wasm/'),
        })
        task.onPassword = () => {
          void task?.destroy()
        }
        const [pdf, index] = await Promise.all([
          task.promise,
          invoke<PaperIndex>('paper/pdf-translation-index', { id: paperId }),
        ])
        if (disposed) return
        if (pdf.numPages !== sourcePageCount || index.pages.length !== sourcePageCount)
          throw new Error(
            '한국어 PDF의 페이지 수가 원문과 다릅니다. 번역 파일을 다시 확인해 주세요.',
          )
        setTranslated({ pdf, index })
      } catch (cause) {
        if (!disposed) setFailure((cause as Error).message || '한국어 PDF를 열지 못했습니다.')
        void task?.destroy()
      } finally {
        if (!disposed) setLoading(false)
      }
    })()
    return () => {
      disposed = true
      void task?.destroy()
    }
  }, [paperId, state?.status, state?.url, state?.documentVersion, sourcePageCount, retry])

  const start = async () => {
    if (!paperId || state?.status === 'working') return
    requests.current++
    setFailure('')
    setState({ status: 'working', progress: 0, stage: 'starting' })
    try {
      const value = await invoke<TranslationState>('paper/translate-pdf', { id: paperId })
      if (alive.current) {
        setState(value)
        setFailure(value.error || '')
      }
    } catch (cause) {
      if (alive.current) {
        setFailure((cause as Error).message)
        setState({ status: 'error', progress: 0 })
      }
    }
  }
  const gutter = viewport.width < 620 ? 28 : 88
  const width = Math.max(260, Math.min(preferredWidth, viewport.width - gutter)) * zoom
  const stackWidth = Math.max(viewport.width, width + gutter)
  const { offsets, heights, total } = useMemo(() => {
    let top = 24
    const heights = (translated?.index.pages || []).map(
      (page) => (width * page.height) / page.width,
    )
    const offsets = heights.map((height) => {
      const offset = top
      top += height + 22
      return offset
    })
    return { offsets, heights, total: top + 56 }
  }, [translated, width])
  useEffect(() => {
    setClickedMatch((match) => (match && match.sourceId !== focused?.id ? null : match))
  }, [focused])
  useEffect(() => {
    setClickedMatch(null)
  }, [translated, sourceIndex])
  const counterpart = useMemo(
    () =>
      clickedMatch && focused?.id === clickedMatch.sourceId
        ? clickedMatch.target
        : focused && sourceIndex && translated
          ? mapFocusSentence(focused, sourceIndex.pages, translated.index.pages)
          : null,
    [focused, sourceIndex, translated, clickedMatch],
  )
  const sentences = useMemo(
    () => (translated ? readingSentences(translated.index.pages) : []),
    [translated],
  )
  const first = offsets.length ? Math.max(0, pageAt(offsets, viewport.top - viewport.height)) : 0
  const last = offsets.length
    ? Math.min(offsets.length - 1, pageAt(offsets, viewport.top + viewport.height * 2))
    : -1

  useEffect(() => {
    const element = root.current!
    const observer = new ResizeObserver(([entry]) =>
      setViewport((value) => ({
        ...value,
        width: Math.floor(entry.contentRect.width),
        height: Math.floor(entry.contentRect.height),
      })),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !offsets.length) return
    const i = Math.max(0, Math.min(offsets.length - 1, position.page - 1))
    element.scrollTop = Math.max(0, offsets[i] + heights[i] * position.fraction - 24)
    expectedScroll.current = element.scrollTop
    setViewport((value) => ({ ...value, top: element.scrollTop }))
  }, [position, offsets, heights])
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    element.scrollLeft = Math.max(0, (stackWidth - element.clientWidth) / 2)
  }, [stackWidth, viewport.width])
  useLayoutEffect(() => {
    const element = root.current
    if (!counterpart || !element || !offsets.length) return
    const isVisible = (rect: Pick<FocusLine, 'page' | 'y' | 'height'>) => {
      const top = offsets[rect.page - 1] + heights[rect.page - 1] * rect.y
      const bottom = top + heights[rect.page - 1] * rect.height
      return (
        top >= element.scrollTop + 30 && bottom <= element.scrollTop + element.clientHeight - 35
      )
    }
    // A sentence may continue in the next column or page. Keep that visible
    // continuation in place instead of jumping back to its first PDF text item.
    const anchor = isVisible(counterpart)
      ? counterpart
      : counterpart.rects?.find(isVisible) || counterpart
    const top = offsets[anchor.page - 1] + heights[anchor.page - 1] * anchor.y
    const bottom = top + heights[anchor.page - 1] * anchor.height
    if (top < element.scrollTop + 30 || bottom > element.scrollTop + element.clientHeight - 35) {
      element.scrollTop = Math.max(0, top - element.clientHeight * 0.35)
      expectedScroll.current = element.scrollTop
      setViewport((value) => ({ ...value, top: element.scrollTop }))
      const i = pageAt(offsets, element.scrollTop + 25)
      callbacks.current.onPositionChange({
        page: i + 1,
        fraction: Math.max(0, (element.scrollTop + 24 - offsets[i]) / heights[i]),
      })
    }
    const left = (stackWidth - width) / 2 + anchor.x * width
    const right = left + anchor.width * width
    if (left < element.scrollLeft + 15 || right > element.scrollLeft + element.clientWidth - 15)
      element.scrollLeft = Math.max(0, (left + right - element.clientWidth) / 2)
  }, [counterpart, offsets, heights, stackWidth, width])
  useEffect(() => {
    const element = root.current!
    let frame = 0
    const scrolled = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!offsets.length) return
        const top = element.scrollTop
        const i = pageAt(offsets, top + 25)
        const next = { page: i + 1, fraction: Math.max(0, (top + 24 - offsets[i]) / heights[i]) }
        setViewport((value) => ({ ...value, top }))
        const expected = expectedScroll.current
        expectedScroll.current = null
        if (expected === null || Math.abs(expected - top) > 1)
          callbacks.current.onPositionChange(next)
      })
    }
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      element.removeEventListener('scroll', scrolled)
      cancelAnimationFrame(frame)
    }
  }, [offsets, heights])
  const wheelState = useRef({ offsets, heights, stackWidth, width, zoom })
  wheelState.current = { offsets, heights, stackWidth, width, zoom }
  useEffect(() => {
    const element = root.current!
    let frame = 0
    let delta = 0
    const wheel = (event: WheelEvent) => {
      const { offsets, heights, stackWidth, width } = wheelState.current
      if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented || !offsets.length) return
      const movement =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (!Number.isFinite(movement) || !movement) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
      delta += Math.max(-100, Math.min(100, movement * unit))
      const box = element.getBoundingClientRect()
      const pointerX = event.clientX - box.left,
        pointerY = event.clientY - box.top
      const page = pageAt(offsets, element.scrollTop + pointerY)
      wheelAnchor.current = {
        page,
        fraction: (element.scrollTop + pointerY - offsets[page]) / heights[page],
        x: (element.scrollLeft + pointerX - (stackWidth - width) / 2) / width,
        pointerX,
        pointerY,
      }
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          const { zoom } = wheelState.current
          const factor = Math.exp(-delta * 0.0015)
          const next = Math.max(0.5, Math.min(3, Math.round(zoom * factor * 1000) / 1000))
          if (next === zoom) wheelAnchor.current = null
          else callbacks.current.onZoomBy(factor)
          delta = 0
        })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => {
      element.removeEventListener('wheel', wheel)
      cancelAnimationFrame(frame)
    }
  }, [])
  useLayoutEffect(() => {
    const pending = wheelAnchor.current
    const element = root.current
    if (!pending || !element || !offsets.length) return
    wheelAnchor.current = null
    element.scrollTop =
      offsets[pending.page] + heights[pending.page] * pending.fraction - pending.pointerY
    element.scrollLeft = (stackWidth - width) / 2 + width * pending.x - pending.pointerX
    expectedScroll.current = null
    setViewport((value) => ({ ...value, top: element.scrollTop }))
  }, [width, stackWidth, offsets, heights])

  const working = state?.status === 'working'
  const progress = Math.max(0, Math.min(100, Math.round((state?.progress || 0) * 100)))
  return (
    <aside className="korean-pdf-pane" aria-label="한국어 PDF">
      <div className={translated ? 'visually-hidden' : 'korean-pdf-toolbar'}>
        <strong>한국어 PDF</strong>
        <span role="status">
          {working
            ? `번역 중 · ${progress}%`
            : loading
              ? 'PDF 여는 중…'
              : translated
                ? '스크롤·문장 포커스 연결됨'
                : ''}
        </span>
      </div>
      <div
        className="reader korean-pdf-scroll korean-pdf-reader"
        ref={root}
        tabIndex={0}
        aria-label="한국어 PDF 읽기"
        data-focus-style={focusStyle}
        data-scroll-page={offsets.length ? pageAt(offsets, viewport.top + 25) + 1 : 1}
        data-scroll-fraction={
          offsets.length
            ? (viewport.top + 24 - offsets[pageAt(offsets, viewport.top + 25)]) /
              heights[pageAt(offsets, viewport.top + 25)]
            : 0
        }
        onKeyDown={(event) => {
          if (
            !focusMode ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
            (event.target as HTMLElement).closest(
              'button, input, textarea, select, [contenteditable="true"]',
            )
          )
            return
          event.preventDefault()
          setClickedMatch(null)
          onStep(event.key === 'ArrowDown' ? 1 : -1)
        }}
      >
        {!translated && (
          <div className="korean-pdf-state">
            {!paperId ? (
              <p>라이브러리에 저장한 논문에서 한국어 PDF를 사용할 수 있습니다.</p>
            ) : (
              <>
                <p>
                  {working
                    ? '전체 논문을 번역하고 있습니다. 완료되면 한국어 PDF가 이곳에 표시됩니다.'
                    : loading
                      ? '한국어 PDF와 본문 위치를 불러오고 있습니다.'
                      : '원래 페이지 배치를 유지한 한국어 PDF를 오른쪽에서 함께 읽습니다.'}
                </p>
                {working && (
                  <progress aria-label="한국어 PDF 번역 진행률" value={progress} max={100} />
                )}
                {!working && !loading && (
                  <button
                    onClick={() =>
                      state?.status === 'ready' ? setRetry((value) => value + 1) : void start()
                    }
                  >
                    {state?.status === 'ready'
                      ? '한국어 PDF 다시 열기'
                      : state?.status === 'error' || failure
                        ? '한국어 PDF 다시 시도'
                        : '한국어 PDF 만들기'}
                  </button>
                )}
              </>
            )}
            {failure && <p role="alert">{failure}</p>}
          </div>
        )}
        {translated && (
          <div className="virtual-paper-stack" style={{ height: total, width: stackWidth }}>
            {Array.from({ length: last - first + 1 }, (_, slot) => {
              const i = first + slot
              const boxes = counterpart?.rects
                ? counterpart.rects.filter((rect) => rect.page === i + 1)
                : counterpart?.page === i + 1
                  ? [counterpart]
                  : []
              return (
                <div
                  key={i + 1}
                  className="virtual-page-slot"
                  style={{ top: offsets[i], width, height: heights[i] }}
                >
                  <PdfPage
                    pdf={translated.pdf}
                    number={i + 1}
                    width={width}
                    initialSize={translated.index.pages[i]}
                    scrollRoot={root}
                    pageIndex={translated.index.pages[i]}
                    fullIndex={translated.index}
                    highlights={[]}
                    onExternalLink={onExternalLink}
                    onFocusClick={
                      focusMode
                        ? (page, x, y) => {
                            root.current?.focus({ preventScroll: true })
                            if (!sourceIndex) return
                            const selected = sentences.find((sentence) =>
                              (sentence.rects || [sentence]).some(
                                (rect) =>
                                  rect.page === page &&
                                  x >= rect.x - 0.002 &&
                                  x <= rect.x + rect.width + 0.002 &&
                                  y >= rect.y - rect.height * 0.2 &&
                                  y <= rect.y + rect.height * 1.2,
                              ),
                            )
                            if (!selected) return
                            const source = mapFocusSentence(
                              selected,
                              translated.index.pages,
                              sourceIndex.pages,
                            )
                            if (source) {
                              setClickedMatch({ sourceId: source.id, target: selected })
                              const sourceRects = source.rects?.filter((rect) => rect.page === page)
                              const anchor = sourceRects?.reduce<
                                (typeof sourceRects)[number] | undefined
                              >(
                                (nearest, rect) =>
                                  !nearest || Math.abs(rect.y - y) < Math.abs(nearest.y - y)
                                    ? rect
                                    : nearest,
                                undefined,
                              )
                              onFocusSelect(
                                anchor ? { ...source, ...anchor, id: source.id } : source,
                              )
                            }
                          }
                        : undefined
                    }
                  />
                  {focusMode && (
                    <svg
                      className="sentence-focus-overlay"
                      viewBox="0 0 1000 1000"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      {focusStyle === 'dim' && (
                        <>
                          <defs>
                            <mask id={`korean-focus-mask-${i}`}>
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
                            mask={`url(#korean-focus-mask-${i})`}
                          />
                        </>
                      )}
                      {boxes.map((rect, j) => (
                        <rect
                          key={j}
                          className={
                            focusStyle === 'box' ? 'sentence-focus-box' : 'sentence-focus-window'
                          }
                          data-focus-line={counterpart?.id}
                          data-focus-sentence={counterpart?.id}
                          data-source-focus-line={focused?.id}
                          data-focus-page={i + 1}
                          data-focus-text={counterpart?.text}
                          x={rect.x * 1000 - 2}
                          y={rect.y * 1000 - 2}
                          width={rect.width * 1000 + 4}
                          height={rect.height * 1000 + 4}
                        />
                      ))}
                    </svg>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
}
