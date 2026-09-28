import { useEffect, useRef, useState } from 'react'
import { invoke } from './api'
import { Icon } from './Icons'
import type { PaperInteraction } from './PdfReader'
import type {
  AIHighlightOptions,
  HighlightColor,
  HighlightSelection,
  PaperRecord,
  Source,
} from './types'

export const highlightColors: { value: HighlightColor; name: string }[] = [
  { value: 'yellow', name: 'Yellow' },
  { value: 'green', name: 'Green' },
  { value: 'blue', name: 'Blue' },
  { value: 'pink', name: 'Pink' },
]

export function HighlightToolbar({
  selection,
  paper,
  onSaved,
  onClose,
}: {
  selection: HighlightSelection
  paper: PaperRecord
  onSaved: (paper: PaperRecord) => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function add(color: HighlightColor) {
    setBusy(true)
    setError('')
    try {
      onSaved(
        await invoke<PaperRecord>('paper/highlight/add', {
          id: paper.id,
          documentVersion: paper.documentVersion,
          text: selection.text,
          parts: selection.parts,
          color,
        }),
      )
      window.getSelection()?.removeAllRanges()
      onClose()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="highlight-toolbar"
      role="toolbar"
      aria-label="Highlight selected text"
      style={{
        left: Math.max(12, Math.min(selection.x, window.innerWidth - 265)),
        top: Math.max(48, Math.min(selection.y + 8, window.innerHeight - 88)),
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <span>Highlight</span>
      {highlightColors.map(({ value, name }) => (
        <button
          key={value}
          className="highlight-swatch"
          data-color={value}
          aria-label={`Highlight in ${name}`}
          title={name}
          disabled={busy}
          onClick={() => void add(value)}
        />
      ))}
      <button className="icon-button" aria-label="Dismiss highlight tools" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </div>
  )
}

export function HighlightsPanel({
  paper,
  onUpdate,
  onSource,
}: {
  paper: PaperRecord
  onUpdate: (paper: PaperRecord) => void
  onSource: (source: Source) => void
}) {
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const [options, setOptions] = useState<AIHighlightOptions>(
    () =>
      paper.aiHighlightOptions || {
        mode: 'important',
        count: 10,
        perSection: 2,
        focus: '',
        color: 'blue',
      },
  )
  const highlights = paper.highlights || []
  const generating = busy === 'ai' || paper.aiHighlights?.status === 'working'
  async function change(
    action: string,
    data: {
      color?: HighlightColor
      visible?: boolean
      highlightId?: string
      options?: AIHighlightOptions
    } = {},
  ) {
    setBusy(action)
    setError('')
    if (action === 'visibility' && data.color)
      onUpdate({
        ...paper,
        highlightVisibility: { ...paper.highlightVisibility, [data.color]: data.visible },
      })
    try {
      onUpdate(await invoke<PaperRecord>(`paper/highlight/${action}`, { id: paper.id, ...data }))
    } catch (error) {
      if (action === 'visibility') onUpdate(paper)
      setError((error as Error).message)
    } finally {
      setBusy('')
    }
  }
  return (
    <section className="highlights-panel" aria-label="Highlights">
      <details>
        <summary>
          <span>
            Highlights <span className="muted">{highlights.length || ''}</span>
          </span>
          <Icon name="down" size={14} />
        </summary>
        <p className="muted">
          Select text to highlight it. Click a highlight in the paper to delete it, or use Delete in
          the list below.
        </p>
        <div className="highlight-filters" role="group" aria-label="Visible highlight colors">
          {highlightColors.map(({ value, name }) => (
            <label key={value}>
              <input
                type="checkbox"
                aria-label={`Show ${name} highlights`}
                checked={paper.highlightVisibility?.[value] !== false}
                disabled={!!busy && busy !== 'ai'}
                onChange={(event) =>
                  void change('visibility', { color: value, visible: event.target.checked })
                }
              />
              <span className="highlight-dot" data-color={value} />
              {name}
              <span className="muted">
                {highlights.filter((h) => h.color === value && !h.stale).length}
              </span>
            </label>
          ))}
        </div>
        <fieldset className="ai-highlight-options" disabled={generating}>
          <legend>AI highlights</legend>
          <label>
            Highlight style
            <select
              aria-label="AI highlight style"
              value={options.mode}
              onChange={(event) =>
                setOptions((value) => ({
                  ...value,
                  mode: event.target.value as AIHighlightOptions['mode'],
                }))
              }
            >
              <option value="important">Key sentences</option>
              <option value="summary">Bullet summary evidence</option>
              <option value="sections">Important sentences per section</option>
            </select>
          </label>
          <p className="muted">
            {options.mode === 'summary'
              ? 'Find a supporting sentence for each bullet in your saved summary. A bullet summary will be created if needed.'
              : options.mode === 'sections'
                ? 'Find sentences in each main section, including its subsections. References are excluded.'
                : 'Highlight the problem, method, findings, and limitations across the paper.'}
          </p>
          <div className="ai-highlight-count-color">
            {options.mode !== 'summary' && (
              <label>
                {options.mode === 'sections' ? 'Sentences per section' : 'Total sentences'}
                <select
                  aria-label={
                    options.mode === 'sections'
                      ? 'Sentences per section'
                      : 'Total highlight sentences'
                  }
                  value={options.mode === 'sections' ? options.perSection : options.count}
                  onChange={(event) =>
                    setOptions((value) => ({
                      ...value,
                      [value.mode === 'sections' ? 'perSection' : 'count']: Number(
                        event.target.value,
                      ),
                    }))
                  }
                >
                  {Array.from({ length: options.mode === 'sections' ? 5 : 24 }, (_, i) => (
                    <option key={i + 1} value={i + 1}>
                      {i + 1}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Color
              <select
                aria-label="AI highlight color"
                value={options.color}
                onChange={(event) =>
                  setOptions((value) => ({ ...value, color: event.target.value as HighlightColor }))
                }
              >
                {highlightColors.map(({ value, name }) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Focus · optional
            <textarea
              aria-label="AI highlight focus"
              rows={2}
              maxLength={1200}
              placeholder="e.g. Training objective, ablations, and limitations"
              value={options.focus}
              onChange={(event) => setOptions((value) => ({ ...value, focus: event.target.value }))}
            />
          </label>
        </fieldset>
        <div className="ai-highlight-actions">
          <button
            className="secondary-button"
            disabled={generating || !!busy}
            onClick={() => void change('ai', { options })}
          >
            {generating
              ? 'Finding important sentences…'
              : highlights.some((h) => h.origin === 'ai' && !h.stale)
                ? 'Refresh AI highlights'
                : 'Suggest AI highlights'}
          </button>
        </div>
        <p className="muted">
          Settings are saved when you generate. Refresh replaces AI highlights; your own marks stay.
        </p>
        {generating && (
          <p className="muted" role="status">
            You can keep reading. Your highlights will be preserved.
          </p>
        )}
        {paper.aiHighlights?.coverage && (
          <p className="muted">AI coverage: {paper.aiHighlights.coverage}.</p>
        )}
        {paper.aiHighlights?.status === 'ready' && paper.aiHighlights.requested && (
          <div className="ai-highlight-results" role="status">
            <p className="muted">
              {paper.aiHighlights.count} of {paper.aiHighlights.requested} requested sentences
              verified. Unsupported or overlapping passages are skipped.
            </p>
            {!!paper.aiHighlights.groups?.length && (
              <details>
                <summary>
                  Coverage by {paper.aiHighlights.mode === 'summary' ? 'summary point' : 'section'}
                </summary>
                <ul>
                  {paper.aiHighlights.groups.map((group) => (
                    <li key={group.id}>
                      <span>{group.label}</span>
                      <span>
                        {group.count}/{group.requested}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {(error || paper.aiHighlights?.error) && (
          <p role="alert" className="inline-error">
            {error || paper.aiHighlights?.error}
          </p>
        )}
        {highlights.some((h) => h.stale) && (
          <p className="muted">
            The PDF changed. Older highlights are kept here but hidden on the page.
          </p>
        )}
        <ul className="highlight-list">
          {highlights.map((highlight) => (
            <li key={highlight.id} data-origin={highlight.origin}>
              <div className="highlight-meta">
                <span>
                  {highlight.origin === 'ai' ? 'AI' : 'You'} · p.{' '}
                  {highlight.parts.map((part) => part.page).join(', ')}
                  {highlight.stale ? ' · Previous PDF' : ''}
                </span>
                <select
                  aria-label={`Color for ${highlight.text.slice(0, 45)}`}
                  value={highlight.color}
                  disabled={!!busy && busy !== 'ai'}
                  onChange={(event) =>
                    void change('edit', {
                      highlightId: highlight.id,
                      color: event.target.value as HighlightColor,
                    })
                  }
                >
                  {highlightColors.map(({ value, name }) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </select>
                <button
                  className="highlight-delete"
                  aria-label={`Delete highlight: ${highlight.text.slice(0, 45)}`}
                  disabled={!!busy && busy !== 'ai'}
                  onClick={() => void change('remove', { highlightId: highlight.id })}
                >
                  Delete
                </button>
              </div>
              {highlight.basis && (
                <p className="highlight-basis">
                  {highlight.basis.mode === 'summary' ? 'Summary' : 'Section'} ·{' '}
                  {highlight.basis.label}
                </p>
              )}
              <button
                className="highlight-passage"
                disabled={highlight.stale}
                onClick={() => {
                  const first = highlight.parts[0]
                  onSource({
                    page: first.page,
                    line: first.line || '',
                    y: first.rects[0].y,
                    text: highlight.text,
                  })
                }}
              >
                {highlight.text}
              </button>
              {highlight.reason && <p className="muted">{highlight.reason}</p>}
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}

export function HighlightActions({
  interaction,
  paper,
  onUpdate,
  onClose,
}: {
  interaction: Extract<PaperInteraction, { kind: 'highlight' }>
  paper: PaperRecord
  onUpdate: (paper: PaperRecord) => void
  onClose: () => void
}) {
  const popup = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const highlights = (paper.highlights || []).filter(
    (highlight) =>
      interaction.highlightIds.includes(highlight.id) &&
      !highlight.stale &&
      paper.highlightVisibility?.[highlight.color] !== false,
  )
  useEffect(() => {
    popup.current?.focus({ preventScroll: true })
    const dismiss = (event: Event) => {
      if (!popup.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])
  useEffect(() => {
    if (!highlights.length) onClose()
  }, [highlights.length, onClose])
  async function remove(highlightId: string) {
    setBusy(highlightId)
    setError('')
    try {
      onUpdate(await invoke<PaperRecord>('paper/highlight/remove', { id: paper.id, highlightId }))
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy('')
    }
  }
  return (
    <section
      ref={popup}
      className="highlight-actions"
      role="dialog"
      aria-label="Highlight actions"
      tabIndex={-1}
      style={{
        left: Math.max(12, Math.min(interaction.x + 8, window.innerWidth - 312)),
        top: Math.max(48, Math.min(interaction.y + 12, window.innerHeight - 240)),
      }}
    >
      <header>
        <span>{highlights.length > 1 ? 'Overlapping highlights' : 'Highlight'}</span>
        <button className="icon-button" aria-label="Close highlight actions" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <ul>
        {highlights.map((highlight) => (
          <li key={highlight.id} data-origin={highlight.origin}>
            <div className="highlight-meta">
              <i className="highlight-dot" data-color={highlight.color} aria-hidden="true" />
              <span>{highlight.origin === 'ai' ? 'AI highlight' : 'Your highlight'}</span>
              <button
                className="highlight-delete"
                aria-label={`Delete highlight: ${highlight.text.slice(0, 45)}`}
                disabled={!!busy}
                onClick={() => void remove(highlight.id)}
              >
                {busy === highlight.id ? 'Deleting…' : 'Delete'}
              </button>
            </div>
            <p>{highlight.text}</p>
          </li>
        ))}
      </ul>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
