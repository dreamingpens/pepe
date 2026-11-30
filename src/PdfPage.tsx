import { useEffect, useRef, useState } from 'react'
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import type { Highlight, PageIndex, PaperIndex } from './types'
import type { PaperInteraction } from './PdfReader'

export function PdfPage({
  pdf,
  number,
  width,
  initialSize,
  scrollRoot,
  pageIndex,
  fullIndex,
  onInteraction,
  onExternalLink,
  highlights,
  onFocusClick,
}: {
  pdf: PDFDocumentProxy
  number: number
  width: number
  initialSize: { width: number; height: number }
  scrollRoot: React.RefObject<HTMLDivElement | null>
  pageIndex?: PageIndex
  fullIndex?: PaperIndex | null
  onInteraction?: (interaction: PaperInteraction) => void
  onExternalLink?: (url: string) => void
  highlights: Highlight[]
  onFocusClick?: (page: number, x: number, y: number) => void
}) {
  const element = useRef<HTMLDivElement>(null)
  const paintLayer = useRef<HTMLDivElement>(null)
  const [nearby, setNearby] = useState(number === 1)
  const [size, setSize] = useState(initialSize)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const scale = width / size.width

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNearby(entry.isIntersecting), {
      root: scrollRoot.current,
      rootMargin: '1000px 0px',
    })
    observer.observe(element.current!)
    return () => observer.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    if (!nearby) {
      paintLayer.current?.replaceChildren()
      return
    }
    let disposed = false
    let render: RenderTask | undefined
    let text: TextLayer | undefined
    setError(false)
    async function draw() {
      try {
        const page = await pdf.getPage(number)
        if (disposed) return
        const natural = page.getViewport({ scale: 1 })
        if (natural.width !== size.width || natural.height !== size.height) {
          setSize({ width: natural.width, height: natural.height })
          return
        }
        const viewport = page.getViewport({ scale })
        const pixelRatio = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(8_000_000 / (viewport.width * viewport.height)),
        )
        const canvas = document.createElement('canvas')
        canvas.setAttribute('aria-hidden', 'true')
        canvas.width = Math.ceil(viewport.width * pixelRatio)
        canvas.height = Math.ceil(viewport.height * pixelRatio)
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`
        render = page.render({ canvas, viewport, transform: [pixelRatio, 0, 0, pixelRatio, 0, 0] })
        await render.promise
        if (disposed) return
        const textElement = document.createElement('div')
        textElement.className = 'textLayer'
        textElement.style.setProperty('--scale-factor', String(scale))
        textElement.style.setProperty('--total-scale-factor', String(scale))
        text = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: textElement,
          viewport,
        })
        await text.render()
        if (disposed) return
        paintLayer.current?.replaceChildren(canvas, textElement)
        element.current?.setAttribute('data-rendered', 'true')
      } catch (cause) {
        if (
          !disposed &&
          (cause as Error).name !== 'RenderingCancelledException' &&
          (cause as Error).name !== 'AbortException'
        ) {
          setError(true)
          console.warn(`Could not render page ${number}:`, cause)
        }
      }
    }
    void draw()
    return () => {
      disposed = true
      render?.cancel()
      text?.cancel()
    }
  }, [pdf, number, nearby, scale, size, retry])

  return (
    <section
      ref={element}
      className="pdf-page"
      data-page-number={number}
      aria-label={`Page ${number}`}
      style={{ width, height: size.height * scale }}
      onClick={(event) => {
        if (onFocusClick) {
          if (window.getSelection()?.toString().trim()) return
          const box = event.currentTarget.getBoundingClientRect()
          onFocusClick(
            number,
            (event.clientX - box.left) / box.width,
            (event.clientY - box.top) / box.height,
          )
          return
        }
        if (window.getSelection()?.toString().trim() || !onInteraction) return
        const box = event.currentTarget.getBoundingClientRect(),
          x = (event.clientX - box.left) / box.width,
          y = (event.clientY - box.top) / box.height
        const selected = highlights.filter((highlight) =>
          highlight.parts.some(
            (part) =>
              part.page === number &&
              part.rects.some(
                (rect) =>
                  x >= rect.x &&
                  x <= rect.x + rect.width &&
                  y >= rect.y &&
                  y <= rect.y + rect.height,
              ),
          ),
        )
        if (selected.length) {
          onInteraction({
            kind: 'highlight',
            highlightIds: selected.map((highlight) => highlight.id),
            x: event.clientX,
            y: event.clientY,
          })
          return
        }
        if (!pageIndex) return
        const link = pageIndex.links.find(
          (link) =>
            x >= link.x - 0.005 &&
            x <= link.x + link.width + 0.005 &&
            y >= link.y - 0.005 &&
            y <= link.y + link.height + 0.005,
        )
        if (link?.target && fullIndex) {
          const target = link.target
          const targetPage = fullIndex.pages[target.page - 1]
          const targetY = target.pdfY && targetPage ? 1 - target.pdfY / targetPage.height : 0
          const refs = fullIndex.references
            .filter((r) => r.page === target.page)
            .sort((a, b) => Math.abs(a.y - targetY) - Math.abs(b.y - targetY))
          if (
            refs[0] &&
            (/cite|bib|ref/i.test(link.dest) || Math.abs(refs[0].y - targetY) < 0.045)
          ) {
            onInteraction({
              kind: 'citation',
              referenceIds: [refs[0].id],
              x: event.clientX,
              y: event.clientY,
            })
            return
          }
        }
        const line = pageIndex.lines.find(
          (line) =>
            y >= line.y - 0.004 &&
            y <= line.y + line.height + 0.006 &&
            x >= line.x &&
            x <= line.x + line.width,
        )
        if (line?.citations?.length) {
          const location = ((x - line.x) / Math.max(line.width, 0.001)) * line.text.length
          const citation = line.citations.find(
            (c) => location >= c.start - 3 && location <= c.end + 3,
          )
          if (citation) {
            onInteraction({
              kind: 'citation',
              referenceIds: citation.referenceIds,
              x: event.clientX,
              y: event.clientY,
            })
            return
          }
        }
        const visual = pageIndex.visuals.find(
          (visual) =>
            x >= visual.x &&
            x <= visual.x + visual.width &&
            y >= visual.y &&
            y <= visual.y + visual.height,
        )
        if (visual)
          onInteraction({
            kind: 'visual',
            visual: { ...visual, point: { x, y } },
            x: event.clientX,
            y: event.clientY,
          })
      }}
      onContextMenu={(event) => {
        if (window.getSelection()?.toString().trim()) return
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        onInteraction?.({
          kind: 'visual',
          x: event.clientX,
          y: event.clientY,
          visual: {
            id: `page-${number}`,
            kind: 'visual',
            label: 'This part of the paper',
            page: number,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            line: `p${number}-l1`,
            text: '',
            point: {
              x: (event.clientX - box.left) / box.width,
              y: (event.clientY - box.top) / box.height,
            },
          },
        })
      }}
    >
      <div className="page-paint" ref={paintLayer} />
      {pageIndex?.links
        .filter((link) => /^https?:\/\//i.test(link.url))
        .map((link, i) => (
          <a
            key={`external-${i}`}
            className="pdf-external-link"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${link.url} in your browser`}
            title={`Open in browser: ${link.url}`}
            style={{
              left: `${link.x * 100}%`,
              top: `${link.y * 100}%`,
              width: `${link.width * 100}%`,
              height: `${link.height * 100}%`,
            }}
            onClick={(event) => {
              event.stopPropagation()
              if (onExternalLink) {
                event.preventDefault()
                onExternalLink(link.url)
              }
            }}
            onContextMenu={(event) => event.stopPropagation()}
          />
        ))}
      <div className="persistent-highlights" aria-hidden="true">
        {highlights.flatMap((highlight) =>
          highlight.parts
            .filter((part) => part.page === number)
            .flatMap((part) =>
              part.rects.map((rect, i) => (
                <span
                  key={`${highlight.id}-${part.page}-${i}`}
                  className="persistent-highlight"
                  data-color={highlight.color}
                  data-origin={highlight.origin}
                  data-highlight-id={highlight.id}
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.width * 100}%`,
                    height: `${rect.height * 100}%`,
                  }}
                />
              )),
            ),
        )}
      </div>
      {error && (
        <div className="page-error" role="alert">
          <p>This page couldn’t be displayed.</p>
          <button onClick={() => setRetry((value) => value + 1)}>Try again</button>
        </div>
      )}
    </section>
  )
}
