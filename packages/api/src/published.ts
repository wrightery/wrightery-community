import sanitizeHtml from 'sanitize-html'
import type { Database } from './store.js'

// One published work for a site's reading pages (API 03), and the pictures in it. A site's organization key
// reads only its own organization's works that are published to the internet and assigned to the site.

export const publishedKinds = ['Book', 'Article', 'Video', 'Post']
type Setting = { id: string; partitionKey: string; organizationId: string; entityName: string
  entityType: string; value?: Record<string, unknown> }

export async function settingList(db: Database, org: string, id: string, type: string, field: string) {
  const { resource } = await db.settings.item(id, org).read<Setting>()
  if (!resource || resource.id !== id || resource.partitionKey !== org || resource.organizationId !== org ||
      resource.entityName !== 'Setting' || resource.entityType !== type || 'garbageBinAt' in resource) return []
  const list = resource.value?.[field]
  return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : []
}

export const splitList = (value: string) => value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
const domainOf = (value: string) => value.trim().toLowerCase().replace(/^www\./,'').replace(/:\d+$/, '')

/** The site's domain when the organization may publish outward and still registers it, else undefined. */
export async function publishingSite(db: Database, org: string, raw: string | null) {
  const site = domainOf(raw ?? '')
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(site) || !splitList(process.env.ORGANIZATION_IDS_FOR_PUBLISH ?? '').includes(org))
    return
  const domains = await settingList(db, org, 'setting-web-sites', 'WebSites', 'domains')
  return domains.some(value => domainOf(value) === site) ? site : undefined
}

/** The org's registered subscription names that the work is limited to, in the org's spelling. */
export function limitedTo(work: { subscriptions?: string[] }, names: string[]) {
  return names.filter(plan => work.subscriptions?.some(s => s.toLowerCase() === plan.toLowerCase()))
}

/** The dark image to show: none when the pair's light and dark toggle is off (`-1`). */
export const shownDark = (dark: string | undefined, themed: number | undefined) => themed === -1 ? undefined : dark || undefined

type OutlineNode = { type: 'chapter'; id: string } | { type: 'group'; id: string; title?: string
  translations?: Record<string, string>; chapterIds: string[] }
type Translation = { title?: string; content?: string }
export type ChapterRow = { id: string; title?: string; content?: string; translations?: Record<string, Translation>
  chapterIndex?: number; updatedAt?: string; headerImageLight?: string; headerImageDark?: string }
type Work = { id: string; partitionKey: string; organizationId: string; entityName: string; entityType: string
  slug?: string; name?: string; tagline?: string; description?: string; videoUrl?: string; visibility?: unknown
  publishAudience?: unknown; webSites?: unknown; garbageBinAt?: string; subscriptions?: string[]
  coverImageLight?: string; coverImageDark?: string; coverImageThemed?: number; headerImageLight?: string
  headerImageDark?: string; headerImageThemed?: number; mainLanguage?: string; outline?: OutlineNode[]
  publishedAt?: string; updatedAt: string; author?: { id?: string }; createdBy?: string; ownedBy?: string
  citations?: Record<string, unknown>; showSiteHeader?: number; showSiteFooter?: number }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const imageName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,12}$/i
const defaultLanguage = 'en'

/** Published to the internet, assigned to the site, in the org's partition and not in the garbage bin. */
function shown(row: Work | undefined, org: string, site: string): row is Work {
  return !!row && row.partitionKey === org && row.organizationId === org && row.entityName === 'Context' &&
    publishedKinds.includes(row.entityType) && row.visibility === 1 && row.publishAudience === 1 &&
    !('garbageBinAt' in row) && Array.isArray(row.webSites) && row.webSites.includes(site)
}

// The editor's vocabulary, and nothing else: chapter bodies are shown on public pages.
const allowedTags = ['p', 'br', 'hr', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i',
  'u', 's', 'mark', 'sub', 'sup', 'small', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'img', 'figure',
  'figcaption', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col', 'audio', 'video', 'source',
  'iframe', 'label', 'input']
const color = [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i]

