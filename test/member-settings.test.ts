import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

type Option = { model: string, name: string, maker: string, summary: string, points?: string[], usdPerMinute?: number }
type View = { settings: { models: Record<string, string> }, useCases: { key: string, defaultModel: string, options: Option[] }[],
  creditsPerUsd: number }
const own = (userId: string) => 'member-model-settings-' + userId

function setup() {
  const f = fixture()
  const api = host(() => openOrganization(f.organizationId, f.db))
  const [first, second] = f.members.map(member => client(api, member.token))
  return { f, api, first, second, app: client(api, f.orgKey.token) }
}
const organizationChooses = (f: ReturnType<typeof fixture>, models: Record<string, string>) =>
  f.rows.set('model-settings', { id: 'model-settings', partitionKey: f.organizationId, entityName: 'Setting',
    entityType: 'ModelSettings', models, _etag: 'v0' })

test('a member reads only the use cases a person may choose, with the organization model as the default', async () => {
  const { f, first } = setup()
  const response = await first('/settings')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  const view: View = await response.json()
  assert.deepEqual(view.settings.models, {})
  assert.deepEqual(view.useCases.map(u => u.key), ['dictation', 'webSearch'])
  assert.equal(view.creditsPerUsd, 1000)
  const [dictation] = view.useCases
  assert.equal(dictation.defaultModel, 'elevenlabs/scribe-v3')
  assert.equal(dictation.options.length, 5)
  assert.ok(dictation.options.every(o => o.name && o.maker && o.summary && o.points?.length && o.usdPerMinute))
  assert.ok(dictation.options.every(o => o.points!.some(point => point.startsWith('Chinese with English words mixed in:'))))
  organizationChooses(f, { dictation: 'qwen/qwen-audio-3.1-asr-flash' })
  const after: View = await (await first('/settings')).json()
  assert.equal(after.useCases[0].defaultModel, 'qwen/qwen-audio-3.1-asr-flash')
  assert.deepEqual(after.settings.models, {}, "the organization's choice is not the person's")
})

test('only a member key has settings of its own; queries and other methods are refused', async () => {
  const { app, first } = setup()
  for (const body of [undefined, { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } }]) {
    const response = await app('/settings', body ? 'PATCH' : 'GET', body)
    assert.equal(response.status, 403)
    assert.equal((await response.json()).error, 'insufficient-scope')
  }
  assert.equal((await first('/settings?userId=' + randomUUID())).status, 400)
  const put = await first('/settings', 'PUT', {})
  assert.equal(put.status, 405)
  assert.equal(put.headers.get('allow'), 'GET, PATCH')
})

