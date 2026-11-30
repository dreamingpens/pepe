import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from './Icons'
import { setBookDragImage } from './dragPreview'
import type { ReaderHandle, PaperInteraction } from './PdfReader'
const PdfReader = lazy(() =>
  import('./PdfReader').then((module) => ({ default: module.PdfReader })),
)
import { SidePanel, type PanelTab, type Passage, type Tone } from './SidePanel'
import { usePaper } from './usePaper'
import { Dashboard } from './Dashboard'
import { ChatPanel } from './ChatPanel'
import { PaperPopover } from './PaperPopover'
import { PaperSummary } from './PaperSummary'
import { HighlightActions, HighlightsPanel, HighlightToolbar } from './Highlights'
import { PaperReview } from './PaperReview'
import { invoke } from './api'
import { ShareMenu } from './ShareMenu'
import type {
  Chat,
  HighlightSelection,
  LibraryState,
  PaperIndex,
  PaperRecord,
  Settings,
  Source,
} from './types'

const initialLibrary: LibraryState = {
  root: '',
  folders: ['', 'citations'],
  papers: [],
  settings: {
    model: 'gpt-6-astra',
    effort: 'medium',
    verbosity: 'medium',
    fast: false,
    autoSummary: true,
    summaryFormat: 'bullets',
  },
}
function savedPreferences(): {
  width: number
  zoom: number
  tone: Tone
  focusMode: boolean
  focusUnit: 'line' | 'sentence'
  focusStyle: 'dim' | 'box'
} {
  try {
    const value = JSON.parse(localStorage.getItem('pepe:reading-preferences') || '{}')
    return {
      width: Number.isFinite(value.width) ? Math.max(480, Math.min(1600, value.width)) : 880,
      zoom: Number.isFinite(value.zoom) ? Math.max(0.5, Math.min(3, value.zoom)) : 1,
      tone: ['warm', 'light', 'night'].includes(value.tone) ? value.tone : 'warm',
      focusMode: value.focusMode === true,
      focusUnit: value.focusUnit === 'sentence' ? 'sentence' : 'line',
      focusStyle: value.focusStyle === 'box' ? 'box' : 'dim',
    }
  } catch {
    return {
      width: 880,
      zoom: 1,
      tone: 'warm',
      focusMode: false,
      focusUnit: 'line',
      focusStyle: 'dim',
    }
  }
}
export function App() {
  const [bilingual, setBilingual] = useState(false)
  const [parallelPdf, setParallelPdf] = useState(false)
  const {
    paper,
    loading,
    error,
    openFile,
    openRecord,
    openSample,
    close,
    clearError,
    tabs,
    selectTab,
    closeTab,
    moveTab,
    goBack,
    canGoBack,
    goForward,
  } = usePaper()
  const [draggedTab, setDraggedTab] = useState('')
  const [dropTab, setDropTab] = useState('')
  const activeTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [paper?.pdf])
  const [library, setLibrary] = useState<LibraryState>(initialLibrary)
  const [problem, setProblem] = useState(''),
    [index, setIndex] = useState<PaperIndex | null>(null)
  const [panel, setPanel] = useState<PanelTab | null>(null),
    [preferences, setPreferences] = useState(savedPreferences)
  const [page, setPage] = useState(1),
    [passage, setPassage] = useState<Passage | null>(null),
    [draft, setDraft] = useState('')
  const [dragging, setDragging] = useState(false),
    [interaction, setInteraction] = useState<PaperInteraction | null>(null),
    [requestedChatId, setRequestedChatId] = useState('')
  const readingState = useRef(
    new Map<
      string,
      { page: number; draft: string; passage: Passage | null; panel: PanelTab | null }
    >(),
  )
  const [highlightSelection, setHighlightSelection] = useState<HighlightSelection | null>(null)
  const selectHighlightText = useCallback((selection: HighlightSelection | null) => {
    setHighlightSelection(selection)
    if (selection) setInteraction((current) => (current?.kind === 'highlight' ? null : current))
  }, [])
  const updateRecord = useCallback(
    (paper: PaperRecord) =>
      setLibrary((library) => ({
        ...library,
        papers: library.papers.map((current) => (current.id === paper.id ? paper : current)),
      })),
    [],
  )
  useEffect(() => {
    setHighlightSelection(null)
    setInteraction((current) => (current?.kind === 'highlight' ? null : current))
  }, [
    paper?.record?.id,
    paper?.record?.documentVersion,
    panel,
    preferences.width,
    preferences.zoom,
  ])
  const dragDepth = useRef(0),
    inputRef = useRef<HTMLInputElement>(null),
    readerRef = useRef<ReaderHandle>(null),
    pendingSource = useRef<Source | null>(null)
  const attachReader = useCallback((reader: ReaderHandle | null) => {
    readerRef.current = reader
    if (reader && pendingSource.current) {
      const source = pendingSource.current
      pendingSource.current = null
      requestAnimationFrame(() => reader.goToSource(source))
    }
  }, [])
  const isMac =
      window.pepe?.platform === 'darwin' || navigator.platform.toLowerCase().includes('mac'),
    commandKey = isMac ? '⌘' : 'Ctrl+'
  const record = library.papers.find((p) => p.id === paper?.record?.id) || paper?.record
  const refresh = useCallback(async () => {
    if (window.pepe)
      await invoke<LibraryState>('library/state')
        .then(setLibrary)
        .catch((error) => setProblem(error.message))
  }, [])
  useEffect(() => {
    refresh()
    let timer: ReturnType<typeof setTimeout>
    const off = window.pepe?.onEvent((event) => {
      if (event.type === 'library') {
        clearTimeout(timer)
        timer = setTimeout(refresh, 100)
      }
      if (event.type === 'problem') setProblem(event.error || '')
    })
    return () => {
      off?.()
      clearTimeout(timer)
    }
  }, [refresh])
  useEffect(() => {
    let cancelled = false
    setIndex(null)
    if (paper?.record)
      void invoke<PaperIndex>('paper/index', { id: paper.record.id })
        .then((value) => {
          if (!cancelled) setIndex(value)
        })
        .catch((error) => {
          if (!cancelled) setProblem(`Paper indexing: ${error.message}`)
        })
    return () => {
      cancelled = true
    }
  }, [paper?.record?.id])
  const closePanel = useCallback(() => {
    setPanel(null)
    requestAnimationFrame(() => readerRef.current?.focus())
  }, [])
  const closePopover = useCallback(() => setInteraction(null), [])
  const showPaper = useCallback(
    async (next: PaperRecord) => {
      setInteraction(null)
      setProblem('')
      await openRecord(next)
    },
    [openRecord],
  )
  const sample = async () => {
    try {
      if (window.pepe) await showPaper(await invoke<PaperRecord>('paper/sample'))
      else await openSample()
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  const local = async (file: File) => {
    setProblem('')
    try {
      if (window.pepe) await showPaper(await window.pepe.openFile(file))
      else await openFile(file)
    } catch (error) {
      setProblem((error as Error).message)
      if (paper) setPanel('paper')
    }
  }
  const onSource = useCallback((source: Source) => {
    setInteraction(null)
    readerRef.current?.goToSource(source)
  }, [])
  const onSettings = useCallback(
    (settings: Settings) => setLibrary((value) => ({ ...value, settings })),
    [],
  )
  const toggleChat = useCallback(async () => {
    if (!paper) return
    if (panel === 'chat') {
      closePanel()
      return
    }
    const selection = window.getSelection(),
      node = selection?.anchorNode,
      element = node instanceof Element ? node : node?.parentElement,
      pageElement = element?.closest<HTMLElement>('.pdf-page'),
      text = selection?.toString().trim()
    if (preferences.focusMode) {
      const focused = await readerRef.current?.focusedPassage()
      if (readerRef.current?.documentId !== paper.pdf.loadingTask.docId) return
      setPassage(focused || null)
      selection?.removeAllRanges()
    } else if (pageElement && text) {
      setPassage({ text, page: Number(pageElement.dataset.pageNumber) })
      selection?.removeAllRanges()
    }
    setInteraction(null)
    setPanel('chat')
  }, [paper, panel, preferences.focusMode, closePanel])
  const toggleFocus = useCallback(() => {
    if (!paper) return
    setPreferences((value) => ({ ...value, focusMode: !value.focusMode }))
    window.getSelection()?.removeAllRanges()
    setHighlightSelection(null)
    setInteraction(null)
    closePanel()
  }, [paper, closePanel])
  const openChooser = useCallback(() => inputRef.current?.click(), [])
  const setWidth = useCallback(
    (width: number) => setPreferences((value) => ({ ...value, width, zoom: 1 })),
    [],
  )
  const setZoom = useCallback(
    (zoom: number) =>
      setPreferences((value) => ({
        ...value,
        zoom: Math.max(0.5, Math.min(3, Math.round(zoom * 10) / 10)),
      })),
    [],
  )
  const zoomBy = useCallback((factor: number) => {
    setPreferences((value) => ({
      ...value,
      zoom: Math.max(0.5, Math.min(3, Math.round(value.zoom * factor * 1000) / 1000)),
    }))
  }, [])
  const setTone = useCallback((tone: Tone) => setPreferences((value) => ({ ...value, tone })), [])
  const home = useCallback(() => {
    pendingSource.current = null
    close()
    setPanel(null)
    setInteraction(null)
    refresh()
  }, [close, refresh])
  const currentPaperId = useRef(paper?.record?.id)
  currentPaperId.current = paper?.record?.id
  const creatingChat = useRef(false)
  const freshChat = useCallback(async () => {
    const paperId = paper?.record?.id
    if (!paperId || creatingChat.current) return
    creatingChat.current = true
    try {
      const chat = await invoke<Chat>('chat/new', { paperId })
      localStorage.setItem(`pepe:chat:${paperId}`, chat.id)
      if (currentPaperId.current !== paperId) return
      setRequestedChatId(chat.id)
      setDraft('')
      setPassage(null)
      setInteraction(null)
      setPanel('chat')
    } catch (error) {
      if (currentPaperId.current === paperId) setProblem((error as Error).message)
    } finally {
      creatingChat.current = false
    }
  }, [paper?.record?.id])
  const runCommand = useCallback(
    (command: ReaderCommand) => {
      if (command === 'new-chat') void freshChat()
      if (command === 'find-paper') {
        setInteraction(null)
        setPanel(null)
        requestAnimationFrame(() => readerRef.current?.openFind())
      }
      if (command === 'go-back') goBack()
      if (command === 'go-forward') goForward()
      if (command === 'close-tab') closeTab()
      if (command === 'next-tab' || command === 'previous-tab') {
        const position = tabs.findIndex((item) => item.pdf === paper?.pdf) + 1
        const next =
          (position + (command === 'next-tab' ? 1 : -1) + tabs.length + 1) % (tabs.length + 1)
        selectTab(next === 0 ? null : tabs[next - 1])
      }
      if (command === 'toggle-chat') void toggleChat()
      if (command === 'toggle-focus') toggleFocus()
      if (command === 'toggle-paper' && paper)
        setPanel((current) => (current === 'paper' ? null : 'paper'))
      if (command === 'open-paper') openChooser()
      if (command === 'go-home') home()
      if (command === 'zoom-in')
        setPreferences((value) => ({
          ...value,
          zoom: Math.min(3, Math.round((value.zoom + 0.1) * 10) / 10),
        }))
      if (command === 'zoom-out')
        setPreferences((value) => ({
          ...value,
          zoom: Math.max(0.5, Math.round((value.zoom - 0.1) * 10) / 10),
        }))
      if (command === 'reset-zoom') setZoom(1)
    },
    [
      toggleChat,
      toggleFocus,
      paper,
      openChooser,
      setZoom,
      home,
      tabs,
      selectTab,
      closeTab,
      goBack,
      goForward,
      freshChat,
    ],
  )
  useEffect(() => window.pepe?.onCommand(runCommand), [runCommand])
  useEffect(() => {
    if (panel !== null || !paper) return
    const frame = requestAnimationFrame(() => readerRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [panel, paper?.pdf])
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (
        event.key === 'BrowserBack' ||
        (isMac && event.metaKey && !event.altKey && !event.shiftKey && event.key === '[') ||
        (event.altKey && !event.metaKey && !event.ctrlKey && event.key === 'ArrowLeft')
      ) {
        event.preventDefault()
        if (!event.repeat) goBack()
        return
      }
      if (
        event.key === 'BrowserForward' ||
        (isMac && event.metaKey && !event.altKey && !event.shiftKey && event.key === ']') ||
        (event.altKey && !event.metaKey && !event.ctrlKey && event.key === 'ArrowRight')
      ) {
        event.preventDefault()
        if (!event.repeat) goForward()
        return
      }
      if (event.key === 'Escape') {
        setHighlightSelection(null)
        setInteraction(null)
        closePanel()
        return
      }
      const controlZoom = event.ctrlKey && ['+', '=', '-', '0'].includes(event.key)
      if (!(isMac ? event.metaKey || controlZoom : event.ctrlKey)) return
      const key = event.key.toLowerCase(),
        command: ReaderCommand | undefined =
          key === 'n'
            ? 'new-chat'
            : key === 'w'
              ? 'close-tab'
              : event.altKey && key === 'arrowright'
                ? 'next-tab'
                : event.altKey && key === 'arrowleft'
                  ? 'previous-tab'
                  : key === 'f' && event.shiftKey
                    ? 'toggle-focus'
                    : key === 'f'
                      ? 'find-paper'
                      : key === 'h' && event.shiftKey
                        ? 'go-home'
                        : key === 'l'
                          ? event.shiftKey
                            ? 'toggle-paper'
                            : 'toggle-chat'
                          : key === 'o'
                            ? 'open-paper'
                            : key === '+' || key === '='
                              ? 'zoom-in'
                              : key === '-'
                                ? 'zoom-out'
                                : key === '0'
                                  ? 'reset-zoom'
                                  : undefined
      if (command) {
        event.preventDefault()
        if ((command === 'toggle-focus' || command === 'new-chat') && event.repeat) return
        runCommand(command)
      }
    }
    const commandLeft = (event: KeyboardEvent) => {
      if (
        !isMac ||
        (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
        !event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, [role="textbox"]'))
      )
        return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) (event.key === 'ArrowLeft' ? goBack : goForward)()
    }
    window.addEventListener('keydown', commandLeft, true)
    const mouseBack = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      if (event.type === 'mouseup') (event.button === 3 ? goBack : goForward)()
    }
    window.addEventListener('mousedown', mouseBack, true)
    window.addEventListener('mouseup', mouseBack, true)
    window.addEventListener('auxclick', mouseBack, true)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('keydown', commandLeft, true)
      window.removeEventListener('mousedown', mouseBack, true)
      window.removeEventListener('mouseup', mouseBack, true)
      window.removeEventListener('auxclick', mouseBack, true)
    }
  }, [closePanel, goBack, goForward, isMac, runCommand])
  useEffect(() => {
    try {
      localStorage.setItem('pepe:reading-preferences', JSON.stringify(preferences))
    } catch {
      /* Optional local preference storage. */
    }
  }, [preferences])
  useEffect(() => {
    if (error && paper) setPanel('paper')
  }, [error, paper])
  useEffect(() => {
    if (!paper) {
      document.title = 'Pepe — Your reading room'
      return
    }
    document.title = `${paper.title} — Pepe`
    const saved = readingState.current.get(paper.pdf.loadingTask.docId)
    setPage(saved?.page || 1)
    setPassage(saved?.passage || null)
    setDraft(saved?.draft || '')
    setPanel(saved?.panel || null)
    setRequestedChatId('')
    setInteraction(null)
    requestAnimationFrame(() => {
      readerRef.current?.focus()
      if (saved) readerRef.current?.goToPage(saved.page)
      if (pendingSource.current && readerRef.current) {
        readerRef.current.goToSource(pendingSource.current)
        pendingSource.current = null
      }
    })
  }, [paper?.pdf])
  useEffect(() => {
    if (!paper) return
    const id = paper.pdf.loadingTask.docId
    return () => {
      readingState.current.set(id, { page, draft, passage, panel })
    }
  }, [paper?.pdf, page, draft, passage, panel])
  const goToPage = useCallback(
    (number: number) => {
      if (paper && number >= 1 && number <= paper.pdf.numPages) readerRef.current?.goToPage(number)
    },
    [paper],
  )
  return (
    <div
      className={`app has-document-tabs ${panel && paper ? 'has-panel' : ''}`}
      data-tone={preferences.tone}
      onDragEnter={(event) => {
        event.preventDefault()
        if (event.dataTransfer.types.includes('Files')) {
          dragDepth.current++
          setDragging(true)
        }
      }}
      onDragOver={(event) => {
        event.preventDefault()
        if (event.dataTransfer.types.includes('Files')) event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        event.preventDefault()
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        dragDepth.current = 0
        const file = event.dataTransfer.files[0]
        if (file) void local(file)
      }}
    >
      <nav className="document-tabs" aria-label="Open papers" role="tablist">
        <button
          className="navigation-back"
          aria-label="Go back"
          title="Go back"
          disabled={!canGoBack}
          onClick={goBack}
        >
          <Icon name="left" size={16} />
        </button>
        <button
          className="home-tab"
          role="tab"
          aria-label="Home"
          title="Home"
          aria-selected={!paper}
          onClick={home}
        >
          <img src={`${import.meta.env.BASE_URL}pepe-logo.png`} alt="" draggable={false} />
        </button>
        <div className="paper-tabs">
          {tabs.map((item, index) => {
            const id = item.pdf.loadingTask.docId
            const title = item.record?.title || item.title
            return (
              <div
                key={id}
                className="document-tab-group"
                data-drop-edge={
                  dropTab === id && draggedTab !== id
                    ? tabs.findIndex((tab) => tab.pdf.loadingTask.docId === draggedTab) < index
                      ? 'end'
                      : 'start'
                    : undefined
                }
                onDragOver={(event) => {
                  if (!draggedTab) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setDropTab(id)
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                    setDropTab('')
                }}
                onDrop={(event) => {
                  if (!draggedTab) return
                  event.preventDefault()
                  event.stopPropagation()
                  moveTab(draggedTab, id)
                  setDraggedTab('')
                  setDropTab('')
                }}
              >
                <button
                  ref={item.pdf === paper?.pdf ? activeTab : undefined}
                  role="tab"
                  aria-selected={item.pdf === paper?.pdf}
                  title={title}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData('application/x-pepe-tab', id)
                    event.dataTransfer.effectAllowed = 'move'
                    setBookDragImage(event.dataTransfer)
                    setDraggedTab(id)
                  }}
                  onDragEnd={() => {
                    setDraggedTab('')
                    setDropTab('')
                  }}
                  onClick={() => selectTab(item)}
                >
                  {title}
                </button>
                <button
                  className="close-document-tab"
                  aria-label={`Close ${title}`}
                  title="Close tab"
                  onClick={() => closeTab(item)}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            )
          })}
        </div>
        {paper && (
          <div className="document-tabs-actions">
            {preferences.focusMode && (
              <button
                className="focus-mode-indicator"
                aria-label="Turn off focus mode"
                title={`Turn off focus mode · ${commandKey}⇧F`}
                onClick={toggleFocus}
              >
                <span>Focus · ↑ ↓</span>
                <Icon name="close" size={12} />
              </button>
            )}
            <ShareMenu
              title={record?.title || paper.title}
              candidates={[record?.sourceUrl, record?.url, record?.filename, record?.id]}
              onOpen={(url) => {
                if (window.pepe)
                  void invoke('link/open', { url }).catch((error) => setProblem(error.message))
                else window.open(url, '_blank', 'noopener')
              }}
            />
            <button
              className="reading-controls-button"
              aria-label="Open reading controls"
              aria-expanded={panel === 'paper'}
              title={`Reading controls · ${commandKey}⇧L`}
              onClick={() => (panel === 'paper' ? closePanel() : setPanel('paper'))}
            >
              <Icon name="paper" size={15} />
            </button>
          </div>
        )}
      </nav>
      {paper ? (
        <div className="reading-workspace">
          <Suspense fallback={<div className="loading-indicator">Opening paper…</div>}>
            <PdfReader
              key={paper.pdf.loadingTask.docId}
              ref={attachReader}
              paper={paper}
              preferredWidth={preferences.width}
              zoom={preferences.zoom}
              onZoomBy={zoomBy}
              focusMode={preferences.focusMode}
              focusUnit={preferences.focusUnit}
              focusStyle={preferences.focusStyle}
              bilingual={bilingual}
              parallelPdf={parallelPdf}
              onSentenceFocus={() =>
                setPreferences((value) => ({ ...value, focusMode: true, focusUnit: 'sentence' }))
              }
              onPageChange={setPage}
              index={index}
              highlights={
                record?.documentVersion === paper.record?.documentVersion ? record?.highlights : []
              }
              highlightVisibility={record?.highlightVisibility}
              onSelection={record ? selectHighlightText : undefined}
              onInteraction={(interaction) => {
                if (record) setInteraction(interaction)
              }}
              onExternalLink={
                window.pepe
                  ? (url) => {
                      void invoke('link/open', { url }).catch((error) => setProblem(error.message))
                    }
                  : undefined
              }
            />
          </Suspense>
        </div>
      ) : (
        <Dashboard
          library={library}
          error={problem || error}
          onOpen={(record) => void showPaper(record)}
          onFile={openChooser}
          onSample={() => void sample()}
          onRefresh={refresh}
          onUpdate={updateRecord}
          onSettings={onSettings}
          onSource={(record, source) => {
            pendingSource.current = source
            void showPaper(record)
          }}
        />
      )}
      {loading && (
        <div className="loading-indicator" role="status">
          Opening paper…
        </div>
      )}
      {panel && paper && (
        <>
          <button
            className="panel-scrim"
            tabIndex={-1}
            aria-label="Return to paper"
            onClick={closePanel}
          />
          <SidePanel
            tab={panel}
            setTab={setPanel}
            onClose={closePanel}
            onHome={home}
            paper={paper}
            page={page}
            goToPage={goToPage}
            openFile={openChooser}
            error={problem || error}
            clearError={() => {
              clearError()
              setProblem('')
            }}
            width={preferences.width}
            setWidth={setWidth}
            zoom={preferences.zoom}
            setZoom={setZoom}
            focusMode={preferences.focusMode}
            focusUnit={bilingual || parallelPdf ? 'sentence' : preferences.focusUnit}
            toggleFocus={toggleFocus}
            readingControls={
              paper ? (
                <div className="sentence-controls">
                  <select
                    aria-label="Focus unit"
                    disabled={bilingual || parallelPdf}
                    value={bilingual || parallelPdf ? 'sentence' : preferences.focusUnit}
                    onChange={(event) =>
                      setPreferences((value) => ({
                        ...value,
                        focusUnit: event.target.value as 'line' | 'sentence',
                      }))
                    }
                  >
                    <option value="line">줄 단위</option>
                    <option value="sentence">문장 단위</option>
                  </select>
                  <select
                    aria-label="Focus style"
                    value={preferences.focusStyle}
                    onChange={(event) => {
                      const style = event.target.value as 'dim' | 'box'
                      setPreferences((value) => ({
                        ...value,
                        focusStyle: style,
                        focusMode: true,
                        focusUnit:
                          parallelPdf || bilingual || style === 'box'
                            ? 'sentence'
                            : value.focusUnit,
                      }))
                    }}
                  >
                    <option value="dim">배경 어둡게</option>
                    <option value="box">빨간 박스</option>
                  </select>
                  <button
                    aria-pressed={bilingual}
                    onClick={() => {
                      setParallelPdf(false)
                      setBilingual((value) => !value)
                      setPreferences((value) => ({ ...value, focusUnit: 'sentence' }))
                    }}
                  >
                    영어 + 한국어
                  </button>
                  <button
                    aria-pressed={parallelPdf}
                    onClick={() => {
                      setBilingual(false)
                      setParallelPdf((value) => !value)
                      setPreferences((value) => ({
                        ...value,
                        focusMode: true,
                        focusUnit: 'sentence',
                        focusStyle: 'box',
                      }))
                      if (!parallelPdf) closePanel()
                    }}
                  >
                    원문 + 한국어 PDF
                  </button>
                </div>
              ) : null
            }
            tone={preferences.tone}
            setTone={setTone}
            commandKey={commandKey}
            loading={loading}
            summary={
              record ? (
                <>
                  <PaperReview key={`review-${record.id}`} paper={record} onUpdate={updateRecord} />
                  <HighlightsPanel
                    key={`highlights-${record.id}`}
                    paper={record}
                    onUpdate={updateRecord}
                    onSource={(source) => {
                      onSource(source)
                      closePanel()
                    }}
                  />
                  <PaperSummary
                    key={record.id}
                    paper={record}
                    onRefresh={refresh}
                    onSource={(source) => {
                      onSource(source)
                      closePanel()
                    }}
                  />
                </>
              ) : null
            }
            actions={
              <div className="reader-actions">
                {record && !record.saved && (
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void invoke('paper/save', { id: record.id })
                        .then(refresh)
                        .catch((error) => setProblem(error.message))
                    }
                  >
                    Save paper
                  </button>
                )}
              </div>
            }
            references={
              index && index.references.length > 0 ? (
                <details className="reference-list">
                  <summary>References · {index.references.length}</summary>
                  {index.references.map((reference) => (
                    <button
                      key={reference.id}
                      onClick={(event) => {
                        const box = event.currentTarget.getBoundingClientRect()
                        setInteraction({
                          kind: 'citation',
                          referenceIds: [reference.id],
                          x: box.left - 400,
                          y: box.top,
                        })
                      }}
                    >
                      {reference.number ? `[${reference.number}] ` : ''}
                      {reference.title}
                    </button>
                  ))}
                </details>
              ) : null
            }
            chat={
              <ChatPanel
                key={`${paper.pdf.loadingTask.docId}:${requestedChatId}`}
                paper={paper}
                index={index}
                page={page}
                passage={passage}
                setPassage={setPassage}
                draft={draft}
                setDraft={setDraft}
                settings={library.settings}
                onSettings={onSettings}
                onSource={onSource}
                commandKey={commandKey}
                requestedChatId={requestedChatId}
              />
            }
          />
        </>
      )}
      {interaction && interaction.kind !== 'highlight' && record && (
        <PaperPopover
          key={
            interaction.kind === 'citation'
              ? interaction.referenceIds.join(',')
              : interaction.visual.id
          }
          interaction={interaction}
          paper={record}
          index={index}
          onClose={closePopover}
          onOpen={(record) => void showPaper(record)}
          onSource={onSource}
          onContinue={(chatId) => {
            setRequestedChatId(chatId)
            localStorage.setItem(`pepe:chat:${record.id}`, chatId)
            setInteraction(null)
            setPanel('chat')
          }}
        />
      )}
      {interaction?.kind === 'highlight' && record && (
        <HighlightActions
          key={`${record.id}:${interaction.highlightIds.join(',')}`}
          interaction={interaction}
          paper={record}
          onUpdate={updateRecord}
          onClose={closePopover}
        />
      )}
      {highlightSelection && paper?.record && !interaction && (
        <HighlightToolbar
          key={`${paper.record.id}:${highlightSelection.text}`}
          selection={highlightSelection}
          paper={paper.record}
          onSaved={updateRecord}
          onClose={() => setHighlightSelection(null)}
        />
      )}
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="file-input"
        aria-label="Choose a PDF"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void local(file)
        }}
      />
      {dragging && (
        <div className="drop-overlay">
          <div>
            <Icon name="paper" size={30} />
            <h2>Make room for a new idea.</h2>
            <p>Drop your PDF to start reading.</p>
          </div>
        </div>
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {paper ? `Page ${page} of ${paper.pdf.numPages}` : ''}
      </div>
    </div>
  )
}
