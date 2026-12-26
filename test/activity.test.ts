import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

// GET /api/v1/users/{id}/activity (API 07): what a member did that used credits, newest first by when it began, a page
// at a time from the database. Their own, or anyone's for the organization's owner and its Admins.

function setup() {
  const f = fixture()
  const api = host(() => openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members
  let n = 0
  const usage = (actorUserId: string, createdAt: string, fields: Record<string, unknown> = {}) => {
    const id = 'action-' + String(++n).padStart(3, '0')
    f.rows.set(id, { id, partitionKey: f.organizationId, organizationId: f.organizationId, entityName: 'CreditUsage', actionType: 1,
      actorUserId, status: 1, outcome: 1, credits: n, usd: n / 1000, creditsPerUsd: 1000,
      breakdown: [{ model: 'elevenlabs/scribe-v3', service: 3, usd: n / 1000, credits: n, seconds: 5 }],
      createdAt, createdBy: actorUserId, updatedAt: '2026-12-24T23:00:00.000Z', updatedBy: actorUserId, _etag: 'v' + n, ...fields })
    return id
  }
  const path = (userId: string, query = '') => '/v1/users/' + userId + '/activity' + query
  return { f, api, alice, bob, usage, path }
}

test("a member's activity pages newest first by when each action began, none skipped or repeated", async () => {
  const { f, api, alice, bob, usage, path } = setup()
  const ids: string[] = []
  // 7 actions, three of them begun at the same instant, each changed later in another order.
  for (const at of ['01', '02', '03', '03', '03', '04', '05']) ids.push(usage(alice.userId, `2026-12-24T10:${at}:00.000Z`))
  f.rows.get(ids[0])!.updatedAt = '2026-12-25T00:00:00.000Z'
  usage(bob.userId, '2026-12-24T10:06:00.000Z')
  f.rows.set('not-usage', { id: 'not-usage', partitionKey: f.organizationId, organizationId: f.organizationId, entityName: 'Work',
    actorUserId: alice.userId, createdAt: '2026-12-24T11:00:00.000Z', updatedAt: '2026-12-24T11:00:00.000Z' })
  const other = randomUUID()
  f.rows.set('elsewhere', { id: 'elsewhere', partitionKey: other, organizationId: other, entityName: 'CreditUsage',
    actorUserId: alice.userId, createdAt: '2026-12-24T12:00:00.000Z', updatedAt: '2026-12-24T12:00:00.000Z' })

  const read = client(api, alice.token)
  const seen: string[] = []
  let after: string | null = null
  for (let page = 0; page < 5; page++) {
    const response = await read(path(alice.userId, '?limit=2' + (after ? '&after=' + encodeURIComponent(after) : '')))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control')!, /no-store/)
    const body = await response.json()
    seen.push(...body.activity.map((row: { id: string }) => row.id))
    after = body.next
    if (!after) break
  }
  const newestFirst = [...ids].sort((a, b) => {
    const [x, y] = [f.rows.get(a)!, f.rows.get(b)!]
    return x.createdAt === y.createdAt ? (a < b ? -1 : 1) : (x.createdAt as string) > (y.createdAt as string) ? -1 : 1
  })
  assert.deepEqual(seen, newestFirst)

  const first = await (await read(path(alice.userId))).json()
  assert.equal(first.next, null)
  assert.equal(first.activity.length, 7)
  assert.deepEqual(first.activity[0], { id: ids[6], actionType: 1, status: 1, outcome: 1, credits: 7, usd: 0.007,
    breakdown: [{ model: 'elevenlabs/scribe-v3', service: 3, usd: 0.007, credits: 7, seconds: 5 }], createdAt: '2026-12-24T10:05:00.000Z' })
})

test("a member reads only their own activity; the organization's owner and its Admins read anyone's", async () => {
  const { f, api, alice, bob, usage, path } = setup()
  usage(bob.userId, '2026-12-24T10:00:00.000Z')
  const asAlice = client(api, alice.token)
  const refused = await asAlice(path(bob.userId))
  assert.equal(refused.status, 403)
  assert.deepEqual(await refused.json(), { error: 'forbidden' })
  assert.equal((await asAlice(path(alice.userId))).status, 200)
  // The organization key acts as the organization's owner (owner, 2026-12-26), who reads anyone's.
  assert.equal((await client(api, f.orgKey.token)(path(bob.userId))).status, 200)

  f.rows.get(alice.userId)!.isRootAdmin = true
  const admin = await (await asAlice(path(bob.userId))).json()
  assert.equal(admin.activity.length, 1)
  assert.equal((await client(api, f.orgKey.token)(path(bob.userId))).status, 200)
  delete f.rows.get(alice.userId)!.isRootAdmin

  f.rows.get(f.organizationId)!.ownedBy = alice.userId
  assert.equal((await asAlice(path(bob.userId))).status, 200)
})

test('bad requests are refused before the database is read', async () => {
  const { f, api, alice, path } = setup()
  const read = client(api, alice.token)
  const queried: string[] = []
  const query = f.db.data.items.query.bind(f.db.data.items)
  f.db.data.items.query = ((spec: { query: string }, options: unknown) => {
    queried.push(spec.query)
    return query(spec as never, options as never)
  }) as typeof f.db.data.items.query
  const cases: [string, number, string?][] = [
    [path(alice.userId, '?limit=51'), 400, 'invalid-limit'], [path(alice.userId, '?limit=0'), 400, 'invalid-limit'],
    [path(alice.userId, '?limit=x'), 400, 'invalid-limit'], [path(alice.userId, '?after=nope'), 400, 'invalid-after'],
    [path(alice.userId, '?after=2026-12-24T10:00:00.000Z'), 400, 'invalid-after'],
    [path(alice.userId, '?q=x'), 400, 'invalid-request'], [path(alice.userId, '?limit=1&limit=2'), 400, 'invalid-request'],
    [path('not-a-uuid'), 404, 'not-found'],
  ]
  for (const [url, status, error] of cases) {
    const response = await read(url)
    assert.equal(response.status, status, url)
    assert.equal((await response.json()).error, error, url)
  }
  const post = await read(path(alice.userId), 'POST', {})
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
  assert.deepEqual(queried.filter(q => q.includes('CreditUsage')), [])
})

test('a dictation shows in its member’s activity with what it really cost, and a failed one says so', async () => {
  const { f, api, alice, path } = setup()
  Object.assign(f.rows.get(f.organizationId)!, { creditBalance: 100, _etag: 'v0' })
  let fail = false
  f.db.gateway = { url: 'https://gateway.example/api/v1', key: 'k', fetch: (async () => fail
    ? Response.json({ error: { message: 'bad audio' }, usage: { cost: 0.0002 } }, { status: 400 })
    : Response.json({ text: 'My idea is a book.', usage: { seconds: 6, cost: 0.000328 } })) as typeof fetch }
  const dictate = () => api(new Request('http://localhost/api/v1/dictation', { method: 'POST', body: new Uint8Array([26, 69, 223, 163]),
    headers: { authorization: 'Bearer ' + alice.token, 'content-type': 'audio/webm' } }))
  assert.equal((await dictate()).status, 200)
  fail = true
  assert.equal((await dictate()).status, 502)

  const { activity } = await (await client(api, alice.token)(path(alice.userId))).json()
  assert.equal(activity.length, 2)
  const [failed, done] = activity.toSorted((a: { outcome: number }, b: { outcome: number }) => a.outcome - b.outcome)
  assert.deepEqual([done.actionType, done.status, done.outcome], [1, 1, 1])
  assert.ok(Math.abs(done.credits - 0.328) < 1e-9 && Math.abs(done.usd - 0.000328) < 1e-12)
  assert.deepEqual(done.breakdown.map((b: { model: string; seconds: number }) => [b.model, b.seconds]), [['elevenlabs/scribe-v3', 6]])
  assert.deepEqual([failed.status, failed.outcome], [1, -1])
  assert.ok(Math.abs(failed.credits - 0.2) < 1e-9)
})