export function sanitize(html: string) {
  // Images load lazily except the first, which may be the largest above the fold.
  let images = 0
  return sanitizeHtml(html, {
    allowedTags,
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel'], img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'decoding'],
      audio: ['controls', 'src'], video: ['controls', 'src', 'poster', 'width', 'height'], source: ['src', 'type'],
      iframe: ['src', 'title', 'allow', 'allowfullscreen', 'frameborder'], input: ['type', 'checked', 'disabled'],
      td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
      // A citation marker keeps its id so the site can number it from `citations`.
      sup: ['data-cite'], '*': ['class', 'style', 'data-type', 'data-checked', 'data-align'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowProtocolRelative: false,
    allowedIframeHostnames: ['www.youtube.com', 'youtube.com', 'player.vimeo.com', 'www.loom.com'],
    allowedStyles: { '*': { 'text-align': [/^left$|^right$|^center$|^justify$/], color,
      'background-color': color, width: [/^\d+(?:px|%)$/], height: [/^\d+(?:px|%)$/] } },
    transformTags: {
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' } }),
      img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, decoding: 'async', loading: images++ === 0 ? 'eager' : 'lazy' } }),
    },
  })
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D', ndash: '\u2013', mdash: '\u2014',
  hellip: '\u2026', middot: '\u00B7', copy: '\u00A9', reg: '\u00AE', trade: '\u2122' }
function entity(code: string) {
  if (code[0] !== '#') return entities[code.toLowerCase()]
  const n = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined
}

/** The visible text of an HTML body, as the shared site reads it. */
export const textOf = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, code: string) => entity(code) ?? ' ').replace(/\s+/g, ' ').trim()

// 220 words a minute, at least one: "0 min read" reads as broken.
const minutes = (text: string) => Math.max(1, Math.round((text ? text.split(' ').length : 0) / 220))
// Empty paragraphs an editor leaves at the top don't hide a leading heading.
const leadsWithH1 = (html: string) => /^<h1[\s>]/i.test(html.replace(/^(?:\s|<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>)+/i, ''))
function splitH1(html: string) {
  const m = /^([\s\S]*?)<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)
  if (!m || textOf(m[1] ?? '')) return { rest: html }
  return { heading: textOf(m[2] ?? '') || undefined, rest: html.slice(m[0].length) }
}

/** A chapter in `language`, falling back to the main language for anything not translated. */
function inLanguage(row: ChapterRow, language: string, main: string) {
  if (language === main) return { title: row.title ?? '', html: row.content ?? '' }
  const t = row.translations?.[language]
  return { title: t?.title || row.title || '', html: t?.content || row.content || '' }
}

/** Reading order: the outline wins; a chapter it doesn't name is still read, after the others. */
export function ordered(rows: ChapterRow[], outline: OutlineNode[] | undefined) {
  const sorted = [...rows].sort((a, b) => (a.chapterIndex ?? 0) - (b.chapterIndex ?? 0) || a.id.localeCompare(b.id))
  if (!outline?.length) return sorted
  const byId = new Map(sorted.map(r => [r.id, r]))
  const seen = new Set<string>()
  const out: ChapterRow[] = []
  const take = (id: string) => { const row = byId.get(id); if (row && !seen.has(id)) { seen.add(id); out.push(row) } }
  for (const node of outline) node.type === 'group' ? node.chapterIds.forEach(take) : take(node.id)
  return [...out, ...sorted.filter(r => !seen.has(r.id))]
}

type Chapter = ReturnType<typeof project>
function project(row: ChapterRow, i: number, language: string, main: string, book: boolean) {
  const { title, html } = inLanguage(row, language, main)
  const safe = sanitize(html)
  const { heading, rest } = splitH1(safe)
  const leads = leadsWithH1(safe)
  return { id: row.id, number: i + 1, title, html: safe, readingMinutes: minutes(textOf(safe)),
    providesHeading: leads ? 1 : -1, headingText: heading, bodyHtml: heading !== undefined || leads ? rest : safe,
    summaryText: textOf(rest), updatedAt: row.updatedAt,
    headerImageLight: book ? row.headerImageLight : undefined, headerImageDark: book ? row.headerImageDark : undefined }
}

