import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createApi, openOrganization } from '@wrightery/api'
import { fixture, remoteFixture, client } from '@wrightery/api/testing'

test('profile access is personal, credits belong to this installation and works filters are validated', async () => {
  const f = fixture()
  const org = f.organizationId
  const [alice, bob] = f.members
  const provider = 'clerk:example:https://issuer.example.org'
  const api = createApi(openOrganization(org, f.db, (_, p) => !p || p === provider ? 'example' : undefined))
  const get = client(api, alice.token)
  const app = client(api, f.orgKey.token)
  const path = '/v1/organizations/' + org
  const profile = path + '/members/' + alice.userId + '/profile'
  const row = f.rows.get(alice.userId)!
  Object.assign(row, { authProvider: provider, email: 'a@example.org', internal: 'hidden' })
  f.rows.get(org)!.creditBalance = 20.91234
  const result = (await (await get(profile)).json()).profile
  assert.equal(result.email, row.email)
  assert.equal(result.handle, '')
  assert.ok(!('internal' in result || 'authProvider' in result))
  assert.equal((await client(api, bob.token)(profile)).status, 404)
  assert.equal((await app(profile)).status, 404)
  row.isRootAdmin = true
  // The organization key acts as the organization's owner (owner, 2026-12-26): it reads a profile as a root admin.
  assert.equal((await app(profile)).status, 404)
  f.rows.get(f.ownerId)!.isRootAdmin = true
  assert.equal((await app(profile)).status, 200)
  assert.equal((await app(profile.replace(org, randomUUID()))).status, 404)
  for (const call of [app,get]) {
    assert.deepEqual(await (await call(path + '/credits')).json(), { organizationId: org, plan: 'free', balance: 20.91234 })
    assert.equal((await call('/v1/organizations/' + randomUUID() + '/credits')).status, 404)
    assert.equal((await call(path + '/credits', 'POST')).status, 405)
    for (const query of ['limit=201', 'limit=0', 'kinds=Secret', 'after=bad'])
      assert.equal((await call('/v1/works?' + query)).status, 400)
  }
  row.authProvider = 'other'
  assert.equal((await app(profile)).status, 404)
})

test('remote work pages isolate owners, break ties, filter before paging and omit bodies', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const org = f.organizationId
  const [owner, other] = f.members
  const get = client(createApi(openOrganization(org, f.db)), owner.token)
  const ids: string[] = []
  const stamp = '2026-01-01T00:00:00.000Z'
  t.after(async () => { await Promise.all(ids.map(id => f.db.data.item(id, org).delete())) })
  for (const fields of [
    { name: 'one', searchTitle: 'winter', searchContent: 'ocean', coverImageLight: 'cover', visibility: 1, publishAudience: 1 },
    { name: 'two', entityType: 'Book', visibility: 1, publishAudience: -1 },
    { name: 'three', entityName: 'Artifact', entityType: 'Document' },
    { name: 'older', updatedAt: '2025-01-01T00:00:00.000Z' },
    { createdBy: other.userId }, { organizationId: randomUUID() }, { garbageBinAt: stamp },
    { entityType: 'Document' }, { entityType: 'Secret' }, { entityName: 'Artifact' },
  ]) {
    const id = randomUUID()
    await f.db.data.items.create({ id, entityName: 'Context', entityType: 'Article', partitionKey: org,
      organizationId: org, createdBy: owner.userId, body: 'private', citations: ['private'], name: 'hidden',
      createdAt: stamp, updatedAt: stamp, ...fields })
    ids.push(id)
  }
  const read = async (query: string) => (await get('/v1/works?' + query)).json()
  const seen = []
  let after = ''
  do {
    const page = await read('limit=1&after=' + encodeURIComponent(after))
    assert.equal(page.works.length, 1)
    seen.push(page.works[0].id)
    after = page.next
    assert.ok(seen.length <= 4)
  } while (after)
  assert.deepEqual(seen, [...ids.slice(0,3).sort(), ids[3]])
  assert.equal((await read('entityTypes=Document')).works[0].id, ids[2])
  assert.equal((await read('kinds=Book')).works[0].audience, -1)
  const { works } = await read('q=Winter%20ocean')
  assert.equal(works.length, 1)
  assert.equal(works[0].entityName, 'Context')
  assert.equal(works[0].entityType, 'Article')
  assert.ok(!('kind' in works[0]))
  assert.equal(works[0].id, ids[0])
  assert.equal(works[0].audience, 1)
  assert.deepEqual(works[0].cover, { light: 'cover', dark: 'cover' })
  assert.ok(!('body' in works[0] || 'citations' in works[0]))
  assert.deepEqual(await read('q=ocean%20missing'), { works: [], next: null })
})
