import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

type View = { settings: { models: Record<string, string> }, useCases: { key: string, defaultModel: string,
  options: { model: string, name: string, summary: string, points?: string[] }[] }[] }
const useCase = (view: View, key: string) => view.useCases.find(u => u.key === key)!

test('members read every use case with its options and help; only choices are stored', async () => {
  const f = fixture()
  const api = host(() => openOrganization(f.organizationId, f.db))
  const read = client(api, f.members[1].token)
  const response = await read('/v1/settings')
  assert.equal(response.status, 200)
  const view: View = await response.json()
  assert.deepEqual(view.settings.models, {})
  assert.equal(view.useCases.length, 24)
  assert.equal((view as unknown as { creditsPerUsd: number }).creditsPerUsd, 1000)
  const dictation = useCase(view, 'dictation')
  assert.equal(dictation.defaultModel, 'elevenlabs/scribe-v3')
  assert.equal(dictation.options[0].model, 'elevenlabs/scribe-v3')
  assert.ok(dictation.options.every(o => o.name && o.summary && o.points?.length))
  assert.ok(dictation.options.some(o => o.model === 'assemblyai/universal-3-6-pro'))
  assert.ok(useCase(view, 'improve').options.some(o => o.model === '@default:fast'))
  assert.ok(!useCase(view, 'platform').options.some(o => o.model.startsWith('@default:')))
  assert.ok(!useCase(view, 'imagePlace').options.some(o => o.model.startsWith('@default:')))
  assert.equal((await client(api, f.orgKey.token)('/v1/settings')).status, 200)
  assert.equal((await read('/v1/settings?organizationId=' + randomUUID())).status, 400)
  assert.equal((await read('/v1/settings', 'PUT', {})).status, 405)
})

test('only the organization\'s owner changes the settings; every model must be an option; null removes a choice', async () => {
  const f = fixture()
  const api = host(() => openOrganization(f.organizationId, f.db))
  const [admin, member] = f.members
  const save = client(api, admin.token)
  const other = client(api, member.token)
  const change = { models: { dictation: 'assemblyai/universal-3-6-pro' } }
  // An Admin who isn't the organization's owner may not (owner, 2026-12-26: the settings are the owner's).
  f.rows.get(admin.userId)!.isRootAdmin = true
  assert.equal((await save('/v1/settings', 'PATCH', change)).status, 403)
  assert.equal((await (await save('/v1/settings')).json()).editable, -1)
  f.rows.get(f.organizationId)!.ownedBy = admin.userId
  assert.equal((await (await save('/v1/settings')).json()).editable, 1)
  assert.equal((await other('/v1/settings', 'PATCH', change)).status, 403)
  assert.equal((await (await other('/v1/settings')).json()).editable, -1)
  for (const body of [{ models: { dictation: 'openai/gpt-6.1-terra' } }, { models: { unknown: 'x/y' } },
    { models: { dictation: 'assemblyai/universal-3-6-pro' }, extra: 1 }, { models: [] }, { models: { dictation: 1 } },
    { models: { imagePlace: '@default:fast' } }, { models: { fast: '@default:platform' } }, null])
    assert.equal((await save('/v1/settings', 'PATCH', body)).status, 400, JSON.stringify(body))
  assert.equal(f.rows.has('model-settings'), false)
  const saved = await save('/v1/settings', 'PATCH', change)
  assert.equal(saved.status, 200)
  assert.deepEqual((await saved.json()).settings.models, change.models)
  const row = f.rows.get('model-settings')!
  assert.equal(row.entityName, 'Setting')
  assert.equal(row.entityType, 'ModelSettings')
  assert.equal(row.partitionKey, f.organizationId)
  assert.equal(row.createdBy, admin.userId)
  assert.deepEqual((await (await other('/v1/settings')).json()).settings.models, change.models)
  const follow = await save('/v1/settings', 'PATCH', { models: { improve: '@default:fast', dictation: null } })
  assert.deepEqual((await follow.json()).settings.models, { improve: '@default:fast' })
  assert.equal(f.rows.get('model-settings')!.updatedBy, admin.userId)
  assert.equal(f.rows.get('model-settings')!.ownedBy, admin.userId)
  // The organization key acts as the organization's owner (owner, 2026-12-26), so it changes them; the former owner
  // no longer does.
  f.rows.get(f.organizationId)!.ownedBy = f.ownerId
  const app = client(api, f.orgKey.token)
  assert.equal((await app('/v1/settings', 'PATCH', { models: { improve: null } })).status, 200)
  assert.equal((await save('/v1/settings', 'PATCH', { models: { improve: null } })).status, 403)
})

