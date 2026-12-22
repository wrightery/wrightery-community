'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SearchEntry } from './types.ts'

const rootOf = (element: Element | null) => element?.closest('[data-wd-root]') ?? document.querySelector('[data-wd-root]')

export function MenuButton({ label }: { label: string }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const root = rootOf(button.current)
    root?.toggleAttribute('data-menu-open', open)
    if (!open || !root) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : (event.target as Element).closest('.wd-sidebar a')) setOpen(false)
    }
    root.addEventListener('click', close)
    window.addEventListener('keydown', close)
    return () => { root.removeEventListener('click', close); window.removeEventListener('keydown', close) }
  }, [open])
  return (
    <button ref={button} type="button" className="wd-menu-button" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span aria-hidden="true" />
    </button>
  )
}

type Result = SearchEntry & { score: number; target: string; heading?: string; snippet: string }

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function find(index: SearchEntry[], query: string): Result[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const results: Result[] = []
  for (const entry of index) {
    const title = entry.title.toLowerCase()
    const text = entry.text.toLowerCase()
    let score = 0
    let heading: SearchEntry['headings'][number] | undefined
    for (const term of terms) {
      let points = 0
      if (title.includes(term)) points += 10
      const match = entry.headings.find(h => h.text.toLowerCase().includes(term))
      if (match) { points += 5; heading ??= match }
      if (text.includes(term)) points += 1 + Math.min(3, text.split(term).length - 2)
      if (!points) { score = 0; break }
      score += points
    }
    if (!score) continue
    const at = text.indexOf(terms[0])
    const start = Math.max(0, at - 50)
    const snippet = at < 0 ? entry.text.slice(0, 140) : (start ? '…' : '') + entry.text.slice(start, at + 110) + (at + 110 < entry.text.length ? '…' : '')
    const target = heading && !title.includes(terms[0]) ? `${entry.href}#${encodeURIComponent(heading.id)}` : entry.href
    results.push({ ...entry, score, target, heading: heading?.text, snippet })
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 8)
}

function marked(text: string, query: string): ReactNode {
  const terms = query.split(/\s+/).filter(Boolean).map(escapeRegExp)
  if (!terms.length) return text
  return text.split(new RegExp(`(${terms.join('|')})`, 'gi')).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

export function Search({ indexUrl, placeholder, empty }: { indexUrl: string; placeholder: string; empty: string }) {
  const [index, setIndex] = useState<SearchEntry[] | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useMemo(() => find(index ?? [], query), [index, query])

  function load() {
    if (index) return
    fetch(indexUrl).then(response => response.ok ? response.json() : []).then(setIndex, () => setIndex([]))
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      const typing = target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
      if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
        event.preventDefault()
        input.current?.focus()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const showing = open && query.trim().length > 0
  return (
    <div className="wd-search" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
      <input
        ref={input} type="search" value={query} placeholder={placeholder} aria-label={placeholder} autoComplete="off"
        role="combobox" aria-expanded={showing} aria-controls="wd-search-results"
        onFocus={() => { load(); setOpen(true) }}
        onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true) }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive(Math.min(active + 1, results.length - 1)) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(Math.max(active - 1, 0)) }
          else if (event.key === 'Enter' && results[active]) window.location.assign(results[active].target)
          else if (event.key === 'Escape') { setOpen(false); input.current?.blur() }
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {showing && (
        <ul id="wd-search-results" role="listbox" className="wd-results">
          {index === null ? null : results.length ? results.map((result, i) => (
            <li key={result.target} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)}>
              <a href={result.target}>
                <span className="wd-result-title">{marked(result.title, query)}</span>
                {(result.heading || result.section) && <span className="wd-result-where">{result.heading ?? result.section}</span>}
                <span className="wd-result-snippet">{marked(result.snippet, query)}</span>
              </a>
            </li>
          )) : <li className="wd-results-empty">{empty}</li>}
        </ul>
      )}
    </div>
  )
}

type Mermaid = {
  initialize(config: Record<string, unknown>): void
  render(id: string, source: string): Promise<{ svg: string }>
}
declare global { interface Window { mermaid?: Mermaid } }

let mermaidLoad: Promise<Mermaid | null> | undefined
function loadMermaid(filesBase: string) {
  mermaidLoad ??= new Promise<Mermaid | null>(resolve => {
    if (window.mermaid) return resolve(window.mermaid)
    const script = document.createElement('script')
    script.src = `${filesBase}/mermaid.js`
    script.async = true
    script.onload = () => resolve(window.mermaid ?? null)
    script.onerror = () => resolve(null)
    document.head.appendChild(script)
  }).then(mermaid => {
    mermaid?.initialize({
      startOnLoad: false, securityLevel: 'strict',
      theme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'neutral',
    })
    return mermaid
  })
  return mermaidLoad
}

let diagramSerial = 0

/** Copy buttons, the active contents entry and diagrams for the current page. */
export function Enhancements({ page, filesBase, copy, copied }: { page: string; filesBase: string; copy: string; copied: string }) {
  useEffect(() => {
    const root = document.querySelector('[data-wd-root]')
    const article = root?.querySelector<HTMLElement>('.wd-content')
    if (!root || !article) return

    const onClick = async (event: MouseEvent) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('.wd-copy')
      if (!button) return
      const code = button.closest('.wd-code')?.querySelector('pre code')?.textContent ?? ''
      try {
        await navigator.clipboard.writeText(code)
        button.textContent = copied
        setTimeout(() => { button.textContent = copy }, 1500)
      } catch { /* The page stays usable when the clipboard is blocked. */ }
    }
    article.addEventListener('click', onClick)

    const links = new Map([...root.querySelectorAll<HTMLAnchorElement>('[data-wd-toc]')].map(a => [a.dataset.wdToc!, a]))
    const headings = [...article.querySelectorAll<HTMLElement>('h2[id], h3[id]')].filter(h => links.has(h.id))
    let frame = 0
    const track = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let current = headings[0]?.id
        for (const heading of headings) if (heading.getBoundingClientRect().top < 120) current = heading.id
        for (const [id, link] of links) link.classList.toggle('wd-active', id === current)
      })
    }
    if (headings.length) { track(); window.addEventListener('scroll', track, { passive: true }) }

    const diagrams = [...article.querySelectorAll<HTMLElement>('pre.wd-mermaid')]
    if (diagrams.length) {
      void loadMermaid(filesBase).then(async mermaid => {
        if (!mermaid) return
        for (const source of diagrams) {
          if (!source.isConnected) continue
          try {
            const { svg } = await mermaid.render('wd-diagram-' + ++diagramSerial, source.textContent ?? '')
            const figure = document.createElement('div')
            figure.className = 'wd-diagram-svg'
            figure.innerHTML = svg
            source.replaceWith(figure)
          } catch { /* An invalid diagram keeps its source visible. */ }
        }
      })
    }
    return () => {
      article.removeEventListener('click', onClick)
      window.removeEventListener('scroll', track)
      cancelAnimationFrame(frame)
    }
  }, [page, filesBase, copy, copied])
  return null
}
