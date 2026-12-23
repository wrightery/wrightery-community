import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture, remoteFixture } from '@wrightery/api/testing'

const email = { entityType: 'SendEmail', name: 'Newsletter', authPlacement: 1, emailProvider: 0,
  emailFrom: 'news@example.com', emailRecipients: ['team@example.com'], apiKey: 're_secret_123' }

test('capabilities: create, read, replace, reveal and delete, private to their owner', async () => {
  const f = fixture()
  const [alice, bob] = f.members.map(m => client(createApi(openOrganization(f.organizationId, f.db)), m.token))
  const created = await alice('/v1/capabilities', 'POST', email)
  assert.equal(created.status, 201)
  const { capability } = await created.json()
  const path = '/v1/capabilities/' + capability.id
  assert.equal(capability.hasApiKey, 1)
  assert.equal(capability.apiKey, undefined)
  assert.equal(capability.apiKeyEncrypted, undefined)
  assert.equal(capability.partitionKey, undefined)
  const row = f.rows.get(capability.id)!
  assert.equal(row.capabilityVersion, 1)
  assert.equal(row.ownedBy, f.members[0].userId)
  assert.ok(!JSON.stringify(row).includes('re_secret_123'))

  for (const method of ['GET', 'PUT', 'DELETE'])
    assert.equal((await bob(path, method, method === 'PUT' ? email : undefined)).status, 404)
  // The shared credential route is the only reveal.
  const reveal = (who: typeof alice, recordId: unknown) => who('/v1/me/secrets/capability', 'POST', { recordId })
  assert.equal((await reveal(bob, capability.id)).status, 404)
  assert.deepEqual(await (await reveal(alice, capability.id)).json(), { apiKey: 're_secret_123' })
  assert.equal((await reveal(alice, 'nope')).status, 404)
  assert.equal((await alice('/v1/me/secrets/capability', 'POST', { recordId: capability.id, x: 1 })).status, 400)
  assert.equal((await alice('/v1/me/secrets/capability')).status, 405)
  assert.equal((await alice(path + '/secret')).status, 404)

  // A save replaces every field; a secret left out is kept and null clears it.
  const saved = await (await alice(path, 'PUT', { entityType: 'SendEmail', name: 'Digest', authPlacement: 1 })).json()
  assert.equal(saved.capability.name, 'Digest')
  assert.equal(saved.capability.emailFrom, undefined)
  assert.equal(saved.capability.hasApiKey, 1)
  assert.equal(saved.capability.createdBy, f.members[0].userId)
  const cleared = await (await alice(path, 'PUT', { entityType: 'WebApi', authPlacement: 0, apiKey: null,
    uri: 'https://api.example.com/v1/{symbol}', httpMethod: 'GET',
    parameters: [{ name: 'symbol', required: 1, kind: 0 }] })).json()
  assert.equal(cleared.capability.entityType, 'WebApi')
  assert.equal(cleared.capability.hasApiKey, -1)
  assert.equal(cleared.capability.uri, 'https://api.example.com/v1/{symbol}')

  assert.equal((await alice(path, 'DELETE')).status, 204)
  assert.equal((await alice(path)).status, 404)
})

test('capabilities: bodies follow the codes and the kind', async () => {
  const f = fixture()
  const alice = client(createApi(openOrganization(f.organizationId, f.db)), f.members[0].token)
  const db = { entityType: 'Database', authPlacement: 5, engine: 2, query: '{"symbol": {{symbol}}}', operations: [0, 1],
    parameters: [{ name: 'symbol', required: 1, kind: 0 }] }
  assert.equal((await alice('/v1/capabilities', 'POST', db)).status, 201)
  for (const bad of [
    {}, { entityType: 'SendSms', authPlacement: 0 }, { entityType: 'WebApi' },
    { ...email, authPlacement: 'bearer' }, { ...email, emailProvider: 'resend' }, { ...email, emailProvider: 9 },
    { ...email, engine: 2 }, { ...email, organizationId: randomUUID() }, { ...email, name: '' }, { ...email, name: ' ' },
    { ...db, engine: 0 }, { ...db, operations: ['read'] }, { ...db, operations: [0, 0] }, { ...db, operations: [] },
    { ...db, parameters: [{ name: 'symbol', required: true, kind: 0 }] },
    { ...db, parameters: [{ name: 'symbol', required: 1, kind: 'string' }] },
    { ...db, parameters: [{ name: 'a', required: 1, kind: 0 }, { name: 'a', required: -1, kind: 1 }] },
    { ...db, httpMethod: 'GET' }, { entityType: 'WebApi', authPlacement: 0, httpMethod: 'get' },
  ]) assert.equal((await alice('/v1/capabilities', 'POST', bad)).status, 400, JSON.stringify(bad))
  const options = await (await alice('/v1/capabilities/options')).json()
  assert.deepEqual(options.authPlacements.map((c: { code: number }) => c.code), [0, 1, 2, 3, 4, 5])
  assert.ok(options.databaseEngines.every((e: { code: number }) => e.code !== 0))
  assert.equal((await alice('/v1/capabilities/options?x=1')).status, 400)
  assert.equal((await alice('/v1/capabilities/options', 'POST', {})).status, 405)
})

