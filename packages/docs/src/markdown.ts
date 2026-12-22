import { Marked, type Tokens } from 'marked'
import hljs from 'highlight.js'
import sanitizeHtml from 'sanitize-html'
import type { Heading } from './types.ts'
import type { Labels } from './labels.ts'

/** A resolved link target, or null when the link points nowhere. */
export type LinkTarget = { href: string; external?: boolean } | null

export type RenderContext = {
  link(href: string): LinkTarget
  asset(src: string): string | null
  labels: Labels
}

export type Rendered = {
  title: string | null
  headings: Heading[]
  html: string
  text: string
  description: string
  minutes: number
  broken: string[]
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' }

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export function plainText(html: string) {
  // Block tags separate words; inline tags such as links and emphasis do not.
  return html.replace(/<\/?(?:p|div|li|h[1-6]|br|tr|td|th|pre|blockquote|ul|ol|table|thead|tbody|figure|details|summary|hr)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9#]+);/gi, (all, name: string) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : all
      }
      return entities[name.toLowerCase()] ?? all
    })
    .replace(/\s+/g, ' ').trim()
}

export function slugify(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'section'
}

function readingMinutes(raw: string) {
  const prose = raw.replace(/```[\s\S]*?```/g, '')
  const han = (prose.match(/[\u3400-\u9fff]/g) || []).length
  const latin = (prose.match(/[A-Za-z0-9]+/g) || []).length
  return Math.max(1, Math.round(han / 300 + latin / 210))
}

const calloutMarker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i

function clean(html: string) {
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'button', 'del', 'details', 'summary', 'input', 'h1', 'h2']),
    allowedAttributes: {
      '*': ['class', 'id', 'lang', 'title'],
      a: ['href', 'target', 'rel', 'aria-label'],
      img: ['src', 'alt', 'title', 'loading', 'width', 'height'],
      input: ['type', 'checked', 'disabled'],
      button: ['type'],
      th: ['align', 'style'],
      td: ['align', 'style'],
    },
    allowedStyles: {
      th: { 'text-align': [/^(left|right|center)$/] },
      td: { 'text-align': [/^(left|right|center)$/] },
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
  })
}

/** Renders one Markdown page. Raw HTML is shown as text, so a page can only produce the markup below. */
export function renderMarkdown(raw: string, ctx: RenderContext): Rendered {
  let title: string | null = null
  const headings: Heading[] = []
  const used = new Map<string, number>()
  const broken: string[] = []
  const md: Marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const inner = this.parser.parseInline(tokens)
        const text = plainText(inner)
        const base = slugify(text)
        const seen = used.get(base) ?? 0
        used.set(base, seen + 1)
        const id = seen ? `${base}-${seen + 1}` : base
        if (depth === 1 && title === null) {
          title = text
          return `<h1 id="${escapeHtml(id)}">${inner}</h1>\n`
        }
        if (depth === 2 || depth === 3) headings.push({ id, text, level: depth })
        return `<h${depth} id="${escapeHtml(id)}">${inner}<a class="wd-anchor" href="#${escapeHtml(id)}" aria-label="${escapeHtml(text)}">#</a></h${depth}>\n`
      },
      link({ href, title: hint, tokens }: Tokens.Link) {
        const label = this.parser.parseInline(tokens)
        const target = ctx.link(href)
        if (!target) {
          broken.push(href)
          return `<span class="wd-broken" title="${escapeHtml(ctx.labels.missingPage + ': ' + href)}">${label}</span>`
        }
        const titled = hint ? ` title="${escapeHtml(hint)}"` : ''
        const opens = target.external ? ' target="_blank" rel="noopener noreferrer"' : ''
        return `<a href="${escapeHtml(target.href)}"${titled}${opens}>${label}</a>`
      },
      image({ href, title: hint, text }: Tokens.Image) {
        const src = ctx.asset(href)
        if (!src) {
          broken.push(href)
          return `<span class="wd-broken" title="${escapeHtml(ctx.labels.missingPage + ': ' + href)}">${escapeHtml(text)}</span>`
        }
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text)}"${hint ? ` title="${escapeHtml(hint)}"` : ''} loading="lazy">`
      },
      html({ text }: Tokens.HTML | Tokens.Tag) {
        // Comments are notes for authors. Any other raw HTML is shown as text.
        return /^\s*<!--[\s\S]*-->\s*$/.test(text) ? '' : escapeHtml(text)
      },
      code({ text, lang }: Tokens.Code) {
        const language = lang?.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
        if (language === 'mermaid') {
          return `<figure class="wd-diagram"><pre class="wd-mermaid">${escapeHtml(text)}</pre>` +
            `<details class="wd-diagram-source"><summary>${escapeHtml(ctx.labels.diagramSource)}</summary><pre><code>${escapeHtml(text)}</code></pre></details></figure>\n`
        }
        const body = language && hljs.getLanguage(language)
          ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text)
        return `<div class="wd-code"><div class="wd-code-bar"><span>${escapeHtml(language || 'text')}</span>` +
          `<button type="button" class="wd-copy">${escapeHtml(ctx.labels.copy)}</button></div><pre><code class="hljs">${body}</code></pre></div>\n`
      },
      blockquote({ tokens, text }: Tokens.Blockquote) {
        const marker = calloutMarker.exec(text)
        if (!marker) return `<blockquote>\n${this.parser.parse(tokens)}</blockquote>\n`
        const kind = marker[1].toLowerCase() as 'note' | 'tip' | 'important' | 'warning' | 'caution'
        const inner = md.parser(md.lexer(text.slice(marker[0].length)))
        return `<div class="wd-callout wd-callout-${kind}"><p class="wd-callout-title">${escapeHtml(ctx.labels[kind])}</p>\n${inner}</div>\n`
      },
    },
  })
  const html = clean((md.parse(raw, { async: false }) as string)
    .replace(/<table>/g, '<div class="wd-table"><table>').replace(/<\/table>/g, '</table></div>'))
  const first = /<p>([\s\S]*?)<\/p>/.exec(html.replace(/<div class="wd-callout[\s\S]*?<\/div>/g, ''))
  let description = first ? plainText(first[1]) : ''
  if (description.length > 200) description = description.slice(0, 197).replace(/\s+\S*$/, '') + '…'
  return {
    title, headings, html, broken, description,
    text: plainText(html.replace(/<pre[\s\S]*?<\/pre>/g, ' ').replace(/<a class="wd-anchor"[^>]*>#<\/a>/g, '')),
    minutes: readingMinutes(raw),
  }
}
