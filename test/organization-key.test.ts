import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

// The one shared credential check (auth.ts; owner, 2026-12-26): the organization's key acts as the organization's
// owner, never anonymously and never as whoever made the key, and every write is stamped with that user.
function setup() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  return { f, app: client(api, f.orgKey.token), alice: client(api, f.members[0].token) }
}

test('an organization key acts as the owner, even when another member made the key', async () => {
  const { f, app } = setup()
  f.rows.get('organization-api-key')!.createdBy = f.members[0].userId
  const made = await app('/v1/agents', 'POST', { name: 'Maya' })
  assert.equal(made.status, 201)
  const { agent } = await made.json()
  const row = f.rows.get(agent.id)!
  assert.deepEqual([row.createdBy, row.updatedBy, row.ownedBy], [f.ownerId, f.ownerId, f.ownerId])
})

test('an organization without an active owner refuses its key', async () => {
  const { f, app } = setup()
  const tenant = f.rows.get(f.organizationId)!
  const owner = f.rows.get(f.ownerId)!
  delete tenant.ownedBy
  assert.equal((await app('/v1/agents')).status, 401)
  tenant.ownedBy = 'not-an-id'
  assert.equal((await app('/v1/agents')).status, 401)
  tenant.ownedBy = f.ownerId
  owner.status = -1
  assert.equal((await app('/v1/agents')).status, 401)
  delete owner.status
  owner.entityType = 'Agent'
  assert.equal((await app('/v1/agents')).status, 401)
  owner.entityType = 'User'
  assert.equal((await app('/v1/agents')).status, 200)
})

test("an organization key manages its own organization's agents: create, update, delete, never a member's", async () => {
  const { f, app, alice } = setup()
  const { agent } = await (await app('/v1/agents', 'POST', { name: 'Help center' })).json()
  const changed = await app('/v1/agents/' + agent.id, 'PUT', { name: 'Maya Bennett' })
  assert.equal(changed.status, 200)
  const row = f.rows.get(agent.id)!
  assert.equal(row.name, 'Maya Bennett')
  assert.equal(row.updatedBy, f.ownerId)
  assert.equal(row.createdBy, f.ownerId)
  assert.deepEqual((await (await app('/v1/agents')).json()).agents.map((a: { id: string }) => a.id), [agent.id])
  // A member's own agent is theirs: the organization key neither sees nor changes it.
  const mine = (await (await alice('/v1/agents', 'POST', { name: 'Alice’s writer' })).json()).agent
  assert.equal((await app('/v1/agents/' + mine.id, 'PUT', { name: 'Renamed' })).status, 404)
  assert.equal((await app('/v1/agents/' + mine.id, 'DELETE')).status, 404)
  assert.equal(f.rows.get(mine.id)!.name, 'Alice’s writer')
  assert.equal((await app('/v1/agents/' + agent.id, 'DELETE')).status, 204)
  assert.equal(f.rows.has(agent.id), false)
})

test("an organization key can't make a paid model call: those are a member's, on their own key", async () => {
  const { f, app } = setup()
  f.db.memberChatOrigin = 'https://meter.example'
  f.db.fetch = async () => { throw Error('no model call for an organization key') }
  const { agent } = await (await app('/v1/agents', 'POST', { name: 'Maya' })).json()
  const chat = await app('/v1/agents/' + agent.id + '/chat', 'POST', { messages: [{ role: 'user', content: 'Hi' }] })
  assert.equal(chat.status, 403)
  assert.deepEqual(await chat.json(), { error: 'insufficient-scope' })
  assert.equal((await app('/v1/agents/ai/tagline', 'POST', { name: 'Maya' })).status, 403)
})

test('profile versions track managed content independently from the agent schema', async () => {
  const { f, app, alice } = setup()
  const { agent } = await (await app('/v1/agents', 'POST', { name: 'Director', instruction: 'Start here' })).json()
  const path = '/v1/agents/' + agent.id
  const put = (patch: object) => app(path, 'PUT', patch)
  const read = async () => (await (await app(path)).json()).agent
  assert.equal(agent.profileVersion, undefined)
  for (const profileVersion of [0, -1, 1.5, '1', null]) assert.equal((await put({profileVersion})).status, 400)
  assert.equal((await alice(path, 'PUT', {profileVersion: 1})).status, 404)
  assert.equal((await put({profileVersion: 1})).status, 200)
  assert.equal((await read()).instruction, 'Start here')
  await put({instruction: 'Start here'})
  assert.equal((await read()).profileVersion, 1)
  await app(path + '?preview=1', 'PUT', {instruction: 'A preview'})
  assert.equal((await read()).profileVersion, 1)
  await put({instruction: 'New direction'})
  assert.equal((await read()).profileVersion, 2)
  assert.equal((await put({profileVersion: 2, webSearch: 1})).status, 409)
  assert.equal((await put({profileVersion: 1})).status, 409)
  assert.equal((await put({profileVersion: 5, webSearch: 1})).status, 200)
  assert.equal((await read()).profileVersion, 5)
  assert.equal(f.rows.get(agent.id)!.agentVersion, 1)
  assert.equal((await (await app('/v1/agents?ids=' + agent.id)).json()).agents[0].profileVersion, 5)
})