test('capabilities: connection passwords and keys are masked, and a masked address keeps the stored one', async () => {
  const f = fixture()
  const alice = client(createApi(openOrganization(f.organizationId, f.db)), f.members[0].token)
  const base = { entityType: 'Database', authPlacement: 5, engine: 3 }
  const cosmos = 'AccountEndpoint=https://acct.documents.azure.com:443/;AccountKey=abc==;'
  const one = await (await alice('/v1/capabilities', 'POST', { ...base, uri: cosmos })).json()
  assert.equal(one.capability.uri, 'AccountEndpoint=https://acct.documents.azure.com:443/;AccountKey=****;')
  const mongo = 'mongodb+srv://reader:hunter2@cluster.example.net/db?authSource=admin&apiKey=zzz'
  const two = await (await alice('/v1/capabilities', 'POST', { ...base, engine: 2, uri: mongo })).json()
  const masked = two.capability.uri
  assert.equal(masked, 'mongodb+srv://reader:****@cluster.example.net/db?authSource=admin&apiKey=****')
  const path = '/v1/capabilities/' + two.capability.id
  const stored = f.rows.get(two.capability.id)!.uriEncrypted
  assert.equal((await alice(path, 'PUT', { ...base, engine: 2, uri: masked })).status, 200)
  assert.deepEqual(f.rows.get(two.capability.id)!.uriEncrypted, stored)
  assert.equal((await (await alice(path)).json()).capability.uri, masked)
  assert.equal((await alice(path, 'PUT', { ...base, engine: 2, uri: masked.replace('cluster', 'other') })).status, 400)
  assert.equal((await alice(path, 'PUT', { ...base, engine: 2, uri: null })).status, 200)
  assert.equal((await (await alice(path)).json()).capability.uri, undefined)
})

test('capabilities: owners and Admins see every record; other designs and apps never', async () => {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const { capability } = await (await alice('/v1/capabilities', 'POST', email)).json()
  const path = '/v1/capabilities/' + capability.id
  f.rows.get(f.organizationId)!.ownedBy = f.members[1].userId
  assert.equal((await bob(path)).status, 200)
  delete f.rows.get(f.organizationId)!.ownedBy
  const row = f.rows.get(capability.id)!
  for (const change of [{ capabilityVersion: undefined }, { solutionId: 'other-app' }, { entityName: 'Context' },
    { organizationId: randomUUID() }, { entityType: 'SendSms' }]) {
    f.rows.set(capability.id, { ...row, ...change })
    assert.equal((await alice(path)).status, 404, JSON.stringify(change))
  }
  f.rows.set(capability.id, row)
  assert.equal((await alice('/v1/capabilities/not-an-id')).status, 404)
  assert.equal((await alice(path + '/secret', 'POST', {})).status, 404)
  assert.equal((await alice(path + '?raw=1')).status, 400)
})

test('remote capabilities: list pages, searches, filters by kind and reads by id', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  t.after(async () => {
    const { resources } = await f.db.data.items.query<string>("SELECT VALUE c.id FROM c WHERE c.entityName = 'Capability'",
      { partitionKey: f.organizationId }).fetchAll()
    for (const id of resources) await f.db.data.item(id, f.organizationId).delete()
  })
  const ids: string[] = []
  for (const name of ['Weekly digest', 'Order lookup', 'Stock price']) {
    const kind = name === 'Order lookup' ? { entityType: 'Database', engine: 1, authPlacement: 1 } : { entityType: 'WebApi', authPlacement: 0 }
    ids.push((await (await alice('/v1/capabilities', 'POST', { ...kind, name })).json()).capability.id)
  }
  await bob('/v1/capabilities', 'POST', { ...email, name: 'Bob only' })
  const first = await (await alice('/v1/capabilities?limit=2')).json()
  assert.equal(first.capabilities.length, 2)
  assert.ok(first.next)
  const second = await (await alice('/v1/capabilities?limit=2&after=' + encodeURIComponent(first.next))).json()
  assert.deepEqual([...first.capabilities, ...second.capabilities].map((c: { id: string }) => c.id).sort(), [...ids].sort())
  assert.equal(second.next, null)
  assert.deepEqual((await (await alice('/v1/capabilities?q=ORDER')).json()).capabilities.map((c: { id: string }) => c.id), [ids[1]])
  assert.equal((await (await alice('/v1/capabilities?kinds=Database')).json()).capabilities.length, 1)
  assert.equal((await alice('/v1/capabilities?kinds=Email')).status, 400)
  const byId = await (await alice(`/v1/capabilities?ids=${ids[2]},${ids[0]},${randomUUID()}`)).json()
  assert.deepEqual(byId.capabilities.map((c: { id: string }) => c.id), [ids[2], ids[0]])
  assert.equal((await (await bob('/v1/capabilities')).json()).capabilities.length, 1)
  assert.equal((await alice('/v1/capabilities?after=bad')).status, 400)
  assert.equal((await alice('/v1/capabilities?limit=51')).status, 400)
})

test('capabilities: a save keeps an import’s provenance, which requests cannot send', async () => {
  const f = fixture()
  const alice = client(createApi(openOrganization(f.organizationId, f.db)), f.members[0].token)
  const { capability } = await (await alice('/v1/capabilities', 'POST', email)).json()
  const path = '/v1/capabilities/' + capability.id
  const origin = { fromId: randomUUID(), fromTS: 1766500000, lineageId: randomUUID() }
  Object.assign(f.rows.get(capability.id)!, origin)
  const saved = await (await alice(path, 'PUT', { entityType: 'SendEmail', name: 'Digest', authPlacement: 1 })).json()
  assert.equal(saved.capability.fromId, origin.fromId)
  assert.equal(f.rows.get(capability.id)!.lineageId, origin.lineageId)
  assert.equal((await alice(path, 'PUT', { entityType: 'SendEmail', authPlacement: 1, fromId: randomUUID() })).status, 400)
  assert.equal((await alice('/v1/capabilities', 'POST', { ...email, description: 'x'.repeat(4000) })).status, 201)
  assert.equal((await alice('/v1/capabilities', 'POST', { ...email, description: 'x'.repeat(4001) })).status, 400)
})
