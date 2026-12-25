import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization, type Database } from '@wrightery/api'
import { fixture, remoteFixture } from '@wrightery/api/testing'
import { excerpt, ordered, sanitize, sections } from '../packages/api/dist/published.js'

type F = ReturnType<typeof fixture>
const site = (f: F, domains = ['example.org']) => f.rows.set('setting-web-sites', { id: 'setting-web-sites',
  entityName: 'Setting', entityType: 'WebSites', partitionKey: f.organizationId, organizationId: f.organizationId,
  value: { domains } })
function reader(f: F, db: Database = f.db) {
  const api = createApi(openOrganization(f.organizationId, db))
  return (path: string, token = f.orgKey.token) => api(new Request('http://localhost/api/published/' + path,
    { headers: { authorization: 'Bearer ' + token } }))
}
const allow = (org: string) => { process.env.ORGANIZATION_IDS_FOR_PUBLISH = org; return () => { delete process.env.ORGANIZATION_IDS_FOR_PUBLISH } }

test('a published work needs the site organization key, an allowed publisher and a registered site', async t => {
  const f = fixture()
  const get = reader(f)
  const id = randomUUID()
  f.rows.set(id, { id, entityName: 'Context', entityType: 'Article', partitionKey: f.organizationId,
    organizationId: f.organizationId, visibility: 1, publishAudience: 1, webSites: ['example.org'], name: 'A' })
  assert.equal((await get(id + '?site=example.org', f.members[0].token)).status, 401)
  assert.equal((await get(id + '?site=example.org')).status, 404)
  t.after(allow(f.organizationId))
  assert.equal((await get(id + '?site=example.org')).status, 404)
  site(f)
  assert.equal((await get(id + '?site=other.org')).status, 404)
  assert.equal((await get(id + '?site=example.org&organization=' + randomUUID())).status, 404)
  assert.equal((await get('Not%20a%20slug?site=example.org')).status, 404)
  assert.equal((await get('%E0%A4%A?site=example.org')).status, 404)
})

test('a picture redirects to a short signed address only for a work the site shows', async t => {
  const f = fixture()
  const asked: [string, number][] = []
  const db = { ...f.db, sourceFiles: { readUrl: async (path: string, seconds: number) => {
    asked.push([path, seconds]); return 'https://blob.example/' + path + '?sig' } } } as unknown as Database
  const get = reader(f, db)
  const org = f.organizationId
  const work = { entityName: 'Context', entityType: 'Book', partitionKey: org, organizationId: org, visibility: 1,
    publishAudience: 1, webSites: ['example.org'] }
  const id = randomUUID(); const draft = randomUUID(); const internal = randomUUID()
  f.rows.set(id, { id, ...work })
  f.rows.set(draft, { id: draft, ...work, visibility: -1 })
  f.rows.set(internal, { id: internal, ...work, publishAudience: -1 })
  t.after(allow(org))
  site(f)
  const file = randomUUID() + '.png'
  const ok = await get(`${id}/images/${file}?site=example.org`)
  assert.equal(ok.status, 302)
  assert.equal(ok.headers.get('location'), `https://blob.example/${org}/context/${id}/content/${file}?sig`)
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=1800')
  assert.deepEqual(asked, [[`${org}/context/${id}/content/${file}`, 3600]])
  for (const path of [`${draft}/images/${file}`, `${internal}/images/${file}`, `${id}/images/../secret.png`,
      `${id}/images/notes.txt`, `slug/images/${file}`])
    assert.equal((await get(path + '?site=example.org')).status, 404, path)
  assert.equal((await reader(f)(`${id}/images/${file}?site=example.org`)).status, 503)
})

