import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

function team() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const [aliceId, bobId] = f.members.map(m => m.userId)
  // An agent of the organization, owned by `owner`.
  const agent = (owner: string, name: string, fields: Record<string, unknown> = {}) => {
    const id = randomUUID()
    f.rows.set(id, { id, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Member',
      entityType: 'Agent', agentType: 'Standard', name, ownedBy: owner, createdBy: owner, status: 1,
      updatedAt: new Date().toISOString(), _etag: 'a', ...fields })
    return id
  }
  const on = (id: string) => ({ entityName: 'Agent', id })
  return { f, api, alice, bob, aliceId, bobId, agent, on }
}

test('teams: a member makes, reads, saves and deletes their own; nobody else sees it', async () => {
  const { f, alice, bob, aliceId, agent, on } = team()
  const [writer, editor] = [agent(aliceId, 'Writer', { specialty: 'Plain words', avatar: 'https://x/a.png' }), agent(aliceId, 'Editor')]

  const created = await alice('/v1/teams', 'POST', { name: 'Book team', description: '', members: [on(writer), on(editor)] })
  assert.equal(created.status, 201)
  const made = (await created.json()).team
  assert.equal(made.maxResponders, 3)
  assert.equal(made.minMatch, 80)
  assert.equal(made.description, undefined)
  assert.equal(made.searchContent, undefined)
  assert.equal(made.entityType, 'Team')
  assert.deepEqual(made.members, [on(writer), on(editor)])
  const row = f.rows.get(made.id)!
  assert.equal(row.ownedBy, aliceId)
  assert.equal(row.searchTitle, 'Book team')

  const path = '/v1/teams/' + made.id
  assert.equal((await (await alice(path)).json()).team.name, 'Book team')
  assert.equal((await (await alice('/v1/teams?q=book')).json()).teams.length, 1)
  assert.equal((await (await alice('/v1/teams?q=nothing')).json()).teams.length, 0)
  assert.deepEqual((await (await alice(`/v1/teams?ids=${randomUUID()},${made.id}`)).json()).teams.map((t: { id: string }) => t.id), [made.id])
  // Another member: not there at all.
  for (const [method, body] of [['GET'], ['PUT', { name: 'Mine' }], ['DELETE']] as const)
    assert.equal((await bob(path, method, body)).status, 404)
  assert.deepEqual((await (await bob('/v1/teams')).json()).teams, [])
  assert.equal((await bob(path + '/members')).status, 404)

  // Who is on it, in order: who each agent is, never its settings.
  assert.deepEqual((await (await alice(path + '/members')).json()).members, [
    { id: writer, name: 'Writer', status: 1, specialty: 'Plain words', avatar: 'https://x/a.png' }, { id: editor, name: 'Editor', status: 1 }])

  const saved = await (await alice(path, 'PUT', { name: 'Book team', maxResponders: 2, minMatch: 60, members: [on(editor)] })).json()
  assert.deepEqual(saved.team.members, [on(editor)])
  assert.equal(saved.team.maxResponders, 2)
  // A save without the numbers stores the defaults again, and one without members leaves none.
  assert.equal((await (await alice(path, 'PUT', { name: 'Book team' })).json()).team.minMatch, 80)
  assert.equal(f.rows.get(made.id)!.members, undefined)

  assert.equal((await alice(path, 'DELETE')).status, 204)
  assert.equal((await alice(path)).status, 404)
})

