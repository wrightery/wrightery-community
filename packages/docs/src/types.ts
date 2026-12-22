/** Text in one language, or one entry per language code. */
export type Localized = string | Record<string, string>

export type Language = { code: string; label: string }

/** A page given explicitly: its Markdown file relative to the root, without `.md` or a language suffix. */
export type PageSpec = { file: string; slug?: string; label?: Localized }
export type SectionSpec = { title: Localized; pages: (string | PageSpec)[] }

export type DocsConfig = {
  /** Folder that holds the Markdown files, relative to the working directory or absolute. */
  root: string
  /** Name of the library, shown in the header and page titles. */
  title: Localized
  description?: Localized
  /** URL path the library is mounted at, such as `/docs`. Empty for the site root. */
  basePath?: string
  /** The first language is the default. Other languages use files named `page.<code>.md`. */
  languages?: Language[]
  /**
   * Explicit navigation. A function is called each time the library loads, so a list built from the
   * files stays current. Without it, every Markdown file under `root` is a page and every folder a section.
   */
  sections?: SectionSpec[] | (() => SectionSpec[] | Promise<SectionSpec[]>)
  /** The home page file, without `.md`. Defaults to `index` or `README`. */
  home?: string
  /** Base URL that the page's file path is appended to for an "Edit this page" link. */
  editUrl?: string
  /** Extra links in the header. */
  links?: { label: Localized; href: string }[]
}

export type Heading = { id: string; text: string; level: 2 | 3 }

export type Page = {
  /** URL slug without the language prefix. Empty for the home page. */
  slug: string
  /** Markdown file relative to the root, without `.md` or a language suffix. */
  file: string
  /** Language of the URL. */
  lang: string
  /** Language of the content: the URL's language, or the default when the page has no translation. */
  contentLang: string
  /** File actually rendered, relative to the root. */
  source: string
  title: string
  label: string
  description: string
  section: string | null
  headings: Heading[]
  html: string
  text: string
  minutes: number
  hasTitle: boolean
  broken: string[]
}

export type NavItem = { slug: string; label: string; href: string }
export type NavSection = { title: string | null; href: string | null; items: NavItem[] }

export type SearchEntry = { href: string; title: string; section: string | null; headings: { id: string; text: string }[]; text: string }
