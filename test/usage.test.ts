import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

// GET /api/v1/organizations/{orgId}/usage and …/usage/summary (API 07): the organization's own usage history, newest
// first and paged by the database, and its recent spend added up. Any member of the organization reads both.

function setup() {
  const f = fixture()
  Object.assign(f.rows.get(f.organizationId)!, { name: 'Ada’s studio', plan: 'starter', creditBalance: 900 })
  const api = host(() => openOrganization(f.organizationId, f.db))
  let n = 0
  const usage = (createdAt: string, fields: Record<string, unknown> = {}) => {
    const id = 'action-' + String(++n).padStart(3, '0')
    f.rows.set(id, { id, partitionKey: f.organizationId, organizationId: f.organizationId, entityName: 'CreditUsage', actionType: 1,
      actorUserId: f.members[n % 2].userId, status: 1, outcome: 1, credits: 10, usd: 0.01, creditsPerUsd: 1000,
      breakdown: [{ model: 'elevenlabs/scribe-v3', service: 3, usd: 0.01, credits: 10, seconds: 30 }], createdAt, updatedAt: createdAt, ...fields })
    return id
  }
  const path = (part = '', query = '') => '/v1/organizations/' + f.organizationId + '/usage' + part + query
  return { f, api, usage, path }
}

test("the organization's usage pages newest first, none skipped or repeated, for any of its members", async () => {
  const { f, api, usage, path } = setup()
  const ids = ['01', '02', '02', '02', '03'].map(at => usage(`2026-12-24T10:${at}:00.000Z`))
  const other = randomUUID()
  f.rows.set('elsewhere', { id: 'elsewhere', partitionKey: other, organizationId: other, entityName: 'CreditUsage', credits: 1,
    createdAt: '2026-12-24T11:00:00.000Z', updatedAt: '2026-12-24T11:00:00.000Z' })
  const seen: string[] = []
  let after: string | null = null
  do {
    const response = await client(api, f.members[1].token)(path('', '?limit=2' + (after ? '&after=' + encodeURIComponent(after) : '')))
    assert.equal(response.status, 200)
    const body = await response.json()
    seen.push(...body.usage.map((row: { id: string }) => row.id))
    after = body.next
  } while (after)
  assert.deepEqual(seen, [ids[4], ids[1], ids[2], ids[3], ids[0]])
  const first = await (await client(api, f.orgKey.token)(path())).json()
  assert.equal(first.usage.length, 5)
  assert.equal(first.usage[0].actorUserId, undefined, 'the history never names who did it')
  assert.deepEqual(Object.keys(first.usage[0]).sort(), ['actionType', 'breakdown', 'createdAt', 'credits', 'id', 'outcome', 'status', 'usd'])
})

test("another organization's usage is not found, and bad requests are refused", async () => {
  const { api, f, path } = setup()
  const read = client(api, f.members[0].token)
  assert.equal((await read('/v1/organizations/' + randomUUID() + '/usage')).status, 404)
  assert.equal((await read('/v1/organizations/' + randomUUID() + '/usage/summary')).status, 404)
  for (const [query, error] of [['?limit=101', 'invalid-limit'], ['?limit=0', 'invalid-limit'], ['?after=nope', 'invalid-after'], ['?cursor=x', 'invalid-request']]) {
    const response = await read(path('', query))
    assert.equal(response.status, 400, query)
    assert.equal((await response.json()).error, error, query)
  }
  assert.equal((await read(path('/summary', '?limit=5'))).status, 400)
  assert.equal((await read(path(), 'POST', {})).status, 405)
})

test('the summary adds up the latest actions by action, service, model and day, with the balance and its gauge', async () => {
  const { api, f, usage, path } = setup()
  usage('2026-12-23T09:00:00.000Z')
  usage('2026-12-24T09:00:00.000Z', { actionType: 2, credits: 30, usd: 0.03, breakdown: [
    { model: 'openai/gpt-5.5', service: 1, usd: 0.02, credits: 20, inputTokens: 900, outputTokens: 40, calls: 2 },
    { model: 'exa', service: 2, usd: 0.01, credits: 10, calls: 1 }] })
  usage('2026-12-24T10:00:00.000Z', { actionType: 0, credits: 0, usd: 0, status: -1, breakdown: undefined })
  const response = await client(api, f.members[0].token)(path('/summary'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual({ ...body, summary: undefined }, { organizationId: f.organizationId, name: 'Ada’s studio', plan: 'starter', balance: 900,
    poolTotal: 940, creditsPerUsd: 1000, summary: undefined })
  const { summary } = body
  assert.deepEqual([summary.credits, summary.count], [40, 3])
  assert.ok(Math.abs(summary.usd - 0.04) < 1e-12)
  assert.deepEqual(summary.byActionType.map((a: { actionType: number; credits: number }) => [a.actionType, a.credits]), [[2, 30], [1, 10], [0, 0]])
  assert.deepEqual(summary.byService.map((s: { service: number; credits: number }) => [s.service, s.credits]), [[1, 20], [2, 10], [3, 10]])
  // A retired model gets a name made from its ID; a catalog model the catalog's.
  assert.deepEqual(summary.byModel.map((m: { model: string; name: string; calls: number }) => [m.model, m.name, m.calls]),
    [['openai/gpt-5.5', 'Gpt 5.5', 2], ['elevenlabs/scribe-v3', 'ElevenLabs Scribe v3', 0], ['exa', 'Exa', 1]])
  assert.deepEqual(summary.byDay.map((d: { date: string; credits: number }) => [d.date, d.credits]), [['2026-12-23', 10], ['2026-12-24', 30]])
})
