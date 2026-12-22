import assert from 'node:assert/strict'
import test from 'node:test'
import { loadLibrary, type SectionSpec } from '@wrightery/docs'

const languages = [{ code: 'en', label: 'English' }, { code: 'zh-CN', label: '中文' }]

test('the Community manual has no broken links and every page is translated', async () => {
  const docs = await loadLibrary({ root: 'docs', basePath: '/docs', title: 'Wrightery Community', languages })
  assert.deepEqual(docs.broken(), [])
  const english = docs.pages('en')
  assert.ok(english.length >= 10)
  for (const page of docs.pages('zh-CN')) assert.equal(page.contentLang, 'zh-CN', `${page.file} needs a Chinese translation`)
  assert.deepEqual(docs.nav('en').map(section => section.title), [null, 'Guides', 'Reference'])
  assert.deepEqual(docs.nav('zh-CN').map(section => section.title), [null, '使用指南', '参考'])
  assert.equal(docs.routes().length, english.length * 2)
  assert.equal(docs.find(['guides', 'agents'])?.page.title, 'Agent drafts')
  assert.equal(docs.find(['zh-CN', 'guides', 'agents'])?.page.title, 'Agent 草稿')
})

test('folder layout sets order, sections, addresses and reading order', async () => {
  const docs = await loadLibrary({ root: 'test/fixtures/docs', basePath: '/docs/', title: 'Fixture', languages })
  assert.deepEqual(docs.pages('en').map(page => page.slug), ['', 'first', 'folder', 'folder/second', 'third'])
  const nav = docs.nav('en')
  assert.deepEqual(nav.map(section => [section.title, section.href, section.items.map(item => item.slug)]), [
    [null, null, ['', 'first']],
    ['Folder', '/docs/folder', ['folder/second']],
    [null, null, ['third']],
  ])
  const second = docs.page('en', 'folder/second')!
  assert.deepEqual(docs.neighbors(second), {
    previous: { slug: 'folder', label: 'Folder', href: '/docs/folder' },
    next: { slug: 'third', label: 'Third', href: '/docs/third' },
  })
  assert.deepEqual(docs.breadcrumbs(second).map(crumb => crumb.label), ['Fixture', 'Folder', 'Second page'])
  const third = docs.page('en', 'third')!
  assert.equal(third.hasTitle, false)
  assert.equal(third.title, 'Third')
  assert.equal(docs.find(['_draft']), null)
  assert.equal(docs.find(['zh-CN', 'folder'])?.page.title, '文件夹')
})

test('rendering resolves links per language and refuses unsafe markup', async () => {
  const docs = await loadLibrary({ root: 'test/fixtures/docs', basePath: '/docs', title: 'Fixture', languages,
    editUrl: 'https://example.com/edit/docs' })
  const page = docs.page('en', 'first')!
  assert.ok(!page.html.includes('<script'))
  assert.ok(page.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(!/href="javascript:/i.test(page.html))
  assert.ok(!page.html.includes('note') && !page.html.includes('cell-focus') && !page.html.includes('&lt;!--'))
  assert.ok(page.html.includes('href="/docs/folder"'))
  assert.ok(page.html.includes('href="/docs/folder/second#details"'))
  assert.ok(page.html.includes('href="/api/version"'))
  assert.ok(page.html.includes('href="https://example.com" target="_blank" rel="noopener noreferrer"'))
  assert.ok(page.html.includes('src="/docs/files/_images/pic.svg"'))
  assert.ok(page.html.includes('class="wd-callout wd-callout-warning"'))
  assert.ok(page.html.includes('class="wd-mermaid"'))
  assert.ok(page.html.includes('<div class="wd-table"><table>'))
  assert.ok(page.html.includes('class="hljs-keyword"'))
  assert.deepEqual(page.headings.map(h => h.id), ['usage', 'usage-2'])
  assert.equal(page.description, 'Intro paragraph with a folder link and a page.')
  assert.deepEqual(docs.broken().map(item => item.target).sort(), ['../../secret.png', 'javascript:alert(1)', 'missing.md'])
  assert.equal(docs.editHref(page), 'https://example.com/edit/docs/01-first.md')

  // A translated page links to translated pages; an untranslated one falls back to English.
  assert.ok(docs.page('zh-CN', 'first')!.html.includes('href="/docs/zh-CN/folder/second"'))
  const fallback = docs.page('zh-CN', 'folder/second')!
  assert.equal(fallback.contentLang, 'en')
  assert.ok(fallback.html.includes('href="/docs/zh-CN/first"'))
  assert.deepEqual(docs.translations(page).map(t => t.href), ['/docs/first', '/docs/zh-CN/first'])
  // A translation's link to its own original switches language, and a language suffix names one.
  const chinese = docs.page('zh-CN', 'first')!.html
  assert.ok(chinese.includes('href="/docs/first">English</a>') && chinese.includes('href="/docs/zh-CN/first">中文</a>'))
  assert.ok(docs.page('en', 'third')!.html.includes('href="/docs/zh-CN/first"'))
})

test('files are served only from inside the folder, and search covers every page', async () => {
  const docs = await loadLibrary({ root: 'test/fixtures/docs', basePath: '/docs', title: 'Fixture', languages })
  assert.equal(docs.asset('_images/pic.svg')?.type, 'image/svg+xml')
  for (const path of ['../package.json', '../../.env.development.local', '.hidden/x.png', '01-first.md', '_images/missing.png'])
    assert.equal(docs.asset(path), null, path)
  const index = docs.search('en')
  assert.equal(index.length, 5)
  const first = index.find(entry => entry.href === '/docs/first')!
  assert.deepEqual(first.headings.map(h => h.text), ['Usage', 'Usage'])
  assert.ok(first.text.includes('Be careful with keys'))
  assert.ok(!first.text.includes('const x'))
})

test('explicit sections set labels and addresses, and reserved addresses are refused', async () => {
  const docs = await loadLibrary({
    root: 'test/fixtures/docs', title: { en: 'Book', 'zh-CN': '书' }, languages,
    sections: (): SectionSpec[] => [{ title: { en: 'Part one', 'zh-CN': '第一部分' }, pages: [{ file: 'index', label: { en: 'Contents', 'zh-CN': '目录' } },
      { file: '01-first', slug: 'chapter-01', label: { en: '01 · First' } }, '03-third'] }],
  })
  assert.deepEqual(docs.nav('zh-CN').map(section => [section.title, section.items.map(item => item.label)]), [
    [null, ['目录']], ['第一部分', ['01 · First', 'Third']],
  ])
  assert.equal(docs.href('en', 'chapter-01'), '/chapter-01')
  assert.equal(docs.find(['chapter-01'])?.page.file, '01-first')
  await assert.rejects(loadLibrary({ root: 'test/fixtures/docs', title: 'x', sections: [{ title: 'S', pages: [{ file: '03-third', slug: 'files' }] }] }), /reserved/)
  await assert.rejects(loadLibrary({ root: 'test/fixtures/docs', title: 'x', languages, sections: [{ title: 'S', pages: [{ file: '03-third', slug: 'zh-CN' }] }] }), /reserved/)
  await assert.rejects(loadLibrary({ root: 'test/fixtures/docs', title: 'x', sections: [{ title: 'S', pages: ['nope'] }] }), /not found/)
})
