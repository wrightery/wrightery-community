import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { fixture, remoteFixture } from '@wrightery/api/testing'

function reader(f: ReturnType<typeof fixture>) {
  const api = createApi(openOrganization(f.organizationId, f.db))
  return (params = '', token = f.orgKey.token) => api(new Request('http://localhost/api/published?page=1&site=example.org' + params,
    { headers: { authorization: 'Bearer ' + token } }))
}

test('public library requires an organization credential, allowed publisher and current site', async () => {
  const f = fixture()
  const get = reader(f)
  assert.equal((await get('', f.members[0].token)).status, 401)
  assert.equal((await get('&organization=' + randomUUID())).status, 404)
  assert.deepEqual((await (await get()).json()).pieces, [])
  process.env.ORGANIZATION_IDS_FOR_PUBLISH = f.organizationId
  try {
    assert.deepEqual((await (await get()).json()).pieces, [])
    f.rows.set('setting-web-sites', { id: 'setting-web-sites', entityName: 'Setting', entityType: 'WebSites',
      partitionKey: f.organizationId, organizationId: randomUUID(), value: { domains: ['example.org'] } })
    assert.deepEqual((await (await get()).json()).pieces, [])
  } finally { delete process.env.ORGANIZATION_IDS_FOR_PUBLISH }
})

test('development Cosmos filters public cards before paging and counting', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const org = f.organizationId
  process.env.ORGANIZATION_IDS_FOR_PUBLISH = org
  const ids: string[] = []
  t.after(async () => {
    delete process.env.ORGANIZATION_IDS_FOR_PUBLISH
    await Promise.all(ids.map(id => f.db.data.item(id, org).delete()))
  })
  f.rows.set('setting-web-sites', { id: 'setting-web-sites', entityName: 'Setting', entityType: 'WebSites',
    partitionKey: org, organizationId: org, value: { domains: ['example.org'] } })
  for (const fields of [{ slug: 'public' }, { entityType: 'Book', subscriptions: ['Paid'] }, { visibility: -1 }, { visibility: 'public' },
      { publishAudience: -1 }, { publishAudience: 0 }, { webSites: ['other.org'] }, { organizationId: randomUUID() },
      { garbageBinAt: '2026-01-01' }, { entityType: 'Secret' }]) {
    const id = randomUUID()
    await f.db.data.items.create({ id, entityName: 'Context', entityType: 'Article', partitionKey: org, organizationId: org,
      webSites: ['example.org'], name: 'Test', body: 'hidden', visibility: 1, publishAudience: 1,
      publishedAt: new Date(Date.UTC(2026,0,1,0,0,ids.length)).toISOString(), ...fields })
    ids.push(id)
  }
  const get = reader(f)
  const page = await (await get('&pageSize=1')).json()
  assert.equal(page.hasMore,true)
  assert.deepEqual(page.kinds,['Book','Article'])
  assert.equal(page.pieces[0].kind,'Book')
  assert.equal(page.pieces[0].audience,1)
  assert.ok(!('body' in page.pieces[0]))
  assert.deepEqual(await (await get('&count=1')).json(),{ count: 2 })
  const open = await (await get('&subscriptions=')).json()
  assert.deepEqual(open.pieces.map((p: { key: string }) => p.key), ['public'])
  assert.deepEqual(open.kinds,['Article'])
})

test('ranked results and chapter references require a visible matching parent', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const org = f.organizationId
  process.env.ORGANIZATION_IDS_FOR_PUBLISH = org
  const ids: string[] = []
  t.after(async () => {
    delete process.env.ORGANIZATION_IDS_FOR_PUBLISH
    await Promise.all(ids.map(id => f.db.data.item(id, org).delete()))
  })
  f.rows.set('setting-web-sites', { id: 'setting-web-sites', entityName: 'Setting', entityType: 'WebSites',
    partitionKey: org, organizationId: org, value: { domains: ['example.org'] } })
  const insert = async (fields: object) => {
    const id = randomUUID()
    await f.db.data.items.create({ id, partitionKey: org, organizationId: org, ...fields })
    ids.push(id)
    return id
  }
  const record = { entityName: 'Context', entityType: 'Book', name: 'Visible', visibility: 1,
    publishAudience: 1, webSites: ['example.org'], publishedAt: new Date().toISOString() }
  const book = await insert(record)
  const hidden = await insert({ ...record, publishAudience: -1 })
  const gated = await insert({ ...record, subscriptions: ['Paid'] })
  const direct = await insert({ ...record, entityType: 'Article', searchTitle: 'winter ocean' })
  const chapter = { entityName: 'Chapter', ownerId: book, ownerEntityName: 'Book', searchContent: 'winter ocean' }
  const second = await insert({ ...chapter, chapterIndex: 2, title: 'Second' })
  const first = await insert({ ...chapter, chapterIndex: 1, searchContent: 'desert' })
  await insert({ ...chapter, garbageBinAt: record.publishedAt })
  await insert({ ...chapter, ownerId: hidden })
  await insert({ ...chapter, ownerId: gated })
  const get = reader(f)
  const page = await (await get('&subscriptions=&q=Winter%20OCEAN')).json()
  assert.equal(page.pageSize,2)
  assert.equal(page.pieces[0].key,direct)
  assert.equal(page.pieces[1].key,book)
  assert.deepEqual(page.pieces[1].match,{ chapterId: second, chapterTitle: 'Second' })
  const sitemap = await (await get('&subscriptions=&chapters=1&kinds=Book')).json()
  assert.deepEqual(sitemap.kinds,[])
  assert.equal(sitemap.pieces.length,1)
  assert.deepEqual(sitemap.pieces[0].chapters,[{ id: first },{ id: second }])
  assert.deepEqual((await (await get('&q=I')).json()).pieces,[])
})
