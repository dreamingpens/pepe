import { useEffect, useRef, useState } from 'react'
import { invoke } from './api'
import type { PaperSection } from '../shared/sections.mjs'
import AnswerContent from './AnswerContent'
import type { FocusLine } from './readingFocus'

type Translation = {
  status: 'idle' | 'working' | 'ready' | 'error'
  error?: string
  completed?: number
  total?: number
  sections: PaperSection[]
  translations: Record<string, string>
  aligned: Record<string, string>
  needsAlignment?: boolean
}
export function KoreanReader({
  paperId,
  onSectionSelect,
  onSentenceSelect,
  focused,
  focusStyle,
  onStep,
}: {
  paperId?: string
  focused: FocusLine | null
  focusStyle: 'dim' | 'box'
  onStep: (direction: -1 | 1) => void
  onSectionSelect: (section: PaperSection) => void
  onSentenceSelect: (id: string) => void
}) {
  const [data, setData] = useState<Translation | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const root = useRef<HTMLElement>(null)
  const activeSentence = focused && data?.aligned[focused.id] ? focused.id : undefined
  useEffect(() => {
    const selected = root.current?.querySelector<HTMLElement>('[data-active="true"]')
    if (!selected || !root.current) return
    const box = selected.getBoundingClientRect()
    const view = root.current.getBoundingClientRect()
    if (box.top < view.top + 60 || box.top > view.bottom - 80)
      root.current.scrollTop += box.top - view.top - 70
  }, [activeSentence])
  useEffect(() => {
    const ticket = ++generation.current
    setData(null)
    setError('')
    setBusy(false)
    if (!paperId) return
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const value = await invoke<Translation>('paper/translation', { id: paperId })
        if (ticket !== generation.current) return
        setData(value)
        setError(value.error || '')
        if (value.status === 'working') timer = setTimeout(load, 500)
      } catch (error) {
        if (ticket === generation.current) setError((error as Error).message)
      }
    }
    void load()
    return () => {
      generation.current++
      clearTimeout(timer)
    }
  }, [paperId])
  const translate = async () => {
    if (!paperId || busy || data?.status === 'working') return
    const ticket = ++generation.current
    setBusy(true)
    setError('')
    setData((value) => (value ? { ...value, status: 'working' } : value))
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = await invoke<Translation>('paper/translation', { id: paperId })
        if (ticket !== generation.current) return
        setData(value)
      } catch {
        /* The translation request reports errors below. */
      }
      if (ticket === generation.current) timer = setTimeout(poll, 500)
    }
    timer = setTimeout(poll, 500)
    try {
      const value = await invoke<Translation>('paper/translate', { id: paperId })
      if (ticket === generation.current) setData(value)
    } catch (error) {
      if (ticket === generation.current) {
        try {
          const saved = await invoke<Translation>('paper/translation', { id: paperId })
          if (ticket !== generation.current) return
          setData(saved)
        } catch {
          /* Keep the last successfully polled translation. */
        }
        if (ticket !== generation.current) return
        setError((error as Error).message)
        setData((value) => (value ? { ...value, status: 'error' } : value))
      }
    } finally {
      clearTimeout(timer!)
      if (ticket === generation.current) {
        generation.current++
        setBusy(false)
      }
    }
  }
  const working = busy || data?.status === 'working'
  const progress =
    data?.status === 'ready'
      ? 100
      : Math.min(
          99,
          Math.floor(((data?.completed || 0) / (data?.total || data?.sections.length || 1)) * 100),
        )
  return (
    <aside
      ref={root}
      className={`korean-reader ${activeSentence ? `translation-focus-${focusStyle}` : ''}`}
      aria-label="한국어 논문"
      tabIndex={0}
      onKeyDown={(event) => {
        if (!focused || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          onStep(event.key === 'ArrowDown' ? 1 : -1)
        }
      }}
    >
      <header>
        <strong>한국어</strong>
        <span role="status">
          {working
            ? `섹션 번역 중… ${progress}% (${data?.completed || 0}/${data?.total || data?.sections.length || 0})`
            : data?.status === 'ready' && !error
              ? '번역 완료 · 100%'
              : data?.status === 'error'
                ? `번역 중단 · ${progress}% 저장됨`
                : ''}
        </span>
      </header>
      {paperId && (
        <button
          onClick={() => void translate()}
          disabled={!data || working || data.status === 'ready'}
        >
          {working
            ? '번역 중…'
            : error
              ? '남은 부분 번역'
              : data?.status === 'ready'
                ? '번역 완료'
                : data?.needsAlignment
                  ? '문장 연결'
                  : '전체 번역'}
        </button>
      )}
      {(working || data?.status === 'error') && (
        <progress aria-label="전체 번역 진행률" max={100} value={progress} />
      )}
      {data?.status === 'idle' && <p>전체 번역을 누르면 논문 전체를 한 번에 번역합니다.</p>}
      {!paperId && (
        <p>전체 번역은 데스크톱 앱에서 라이브러리에 등록한 논문에 사용할 수 있습니다.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {working && (
        <p>논문 전체를 한국어로 번역하고 있습니다. 완료한 부분부터 자동으로 저장하고 표시합니다.</p>
      )}
      {data?.sections.map((section) => (
        <section className="translated-section" key={section.id} data-section-id={section.id}>
          <h3>{section.title}</h3>
          <button className="section-source" onClick={() => onSectionSelect(section)}>
            원문 보기 ·{' '}
            {section.page === section.endPage
              ? `${section.page}페이지`
              : `${section.page}–${section.endPage}페이지`}
          </button>
          {section.sentences.every((sentence) => data.aligned[sentence.id]) ? (
            section.sentences.map((sentence) => (
              <div
                key={sentence.id}
                className="translated-sentence"
                role="button"
                tabIndex={0}
                data-sentence-id={sentence.id}
                data-active={activeSentence === sentence.id || undefined}
                aria-label={data.aligned[sentence.id]}
                aria-pressed={activeSentence === sentence.id}
                onClick={() => {
                  if (window.getSelection()?.isCollapsed !== false) onSentenceSelect(sentence.id)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSentenceSelect(sentence.id)
                  }
                }}
              >
                <AnswerContent text={data.aligned[sentence.id]} />
              </div>
            ))
          ) : data.translations[section.id] ? (
            <>
              <p className="translation-pending">
                문장 연결 후 문장별 포커스를 사용할 수 있습니다.
              </p>
              <AnswerContent text={data.translations[section.id]} />
            </>
          ) : (
            <p className="translation-pending">번역 대기</p>
          )}
        </section>
      ))}
    </aside>
  )
}