/** The contents as the author grouped them; consecutive untitled sections read as one list. */
export function sections(outline: OutlineNode[] | undefined, all: Chapter[], language: string, main: string) {
  if (!outline?.length) return all.length ? [{ id: 'root', title: null as string | null, chapters: all }] : []
  const byId = new Map(all.map(c => [c.id, c]))
  const out: { id: string; title: string | null; chapters: Chapter[] }[] = []
  const placed = new Set<string>()
  let loose: (typeof out)[number] | null = null
  for (const node of outline) {
    if (node.type === 'group') {
      loose = null
      const chapters = node.chapterIds.flatMap(id => byId.get(id) ?? [])
      chapters.forEach(c => placed.add(c.id))
      const title = language === main ? node.title ?? '' : node.translations?.[language] || node.title || ''
      if (chapters.length) out.push({ id: node.id, title, chapters })
      continue
    }
    const chapter = byId.get(node.id)
    if (!chapter) continue
    placed.add(chapter.id)
    if (!loose) out.push(loose = { id: 'root-' + chapter.id, title: null, chapters: [] })
    loose.chapters.push(chapter)
  }
  const rest = all.filter(c => !placed.has(c.id))
  if (rest.length) out.push({ id: 'root-rest', title: null, chapters: rest })
  return out.reduce<typeof out>((merged, s) => {
    const last = merged.at(-1)
    if (last && !last.title && !s.title) last.chapters.push(...s.chapters)
    else merged.push(s)
    return merged
  }, [])
}

export async function chapterRows(db: Database, org: string, kind: string, ids: string[]) {
  const { resources } = await db.data.items.query<ChapterRow & { ownerId: string }>({
    query: `SELECT c.id, c.ownerId, c.title, c.content, c.translations, c.chapterIndex, c.updatedAt, c.headerImageLight,
      c.headerImageDark FROM c WHERE c.organizationId = @org AND c.entityName = 'Chapter' AND c.ownerEntityName = @kind
      AND ARRAY_CONTAINS(@ids, c.ownerId) AND NOT IS_DEFINED(c.garbageBinAt)`,
    parameters: [{ name: '@org', value: org }, { name: '@kind', value: kind }, { name: '@ids', value: ids }],
  }, { partitionKey: org }).fetchAll()
  return resources
}

export const excerptLength = 600
/** A Post's opening text for its card: plain, paragraphs as lines, cut at a word near 600 characters. */
export function excerpt(rows: ChapterRow[], outline: OutlineNode[] | undefined, main: string) {
  const first = ordered(rows, outline)[0]
  const text = first ? sanitize(inLanguage(first, main, main).html).split(/<\/(?:p|h[1-6]|li|blockquote|div)>|<br\s*\/?>/i)
    .map(textOf).filter(Boolean).join('\n') : ''
  if (!text) return
  if (text.length <= excerptLength) return text
  const cut = text.slice(0, excerptLength)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), excerptLength - 60)).trimEnd() + '…'
}

// An agent's accent: the 600 shade of its primary palette.
const accents: Record<string, string> = { slate: '#475569', gray: '#4b5563', zinc: '#52525b', neutral: '#525252',
  stone: '#57534e', graphite: '#525252', red: '#dc2626', orange: '#ea580c', amber: '#d97706', yellow: '#ca8a04',
  lime: '#65a30d', green: '#16a34a', emerald: '#059669', teal: '#0d9488', cyan: '#0891b2', sky: '#0284c7',
  blue: '#2563eb', indigo: '#4f46e5', violet: '#7c3aed', purple: '#9333ea', fuchsia: '#c026d3', pink: '#db2777',
  rose: '#e11d48' }
type Member = { id: string; partitionKey: string; organizationId: string; entityName: string; entityType: string
  name?: string; displayName?: string; firstName?: string; lastName?: string; tagline?: string; avatar?: string
  theme?: { primaryPalette?: string }; garbageBinAt?: string }

/** The byline: the chosen author, else the creator. Never an email or an id; none rather than a broken page. */
async function byline(db: Database, org: string, work: Work) {
  const id = work.author?.id ?? work.createdBy ?? work.ownedBy
  if (!id || !uuid.test(id)) return
  try {
    const { resource: m } = await db.data.item(id, org).read<Member>()
    if (!m || m.partitionKey !== org || m.organizationId !== org || m.entityName !== 'Member' || 'garbageBinAt' in m) return
    const agent = m.entityType === 'Agent'
    const name = (agent ? m.name : m.displayName?.trim() || [m.firstName, m.lastName].filter(Boolean).join(' '))?.trim()
    if (!name) return
    return { kind: m.entityType, name, tagline: m.tagline?.trim() || undefined,
      avatar: m.avatar && /^https:\/\//i.test(m.avatar) ? m.avatar : undefined,
      accentColor: agent ? accents[m.theme?.primaryPalette ?? ''] : undefined }
  } catch { return }
}

async function publisher(db: Database, org: string) {
  try {
    const { resource } = await db.data.item(org, org).read<{ entityName: string; name?: string }>()
    return resource?.entityName === 'Organization' ? resource.name?.trim() || undefined : undefined
  } catch { return }
}

