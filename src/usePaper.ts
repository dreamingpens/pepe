import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import type { PaperRecord } from './types'

export type OutlineItem = NonNullable<Awaited<ReturnType<PDFDocumentProxy['getOutline']>>>[number]
export type Paper = {
  pdf: PDFDocumentProxy
  title: string
  filename: string
  author: string
  outline: OutlineItem[]
  firstPageSize: { width: number; height: number }
  record?: PaperRecord
}

function assetUrl(path: string) {
  return new URL(`${import.meta.env.BASE_URL}${path}`, window.location.href).href
}

export function usePaper() {
  const [paper, setPaper] = useState<Paper | null>(null)
  const [tabs, setTabs] = useState<Paper[]>([])
  const opened = useRef<Paper[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<PDFDocumentLoadingTask | null>(null)
  const generation = useRef(0)

  const activeId = useRef<string | null>(null)
  const visits = useRef<(string | null)[]>([])
  const forwards = useRef<(string | null)[]>([])
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const activate = useCallback((next: Paper | null, remember = true) => {
    const id = next?.pdf.loadingTask.docId ?? null
    if (id !== activeId.current && remember) {
      visits.current.push(activeId.current)
      // A fresh navigation replaces whatever was ahead, as in a browser.
      forwards.current = []
    }
    activeId.current = id
    // Closing a tab can leave consecutive visits to the same destination.
    while (visits.current.length && visits.current.at(-1) === id) visits.current.pop()
    while (forwards.current.length && forwards.current.at(-1) === id) forwards.current.pop()
    setCanGoBack(visits.current.length > 0)
    setCanGoForward(forwards.current.length > 0)
    setPaper(next)
  }, [])

  const load = useCallback(
    async (source: {
      data?: Uint8Array
      url?: string
      filename: string
      title?: string
      record?: PaperRecord
    }) => {
      const existing = opened.current.find((item) =>
        source.record
          ? item.record?.id === source.record.id
          : source.url && item.filename === source.filename,
      )
      const current = ++generation.current
      if (existing) {
        void pending.current?.destroy()
        pending.current = null
        activate(existing)
        setLoading(false)
        setError('')
        return
      }
      void pending.current?.destroy()
      setLoading(true)
      setError('')
      let needsPassword = false
      const { getDocument, VerbosityLevel } = await import('./pdf')
      if (current !== generation.current) return
      const task = getDocument({
        verbosity: new URLSearchParams(location.search).has('pdfDebug')
          ? VerbosityLevel.WARNINGS
          : VerbosityLevel.ERRORS,
        ...(source.data ? { data: source.data } : { url: source.url }),
        cMapUrl: assetUrl('pdfjs/cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: assetUrl('pdfjs/standard_fonts/'),
        wasmUrl: assetUrl('pdfjs/wasm/'),
      })
      pending.current = task
      task.onPassword = () => {
        needsPassword = true
        void task.destroy()
      }
      try {
        const pdf = await task.promise
        const page = await pdf.getPage(1)
        if (current !== generation.current) {
          void pdf.loadingTask.destroy()
          return
        }
        const viewport = page.getViewport({ scale: 1 })
        const next: Paper = {
          pdf,
          filename: source.filename,
          title: source.title || source.filename.replace(/\.pdf$/i, ''),
          author: source.record?.author || '',
          record: source.record,
          outline: [],
          firstPageSize: { width: viewport.width, height: viewport.height },
        }
        opened.current = [...opened.current, next]
        setTabs(opened.current)
        activate(next)
        pending.current = null
        // Optional metadata never delays the first visible page.
        void pdf
          .getOutline()
          .then((outline) => {
            if (!opened.current.some((item) => item.pdf === pdf)) return
            opened.current = opened.current.map((item) =>
              item.pdf === pdf ? { ...item, outline: outline || [] } : item,
            )
            setTabs(opened.current)
            setPaper((paper) => (paper?.pdf === pdf ? { ...paper, outline: outline || [] } : paper))
          })
          .catch(() => {})
      } catch (cause) {
        if (current !== generation.current) return
        pending.current = null
        void task.destroy()
        setError(
          needsPassword
            ? 'This PDF needs a password. Please open an unlocked copy.'
            : 'This paper couldn’t be opened. Choose a valid PDF and try again.',
        )
        console.warn('Could not open PDF:', cause)
      } finally {
        if (current === generation.current) setLoading(false)
      }
    },
    [activate],
  )

  useEffect(() => {
    if (new URLSearchParams(location.search).has('sample'))
      void load({
        url: assetUrl('attention-is-all-you-need.pdf'),
        filename: 'attention-is-all-you-need.pdf',
        title: 'Attention Is All You Need',
      })
    return () => {
      generation.current++
      void pending.current?.destroy()
    }
  }, [load])

  useEffect(
    () => () => {
      for (const item of opened.current) void item.pdf.loadingTask.destroy()
    },
    [],
  )

  const openFile = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
        setError('Choose a PDF file to start reading.')
        return
      }
      try {
        await load({ data: new Uint8Array(await file.arrayBuffer()), filename: file.name })
      } catch {
        setError('This file couldn’t be read. Please choose it again.')
      }
    },
    [load],
  )

  const openRecord = useCallback(
    (record: PaperRecord) =>
      load({ url: record.url, filename: record.filename, title: record.title, record }),
    [load],
  )
  const openSample = useCallback(
    () =>
      load({
        url: assetUrl('attention-is-all-you-need.pdf'),
        filename: 'attention-is-all-you-need.pdf',
        title: 'Attention Is All You Need',
      }),
    [load],
  )
  const selectTab = useCallback(
    (next: Paper | null, remember = true) => {
      generation.current++
      void pending.current?.destroy()
      pending.current = null
      setLoading(false)
      activate(next, remember)
    },
    [activate],
  )
  const close = useCallback(() => selectTab(null), [selectTab])
  const goBack = useCallback(() => {
    if (!visits.current.length) return
    const id = visits.current.pop()
    forwards.current.push(activeId.current)
    selectTab(opened.current.find((item) => item.pdf.loadingTask.docId === id) ?? null, false)
  }, [selectTab])
  const goForward = useCallback(() => {
    if (!forwards.current.length) return
    const id = forwards.current.pop()
    visits.current.push(activeId.current)
    selectTab(opened.current.find((item) => item.pdf.loadingTask.docId === id) ?? null, false)
  }, [selectTab])
  const moveTab = (sourceId: string, targetId: string) => {
    const next = [...opened.current]
    const from = next.findIndex((item) => item.pdf.loadingTask.docId === sourceId)
    const to = next.findIndex((item) => item.pdf.loadingTask.docId === targetId)
    if (from < 0 || to < 0 || from === to) return
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    opened.current = next
    setTabs(next)
  }
  const closeTab = useCallback(
    (target = paper) => {
      if (!target) return
      const position = opened.current.findIndex((item) => item.pdf === target.pdf)
      if (position < 0) return
      opened.current = opened.current.filter((item) => item.pdf !== target.pdf)
      visits.current = visits.current.filter((id) => id !== target.pdf.loadingTask.docId)
      forwards.current = forwards.current.filter((id) => id !== target.pdf.loadingTask.docId)
      setTabs(opened.current)
      if (target.pdf === paper?.pdf)
        selectTab(opened.current[Math.min(position, opened.current.length - 1)] || null, false)
      else activate(paper, false)
      void target.pdf.loadingTask.destroy()
    },
    [paper, selectTab, activate],
  )
  return {
    tabs,
    selectTab,
    closeTab,
    moveTab,
    goBack,
    canGoBack,
    goForward,
    canGoForward,
    paper,
    loading,
    error,
    openFile,
    openRecord,
    openSample,
    close,
    clearError: () => setError(''),
  }
}
