import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// Only a record's owner changes it (owner, 2026-12-26): the user who made a record owns it (`ownedBy`), and only that
// user updates or deletes it. Another member, an Admin and the organization's owner read what they may read and never
// change it; the organization key acts as the organization's owner, so it changes exactly the owner's records. Every
// answer says which with `editable` (1 or -1).
function setup() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const app = client(api, f.orgKey.token)
  // Bob is an Admin (the Admin role, held) and runs the organization with its owner.
  const admin = randomUUID()
  f.rows.set(admin, { id: admin, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Role',
    entityType: 'Role', name: 'Admin', ownedBy: f.ownerId, solutionId: 'writing', _etag: 'a' })
  f.rows.get(f.members[1].userId)!.roleIds = [admin]
  return { f, alice, bob, app }
}

const kinds = [
  { path: '/v1/roles', one: 'role', body: { name: 'Editor' }, change: { name: 'Copy editor' } },
  { path: '/v1/commands', one: 'command', body: { entityType: 'Prompt', name: 'tighten', label: 'Tighten it', apply: 1,
    prompts: { default: 'Cut every needless word.' } }, change: { entityType: 'Prompt', name: 'tighten', label: 'Tighter', apply: 1,
    prompts: { default: 'Cut more.' } } },
  { path: '/v1/teams', one: 'team', body: { name: 'Book team', description: '', members: [] },
    change: { name: 'Renamed team', description: '', members: [] } },
  { path: '/v1/capabilities', one: 'capability', body: { entityType: 'SendEmail', name: 'Newsletter', authPlacement: 1,
    emailProvider: 0, emailFrom: 'news@example.com', emailRecipients: ['team@example.com'], apiKey: 're_secret_123' },
    change: { entityType: 'SendEmail', name: 'Weekly', authPlacement: 1, emailProvider: 0, emailFrom: 'news@example.com',
      emailRecipients: ['team@example.com'] } },
  { path: '/v1/contexts', one: 'context', body: { entityType: 'Text', name: 'House style', content: 'Short sentences.' },
    change: { entityType: 'Text', name: 'House style', content: 'Shorter sentences.' } },
] as const

for (const kind of kinds) test(`${kind.one}: only its owner changes it; an Admin and another member never do`, async () => {
  const { f, alice, bob } = setup()
  const made = await alice(kind.path, 'POST', kind.body)
  assert.equal(made.status, 201, await made.clone().text())
  const record = (await made.json())[kind.one]
  assert.equal(record.editable, 1)
  assert.equal(f.rows.get(record.id)!.ownedBy, f.members[0].userId)
  const path = kind.path + '/' + record.id
  // Bob, an Admin, reads it where an Admin reads every member's (or isn't shown it at all), and never changes it.
  const read = await bob(path)
  if (read.status === 200) assert.equal((await read.json())[kind.one].editable, -1)
  else assert.equal(read.status, 404)
  for (const method of ['PUT', 'DELETE'] as const) {
    const refused = await bob(path, method, method === 'PUT' ? kind.change : undefined)
    assert.ok([403, 404].includes(refused.status), `${method} by an Admin: ${refused.status}`)
  }
  // The organization's owner is no different.
  f.rows.get(f.organizationId)!.ownedBy = f.members[1].userId
  assert.ok([403, 404].includes((await bob(path, 'PUT', kind.change)).status))
  assert.ok([403, 404].includes((await bob(path, 'DELETE')).status))
  f.rows.get(f.organizationId)!.ownedBy = f.ownerId
  assert.ok(f.rows.has(record.id))
  // Its owner does.
  const changed = await alice(path, 'PUT', kind.change)
  assert.equal(changed.status, 200, await changed.clone().text())
  assert.equal((await changed.json())[kind.one].editable, 1)
  assert.equal(f.rows.get(record.id)!.updatedBy, f.members[0].userId)
  assert.equal((await alice(path, 'DELETE')).status, 204)
})

for (const kind of kinds) test(`${kind.one}: the organization key acts as the organization's owner, so it changes only the owner's`, async () => {
  const { f, alice, app } = setup()
  const own = (await (await app(kind.path, 'POST', kind.body)).json())[kind.one]
  const row = f.rows.get(own.id)!
  assert.deepEqual([row.createdBy, row.updatedBy, row.ownedBy], [f.ownerId, f.ownerId, f.ownerId])
  assert.equal(own.editable, 1)
  assert.equal((await app(kind.path + '/' + own.id, 'PUT', kind.change)).status, 200)
  // A command's name is a slug; the other kinds take words.
  const theirs = (await (await alice(kind.path, 'POST', { ...kind.body, name: kind.one === 'command' ? 'polish' : 'Alice’s ' + kind.one })).json())[kind.one]
  assert.ok([403, 404].includes((await app(kind.path + '/' + theirs.id, 'PUT', kind.change)).status))
  assert.ok([403, 404].includes((await app(kind.path + '/' + theirs.id, 'DELETE')).status))
  assert.ok(f.rows.has(theirs.id))
  assert.equal((await app(kind.path + '/' + own.id, 'DELETE')).status, 204)
})

test("agents: an agent's owner sets its roles; no one else reaches it to change it", async () => {
  const { f, alice, bob } = setup()
  const role = (await (await alice('/v1/roles', 'POST', { name: 'Writer' })).json()).role
  const agent = (await (await alice('/v1/agents', 'POST', { name: 'Mira' })).json()).agent
  assert.equal(agent.editable, 1)
  const saved = await alice('/v1/agents/' + agent.id, 'PUT', { roleIds: [role.id] })
  assert.equal(saved.status, 200, await saved.clone().text())
  assert.deepEqual(f.rows.get(agent.id)!.roleIds, [role.id])
  assert.equal((await bob('/v1/agents/' + agent.id, 'PUT', { name: 'Renamed' })).status, 404)
  assert.equal((await bob('/v1/agents/' + agent.id, 'DELETE')).status, 404)
  assert.equal(f.rows.get(agent.id)!.name, 'Mira')
})
