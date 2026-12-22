# @wrightery/docs

A document library for Wrightery web apps. Put Markdown files in a folder and get a full documentation site: sidebar navigation, search, an "On this page" list, previous and next links, breadcrumbs, languages, code highlighting with copy buttons, callouts, tables, diagrams and pictures. Pages are rendered on the server and prerendered at build time.

## Use it in a Next.js app

```ts
// app/docs/docs.ts
import { createDocs } from '@wrightery/docs/next'

export const docs = createDocs({
  root: 'docs',
  basePath: '/docs',
  title: { en: 'My app', 'zh-CN': '我的应用' },
  languages: [{ code: 'en', label: 'English' }, { code: 'zh-CN', label: '中文' }],
  editUrl: 'https://github.com/org/repo/edit/main/docs/',
})
```

```ts
// app/docs/[[...slug]]/page.tsx
import { docs } from '../docs.ts'

export const dynamicParams = false
export const generateStaticParams = docs.generateStaticParams
export const generateMetadata = docs.generateMetadata
export default docs.Page
```

```ts
// app/docs/files/[...path]/route.ts — pictures, the search index and the diagram script
import { docs } from '../../docs.ts'

export const runtime = 'nodejs'
export const GET = docs.GET
```

```ts
// app/docs/layout.tsx
import '@wrightery/docs/styles.css'
export default function DocsLayout({ children }: { children: React.ReactNode }) { return children }
```

Install `mermaid` in the app to draw `mermaid` code blocks as diagrams. Without it they show their source.

## Writing pages

- Every `.md` file under the root is a page, and `index.md` at the top is the home page. A folder is a section, titled by its own `index.md`.
- A number prefix such as `02-` sets the order and is dropped from the address.
- The first `#` heading is the title. `##` and `###` headings make the page contents.
- A translation sits beside the original as `page.<code>.md`. A missing translation shows the default language with a notice.
- Link to pages by file (`[Setup](01-setup.md#install)`). Links follow the reader's language. Broken links are greyed out and listed by `library.broken()`.
- `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` and `[!CAUTION]` make callouts. Raw HTML is shown as text and HTML comments are dropped.
- Files and folders starting with `_` or `.` are not pages. Pictures can live in `_images/`.

Pass `sections` instead to list pages explicitly with their own addresses and labels, as a book does. `options.before` and `options.after` add content around a page, such as a video.

## Check a library

```ts
import { loadLibrary } from '@wrightery/docs'
const library = await loadLibrary({ root: 'docs', title: 'My app' })
console.log(library.broken())
```