test('any member saves their own choice, which never touches another member or the organization', async () => {
  const { f, first, second } = setup()
  const [alice, bob] = f.members
  const saved = await second('/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
  assert.equal(saved.status, 200, 'no Admin role is needed')
  const view: View = await saved.json()
  assert.deepEqual(view.settings.models, { dictation: 'qwen/qwen-audio-3.1-asr-flash' })
  assert.equal(view.useCases[0].defaultModel, 'elevenlabs/scribe-v3')
  const row = f.rows.get(own(bob.userId))!
  assert.deepEqual([row.entityName, row.entityType, row.partitionKey, row.userId, row.createdBy, row.updatedBy],
    ['Setting', 'MemberModelSettings', f.organizationId, bob.userId, bob.userId, bob.userId])
  assert.ok(row.createdAt && row.updatedAt)
  assert.equal(row.ownedBy, bob.userId)
  assert.equal(row.modifiedBy, bob.userId)
  assert.deepEqual(row.models, { dictation: 'qwen/qwen-audio-3.1-asr-flash' })
  assert.equal(f.rows.has('model-settings'), false)
  assert.deepEqual((await (await first('/settings')).json()).settings.models, {}, "another member's choice is never read")
  assert.equal((await first('/settings', 'PATCH', { models: { dictation: 'assemblyai/universal-3-6-pro' } })).status, 200)
  assert.equal(f.rows.get(own(alice.userId))!.createdBy, alice.userId)
  assert.deepEqual(f.rows.get(own(bob.userId))!.models, { dictation: 'qwen/qwen-audio-3.1-asr-flash' })
  const cleared = await second('/settings', 'PATCH', { models: { dictation: null } })
  assert.deepEqual((await cleared.json()).settings.models, {})
  assert.deepEqual(f.rows.get(own(bob.userId))!.models, {})
  assert.equal(f.rows.get(own(bob.userId))!.createdAt, row.createdAt)
})

test('a change names only personal use cases and their options; anything else is 400 and nothing is saved', async () => {
  const { f, first } = setup()
  organizationChooses(f, { improve: '@default:fast' })
  for (const body of [{ models: { improve: 'openai/gpt-6.1-terra' } }, { models: { unknown: 'x/y' } },
    { models: { dictation: 'openai/gpt-6.1-terra' } }, { models: { dictation: 'retired/model' } },
    { models: { dictation: '@default:fast' } }, { models: { dictation: 1 } }, { models: { dictation: 'x'.repeat(201) } },
    { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' }, userId: randomUUID() }, { models: [] }, { models: null },
    { settings: {} }, [], null])
    assert.equal((await first('/settings', 'PATCH', body)).status, 400, JSON.stringify(body))
  assert.equal(f.rows.has(own(f.members[0].userId)), false)
  const text = await f.db.settings.items.query({ query: "SELECT * FROM c WHERE c.entityType = 'MemberModelSettings'" },
    { partitionKey: f.organizationId }).fetchAll()
  assert.equal(text.resources.length, 0)
})

test('a member turns the own-key upgrade on and off (1 / -1) for themselves only, keeping their model choices', async () => {
  const { f, first, second } = setup()
  const [alice, bob] = f.members
  const on = await first('/settings', 'PATCH', { upgradeOnOwnKey: 1 })
  assert.equal(on.status, 200)
  assert.equal((await on.json()).settings.upgradeOnOwnKey, 1)
  const row = f.rows.get(own(alice.userId))!
  assert.deepEqual([row.upgradeOnOwnKey, row.models, row.ownedBy, row.modifiedBy], [1, {}, alice.userId, alice.userId])
  assert.equal((await (await second('/settings')).json()).settings.upgradeOnOwnKey, undefined, "another member's is never read")
  await first('/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
  assert.equal(f.rows.get(own(alice.userId))!.upgradeOnOwnKey, 1, 'a model choice keeps the setting')
  const off: View & { settings: { upgradeOnOwnKey?: number } } = await (await first('/settings', 'PATCH', { upgradeOnOwnKey: -1 })).json()
  assert.deepEqual(off.settings, { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' }, upgradeOnOwnKey: -1 })
  for (const body of [{ upgradeOnOwnKey: 0 }, { upgradeOnOwnKey: true }, { upgradeOnOwnKey: '1' }, { upgradeOnOwnKey: null },
    { upgradeOnOwnKey: 1, userId: bob.userId }, {}])
    assert.equal((await first('/settings', 'PATCH', body)).status, 400, JSON.stringify(body))
  assert.equal(f.rows.get(own(alice.userId))!.upgradeOnOwnKey, -1)
  assert.equal(f.rows.has(own(bob.userId)), false)
})

test("a record that is not exactly the caller's own is never read", async () => {
  const { f, first } = setup()
  const [alice, bob] = f.members
  const base = { id: own(alice.userId), partitionKey: f.organizationId, entityName: 'Setting', entityType: 'MemberModelSettings',
    userId: alice.userId, models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' }, _etag: 'v0' }
  for (const wrong of [{ userId: bob.userId }, { partitionKey: randomUUID() }, { entityType: 'ModelSettings' },
    { entityName: 'Member' }, { models: 'qwen/qwen-audio-3.1-asr-flash' }]) {
    f.rows.set(own(alice.userId), { ...base, ...wrong })
    assert.deepEqual((await (await first('/settings')).json()).settings.models, {}, JSON.stringify(wrong))
  }
  f.rows.set(own(alice.userId), base)
  assert.deepEqual((await (await first('/settings')).json()).settings.models, base.models)
  // Another organization's key never reaches this one, even for the same user ID.
  const g = fixture(randomUUID(), alice.userId as ReturnType<typeof randomUUID>)
  const foreign = host(() => openOrganization(f.organizationId, g.db))
  assert.equal((await client(foreign, g.members[0].token)('/settings')).status, 401)
})

test('a choice the catalog no longer offers, or a use case no longer personal, is kept but not used', async () => {
  const { f, first } = setup()
  const userId = f.members[0].userId
  f.rows.set(own(userId), { id: own(userId), partitionKey: f.organizationId, entityName: 'Setting',
    entityType: 'MemberModelSettings', userId, models: { dictation: 'retired/model', improve: 'openai/gpt-6.1-terra' }, _etag: 'v0' })
  const view: View = await (await first('/settings')).json()
  assert.deepEqual(view.settings.models, { dictation: 'retired/model' }, 'shown so the page can say what was chosen')
  assert.equal(view.useCases[0].defaultModel, 'elevenlabs/scribe-v3')
  const saved = await first('/settings', 'PATCH', { models: { dictation: 'assemblyai/universal-3-6-pro' } })
  assert.equal(saved.status, 200)
  assert.deepEqual(f.rows.get(own(userId))!.models, { dictation: 'assemblyai/universal-3-6-pro' })
})

test('a lost race is a conflict', async () => {
  const { f, first } = setup()
  const userId = f.members[0].userId
  await first('/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
  const stale = { ...f.rows.get(own(userId))! }
  f.rows.set(own(userId), { ...stale, _etag: 'changed' })
  const original = f.db.settings.item
  let staleOnce = true
  ;(f.db.settings as unknown as { item: unknown }).item = (id: string, partition: string) => {
    const real = original(id, partition)
    return id !== own(userId) ? real : { ...real, read: async () => staleOnce ? (staleOnce = false, { resource: stale }) : real.read() }
  }
  assert.equal((await first('/settings', 'PATCH', { models: { dictation: null } })).status, 409)
  // Two first saves: the second create finds the record and is a conflict too.
  const g = setup()
  const id = own(g.f.members[0].userId)
  const read = g.f.db.settings.item
  ;(g.f.db.settings as unknown as { item: unknown }).item = (key: string, partition: string) =>
    key === id ? { ...read(key, partition), read: async () => ({ resource: undefined }) } : read(key, partition)
  g.f.rows.set(id, { id, partitionKey: g.f.organizationId })
  assert.equal((await g.first('/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })).status, 409)
})

test('remote: the record is written to and read from the development settings container', { skip: !process.env.TEST_REMOTE }, async () => {
  const { connect } = await import('@wrightery/api')
  const f = fixture()
  const live = connect({ ...process.env, ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') }).settings
  const ids = f.members.map(member => own(member.userId))
  const db = { ...f.db, settings: {
    item: (id: string, partition: string) => ids.includes(id) ? live.item(id, partition) : f.db.settings.item(id, partition),
    items: { create: (row: { id: string }) => ids.includes(row.id) ? live.items.create(row) : f.db.settings.items.create(row) },
  } } as unknown as typeof f.db
  const api = host(() => openOrganization(f.organizationId, db))
  const [alice, bob] = f.members.map(member => client(api, member.token))
  try {
    assert.equal((await alice('/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })).status, 200)
    assert.equal((await alice('/settings', 'PATCH', { models: { dictation: 'assemblyai/universal-3-6-pro' } })).status, 200)
    const { resource } = await live.item(ids[0], f.organizationId).read()
    assert.deepEqual(resource.models, { dictation: 'assemblyai/universal-3-6-pro' })
    assert.deepEqual([resource.partitionKey, resource.userId, resource.entityType],
      [f.organizationId, f.members[0].userId, 'MemberModelSettings'])
    assert.deepEqual((await (await bob('/settings')).json()).settings.models, {})
    assert.deepEqual((await (await alice('/settings')).json()).settings.models, resource.models)
  } finally {
    for (const id of ids) await live.item(id, f.organizationId).delete().catch(() => undefined)
  }
})
