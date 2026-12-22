import type { ElementType, ReactNode } from 'react'
import type { Library } from './library.ts'
import type { Page } from './types.ts'
import { labelsFor } from './labels.ts'
import { Enhancements, MenuButton, Search } from './client.tsx'

export type DocsViewProps = {
  library: Library
  page: Page
  /** Link component for pages in the library, such as Next.js `Link`. Defaults to `<a>`. */
  Link?: ElementType
  /** Shown above the page content, for example a video for the page. */
  before?: ReactNode
  after?: ReactNode
}

/** The full document library page: header, navigation, content, contents list and page links. */
export function DocsView({ library, page, Link = 'a', before, after }: DocsViewProps) {
  const A = Link
  const lang = page.lang
  const labels = labelsFor(lang)
  const { previous, next } = library.neighbors(page)
  const crumbs = library.breadcrumbs(page)
  const edit = library.editHref(page)
  const translations = library.translations(page)
  const shown = library.languages.find(language => language.code === page.contentLang)?.label ?? page.contentLang
  return (
    <div className="wd" lang={lang} data-wd-root="">
      <header className="wd-header">
        <MenuButton label={labels.menu} />
        <A href={library.href(lang, '')} className="wd-brand">{library.title(lang)}</A>
        <Search indexUrl={`${library.filesBase}/search-${lang}.json`} placeholder={labels.search} empty={labels.noResults} />
        <nav className="wd-header-links">
          {library.links(lang).map(link => <a key={link.href} href={link.href}>{link.label}</a>)}
          {translations.length > 1 && (
            <span className="wd-languages">
              {translations.map(t => t.current
                ? <span key={t.code} aria-current="true">{t.label}</span>
                : <A key={t.code} href={t.href} hrefLang={t.code} lang={t.code}>{t.label}</A>)}
            </span>
          )}
        </nav>
      </header>
      <div className="wd-layout">
        <aside className="wd-sidebar">
          <nav aria-label={labels.menu}>
            {library.nav(lang).map((section, index) => (
              <div className="wd-nav-section" key={index}>
                {section.title && (section.href
                  ? <A href={section.href} className="wd-nav-title" aria-current={section.href === library.href(lang, page.slug) ? 'page' : undefined}>{section.title}</A>
                  : <p className="wd-nav-title">{section.title}</p>)}
                <ul>
                  {section.items.map(item => (
                    <li key={item.slug}>
                      <A href={item.href} aria-current={item.slug === page.slug ? 'page' : undefined}>{item.label}</A>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>
        <main className="wd-main">
          {crumbs.length > 0 && (
            <nav className="wd-breadcrumbs" aria-label="Breadcrumb">
              <ol>
                {crumbs.map((crumb, index) => (
                  <li key={index}>{crumb.href ? <A href={crumb.href}>{crumb.label}</A> : <span>{crumb.label}</span>}</li>
                ))}
              </ol>
            </nav>
          )}
          {page.contentLang !== lang && <p className="wd-notice">{labels.untranslated.replace('{language}', shown)}</p>}
          {!page.hasTitle && <h1 className="wd-title">{page.title}</h1>}
          {before}
          <article className="wd-content" lang={page.contentLang} dangerouslySetInnerHTML={{ __html: page.html }} />
          {after}
          <footer className="wd-page-footer">
            <div className="wd-page-meta">
              <span>{labels.minutes.replace('{n}', String(page.minutes))}</span>
              {edit && <a href={edit} target="_blank" rel="noopener noreferrer">{labels.edit}</a>}
            </div>
            {(previous || next) && (
              <nav className="wd-pager">
                {previous ? <A className="wd-pager-previous" href={previous.href}><small>{labels.previous}</small><span>{previous.label}</span></A> : <span />}
                {next ? <A className="wd-pager-next" href={next.href}><small>{labels.next}</small><span>{next.label}</span></A> : <span />}
              </nav>
            )}
          </footer>
        </main>
        <aside className="wd-toc">
          {page.headings.length > 0 && (
            <nav aria-label={labels.onThisPage}>
              <p className="wd-toc-title">{labels.onThisPage}</p>
              <ul>
                {page.headings.map(heading => (
                  <li key={heading.id} className={heading.level === 3 ? 'wd-toc-sub' : undefined}>
                    <a href={'#' + heading.id} data-wd-toc={heading.id}>{heading.text}</a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </aside>
      </div>
      <Enhancements page={lang + ':' + page.slug} filesBase={library.filesBase} copy={labels.copy} copied={labels.copied} />
    </div>
  )
}