test('bodies keep only the editor vocabulary; order and contents follow the outline', () => {
  const html = sanitize('<p onclick="x()">Hi <a href="javascript:alert(1)">x</a> <a href="https://a.b">y</a></p>' +
    '<script>bad()</script><img src="/api/context/c/content-image/f.png"><img src="https://x/y.png"><sup data-cite="c7"></sup>' +
    '<iframe src="https://evil.example/x"></iframe><p style="color:#fff;position:fixed">z</p>')
  assert.ok(!html.includes('onclick') && !html.includes('script') && !html.includes('javascript') && !html.includes('evil'))
  assert.match(html, /<a href="https:\/\/a\.b" target="_blank" rel="noopener noreferrer nofollow">y<\/a>/)
  assert.match(html, /src="\/api\/context\/c\/content-image\/f\.png" decoding="async" loading="eager"/)
  assert.match(html, /src="https:\/\/x\/y\.png" decoding="async" loading="lazy"/)
  assert.match(html, /<sup data-cite="c7"><\/sup>/)
  assert.match(html, /<p style="color:#fff">z<\/p>/)
  const rows = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, chapterIndex: 4 - i, title: id.toUpperCase(), content: '<p>x</p>' }))
  const outline = [{ type: 'chapter' as const, id: 'b' }, { type: 'group' as const, id: 'g', title: 'Part', translations: { fr: 'Partie' }, chapterIds: ['c', 'gone'] }, { type: 'chapter' as const, id: 'a' }]
  assert.deepEqual(ordered(rows, outline).map(r => r.id), ['b', 'c', 'a', 'd'])
  assert.deepEqual(ordered(rows, undefined).map(r => r.id), ['d', 'c', 'b', 'a'])
  const chapters = ordered(rows, outline).map(r => ({ id: r.id }) as Parameters<typeof sections>[1][number])
  assert.deepEqual(sections(outline, chapters, 'fr', 'en').map(s => [s.id, s.title, s.chapters.map(c => c.id)]),
    [['root-b', null, ['b']], ['g', 'Partie', ['c']], ['root-a', null, ['a', 'd']]])
  const long = '<p>' + 'word '.repeat(200) + '</p><p>second</p>'
  const text = excerpt([{ id: 'p', content: long }], undefined, 'en')!
  assert.ok(text.endsWith('…') && text.length <= 601 && !text.includes('<'))
  assert.equal(excerpt([{ id: 'p', content: '<p>One</p><p>Two &amp; three</p>' }], undefined, 'en'), 'One\nTwo & three')
  assert.equal(excerpt([], undefined, 'en'), undefined)
})

