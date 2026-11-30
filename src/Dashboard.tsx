import { CitationCount } from './CitationCount'
import { useState } from 'react'
import { invoke } from './api'
import { Icon } from './Icons'
import { Answer } from './Answer'
import { SettingsPanel } from './SettingsPanel'
import { FolderTree, folderName, managedFolder, parentFolder } from './FolderTree'
import { useSummarySize } from './SummaryResize'
import { PaperReview } from './PaperReview'
import { usePaperDrag } from './usePaperDrag'
import type {
  LibraryState,
  PaperRecord,
  PaperSearch,
  SearchResult,
  Settings,
  Source,
} from './types'

export function Dashboard({
  library,
  error,
  onOpen,
  onFile,
  onSample,
  onRefresh,
  onUpdate,
  onSettings,
  onSource,
}: {
  library: LibraryState
  error: string
  onOpen: (paper: PaperRecord) => void
  onFile: () => void
  onSample: () => void
  onRefresh: () => Promise<void>
  onUpdate: (paper: PaperRecord) => void
  onSettings: (settings: Settings) => void
  onSource: (paper: PaperRecord, source: Source) => void
}) {
  const [tab, setTab] = useState<'saved' | 'search' | 'citations' | 'trash'>('saved'),
    [query, setQuery] = useState(''),
    [folder, setFolder] = useState<string | null>(null),
    [selected, setSelected] = useState('')
  const [results, setResults] = useState<SearchResult[]>([]),
    [searchedQuery, setSearchedQuery] = useState<string | null>(null),
    [searchNotice, setSearchNotice] = useState(''),
    [busy, setBusy] = useState(''),
    [problem, setProblem] = useState(''),
    [settingsOpen, setSettingsOpen] = useState(false)
  const [dialog, setDialog] = useState<'download' | 'folder' | 'rename' | null>(null),
    [value, setValue] = useState(''),
    [folderParent, setFolderParent] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const summarySize = useSummarySize()
  const trashed = library.trash || []
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const chooseFolder = (next: string | null) => {
    if (tab === 'trash') setTab('saved')
    setFolder(next)
  }
  const savedPapers = library.papers.filter((paper) => paper.saved)
  const folderCounts = new Map<string, number>()
  for (const paper of savedPapers) {
    let path = paper.folder
    folderCounts.set(path, (folderCounts.get(path) || 0) + 1)
    while (path.includes('/')) {
      path = parentFolder(path)
      folderCounts.set(path, (folderCounts.get(path) || 0) + 1)
    }
  }
  const papers = library.papers
    .filter(
      (p) =>
        (p.saved || historyOpen) &&
        (tab !== 'citations' || p.citedBy.length || p.folder === 'citations') &&
        (folder === null || p.folder === folder) &&
        `${p.title} ${p.author} ${p.filename} ${p.searchText || ''}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
    .sort((a, b) => b.addedAt - a.addedAt)
  const current = library.papers.find((p) => p.id === selected)
  const summary = current?.summary?.[library.settings.summaryFormat]
  async function task(name: string, work: () => Promise<unknown>) {
    setBusy(name)
    setProblem('')
    try {
      await work()
      await onRefresh()
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy('')
    }
  }
  const drag = usePaperDrag(library.papers, !!busy, (id, folder) =>
    task('move', async () => {
      await invoke('paper/move', { id, folder })
      setSelected(id)
    }),
  )
  const trash = (paper: PaperRecord) =>
    task('trash', async () => {
      await invoke('paper/trash', { id: paper.id })
      setSelected((current) => (current === paper.id ? '' : current))
    })
  const download = (result: SearchResult, save: boolean) => {
    const existing = library.papers.find((paper) => paper.id === result.paperId)
    if (existing && (!save || existing.saved)) {
      if (!save) onOpen(existing)
      return
    }
    return task(result.id, async () => {
      const paper = await invoke<PaperRecord>('paper/download', {
        url: result.pdfUrl,
        title: result.title,
        save,
        folder: folder || '',
      })
      setResults((items) =>
        items.map((item) => (item.id === result.id ? { ...item, paperId: paper.id } : item)),
      )
      if (!save) onOpen(paper)
      else setSelected(paper.id)
    })
  }
  return (
    <main className="dashboard">
      <header className="dashboard-header">
        <div>
          <span className="brand">
            <img src={`${import.meta.env.BASE_URL}pepe-logo.png`} alt="" className="brand-logo" />
            pepe
          </span>
          <span className="brand-note">Your reading room</span>
        </div>
        <div className="dashboard-actions">
          <button className="secondary-button" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
          <button
            className="secondary-button"
            onClick={() => {
              setValue('')
              setProblem('')
              setDialog('download')
            }}
          >
            Add from URL
          </button>
          <button className="primary-button" onClick={onFile}>
            <Icon name="open" size={15} />
            Open a paper
          </button>
        </div>
      </header>
      <div className="dashboard-intro">
        <h1>A little space to read.</h1>
        <p>Keep the papers that matter. Follow the ideas between them.</p>
      </div>
      <div className="library-toolbar">
        <nav aria-label="Library views">
          {(['saved', 'search', 'citations'] as const).map((item) => (
            <button
              key={item}
              aria-current={tab === item ? 'page' : undefined}
              onClick={() => {
                setTab(item)
                setQuery('')
                setResults([])
                setSearchedQuery(null)
                setSearchNotice('')
                setFolder(null)
              }}
            >
              {item === 'saved' ? 'Your papers' : item === 'search' ? 'Discover' : 'Citations'}
            </button>
          ))}
        </nav>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (tab !== 'search' || busy || !query.trim()) return
            setResults([])
            setSearchNotice('')
            setSearchedQuery(query.trim())
            void task('search', async () => {
              const response = await invoke<PaperSearch>('paper/search', { query })
              setResults(response.results)
              setSearchNotice(response.notice || '')
            })
          }}
        >
          <input
            aria-label={tab === 'search' ? 'Search online papers' : 'Search library'}
            placeholder={
              tab === 'search' ? 'Title, author, keywords, or arXiv ID' : 'Find a paper…'
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {tab === 'search' && (
            <button className="secondary-button" disabled={!!busy || !query.trim()} type="submit">
              Search
            </button>
          )}
        </form>
      </div>
      {(error || problem) && (
        <p role="alert" className="inline-error dashboard-error">
          {problem || error}
        </p>
      )}
      <div className="library-layout" ref={summarySize.layout} style={summarySize.style}>
        <aside className="folder-list">
          <div className="section-heading">
            <span className="section-label">FOLDERS</span>
            <button
              className="icon-button"
              title="New folder"
              aria-label="New folder"
              onClick={() => {
                setValue('')
                setProblem('')
                setFolderParent(folder && !managedFolder(folder) ? folder : '')
                setDialog('folder')
              }}
            >
              <Icon name="plus" size={15} />
            </button>
          </div>
          <ul className="folder-tree">
            <li>
              <button
                className={`folder-root ${folder === null && tab !== 'trash' ? 'active' : ''}`}
                aria-current={folder === null && tab !== 'trash' ? 'page' : undefined}
                onClick={() => chooseFolder(null)}
              >
                <span>All papers</span>
                <span className="folder-count">{savedPapers.length}</span>
              </button>
              <FolderTree
                key={library.root}
                folders={library.folders}
                counts={folderCounts}
                selected={folder}
                onSelect={chooseFolder}
                dropTarget={drag.folderProps}
              />
            </li>
          </ul>
          <button
            className={tab === 'trash' ? 'active' : ''}
            aria-label="Trash"
            aria-current={tab === 'trash' ? 'page' : undefined}
            onClick={() => {
              setTab('trash')
              setSelected('')
              setFolder(null)
              setQuery('')
              setProblem('')
            }}
          >
            <span>
              <Icon name="trash" size={13} /> Trash
            </span>
            <span className="folder-count">{trashed.length}</span>
          </button>
          {folder && !managedFolder(folder) && (
            <div className="folder-tools">
              <button
                onClick={() => {
                  setValue(folderName(folder))
                  setFolderParent(parentFolder(folder))
                  setProblem('')
                  setDialog('rename')
                }}
              >
                Rename
              </button>
              <button
                onClick={() =>
                  void task('folder', async () => {
                    await invoke('library/folder', { operation: 'remove', name: folder })
                    setFolder(parentFolder(folder) || null)
                  })
                }
              >
                Remove empty folder
              </button>
            </div>
          )}
          <div className="folder-bottom">
            <button
              disabled={!!busy}
              onClick={() =>
                void task('export', async () => {
                  setExportMessage('')
                  const result = await invoke<{ count: number; destination: string } | null>(
                    'library/export-mobile',
                  )
                  if (result)
                    setExportMessage(
                      `Exported ${result.count} papers. In Pepe on iPhone, connect this folder from Files. Export again to send updates.`,
                    )
                })
              }
            >
              {busy === 'export' ? 'Exporting…' : 'Export for iPhone'}
            </button>
            {exportMessage && <p role="status">{exportMessage}</p>}
            <button onClick={() => void task('refresh', () => invoke('library/refresh'))}>
              {busy === 'refresh' ? 'Refreshing…' : 'Refresh library'}
            </button>
            <button
              onClick={() =>
                void task('root', async () => {
                  await invoke('library/root')
                  setFolder(null)
                })
              }
            >
              Choose library folder
            </button>
            <p title={library.root}>{library.root || 'Open the desktop app for a local library'}</p>
            <label>
              <input
                type="checkbox"
                checked={historyOpen}
                onChange={(event) => setHistoryOpen(event.target.checked)}
              />
              Show opened papers
            </label>
          </div>
        </aside>
        <section className="paper-list" aria-label="Papers">
          {tab === 'trash' ? (
            <>
              <div className="trash-heading">
                <h2>Trash</h2>
                <button
                  className="secondary-button trash-button"
                  disabled={!!busy || !trashed.length}
                  onClick={() => setConfirmEmpty(true)}
                >
                  Empty Trash
                </button>
              </div>
              {trashed
                .filter((item) => item.title.toLowerCase().includes(query.toLowerCase()))
                .map((item) => (
                  <article className="library-paper" key={item.id}>
                    <div className="paper-glyph">
                      <Icon name="paper" size={20} />
                    </div>
                    <div>
                      <h2>{item.title}</h2>
                      <p>{item.folder || 'Unfiled'}</p>
                    </div>
                    <button
                      className="secondary-button"
                      disabled={!!busy}
                      aria-label={`Restore ${item.title}`}
                      onClick={() =>
                        void task('restore', () => invoke('paper/restore', { id: item.id }))
                      }
                    >
                      Restore
                    </button>
                  </article>
                ))}
              {!trashed.length && <p className="muted">Trash is empty.</p>}
            </>
          ) : tab === 'search' ? (
            <>
              {results.length > 0 && (
                <p className="muted">
                  Sorted by citations, then newest publication date · among retrieved matches.
                  Unknown counts appear last.
                </p>
              )}
              {busy === 'search' && <p className="muted">Searching for papers…</p>}
              {searchNotice && (
                <p className="muted" role="status">
                  {searchNotice}
                </p>
              )}
              {results.map((result) => {
                const existing = library.papers.find((paper) => paper.id === result.paperId)
                return (
                  <article className="search-paper" key={result.id}>
                    <div className="result-meta">
                      {result.source}
                      {result.source === 'arXiv' ? `:${result.id}` : ''} ·{' '}
                      {result.publishedAt || result.year} · <CitationCount paper={result} />
                    </div>
                    <h2>{result.title}</h2>
                    <p className="paper-authors">{result.authors}</p>
                    <p className="result-abstract">{result.abstract}</p>
                    <div>
                      <button
                        className="secondary-button"
                        disabled={!!busy || (!existing && !result.pdfUrl)}
                        onClick={() => void download(result, false)}
                      >
                        Open
                      </button>
                      <button
                        className={
                          existing?.saved ? 'secondary-button downloaded-button' : 'primary-button'
                        }
                        disabled={!!busy || !!existing?.saved || !result.pdfUrl}
                        title={existing?.saved ? 'Already saved in your library' : undefined}
                        onClick={() => void download(result, true)}
                      >
                        {existing?.saved ? (
                          <>
                            <Icon name="check" size={14} />
                            Downloaded
                          </>
                        ) : busy === result.id ? (
                          'Downloading…'
                        ) : (
                          'Download'
                        )}
                      </button>
                      {!existing && !result.pdfUrl && (
                        <span className="muted">No direct PDF available</span>
                      )}
                    </div>
                  </article>
                )
              })}
              {!results.length && !busy && !problem && (
                <div className="library-empty">
                  <Icon name="paper" size={27} />
                  <h2>{searchedQuery ? 'No papers found.' : 'Follow your curiosity.'}</h2>
                  <p>
                    {searchedQuery
                      ? `No matches for “${searchedQuery}”. Check the title or arXiv ID and try again.`
                      : 'Search by title, author, keywords, or arXiv ID.'}
                  </p>
                </div>
              )}
            </>
          ) : (
            <>
              {papers.map((paper) => (
                <article
                  key={paper.id}
                  className={`library-paper ${selected === paper.id ? 'selected' : ''}`}
                  tabIndex={0}
                  {...drag.paperProps(paper)}
                  onFocus={(event) => {
                    if (
                      event.target === event.currentTarget &&
                      event.currentTarget.matches(':focus-visible')
                    )
                      setSelected(paper.id)
                  }}
                  onClick={() => setSelected(paper.id)}
                  onDoubleClick={() => onOpen(paper)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && event.target === event.currentTarget) onOpen(paper)
                  }}
                >
                  <div className="paper-glyph">
                    <Icon name="paper" size={20} />
                  </div>
                  <div>
                    <h2>{paper.title}</h2>
                    <p>{paper.author || paper.filename}</p>
                    <span>
                      {paper.pageCount
                        ? `${paper.pageCount} pages`
                        : paper.status === 'indexing'
                          ? 'Indexing…'
                          : 'PDF'}{' '}
                      · {paper.folder || (paper.saved ? 'Unfiled' : 'Opened temporarily')}
                      {' · '}
                      <CitationCount paper={paper} />
                      {paper.summary?.[library.settings.summaryFormat]?.status === 'ready'
                        ? ' · Summary ready'
                        : ''}
                    </span>
                  </div>
                  <div className="paper-row-actions">
                    {paper.saved && (
                      <button
                        className="icon-button trash-button"
                        aria-label={`Move ${paper.title} to Trash`}
                        title="Move to Trash"
                        disabled={!!busy}
                        onClick={(event) => {
                          event.stopPropagation()
                          void trash(paper)
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                    <button
                      className="icon-button"
                      aria-label={`Open ${paper.title}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpen(paper)
                      }}
                    >
                      <Icon name="right" size={18} />
                    </button>
                  </div>
                </article>
              ))}
              {!papers.length && (
                <div className="library-empty">
                  <Icon name="paper" size={28} />
                  <h2>
                    {tab === 'citations' ? 'Ideas are connected.' : 'Your next idea starts here.'}
                  </h2>
                  <p>
                    {tab === 'citations'
                      ? 'Papers downloaded from citations appear here automatically.'
                      : 'Open a PDF, drop one here, or discover a paper online.'}
                  </p>
                  <button className="secondary-button" onClick={onSample}>
                    Read the sample paper
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        {current && tab !== 'search' && (
          <aside className="quick-summary" aria-label="Paper summary">
            {summarySize.resize}
            <div className="summary-content">
              <span className="eyebrow">A CLOSER LOOK</span>
              <h2>{current.title}</h2>
              <p className="muted">
                <CitationCount paper={current} />
              </p>
              <div className="quick-actions">
                <button className="primary-button" onClick={() => onOpen(current)}>
                  Read paper
                </button>
                {!current.saved && (
                  <button
                    className="secondary-button"
                    disabled={!!busy}
                    onClick={() =>
                      void task('save', () =>
                        invoke('paper/save', {
                          id: current.id,
                          folder: folder || '',
                        }),
                      )
                    }
                  >
                    Save to library
                  </button>
                )}
                {current.saved && (
                  <button
                    className="secondary-button trash-button"
                    disabled={!!busy}
                    onClick={() => void trash(current)}
                  >
                    <Icon name="trash" size={14} />
                    Move to Trash
                  </button>
                )}
              </div>
              {current.saved && !current.citedBy.length && (
                <label className="move-label">
                  Folder
                  <select
                    aria-label="Move paper to folder"
                    value={current.folder}
                    onChange={(event) =>
                      void task('move', () =>
                        invoke('paper/move', { id: current.id, folder: event.target.value }),
                      )
                    }
                  >
                    {library.folders
                      .filter((name) => !managedFolder(name))
                      .map((name) => (
                        <option key={name} value={name}>
                          {name || 'Unfiled'}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {current.citedBy.length > 0 && (
                <p className="muted">
                  Cited by{' '}
                  {current.citedBy
                    .map((id) => library.papers.find((p) => p.id === id)?.title || 'another paper')
                    .join(', ')}
                </p>
              )}
              <PaperReview key={current.id} paper={current} onUpdate={onUpdate} />
              <div className="summary-heading">
                <h3>Quick summary</h3>
                <select
                  aria-label="Quick summary format"
                  value={library.settings.summaryFormat}
                  onChange={(event) =>
                    void invoke<Settings>('settings/save', {
                      summaryFormat: event.target.value,
                    }).then(onSettings)
                  }
                >
                  <option value="bullets">Bullets</option>
                  <option value="paragraph">Paragraph</option>
                </select>
              </div>
              {summary?.text && (
                <Answer
                  text={summary.text}
                  sources={summary.sources}
                  onSource={(source) => onSource(current, source)}
                />
              )}
              {(summary?.status === 'working' || !summary?.text) && (
                <p className="muted" role={summary?.status === 'working' ? 'status' : undefined}>
                  {summary?.status === 'working'
                    ? summary.text
                      ? 'Updating summary…'
                      : 'Reading and summarizing in the background…'
                    : 'Get the question, method, and main findings at a glance.'}
                </p>
              )}
              {summary?.error && <p className="inline-error">{summary.error}</p>}
              <button
                className={summary?.text ? 'text-button summary-regenerate' : 'secondary-button'}
                disabled={summary?.status === 'working' || !!busy}
                onClick={() =>
                  void task('summary', () =>
                    invoke('paper/summary', {
                      id: current.id,
                      format: library.settings.summaryFormat,
                      force: !!summary?.text,
                    }),
                  )
                }
              >
                {summary?.text ? 'Regenerate summary' : 'Summarize paper'}
              </button>
            </div>
          </aside>
        )}
      </div>
      {confirmEmpty && (
        <div className="modal-backdrop">
          <section
            className="simple-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="empty-trash-title"
            aria-describedby="empty-trash-description"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !busy) setConfirmEmpty(false)
            }}
          >
            <h2 id="empty-trash-title">Empty Trash?</h2>
            <p id="empty-trash-description">
              This removes all {trashed.length} {trashed.length === 1 ? 'paper' : 'papers'} in
              Trash, including their notes and chats. You cannot undo this in Pepe.
            </p>
            <div className="dashboard-actions">
              <button
                autoFocus
                className="secondary-button"
                disabled={!!busy}
                onClick={() => setConfirmEmpty(false)}
              >
                Cancel
              </button>
              <button
                className="primary-button"
                disabled={!!busy}
                onClick={() => {
                  setConfirmEmpty(false)
                  void task('empty-trash', () => invoke('library/empty-trash'))
                }}
              >
                Empty Trash
              </button>
            </div>
          </section>
        </div>
      )}
      {settingsOpen && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
          <section
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close icon-button"
              aria-label="Close settings"
              onClick={() => setSettingsOpen(false)}
            >
              <Icon name="close" />
            </button>
            <SettingsPanel settings={library.settings} onSettings={onSettings} />
          </section>
        </div>
      )}
      {dialog && (
        <div className="modal-backdrop">
          <form
            className="simple-modal"
            role="dialog"
            aria-modal="true"
            aria-label={dialog === 'download' ? 'Add paper from URL' : 'Manage folder'}
            onSubmit={(event) => {
              event.preventDefault()
              void task(dialog, async () => {
                if (dialog === 'download') {
                  const paper = await invoke<PaperRecord>('paper/download', {
                    url: value,
                    save: true,
                    folder: folder || '',
                  })
                  setSelected(paper.id)
                } else {
                  const name = value.trim()
                  const parts = name.split('/')
                  if (
                    parts.some(
                      (part) => !part.trim() || part.startsWith('.') || part.includes('\0'),
                    )
                  )
                    throw new Error(
                      'Use visible folder names separated by /, without empty, . or .. parts.',
                    )
                  if (dialog === 'rename' && parts.length !== 1)
                    throw new Error('Enter a single folder name to keep it in its current parent.')
                  const destination = [folderParent, name].filter(Boolean).join('/')
                  await invoke('library/folder', {
                    operation: dialog === 'folder' ? 'create' : 'rename',
                    name: dialog === 'folder' ? destination : folder,
                    next: destination,
                  })
                  setFolder(destination)
                }
                setDialog(null)
              })
            }}
          >
            <h2>
              {dialog === 'download'
                ? 'Bring a paper to your desk.'
                : dialog === 'folder'
                  ? 'A home for related ideas.'
                  : 'Rename folder'}
            </h2>
            {dialog === 'folder' && (
              <label>
                Parent folder
                <select
                  aria-label="Parent folder"
                  value={folderParent}
                  onChange={(event) => setFolderParent(event.target.value)}
                >
                  {library.folders
                    .filter((name) => !managedFolder(name))
                    .map((name) => (
                      <option key={name} value={name}>
                        {name ? name.split('/').join(' / ') : 'Library root'}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              {dialog === 'download' ? 'PDF URL or arXiv ID' : 'Folder name'}
              <input
                autoFocus
                required
                aria-label={dialog === 'download' ? 'Paper URL' : 'Folder name'}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder={
                  dialog === 'download' ? 'https://arxiv.org/abs/…' : 'e.g. Computer vision'
                }
              />
            </label>
            {dialog !== 'download' && (
              <div className="folder-location">
                {dialog === 'folder' && (
                  <p>Use / to create several levels, e.g. AI/Transformers/Attention.</p>
                )}
                <span>{dialog === 'folder' ? 'Folder location' : 'New location'}</span>
                <p>
                  {[library.root, folderParent, value.trim() || 'New folder']
                    .filter(Boolean)
                    .join('/')}
                </p>
              </div>
            )}
            {problem && (
              <p role="alert" className="inline-error">
                {problem}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={!!busy}>
                {busy ? 'Working…' : dialog === 'download' ? 'Download paper' : 'Save folder'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  )
}
