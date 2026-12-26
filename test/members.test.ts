import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization, providerMap, type Database } from '@wrightery/api'
import { fixture, client, remoteFixture } from '@wrightery/api/testing'

const authProvider = 'clerk:studio:https://issuer.example.org'
const signIn = { authProvider, externalId: 'user_verified', email: 'test@example.org', firstName: 'Mia' }
const origin = (_: string, provider?: string) => provider === undefined || provider === authProvider ? 'studio' : undefined
const key = (id: string) => '/v1/users/' + id + '/api-key'

test('only current admins acting with an organization key can issue, and concurrent issue never rotates', async () => {
  const f = fixture()
  const [admin, member] = f.members
  // The organization key acts as the organization's owner (owner, 2026-12-26).
  const actor = f.rows.get(f.ownerId)!
  const target = f.rows.get(member.userId)!
  const api = host(() => openOrganization(f.organizationId, f.db))
  const app = client(api, f.orgKey.token)
  const user = client(api, admin.token)
  const path = key(member.userId)
  const id = 'user-api-key-' + member.userId
  f.rows.delete(id)
  assert.equal((await app(path, 'POST')).status, 403)
  actor.isRootAdmin = true
  assert.equal((await user(path, 'POST')).status, 403)
  assert.equal((await user('/v1/members','POST',signIn)).status, 403)
  assert.equal((await app(key(f.ownerId))).status, 200)
  assert.equal((await app(path)).status, 404)
  assert.equal((await app(path, 'POST', { organizationId: randomUUID() })).status, 404)
  assert.equal((await app(path, 'POST', { organizationId: 'bad' })).status, 400)
  assert.equal((await app(path, 'POST', { userId: admin.userId })).status, 400)
  for (const patch of [{ pending: true }, { status: -1 }, { status: 'active' }, { partitionKey: randomUUID() },
    { organizationId: randomUUID() }, { entityType: 'Agent' }]) {
    f.rows.set(member.userId, { ...target, ...patch })
    assert.equal((await app(path,'POST')).status, 404)
  }
  assert.ok(!f.rows.has(id))
  f.rows.set(member.userId, target)
  const responses = await Promise.all([app(path,'POST'), app(path,'POST', { organizationId: f.organizationId })])
  assert.deepEqual(responses.map(r => r.status).sort(), [200,201])
  const [a,b] = await Promise.all(responses.map(r => r.json()))
  assert.ok(a.token && a.token === b.token)
  assert.ok(!JSON.stringify(f.rows.get(id)).includes(a.token.split('_').at(-1)))
  assert.match(responses[0].headers.get('cache-control')!, /no-store/)
  const signed = client(api, a.token)
  assert.deepEqual(await (await signed()).json(), { organizationId: f.organizationId, userId: member.userId })
  assert.deepEqual(await (await signed(path)).json(), { userId: member.userId, key: a.key })
  assert.equal((await client(api, member.token)()).status, 401)
  actor.isRootAdmin = false
  assert.equal((await app(path,'POST')).status, 403)
  actor.isRootAdmin = true
  f.rows.get(id)!.userId = randomUUID()
  assert.equal((await app(path,'POST')).status, 503)
})

test('invalid sign-ins, untrusted issuers and malformed filters fail before database queries', async () => {
  assert.throws(() => providerMap({ clerk: 'studio' }))
  assert.throws(() => providerMap({ [authProvider]: 'another' }))
  const f = fixture()
  f.rows.get(f.orgKey.userId)!.isRootAdmin = true
  const app = client(host(() => openOrganization(f.organizationId, f.db, origin)), f.orgKey.token)
  for (const body of [{}, { ...signIn, email: 'bad' }, { ...signIn, organizationId: randomUUID() }])
    assert.equal((await app('/v1/members','POST',body)).status, 400)
  assert.equal((await app('/v1/members','POST',{ ...signIn, authProvider: 'clerk' })).status, 404)
  for (const filter of ['kinds=Unknown','limit=0','limit=51','after=invalid','ids=' + 'a,'.repeat(51)]) {
    const response = await app('/members?' + filter)
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'invalid-' + filter.split('=')[0])
  }
  assert.deepEqual(await (await app('/members?kinds=')).json(), { members: [], next: null })
})