test('the platform choice becomes the default of every use case it can do; photo offers the picture models', async () => {
  const f = fixture()
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  const api = host(() => openOrganization(f.organizationId, f.db))
  const save = client(api, f.members[0].token)
  const view: View = await (await save('/v1/settings', 'PATCH', { models: {
    platform: 'anthropic/claude-sonnet-5.5', imagePeople: 'bytedance-seed/seedream-5-5' } })).json()
  assert.equal(useCase(view, 'improve').defaultModel, 'anthropic/claude-sonnet-5.5')
  assert.equal(useCase(view, 'improve').options[0].model, 'anthropic/claude-sonnet-5.5')
  assert.equal(useCase(view, 'dictation').defaultModel, 'elevenlabs/scribe-v3')
  assert.equal(useCase(view, 'imagePlace').defaultModel, 'bytedance-seed/seedream-5-5')
  assert.deepEqual(useCase(view, 'photo').options.map(o => o.model), ['bytedance-seed/seedream-5-5', 'openai/gpt-image-2.6-flare'])
  assert.equal((await save('/v1/settings', 'PATCH', { models: { photo: 'black-forest-labs/flux-3-1-image' } })).status, 400)
  assert.equal((await save('/v1/settings', 'PATCH', { models: { photo: 'openai/gpt-image-2.6-flare' } })).status, 200)
})

test('a lost race is a conflict and another organization is never read', async () => {
  const f = fixture()
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  const api = host(() => openOrganization(f.organizationId, f.db))
  const save = client(api, f.members[0].token)
  await save('/v1/settings', 'PATCH', { models: { title: 'openai/gpt-6-luna' } })
  const row = f.rows.get('model-settings')!
  const stale = { ...row }
  f.rows.set('model-settings', { ...row, _etag: 'changed' })
  const original = f.db.settings.item
  let first = true
  ;(f.db.settings as unknown as { item: unknown }).item = (id: string, partition: string) => {
    const real = original(id, partition)
    return id !== 'model-settings' ? real : { ...real, read: async () => first ? (first = false, { resource: stale }) : real.read() }
  }
  assert.equal((await save('/v1/settings', 'PATCH', { models: { title: null } })).status, 409)
  const g = fixture()
  const foreign = host(() => openOrganization(f.organizationId, g.db))
  assert.equal((await client(foreign, g.members[0].token)('/v1/settings')).status, 401)
})

test('remote: the record is written to and read from the development settings container', { skip: !process.env.TEST_REMOTE }, async () => {
  const { connect } = await import('@wrightery/api')
  const f = fixture()
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  const live = connect({ ...process.env, ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') }).settings
  const own = (id: string) => id === 'model-settings'
  const db = { ...f.db, settings: {
    item: (id: string, partition: string) => own(id) ? live.item(id, partition) : f.db.settings.item(id, partition),
    items: { create: (row: { id: string }) => own(row.id) ? live.items.create(row) : f.db.settings.items.create(row) },
  } } as unknown as typeof f.db
  const api = host(() => openOrganization(f.organizationId, db))
  const save = client(api, f.members[0].token)
  try {
    assert.equal((await save('/v1/settings', 'PATCH', { models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })).status, 200)
    assert.equal((await save('/v1/settings', 'PATCH', { models: { improve: '@default:fast' } })).status, 200)
    const { resource } = await live.item('model-settings', f.organizationId).read()
    assert.deepEqual(resource.models, { dictation: 'qwen/qwen-audio-3.1-asr-flash', improve: '@default:fast' })
    assert.equal(resource.partitionKey, f.organizationId)
    const view: View = await (await client(api, f.members[1].token)('/v1/settings')).json()
    assert.equal(useCase(view, 'dictation').options[0].model, 'elevenlabs/scribe-v3')
    assert.deepEqual(view.settings.models, resource.models)
  } finally {
    await live.item('model-settings', f.organizationId).delete().catch(() => undefined)
  }
})
