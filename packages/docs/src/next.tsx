import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { ReactNode } from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadLibrary } from './library.ts'
import { DocsView } from './view.tsx'
import type { DocsConfig, Page } from './types.ts'

export type DocsOptions = {
  /** Reread the Markdown on every request, even in production, so edits show on refresh. */
  reload?: boolean
  /** Content shown above a page, such as a video. */
  before?: (page: Page) => ReactNode
  after?: (page: Page) => ReactNode
}

type PageProps = { params: Promise<{ slug?: string[] }> }
type FileProps = { params: Promise<{ path?: string[] }> }

function mermaidScript() {
  try {
    return createRequire(path.join(process.cwd(), 'package.json')).resolve('mermaid/dist/mermaid.min.js')
  } catch {
    return null
  }
}

/**
 * Everything a Next.js app needs to serve a document library:
 *
 * - `app/docs/[[...slug]]/page.tsx`: `export default docs.Page`, plus `generateStaticParams`,
 *   `generateMetadata` and `export const dynamicParams = false`
 * - `app/docs/files/[...path]/route.ts`: `export const GET = docs.GET` for images, search and diagrams
 *
 * Production builds read the Markdown once, unless `reload` is set. Development rereads it on every request.
 */
export function createDocs(config: DocsConfig, options: DocsOptions = {}) {
  let cached: ReturnType<typeof loadLibrary> | undefined
  const library = () => process.env.NODE_ENV === 'production' && !options.reload ? (cached ??= loadLibrary(config)) : loadLibrary(config)
  async function lookup(params: PageProps['params']) {
    const lib = await library()
    const { slug = [] } = await params
    return { lib, found: lib.find(slug) }
  }

  return {
    library,

    async generateStaticParams() {
      return (await library()).routes().map(slug => ({ slug }))
    },

    async generateMetadata({ params }: PageProps): Promise<Metadata> {
      const { lib, found } = await lookup(params)
      if (!found) return {}
      const site = lib.title(found.lang)
      const { page } = found
      return {
        title: page.slug ? `${page.title} · ${site}` : site,
        description: page.description || lib.description(found.lang) || undefined,
        alternates: { languages: Object.fromEntries(lib.translations(page).map(t => [t.code, t.href])) },
      }
    },

    async Page({ params }: PageProps) {
      const { lib, found } = await lookup(params)
      if (!found) notFound()
      const { page } = found
      return <DocsView library={lib} page={page} Link={Link} before={options.before?.(page)} after={options.after?.(page)} />
    },

    async GET(_request: Request, { params }: FileProps) {
      const lib = await library()
      const parts = (await params).path ?? []
      const name = parts.join('/')
      const search = /^search-([A-Za-z0-9-]+)\.json$/.exec(name)
      if (search && lib.languages.some(language => language.code === search[1])) {
        return Response.json(lib.search(search[1]), { headers: { 'Cache-Control': 'public, max-age=300' } })
      }
      if (name === 'mermaid.js') {
        const script = mermaidScript()
        if (!script) return new Response('Not found', { status: 404 })
        return new Response(new Uint8Array(await readFile(script)), {
          headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
        })
      }
      let rel = name
      try { rel = parts.map(part => decodeURIComponent(part)).join('/') } catch { return new Response('Not found', { status: 404 }) }
      const asset = lib.asset(rel)
      if (!asset) return new Response('Not found', { status: 404 })
      const headers: Record<string, string> = {
        'Content-Type': asset.type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff',
      }
      // An SVG opened directly must not run scripts.
      if (asset.type === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
      return new Response(new Uint8Array(await readFile(asset.file)), { headers })
    },
  }
}
