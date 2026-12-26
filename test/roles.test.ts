import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization, type Extension } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

function team(extension?: Extension) {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, undefined, extension))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  return { f, alice, bob }
}

test('roles: hold commands in order, readable by the organization, changed by their creator', async () => {
  const { f, alice, bob } = team()
  const command = async (name: string) => (await (await alice('/v1/commands', 'POST', { entityType: 'Prompt', name,
    label: name, apply: 2, prompts: { default: 'Do ' + name } })).json()).command.id
  const [draft, intro] = [await command('draft'), await command('intro')]

  const created = await alice('/v1/roles', 'POST', { name: 'Writer', responsibilities: 'Writes the piece.',
    commandIds: [intro, draft], common: -1, expertise: '' })
  assert.equal(created.status, 201)
  const { role } = await created.json()
  assert.deepEqual(role.commandIds, [intro, draft])
  assert.equal(role.expertise, undefined)
  assert.equal(role.searchContent, undefined)
  const row = f.rows.get(role.id)!
  assert.equal(row.entityName, 'Role')
  assert.equal(row.searchTitle, 'Writer')

  const path = '/v1/roles/' + role.id
  assert.equal((await (await bob(path)).json()).role.name, 'Writer')
  assert.equal((await (await bob('/v1/roles?q=writ')).json()).roles.length, 1)
  assert.equal((await bob(path, 'PUT', { name: 'Author' })).status, 403)
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Writer' })).status, 409)
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Editor', commandIds: [randomUUID()] })).status, 400)
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Editor', common: 0 })).status, 400)
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Editor', base: 1 })).status, 400)
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Editor', color: 'red' })).status, 400)

  // A save sets what the form edits and keeps what an older writer stored.
  row.legacy = 'kept'
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  const saved = await (await alice(path, 'PUT', { name: 'Writer', commandIds: [draft], common: 1 })).json()
  assert.deepEqual(saved.role.commandIds, [draft])
  assert.equal(saved.role.common, 1)
  assert.equal(saved.role.responsibilities, undefined)
  assert.equal(f.rows.get(role.id)!.legacy, 'kept')
})

test('roles: a role someone holds is retired, an unused one is deleted', async () => {
  const { f, alice } = team()
  const make = async (name: string) => (await (await alice('/v1/roles', 'POST', { name })).json()).role.id
  const [held, unused] = [await make('Editor'), await make('Reviewer')]
  f.rows.get(f.members[1].userId)!.roleIds = [held]

  assert.equal((await alice('/v1/roles/' + held, 'DELETE')).status, 204)
  assert.ok(f.rows.get(held)!.archivedAt)
  assert.equal((await alice('/v1/roles/' + unused, 'DELETE')).status, 204)
  assert.equal(f.rows.get(unused), undefined)

  // A retired role leaves the list, stays readable by id and frees its name.
  assert.deepEqual((await (await alice('/v1/roles')).json()).roles, [])
  assert.equal((await (await alice('/v1/roles?archived=1')).json()).roles.length, 1)
  assert.equal((await (await alice('/v1/roles/' + held)).json()).role.name, 'Editor')
  assert.equal((await alice('/v1/roles', 'POST', { name: 'Editor' })).status, 201)
  assert.equal((await alice('/v1/roles?archived=0')).status, 400)
})

test('roles: the Admin role keeps its name and stays; no other role takes the name', async () => {
  const { f, alice } = team()
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  const admin = randomUUID()
  f.rows.set(admin, { id: admin, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Role',
    entityType: 'Member', name: 'Admin', responsibilities: 'Runs the organization.', ownedBy: f.members[0].userId, _etag: 'a' })
  for (const name of ['admin', ' ADMIN ', 'Admin'])
    assert.equal((await alice('/v1/roles', 'POST', { name })).status, 409)
  assert.deepEqual(await (await alice('/v1/roles', 'POST', { name: 'aDmIn' })).json(), { error: 'reserved-name' })
  const path = '/v1/roles/' + admin
  assert.deepEqual(await (await alice(path, 'PUT', { name: 'Owners' })).json(), { error: 'built-in-role' })
  assert.deepEqual(await (await alice(path, 'DELETE')).json(), { error: 'built-in-role' })
  const editor = (await (await alice('/v1/roles', 'POST', { name: 'Editor' })).json()).role.id
  assert.deepEqual(await (await alice('/v1/roles/' + editor, 'PUT', { name: 'admin' })).json(), { error: 'reserved-name' })
  // The Admin role may still change what it holds and says, keeping its name, by its owner only.
  const saved = await alice(path, 'PUT', { name: 'Admin', responsibilities: 'Runs it all.' })
  assert.equal(saved.status, 200)
  assert.equal(f.rows.get(admin)!.entityType, 'Member')
  const bob = client(createApi(openOrganization(f.organizationId, f.db)), f.members[1].token)
  assert.deepEqual(await (await bob(path, 'PUT', { name: 'Admin', responsibilities: 'Mine now.' })).json(), { error: 'forbidden' })
  assert.equal((await (await bob(path)).json()).role.editable, -1)
})