test('only an application invitation can be claimed, with conditional write and no role disclosure', async () => {
  const f = fixture()
  f.rows.get(f.orgKey.userId)!.isRootAdmin = true
  const id = randomUUID()
  let row = { id, partitionKey: f.organizationId, organizationId: f.organizationId, entityName: 'Member',
    entityType: 'User', email: signIn.email, roleIds: ['editor'], pending: true, authProvider: 'clerk',
    solutionId: 'studio', solutionIds: ['other'], _etag: 'before', externalId: '' }
  const db = { ...f.db, data: {
    item: (key: string, org: string) => key !== id ? f.db.data.item(key, org) : {
      async replace(user: typeof row, options: { accessCondition: { type: string; condition: string } }) {
        assert.equal(options.accessCondition.type, 'IfMatch')
        if (options.accessCondition.condition !== row._etag) throw { code: 412 }
        row = { ...user, _etag: 'claimed' }
      },
    },
    items: { query({ parameters }: { parameters: { name: string; value: string }[] }, options: { partitionKey: string }) {
      assert.equal(options.partitionKey, f.organizationId)
      const args = Object.fromEntries(parameters.map(p => [p.name, p.value]))
      const matches = args['@subject'] ? row.externalId === args['@subject'] && row.authProvider === args['@provider']
        : row.pending && row.email === args['@email'] && row.solutionIds.includes(args['@solution'])
      return { fetchAll: async () => ({ resources: matches ? [row] : [] }) }
    } },
  } } as unknown as Database
  const app = client(host(() => openOrganization(f.organizationId, db, origin)), f.orgKey.token)
  const login = () => app('/v1/members', 'POST', signIn)
  const denied = await login()
  assert.equal(denied.status, 403)
  assert.equal((await denied.json()).error, 'invitation-required')
  row.solutionIds = ['studio']
  const responses = await Promise.all([login(), login()])
  assert.deepEqual(responses.map(r => r.status).sort(), [201,409])
  assert.deepEqual(row.roleIds, ['editor'])
  assert.equal(row.pending, false)
  const returning = await login()
  assert.equal(returning.status, 200)
  const body = await returning.json()
  assert.equal(body.isNew, false)
  assert.equal(body.user.id, id)
  assert.equal(body.user.status, 1)
  for (const field of ['externalId','roleIds','partitionKey','_etag']) assert.ok(!(field in body.user))
})

test('a linked sign-in answers as its account; an email match alone never links; a disabled duplicate never answers', async () => {
  const f = fixture()
  f.rows.get(f.orgKey.userId)!.isRootAdmin = true
  const [owner, other] = f.members
  const account = f.rows.get(owner.userId)!
  const email = 'owner@example.org'
  Object.assign(account, { authProvider: 'clerk:console:https://console.example.org', externalId: 'user_console',
    email, solutionIds: ['studio'], _etag: 'o' })
  const api = host(() => openOrganization(f.organizationId, f.db, origin))
  const login = async () => {
    const response = await client(api, f.orgKey.token)('/v1/members', 'POST', { authProvider, externalId: 'user_studio', email })
    return { status: response.status, body: await response.json() }
  }
  // The same email through another sign-in is another person until an operator links the sign-in.
  assert.deepEqual(await login(), { status: 403, body: { error: 'invitation-required' } })
  account.signIns = [{ authProvider, externalId: 'user_studio' }]
  const linked = await login()
  assert.equal(linked.status, 200)
  assert.equal(linked.body.isNew, false)
  assert.equal(linked.body.user.id, owner.userId)
  assert.equal(linked.body.user.authProvider, authProvider)
  for (const field of ['signIns', 'externalId']) assert.ok(!(field in linked.body.user))
  // A link is a provider and its subject, matched exactly: half of one, or a bare subject, links nothing.
  account.signIns = [{ authProvider }, { externalId: 'user_studio' }, 'user_studio', { authProvider: authProvider + 'x', externalId: 'user_studio' }]
  assert.deepEqual(await login(), { status: 403, body: { error: 'invitation-required' } })

  // The duplicate the sign-in made before the link, retired: the linked account answers, never the duplicate.
  account.signIns = [{ authProvider, externalId: 'user_studio' }]
  const duplicate = f.rows.get(other.userId)!
  Object.assign(duplicate, { authProvider, externalId: 'user_studio', email, status: -1, solutionIds: ['studio'] })
  assert.equal((await login()).body.user.id, owner.userId)
  for (let n = 0; n < 3; n++) {
    const retired = randomUUID()
    f.rows.set(retired, { ...duplicate, id: retired, _etag: 'r' })
  }
  // The usable account read last, behind the retired ones.
  f.rows.delete(owner.userId)
  f.rows.set(owner.userId, account)
  assert.equal((await login()).body.user.id, owner.userId)
  for (const [id, row] of f.rows) if (row.status === -1 && id !== other.userId) f.rows.delete(id)
  // Two usable accounts answering one sign-in: ambiguous, so neither.
  duplicate.status = 1
  assert.equal((await login()).status, 503)
  // A disabled account alone is refused, and never falls through to an invitation.
  duplicate.status = -1
  delete account.signIns
  const invite = randomUUID()
  f.rows.set(invite, { id: invite, organizationId: f.organizationId, partitionKey: f.organizationId,
    entityName: 'Member', entityType: 'User', pending: true, email, solutionIds: ['studio'] })
  assert.deepEqual(await login(), { status: 403, body: { error: 'account-unavailable' } })
  // An account the sign-in is linked to that is itself disabled refuses too.
  Object.assign(duplicate, { externalId: 'user_other', signIns: [{ authProvider, externalId: 'user_studio' }] })
  assert.deepEqual(await login(), { status: 403, body: { error: 'account-unavailable' } })
})

