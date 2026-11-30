import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icons'

// Mirrors exactArxivId in electron/network.mjs so the renderer can build links offline.
export function arxivId(input: string | undefined) {
  if (!input) return null
  let value = input.trim()
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(url.hostname))
        value = url.pathname.replace(/^\/(?:abs|pdf|html)\//i, '')
      else if (url.hostname === 'doi.org') value = url.pathname.slice(1)
      else return null
    } catch {
      return null
    }
  }
  value = value.replace(/^(?:arxiv\s*:\s*|10\.48550\/arxiv\.)/i, '').replace(/\.pdf$/i, '')
  return /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i.test(value)
    ? value.replace(/V(?=\d+$)/, 'v')
    : null
}

export function shareLink(candidates: (string | undefined)[]) {
  for (const value of candidates) {
    const id = arxivId(value)
    if (id) return { url: `https://arxiv.org/abs/${id.replace(/v\d+$/, '')}`, arxiv: true }
  }
  const web = candidates.find((value) => value && /^https?:\/\//i.test(value))
  return web ? { url: web, arxiv: false } : null
}

export function ShareMenu({
  title,
  candidates,
  onOpen,
}: {
  title: string
  candidates: (string | undefined)[]
  onOpen: (url: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const link = shareLink(candidates)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !root.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [open])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => {
      setCopied('')
      setOpen(false)
    }, 900)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async (kind: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
    } catch {
      setCopied('')
    }
  }

  return (
    <div className="share-menu" ref={root}>
      <button
        className="share-button"
        aria-label="Share paper"
        aria-haspopup="menu"
        aria-expanded={open}
        title={link ? 'Share paper' : 'No web link for this paper'}
        disabled={!link}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="share" size={15} />
      </button>
      {open && link && (
        <div className="share-popover" role="menu">
          <div className="share-url" title={link.url}>
            {link.url.replace(/^https?:\/\//, '')}
          </div>
          <button role="menuitem" onClick={() => void copy('link', link.url)}>
            <Icon name={copied === 'link' ? 'check' : 'link'} size={14} />
            {copied === 'link' ? 'Copied' : link.arxiv ? 'Copy arXiv link' : 'Copy link'}
          </button>
          <button role="menuitem" onClick={() => void copy('title', `${title}\n${link.url}`)}>
            <Icon name={copied === 'title' ? 'check' : 'quote'} size={14} />
            {copied === 'title' ? 'Copied' : 'Copy title and link'}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              onOpen(link.url)
              setOpen(false)
            }}
          >
            <Icon name="open" size={14} />
            Open in browser
          </button>
        </div>
      )}
    </div>
  )
}