test('roles: only the owner or an Admin of an application organization makes a role common, and only of their own roles', async () => {
  const { f, alice, bob } = team()
  const owner = f.members[0].userId
  const options = async (as: typeof alice) => (await (await as('/v1/roles/options')).json()).canSetCommon
  // Nobody owns the organization yet and nobody is an Admin: no one may.
  assert.equal(await options(alice), -1)
  assert.deepEqual(await (await alice('/v1/roles', 'POST', { name: 'Everyone', common: 1 })).json(), { error: 'common-not-allowed' })
  f.rows.get(f.organizationId)!.ownedBy = owner
  assert.equal(await options(alice), 1)
  assert.equal(await options(bob), -1)
  assert.equal((await alice('/v1/roles/options', 'POST', {})).status, 405)
  assert.equal((await alice('/v1/roles/options?x=1')).status, 400)
  const created = await alice('/v1/roles', 'POST', { name: 'Everyone', common: 1 })
  assert.equal(created.status, 201)
  const common = (await created.json()).role
  assert.equal(common.common, 1)
  assert.deepEqual(await (await bob('/v1/roles', 'POST', { name: 'Mine', common: 1 })).json(), { error: 'common-not-allowed' })

  // A member's own role: they may not make it common, and keep changing it otherwise.
  const mine = (await (await bob('/v1/roles', 'POST', { name: 'Mine', common: -1 })).json()).role
  assert.deepEqual(await (await bob('/v1/roles/' + mine.id, 'PUT', { name: 'Mine', common: 1 })).json(), { error: 'common-not-allowed' })
  assert.equal((await bob('/v1/roles/' + mine.id, 'PUT', { name: 'Still mine' })).status, 200)
  // The organization's owner never changes a member's role, not even to make it common (owner, 2026-12-26).
  assert.deepEqual(await (await alice('/v1/roles/' + mine.id, 'PUT', { name: 'Still mine', common: 1 })).json(), { error: 'forbidden' })
  assert.notEqual(f.rows.get(mine.id)!.common, 1)
  assert.equal((await (await alice('/v1/roles/' + mine.id)).json()).role.editable, -1)

  // An Admin (the Admin role, held) makes their own roles common, and never changes someone else's.
  const admin = randomUUID()
  f.rows.set(admin, { id: admin, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Role',
    entityType: 'Role', name: 'Admin', ownedBy: owner, _etag: 'a' })
  f.rows.get(f.members[1].userId)!.roleIds = [admin]
  assert.equal(await options(bob), 1)
  assert.equal((await bob('/v1/roles/' + mine.id, 'PUT', { name: 'Still mine', common: 1 })).status, 200)
  assert.deepEqual(await (await bob('/v1/roles/' + common.id, 'PUT', { name: 'Everyone', expertise: 'All of it', common: 1 })).json(), { error: 'forbidden' })
  assert.deepEqual(await (await bob('/v1/roles/' + common.id, 'DELETE')).json(), { error: 'forbidden' })
  // A common role's owner who no longer runs the organization leaves it as it is.
  f.rows.get(f.members[1].userId)!.roleIds = []
  assert.deepEqual(await (await bob('/v1/roles/' + mine.id, 'PUT', { name: 'Still mine', common: -1 })).json(), { error: 'common-not-allowed' })
  assert.deepEqual(await (await bob('/v1/roles/' + mine.id, 'DELETE')).json(), { error: 'common-not-allowed' })
  // Its owner who runs the organization changes and retires it.
  assert.equal((await alice('/v1/roles/' + common.id, 'PUT', { name: 'Everyone', expertise: 'All of it', common: 1 })).status, 200)
  assert.equal((await alice('/v1/roles/' + common.id, 'DELETE')).status, 204)
})

test("roles: a member organization of a multi-tenant host has no common roles, even for its owner", async () => {
  const { f, alice } = team({ applicationOrganization: false })
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  assert.equal((await (await alice('/v1/roles/options')).json()).canSetCommon, -1)
  assert.deepEqual(await (await alice('/v1/roles', 'POST', { name: 'Everyone', common: 1 })).json(), { error: 'common-not-allowed' })
  const role = (await (await alice('/v1/roles', 'POST', { name: 'Everyone', common: -1 })).json()).role
  assert.deepEqual(await (await alice('/v1/roles/' + role.id, 'PUT', { name: 'Everyone', common: 1 })).json(), { error: 'common-not-allowed' })
  // A host that passes an extension must say the organization is an application's own.
  const unsaid = team({})
  unsaid.f.rows.get(unsaid.f.organizationId)!.ownedBy = unsaid.f.members[0].userId
  assert.equal((await (await unsaid.alice('/v1/roles/options')).json()).canSetCommon, -1)
  const own = team({ applicationOrganization: true })
  own.f.rows.get(own.f.organizationId)!.ownedBy = own.f.members[0].userId
  assert.equal((await (await own.alice('/v1/roles/options')).json()).canSetCommon, 1)
})