test('remote invitation, role checks and filtered roster across tied timestamps', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const org = f.organizationId
  const [admin, reader] = f.members
  const role = randomUUID()
  f.rows.get(admin.userId)!.roleIds = [role]
  const api = host(() => openOrganization(org, f.db, origin))
  const app = client(api, f.orgKey.token)
  const user = client(api, reader.token)
  const created: string[] = []
  t.after(async () => {
    await Promise.all(created.map(id => f.db.data.item(id, org).delete()))
  })
  const time = new Date().toISOString()
  async function add(entityType: string, fields = {}, id = randomUUID()) {
    const row = { id, partitionKey: org, organizationId: org, entityName: 'Member', entityType,
      createdAt: time, updatedAt: time, name: 'Test', ownedBy: reader.userId, ...fields }
    await f.db.data.items.create(row)
    created.push(id)
    return id
  }
  await add('Member', { entityName: 'Role', name: 'Admin' }, role)
  const editor = await add('Member', { entityName: 'Role', name: 'Managing Editor' })
  const first = await add('Agent', { roleIds: [editor], secret: 'private' })
  const second = await add('Human')
  const invite = await add('User', { pending: true, authProvider: 'clerk', email: signIn.email,
    solutionIds: ['studio'], roleIds: [editor], ownedBy: admin.userId })
  await add('Agent', { ownedBy: admin.userId, createdBy: reader.userId })
  await add('Agent', { agentType: 'User' })
  await add('User', { organizationId: randomUUID() })
  await add('Agent', { garbageBinAt: time })
  const login = () => app('/v1/members', 'POST', signIn)
  assert.equal((await login()).status, 201)
  assert.equal((await login()).status, 200)
  const issued = await app(key(invite), 'POST')
  assert.equal(issued.status, 201)
  assert.equal((await client(api, (await issued.json()).token)()).status, 200)
  const list = async (query = '') => {
    const response = await user('/members?' + query)
    assert.equal(response.status, 200)
    return response.json()
  }
  const seen = []
  let after = ''
  do {
    const page = await list('limit=1&after=' + encodeURIComponent(after))
    assert.equal(page.members.length, 1)
    const entry = page.members[0]
    const record = entry[entry.kind.toLowerCase()]
    assert.ok(!('secret' in record || 'externalId' in record))
    assert.equal(record.status, 1)
    seen.push(record.id)
    after = page.next
    assert.ok(seen.length <= 3)
  } while (after)
  assert.deepEqual(seen, [invite, ...[first,second].sort()])
  assert.equal((await list('q=editor')).members.length, 2)
  assert.equal((await list('roleId=' + editor + '&kinds=Agent&ids=' + first)).members.length, 1)
  assert.equal((await (await app('/members')).json()).members.length, 4)
  f.rows.get(admin.userId)!.roleIds = []
  assert.equal((await app(key(invite), 'POST')).status, 403)
})

test('personal connection status stays with the signed-in member and never returns the stored field', async () => {
  const f = fixture()
  const [owner, other] = f.members
  const api = host(() => openOrganization(f.organizationId, f.db))
  const path = '/secrets/openai'
  const id = 'setting-user-openai-' + owner.userId
  const member = client(api, owner.token)
  const row = { id, organizationId: f.organizationId, partitionKey: f.organizationId,
    entityName: 'Setting', entityType: 'UserOpenAI', apiKeyEncrypted: { cipher: 'synthetic' } }
  f.rows.set(id, row)
  const response = await member(path)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.deepEqual(await response.json(), { configured: true, canReveal: false })
  assert.deepEqual(await (await client(api,other.token)(path)).json(), { configured: false, canReveal: false })
  assert.equal((await client(api,f.orgKey.token)(path)).status, 404)
  assert.equal((await member(path + '?userId=' + other.userId)).status, 400)
  assert.equal((await member('/secrets/unknown')).status, 404)
  for (const method of ['PUT','POST','DELETE']) assert.equal((await member(path,method,{})).status, 405)
  f.rows.set(id, { ...row, partitionKey: randomUUID() })
  assert.equal((await member(path)).status, 503)
})