test('teams: the body rules, and a member is an agent the saving member reaches', async () => {
  const { f, alice, bob, aliceId, bobId, agent, on } = team()
  const mine = agent(aliceId, 'Mine')
  const theirs = agent(bobId, 'Theirs')
  const binned = agent(aliceId, 'Binned', { garbageBinAt: new Date().toISOString() })
  const person = randomUUID()
  f.rows.set(person, { id: person, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Member',
    entityType: 'Human', name: 'A person', ownedBy: aliceId, updatedAt: new Date().toISOString(), _etag: 'a' })
  const post = (body: unknown) => alice('/v1/teams', 'POST', body)
  for (const body of [{}, { name: ' ' }, { name: 'T', color: 'red' }, { name: 'T', maxResponders: 0 }, { name: 'T', maxResponders: 11 },
    { name: 'T', minMatch: 101 }, { name: 'T', minMatch: 50.5 }, { name: 'T', members: [{ id: mine }] },
    { name: 'T', members: [{ entityName: 'Human', id: mine }] }, { name: 'T', members: [on(mine), on(mine)] },
    { name: 'T', members: Array.from({ length: 51 }, () => on(randomUUID())) }, { name: 'x'.repeat(161) }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 80))
  for (const id of [theirs, binned, person, randomUUID()])
    assert.deepEqual(await (await post({ name: 'T', members: [on(id)] })).json(), { error: 'invalid-reference' })
  assert.equal((await post({ name: 'T', members: [on(mine)] })).status, 201)

  // The organization's owner reaches every agent, and a member's save keeps an agent already on the team.
  f.rows.get(f.organizationId)!.ownedBy = bobId
  const made = (await (await bob('/v1/teams', 'POST', { name: 'Shared', members: [on(theirs), on(mine)] })).json()).team
  f.rows.get(made.id)!.ownedBy = aliceId
  const path = '/v1/teams/' + made.id
  assert.equal((await alice(path, 'PUT', { name: 'Shared', members: [on(mine), on(theirs)] })).status, 200)
  // The owner and Admins see every team; a member, their own.
  assert.equal((await (await bob('/v1/teams')).json()).teams.length, 2)
  assert.equal((await (await alice('/v1/teams')).json()).teams.length, 2)
  f.rows.get(made.id)!.ownedBy = bobId
  assert.equal((await (await alice('/v1/teams')).json()).teams.length, 1)
  // An agent gone from the organization can't stay on a save, and leaves who is on it.
  f.rows.delete(theirs)
  assert.deepEqual(await (await bob(path, 'PUT', { name: 'Shared', members: [on(mine), on(theirs)] })).json(), { error: 'invalid-reference' })
  assert.deepEqual((await (await bob(path + '/members')).json()).members.map((m: { id: string }) => m.id), [mine])
  assert.equal((await alice('/v1/teams?limit=0')).status, 400)
  assert.equal((await alice('/v1/teams?x=1')).status, 400)
  assert.equal((await alice('/v1/teams?ids=nope')).status, 400)
  assert.equal((await alice('/v1/teams', 'PUT', {})).status, 405)
})

test('teams: a save keeps what the Platform wrote; web sites and subscriptions narrow to the organization', async () => {
  const { f, alice, aliceId, agent, on } = team()
  const member = agent(aliceId, 'Walter')
  const id = randomUUID()
  const now = new Date().toISOString()
  // A row as the serving Platform wrote it.
  const platform = { id, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Team', entityType: 'Team',
    name: 'Member Chat Team', description: 'Everyone with a job.', maxResponders: 4, minMatch: 80, members: [on(member)],
    webSites: ['example.org'], subscriptions: [], visibility: 'public', publishedAt: now, publishAudience: 'internet',
    searchTitle: 'Member Chat Team', searchContent: 'old', createdAt: now, updatedAt: now, createdBy: aliceId, updatedBy: aliceId,
    ownedBy: aliceId, ownedAt: now }
  f.rows.set(id, { ...platform, _etag: 'p' })
  const read = (await (await alice('/v1/teams/' + id)).json()).team
  assert.equal(read.maxResponders, 4)
  assert.deepEqual(read.webSites, ['example.org'])
  f.rows.set('setting-web-sites', { id: 'setting-web-sites', organizationId: f.organizationId, partitionKey: f.organizationId,
    entityName: 'Setting', entityType: 'WebSites', value: { domains: ['example.org', 'Other.example'] } })
  f.rows.set('setting-subscriptions', { id: 'setting-subscriptions', organizationId: f.organizationId, partitionKey: f.organizationId,
    entityName: 'Setting', entityType: 'Subscriptions', value: { names: ['Plus', 'Ultra'] } })

  const saved = (await (await alice('/v1/teams/' + id, 'PUT', { name: 'Member Chat Team', description: 'Everyone with a job.',
    maxResponders: 4, minMatch: 80, members: [on(member)], webSites: ['https://www.other.example/x', 'unknown.org'],
    subscriptions: ['ultra', 'Gold'] })).json()).team
  assert.deepEqual(saved.webSites, ['other.example'])
  assert.deepEqual(saved.subscriptions, ['Ultra'])
  const row = f.rows.get(id)!
  // Publication is never a save's; the rest of what the Platform wrote stays.
  for (const name of ['visibility', 'publishedAt', 'publishAudience', 'ownedAt', 'createdAt', 'createdBy', 'ownedBy', 'entityType'] as const)
    assert.equal(row[name], platform[name], name)
  assert.equal(row.searchContent, 'Member Chat Team\n\nEveryone with a job.')
  assert.equal(row.updatedBy, aliceId)
  // A web site the organization doesn't list is dropped, not refused; a value that is no domain is refused.
  assert.equal((await (await alice('/v1/teams/' + id, 'PUT', { name: 'Member Chat Team', webSites: ['unknown.org'] })).json()).team.webSites, undefined)
  assert.equal((await alice('/v1/teams/' + id, 'PUT', { name: 'T', webSites: ['not a domain'] })).status, 400)
})