/** The work a key names: its id, or a slug, the most recently published when an old slug matches more than one. */
async function find(db: Database, org: string, site: string, key: string) {
  if (uuid.test(key)) {
    const { resource } = await db.data.item(key.toLowerCase(), org).read<Work>()
    return shown(resource, org, site) ? resource : undefined
  }
  if (key.length > 120 || !slugPattern.test(key)) return
  const { resources } = await db.data.items.query<Work>({
    query: `SELECT * FROM c WHERE c.organizationId = @org AND c.entityName = 'Context' AND c.slug = @slug
      AND c.visibility = 1 AND c.publishAudience = 1 AND ARRAY_CONTAINS(c.webSites, @site)
      AND NOT IS_DEFINED(c.garbageBinAt) AND ARRAY_CONTAINS(@kinds, c.entityType)`,
    parameters: [{ name: '@org', value: org }, { name: '@slug', value: key }, { name: '@site', value: site },
      { name: '@kinds', value: publishedKinds }],
  }, { partitionKey: org }).fetchAll()
  const when = (w: Work) => Date.parse(w.publishedAt ?? w.updatedAt) || 0
  return resources.filter(w => shown(w, org, site)).sort((a, b) => when(b) - when(a))[0]
}

export function published(db: Database, org: string) {
  return {
    /** The work a site's reading page shows, resolved into one language, or undefined (answered 404). */
    async piece(key: string, params: URLSearchParams) {
      const site = await publishingSite(db, org, params.get('site'))
      const work = site && await find(db, org, site, key)
      if (!work) return
      const owner = work.entityType
      // A Post reads as an article: one body, no cover list or contents page.
      const kind = owner === 'Post' ? 'Article' : owner
      const book = kind === 'Book'
      const main = work.mainLanguage || defaultLanguage
      const [rows, author, publisherName, plans] = await Promise.all([chapterRows(db, org, owner, [work.id]),
        byline(db, org, work), publisher(db, org), settingList(db, org, 'setting-subscriptions', 'Subscriptions', 'names')])
      const languages = [main]
      for (const row of rows) for (const code of Object.keys(row.translations ?? {})) if (!languages.includes(code)) languages.push(code)
      const asked = params.get('lang')
      const language = asked && languages.includes(asked) ? asked : main
      const chapters = ordered(rows, work.outline).map((row, i) => project(row, i, language, main, book))
      const latest = rows.reduce((at, r) => r.updatedAt && Date.parse(r.updatedAt) > Date.parse(at) ? r.updatedAt : at, work.updatedAt)
      return { id: work.id, slug: work.slug, kind, title: work.name ?? '', tagline: work.tagline || undefined,
        description: work.description || undefined, videoUrl: kind === 'Video' ? work.videoUrl : undefined,
        coverImageLight: work.coverImageLight, coverImageDark: shownDark(work.coverImageDark, work.coverImageThemed),
        headerImageLight: book ? work.headerImageLight : undefined,
        headerImageDark: book ? shownDark(work.headerImageDark, work.headerImageThemed) : undefined,
        publishedAt: work.publishedAt, updatedAt: latest, language, mainLanguage: main, languages, chapters,
        sections: sections(work.outline, chapters, language, main),
        readingMinutes: Math.max(1, chapters.reduce((n, c) => n + c.readingMinutes, 0)), audience: 1,
        publisherName, author, displayTitle: (!book ? chapters[0]?.headingText : undefined) || work.name || '',
        showSiteHeader: [1, -1].includes(work.showSiteHeader as number) ? work.showSiteHeader : undefined,
        showSiteFooter: [1, -1].includes(work.showSiteFooter as number) ? work.showSiteFooter : undefined,
        subscriptions: limitedTo(work, plans), citations: work.citations }
    },
    /** Where one picture of a shown work lives: a short-lived signed read address, or a reason it can't be given. */
    async image(id: string, filename: string, params: URLSearchParams) {
      if (!uuid.test(id) || !imageName.test(filename)) return 'not-found' as const
      const site = await publishingSite(db, org, params.get('site'))
      const { resource } = site ? await db.data.item(id.toLowerCase(), org).read<Work>() : { resource: undefined }
      if (!site || !shown(resource, org, site)) return 'not-found' as const
      if (!db.sourceFiles) return 'unavailable' as const
      return db.sourceFiles.readUrl(`${org}/context/${resource.id}/content/${filename}`, 3600)
    },
  }
}
