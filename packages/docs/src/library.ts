import { readFile, readdir } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { renderMarkdown, type LinkTarget } from './markdown.ts'
import { labelsFor } from './labels.ts'
import type { DocsConfig, Language, Localized, NavItem, NavSection, Page, PageSpec, SearchEntry } from './types.ts'

/** Path segment under the base path that serves images, the search index and the diagram script. */
export const FILES_SEGMENT = 'files'

const assetTypes: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
}
const posix = path.posix
const numbered = /^(\d+)[-_.]/

export function localize(text: Localized | undefined, lang: string, fallback = ''): string {
  if (text === undefined) return fallback
  if (typeof text === 'string') return text
  return text[lang] ?? text[lang.split('-')[0]] ?? Object.values(text)[0] ?? fallback
}

function humanize(name: string) {
  const words = name.replace(numbered, '').replace(/[-_]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

/** `guide/01-install` → `guide/install`; a folder's `index` or `README` becomes the folder itself. */
export function slugOf(file: string) {
  const parts = file.split('/').map(part => part.replace(numbered, ''))
  if (parts.length && /^(index|readme)$/i.test(parts.at(-1)!)) parts.pop()
  return parts.join('/')
}

function sortEntries(names: string[]) {
  const rank = (name: string) => /^(index|readme)(\.|$)/i.test(name) ? -1 : Number(numbered.exec(name)?.[1] ?? Infinity)
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

type Entry = { file: string; slug: string; label?: Localized; section: number }
type Section = { title: Localized | null; landing?: string }

export type Library = Awaited<ReturnType<typeof loadLibrary>>

export async function loadLibrary(config: DocsConfig) {
  const root = path.resolve(config.root)
  const languages: Language[] = config.languages?.length ? config.languages : [{ code: 'en', label: 'English' }]
  const defaultLanguage = languages[0].code
  const others = languages.slice(1).map(l => l.code)
  const basePath = ('/' + (config.basePath ?? '').replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '')
  const filesBase = `${basePath}/${FILES_SEGMENT}`
  const exists = (rel: string) => existsSync(path.join(root, rel)) && statSync(path.join(root, rel)).isFile()
  const stripLanguage = (base: string) => {
    const code = others.find(c => base.endsWith('.' + c))
    return code ? base.slice(0, -code.length - 1) : base
  }
  if (!existsSync(root)) throw Error(`Document folder not found: ${root}`)

  // Pages and sections, either from the configuration or from the folder layout.
  const sections: Section[] = [{ title: null }]
  const entries: Entry[] = []
  const home = config.home ?? ['index', 'README'].find(name => exists(name + '.md'))
  if (home) entries.push({ file: home, slug: '', section: 0 })

  if (config.sections) {
    const specs = typeof config.sections === 'function' ? await config.sections() : config.sections
    for (const spec of specs) {
      const section = sections.push({ title: spec.title }) - 1
      for (const item of spec.pages) {
        const page: PageSpec = typeof item === 'string' ? { file: item } : item
        // Listing the home page only names it. It stays first.
        if (page.file === home) { if (page.label) entries[0].label = page.label; continue }
        entries.push({ file: page.file, slug: page.slug ?? slugOf(page.file), label: page.label, section })
      }
    }
  } else {
    async function walk(dir: string): Promise<string[]> {
      const items = (await readdir(path.join(root, dir), { withFileTypes: true }))
        .filter(item => !/^[._]/.test(item.name) && item.name !== 'node_modules')
      const files = items.filter(item => item.isFile() && item.name.endsWith('.md'))
        .map(item => stripLanguage(item.name.slice(0, -3)))
        .filter(base => exists(posix.join(dir, base + '.md')))
      const result: string[] = []
      for (const name of sortEntries([...new Set(files)].concat(items.filter(item => item.isDirectory()).map(item => item.name + '/')))) {
        if (name.endsWith('/')) result.push(...await walk(posix.join(dir, name.slice(0, -1))))
        else result.push(posix.join(dir, name))
      }
      return result
    }
    // Sections follow the files' order, so the sidebar and previous/next links agree. A top-level
    // page after a folder starts a new untitled group.
    let section = 0
    let folder = ''
    for (const file of (await walk('')).filter(file => file !== home)) {
      const top = file.includes('/') ? file.split('/')[0] : ''
      if (top !== folder || (!top && sections[section].title !== null)) {
        folder = top
        section = top ? sections.push({ title: humanize(top) }) - 1
          : sections[section].title === null ? section : sections.push({ title: null }) - 1
      }
      if (top && slugOf(file) === slugOf(top)) sections[section].landing = file
      entries.push({ file, slug: slugOf(file), section })
    }
  }

  const bySource = new Map<string, Entry>()
  const bySlug = new Set<string>()
  for (const entry of entries) {
    if (!exists(entry.file + '.md')) throw Error(`Document not found: ${entry.file}.md`)
    if (bySlug.has(entry.slug)) throw Error(`Two documents share the address "${entry.slug}"`)
    const first = entry.slug.split('/')[0]
    if (first === FILES_SEGMENT || others.includes(first)) throw Error(`"${first}" is reserved and cannot start a document address`)
    bySlug.add(entry.slug)
    bySource.set(entry.file, entry)
  }

  function href(lang: string, slug: string, anchor = '') {
    const parts = [basePath, lang === defaultLanguage ? '' : lang, slug].filter(Boolean).join('/')
    const url = parts.startsWith('/') ? parts : '/' + parts
    return anchor ? `${url}#${encodeURIComponent(anchor)}` : url
  }

  function relative(from: string, target: string) {
    const resolved = posix.normalize(posix.join(posix.dirname(from), target))
    return resolved === '..' || resolved.startsWith('../') || posix.isAbsolute(resolved) ? null : resolved
  }

  function assetUrl(rel: string) {
    return assetTypes[posix.extname(rel).toLowerCase()] && exists(rel)
      ? `${filesBase}/${rel.split('/').map(encodeURIComponent).join('/')}` : null
  }

  function linkFor(source: string, lang: string) {
    return (raw: string): LinkTarget => {
      if (/^https?:\/\//i.test(raw)) return { href: raw, external: true }
      if (/^mailto:/i.test(raw)) return { href: raw }
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(raw)) return null
      const [target, anchor = ''] = raw.split('#', 2)
      if (!target) return { href: '#' + anchor }
      if (target.startsWith('/')) return { href: raw }
      let decoded = target
      try { decoded = decodeURI(target) } catch { return null }
      const rel = relative(source, decoded)
      if (!rel) return null
      const candidates = rel.endsWith('.md') ? [stripLanguage(rel.slice(0, -3))]
        : !posix.extname(rel) || target.endsWith('/') ? [rel, posix.join(rel, 'index'), posix.join(rel, 'README')] : []
      for (const candidate of candidates) {
        const entry = bySource.get(candidate)
        if (!entry) continue
        // A link names a language with its suffix (`page.zh-CN.md`). A link from a translation to its own
        // original switches to the default language. Any other link stays in the reader's language.
        const named = others.find(code => rel.endsWith(`.${code}.md`))
        const self = candidate === stripLanguage(source.slice(0, -3))
        return { href: href(named ?? (self && lang !== defaultLanguage ? defaultLanguage : lang), entry.slug, anchor) }
      }
      const asset = assetUrl(rel)
      return asset ? { href: asset + (anchor ? '#' + anchor : '') } : null
    }
  }

  function assetFor(source: string) {
    return (raw: string) => {
      if (/^https:\/\//i.test(raw)) return raw
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(raw)) return null
      if (raw.startsWith('/')) return raw
      let decoded = raw
      try { decoded = decodeURI(raw) } catch { return null }
      const rel = relative(source, decoded)
      return rel ? assetUrl(rel) : null
    }
  }

  // Render every page in every language. A missing translation shows the default language.
  const pagesByLanguage = new Map<string, Page[]>()
  for (const { code: lang } of languages) {
    const labels = labelsFor(lang)
    const list: Page[] = []
    for (const entry of entries) {
      const translated = lang !== defaultLanguage && exists(`${entry.file}.${lang}.md`)
      const contentLang = lang === defaultLanguage || translated ? lang : defaultLanguage
      const source = translated ? `${entry.file}.${lang}.md` : `${entry.file}.md`
      const rendered = renderMarkdown(await readFile(path.join(root, source), 'utf8'),
        { link: linkFor(source, lang), asset: assetFor(source), labels })
      const title = rendered.title ?? localize(entry.label, lang, humanize(posix.basename(entry.file)))
      list.push({
        slug: entry.slug, file: entry.file, lang, contentLang, source, title,
        label: localize(entry.label, lang, title), description: rendered.description, section: null,
        headings: rendered.headings, html: rendered.html, text: rendered.text, minutes: rendered.minutes,
        hasTitle: rendered.title !== null, broken: rendered.broken,
      })
    }
    pagesByLanguage.set(lang, list)
  }

  const pageOf = (lang: string, slug: string) => pagesByLanguage.get(lang)?.find(page => page.slug === slug)
  const sectionTitle = (index: number, lang: string) => {
    const section = sections[index]
    if (section.landing) return pageOf(lang, slugOf(section.landing))?.label ?? null
    return section.title === null ? null : localize(section.title, lang)
  }
  for (const [lang, list] of pagesByLanguage) {
    for (const page of list) page.section = sectionTitle(bySource.get(page.file)!.section, lang)
  }

  function nav(lang: string): NavSection[] {
    return sections.map((section, index) => {
      const landing = section.landing ? pageOf(lang, slugOf(section.landing)) : undefined
      const items: NavItem[] = entries.filter(entry => entry.section === index && entry.file !== section.landing)
        .map(entry => pageOf(lang, entry.slug)!).map(page => ({ slug: page.slug, label: page.label, href: href(lang, page.slug) }))
      return { title: sectionTitle(index, lang), href: landing ? href(lang, landing.slug) : null, items }
    }).filter(section => section.items.length || section.href)
  }

  // Entries are already in reading order: home, then each section with its landing page first.
  function ordered(lang: string): NavItem[] {
    return entries.map(entry => pageOf(lang, entry.slug)!).map(page => ({ slug: page.slug, label: page.label, href: href(lang, page.slug) }))
  }

  return {
    config, root, languages, defaultLanguage, basePath, filesBase, href, nav,
    title: (lang: string) => localize(config.title, lang),
    description: (lang: string) => localize(config.description, lang),
    links: (lang: string) => (config.links ?? []).map(link => ({ label: localize(link.label, lang), href: link.href })),
    pages: (lang: string) => pagesByLanguage.get(lang) ?? [],
    page: pageOf,
    /** Every address as path segments under the base path. */
    routes: () => languages.flatMap(({ code }) => entries.map(entry =>
      [...(code === defaultLanguage ? [] : [code]), ...(entry.slug ? entry.slug.split('/') : [])])),
    /** The page for path segments under the base path, or null. */
    find(parts: string[]) {
      let segments = parts.map(part => { try { return decodeURIComponent(part) } catch { return part } })
      let lang = defaultLanguage
      if (others.includes(segments[0])) { lang = segments[0]; segments = segments.slice(1) }
      const page = pageOf(lang, segments.join('/'))
      return page ? { lang, page } : null
    },
    neighbors(page: Page) {
      const list = ordered(page.lang)
      const index = list.findIndex(item => item.slug === page.slug)
      return { previous: index > 0 ? list[index - 1] : undefined, next: index >= 0 ? list[index + 1] : undefined }
    },
    breadcrumbs(page: Page) {
      if (!page.slug) return []
      const crumbs: { label: string; href: string | null }[] = [{ label: localize(config.title, page.lang), href: href(page.lang, '') }]
      const section = sections[bySource.get(page.file)!.section]
      if (section.landing && section.landing !== page.file) crumbs.push({ label: page.section ?? '', href: href(page.lang, slugOf(section.landing)) })
      else if (!section.landing && page.section) crumbs.push({ label: page.section, href: null })
      crumbs.push({ label: page.label, href: null })
      return crumbs
    },
    translations: (page: Page) => languages.map(language => ({ ...language, href: href(language.code, page.slug), current: language.code === page.lang })),
    editHref: (page: Page) => config.editUrl ? config.editUrl.replace(/\/?$/, '/') + page.source : null,
    search: (lang: string): SearchEntry[] => (pagesByLanguage.get(lang) ?? []).map(page => ({
      href: href(lang, page.slug), title: page.title, section: page.section,
      headings: page.headings.map(({ id, text }) => ({ id, text })), text: page.text.slice(0, 20000),
    })),
    /** Links and images that point nowhere, for checks in tests or CI. */
    broken: () => [...pagesByLanguage.values()].flat().flatMap(page => page.broken.map(target => ({ lang: page.lang, source: page.source, target }))),
    /** A file under the root that may be served, or null. */
    asset(rel: string) {
      const clean = posix.normalize(rel)
      if (clean.startsWith('..') || posix.isAbsolute(clean) || clean.split('/').some(part => part.startsWith('.'))) return null
      const type = assetTypes[posix.extname(clean).toLowerCase()]
      return type && exists(clean) ? { file: path.join(root, clean), type } : null
    },
  }
}