test('development Cosmos returns one shown work in the asked language with its byline and plans', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const org = f.organizationId
  const ids: string[] = []
  t.after(allow(org))
  t.after(async () => { await Promise.all(ids.map(id => f.db.data.item(id, org).delete())) })
  site(f)
  f.rows.set('setting-subscriptions', { id: 'setting-subscriptions', entityName: 'Setting', entityType: 'Subscriptions',
    partitionKey: org, organizationId: org, value: { names: ['Paid', 'Gold'] } })
  Object.assign(f.rows.get(org)!, { name: 'Acme Press' })
  Object.assign(f.rows.get(f.members[0].userId)!, { displayName: 'Ada Writer', tagline: 'Editor', avatar: 'http://not-https/x.png', email: 'ada@example.org' })
  const insert = async (fields: Record<string, unknown>) => {
    const id = randomUUID()
    await f.db.data.items.create({ id, partitionKey: org, organizationId: org, ...fields })
    ids.push(id)
    return id
  }
  const work = { entityName: 'Context', entityType: 'Book', name: 'Winter', visibility: 1, publishAudience: 1,
    webSites: ['example.org'], mainLanguage: 'en', updatedAt: '2026-01-01T00:00:00.000Z', createdBy: f.members[0].userId }
  const book = await insert({ ...work, slug: 'winter-book', publishedAt: '2026-01-02T00:00:00.000Z',
    subscriptions: ['gold', 'Retired'], coverImageLight: '/api/context/x/content-image/l.png', coverImageDark: 'https://d',
    coverImageThemed: -1, headerImageLight: 'https://h', citations: { c7: { title: 'Source' } }, showSiteHeader: 1 })
  // An older work that once shared the slug: the most recently published wins.
  await insert({ ...work, slug: 'winter-book', publishedAt: '2025-01-01T00:00:00.000Z', name: 'Old' })
  for (const hidden of [{ visibility: -1 }, { visibility: 'public' }, { publishAudience: -1 }, { webSites: ['other.org'] },
      { garbageBinAt: '2026-01-01' }, { entityType: 'Secret' }])
    await insert({ ...work, slug: 'hidden-' + ids.length, ...hidden })
  const chapter = { entityName: 'Chapter', ownerEntityName: 'Book', ownerId: book }
  const intro = await insert({ ...chapter, chapterIndex: 2, title: 'Intro', updatedAt: '2026-01-05T00:00:00.000Z',
    content: '<p></p><h1>The real title</h1><p>Hello <script>x</script>world</p>',
    translations: { fr: { title: 'Introduction', content: '<p>Bonjour</p>' } }, headerImageLight: 'https://ch' })
  const second = await insert({ ...chapter, chapterIndex: 1, title: 'Second', content: '<p>More</p>' })
  await insert({ ...chapter, chapterIndex: 3, title: 'Binned', content: 'x', garbageBinAt: '2026-01-01' })
  await f.db.data.item(book, org).patch([{ op: 'add', path: '/outline', value: [{ type: 'chapter', id: intro },
    { type: 'group', id: 'g1', title: 'Part one', chapterIds: [second] }] }])
  const get = reader(f)
  const res = await get('winter-book?site=example.org&lang=fr')
  assert.equal(res.status, 200)
  const piece = await res.json()
  assert.equal(piece.id, book)
  assert.equal(piece.kind, 'Book')
  assert.equal(piece.language, 'fr')
  assert.deepEqual(piece.languages, ['en', 'fr'])
  assert.deepEqual(piece.chapters.map((c: { id: string }) => c.id), [intro, second])
  assert.equal(piece.chapters[0].title, 'Introduction')
  assert.equal(piece.chapters[0].html, '<p>Bonjour</p>')
  assert.equal(piece.chapters[0].providesHeading, -1)
  assert.equal(piece.chapters[0].headerImageLight, 'https://ch')
  assert.equal(piece.updatedAt, '2026-01-05T00:00:00.000Z')
  assert.deepEqual(piece.sections.map((s: { id: string; title: string | null }) => [s.id, s.title]), [['root-' + intro, null], ['g1', 'Part one']])
  assert.equal(piece.coverImageLight, '/api/context/x/content-image/l.png')
  assert.equal(piece.coverImageDark, undefined)
  assert.equal(piece.headerImageLight, 'https://h')
  assert.equal(piece.audience, 1)
  assert.equal(piece.showSiteHeader, 1)
  assert.equal(piece.showSiteFooter, undefined)
  assert.equal(piece.publisherName, 'Acme Press')
  assert.deepEqual(piece.author, { kind: 'User', name: 'Ada Writer', tagline: 'Editor' })
  assert.deepEqual(piece.subscriptions, ['Gold'])
  assert.deepEqual(piece.citations, { c7: { title: 'Source' } })
  assert.ok(!('visibility' in piece) && !('webSites' in piece) && !('createdBy' in piece))
  const english = await (await get(book + '?site=example.org&lang=de')).json()
  assert.equal(english.language, 'en')
  assert.equal(english.chapters[0].providesHeading, 1)
  assert.equal(english.chapters[0].headingText, 'The real title')
  assert.equal(english.chapters[0].bodyHtml, '<p>Hello world</p>')
  assert.equal(english.displayTitle, 'Winter')
  for (const id of ids.slice(2, 8)) assert.equal((await get(id + '?site=example.org')).status, 404, id)
  assert.equal((await get('hidden-2?site=example.org')).status, 404)
  const post = await insert({ ...work, entityType: 'Post', name: 'Note', publishedAt: '2026-01-03T00:00:00.000Z' })
  await insert({ entityName: 'Chapter', ownerEntityName: 'Post', ownerId: post, content: '<h2>Hi</h2><p>Opening line</p>' })
  const read = await (await get(post + '?site=example.org')).json()
  assert.equal(read.kind, 'Article')
  assert.equal(read.displayTitle, 'Note')
  const api = createApi(openOrganization(org, f.db))
  const list = await (await api(new Request('http://localhost/api/published?page=1&site=example.org&kinds=Post',
    { headers: { authorization: 'Bearer ' + f.orgKey.token } }))).json()
  assert.deepEqual(list.pieces.map((p: { key: string; excerpt?: string }) => [p.key, p.excerpt]), [[post, 'Hi\nOpening line']])
})