test('teams: publishing is its own request, only where the organization may publish', async () => {
  const { f, alice, aliceId } = team()
  const made = (await (await alice('/v1/teams', 'POST', { name: 'Guest team' })).json()).team
  const path = '/v1/teams/' + made.id + '/publish'
  const before = process.env.ORGANIZATION_IDS_FOR_PUBLISH
  try {
    delete process.env.ORGANIZATION_IDS_FOR_PUBLISH
    assert.equal((await (await alice('/v1/teams/options')).json()).canPublish, -1)
    assert.deepEqual(await (await alice(path, 'POST')).json(), { error: 'internet-not-allowed' })
    process.env.ORGANIZATION_IDS_FOR_PUBLISH = 'someone-else, ' + f.organizationId.toUpperCase()
    f.rows.set('setting-web-sites', { id: 'setting-web-sites', organizationId: f.organizationId, partitionKey: f.organizationId,
      entityName: 'Setting', entityType: 'WebSites', value: { domains: ['example.org'] } })
    assert.deepEqual(await (await alice('/v1/teams/options')).json(),
      { maxMembers: 50, maxResponders: 10, webSites: ['example.org'], subscriptions: [], canPublish: 1 })
    const live = (await (await alice(path, 'POST')).json()).team
    assert.equal(live.visibility, 1)
    assert.equal(live.publishAudience, 1)
    assert.ok(live.publishedAt)
    // Publishing again keeps the date; a save keeps the publication.
    assert.equal((await (await alice(path, 'POST')).json()).team.publishedAt, live.publishedAt)
    await alice('/v1/teams/' + made.id, 'PUT', { name: 'Guest team', webSites: ['example.org'] })
    assert.equal(f.rows.get(made.id)!.visibility, 1)
    const down = (await (await alice(path, 'DELETE')).json()).team
    assert.equal(down.visibility, -1)
    assert.equal(down.publishedAt, undefined)
    assert.equal(down.publishAudience, undefined)
    assert.equal(f.rows.get(made.id)!.updatedBy, aliceId)
    assert.equal((await alice(path, 'PUT')).status, 405)
    assert.equal((await alice('/v1/teams/options', 'POST')).status, 405)
    assert.equal((await alice('/v1/teams/' + made.id + '/other')).status, 404)
  } finally {
    if (before === undefined) delete process.env.ORGANIZATION_IDS_FOR_PUBLISH
    else process.env.ORGANIZATION_IDS_FOR_PUBLISH = before
  }
})

test('teams: a team of another application is not there', async () => {
  const { f, alice, aliceId } = team()
  const id = randomUUID()
  const now = new Date().toISOString()
  f.rows.set(id, { id, organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Team', entityType: 'Team',
    name: 'Elsewhere', solutionId: 'other-app', ownedBy: aliceId, createdAt: now, updatedAt: now, _etag: 'e' })
  assert.equal((await alice('/v1/teams/' + id)).status, 404)
  assert.deepEqual((await (await alice('/v1/teams')).json()).teams, [])
})
