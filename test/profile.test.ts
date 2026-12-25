import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createApi, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

// PUT /api/v1/organizations/{orgId}/members/{userId}/profile (API 02): a person saves their own profile with their own
// key. Only the profile's fields are written: never the email, status or roles, so a save can't lock the person out.

const provider = 'clerk:example:https://issuer.example.org'
function setup() {
  const f = fixture()
  const org = f.organizationId
  const [alice, bob] = f.members
  const api = createApi(openOrganization(org, f.db, (_, p) => !p || p === provider ? 'example' : undefined))
  const row = f.rows.get(alice.userId)!
  Object.assign(row, { authProvider: provider, email: 'a@example.org', status: 1, roleIds: ['r-admin'], firstName: 'Alice', handle: 'alice',
    tagline: 'Writes', timeZone: 'Europe/London', _etag: 'v1' })
  const path = `/v1/organizations/${org}/members/${alice.userId}/profile`
  const save = (body: unknown, token = alice.token, at = path) => client(api, token)(at, 'PUT', body)
  return { f, org, alice, bob, api, row, path, save }
}

test('a save writes the fields sent, keeps the rest, removes the emptied, and never touches status, roles or email', async () => {
  const { f, alice, api, row, path, save } = setup()
  const response = await save({ displayName: 'Ali', tagline: '', description: 'Edits books.', timeZone: 'America/Denver', handle: '@Ali_1' })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  const { profile } = await response.json()
  assert.deepEqual(profile, { id: alice.userId, email: 'a@example.org', firstName: 'Alice', lastName: '', displayName: 'Ali', handle: 'Ali_1',
    avatar: '', specialty: '', tagline: '', description: 'Edits books.', timeZone: 'America/Denver' })
  const saved = f.rows.get(alice.userId)!
  assert.deepEqual([saved.status, saved.roleIds, saved.email, saved.updatedBy], [1, ['r-admin'], 'a@example.org', alice.userId])
  assert.equal('tagline' in saved, false, 'an emptied field is absent')
  assert.deepEqual((await (await client(api, alice.token)(path)).json()).profile, profile, 'the read answers what was saved')
  for (const body of [{ status: 'active' }, { roleIds: [] }, { email: 'x@example.org' }]) {
    const refused = await save(body)
    assert.equal(refused.status, 400, JSON.stringify(body))
    assert.equal((await refused.json()).error, 'invalid-body')
  }
  assert.equal(row.status, 1)
})

test('handles: an empty one becomes the id, a taken one is refused ignoring case, an id-shaped one is reserved', async () => {
  const { f, org, alice, save } = setup()
  f.rows.set('agent-1', { id: 'agent-1', partitionKey: org, organizationId: org, entityName: 'Member', entityType: 'Agent', handle: 'Fin' })
  assert.equal((await (await save({ handle: '' })).json()).profile.handle, alice.userId)
  const taken = await save({ handle: 'fin' })
  assert.deepEqual([taken.status, (await taken.json()).error], [409, 'handle-taken'])
  for (const [handle, error] of [['no', 'invalid-handle'], ['has space', 'invalid-handle'], [randomUUID(), 'reserved-handle']]) {
    const refused = await save({ handle })
    assert.deepEqual([refused.status, (await refused.json()).error], [400, error], handle)
  }
  // A collision that predates the save never blocks an unrelated edit.
  f.rows.get(alice.userId)!.handle = 'FIN'
  assert.equal((await save({ specialty: 'Books' })).status, 200)
})

test('a photo must be the person’s own upload; null removes it; a bad time zone is refused', async () => {
  const { f, org, alice, bob, save } = setup()
  const own = `https://store.example.net/public/${org}/avatar/${alice.userId}.jpeg?v=2`
  assert.equal((await (await save({ avatar: own })).json()).profile.avatar, own)
  const other = await save({ avatar: `https://store.example.net/public/${org}/avatar/${bob.userId}.jpeg` })
  assert.deepEqual([other.status, (await other.json()).error], [400, 'invalid-avatar'])
  assert.equal((await save({ avatar: 'http://store.example.net/' + org + '/avatar/' + alice.userId + '.jpeg' })).status, 400)
  assert.equal((await (await save({ avatar: null })).json()).profile.avatar, '')
  assert.equal('avatar' in f.rows.get(alice.userId)!, false)
  assert.equal((await save({ timeZone: 'Mars/Olympus' })).status, 400)
  assert.equal((await save({ description: 'x'.repeat(10_001) })).status, 400)
})

test("only the person's own key saves their profile; anyone else's is not found", async () => {
  const { f, org, alice, bob, save, path } = setup()
  f.rows.get(alice.userId)!.isRootAdmin = true
  assert.equal((await save({ tagline: 'x' }, bob.token)).status, 404)
  assert.equal((await save({ tagline: 'x' }, f.orgKey.token)).status, 404, 'not even the organization key')
  assert.equal((await save({ tagline: 'x' }, alice.token, path.replace(alice.userId, bob.userId))).status, 404)
  assert.equal((await save({ tagline: 'x' }, alice.token, path.replace(org, randomUUID()))).status, 404)
  assert.equal((await save({ tagline: 'x' }, alice.token, path + '?x=1')).status, 400)
  const post = await client(createApi(openOrganization(org, f.db)), alice.token)(path, 'POST', {})
  assert.deepEqual([post.status, post.headers.get('allow')], [405, 'GET, PUT'])
})
