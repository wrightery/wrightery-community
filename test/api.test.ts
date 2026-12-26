import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { bindInstallation, createApi, openOrganization, parseOrganization, type Database } from '@wrightery/api'
import { fixture, client, checkApi, remoteFixture } from '@wrightery/api/testing'

test('a concurrent setup and a restart cannot rebind Community', async () => {
  const id = randomUUID()
  for (const invalid of [[id], { organizationId: id }, '', '00000000-0000-0000-0000-000000000000'])
    assert.throws(() => parseOrganization(invalid))
  let resource: unknown
  const db = { settings: {
    item: () => ({ read: async () => ({ resource }) }),
    items: { async create(row: unknown) {
      if (resource) throw { code: 409 }
      resource = row
    } },
  } } as unknown as Database
  await assert.rejects(bindInstallation(id, db))
  const results = await Promise.allSettled([bindInstallation(id, db, true), bindInstallation(randomUUID(), db, true)])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  await bindInstallation(id, db)
  await assert.rejects(bindInstallation(randomUUID(), db), /already bound/)
})

test('check current keys, organization and actor for every request', async () => {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice] = f.members
  const call = client(api, alice.token)
  assert.deepEqual(await (await call()).json(), { userId: alice.userId, organizationId: f.organizationId })
  const org = client(api, f.orgKey.token)
  assert.equal((await org()).status, 401)
  assert.equal((await org('/agents', 'POST', { solutionId: 'fake' })).status, 400)
  assert.equal((await client(api, alice.token.replace(f.organizationId, randomUUID()))()).status, 401)
  assert.equal((await client(api, alice.token.slice(0,-1) + (alice.token.endsWith('a') ? 'b' : 'a'))()).status, 401)
  const current = client(api, f.issue(alice.userId).token)
  assert.equal((await call()).status, 401)
  const row = f.rows.get(alice.userId)!
  // The organization key acts as the organization's owner (owner, 2026-12-26), whatever happens to a member's record,
  // and is refused once the owner can't act.
  const owner = f.rows.get(f.ownerId)!
  for (const flag of ['pending', 'garbageBinAt']) {
    row[flag] = true
    assert.equal((await current()).status, 401)
    assert.equal((await org('/agents')).status, 200)
    delete row[flag]
    owner[flag] = true
    assert.equal((await org('/agents')).status, 401)
    delete owner[flag]
  }
  const tenant = f.rows.get(f.organizationId)!
  for (const record of [row, tenant]) {
    // Status codes are numbers: none or positive is usable; 0 and negative are not. Words are never read.
    for (const status of [1, 2, null]) {
      record.status = status
      assert.equal((await current()).status, 200, `status ${JSON.stringify(status)}`)
    }
    for (const status of [0, -1, -2, 1.5, '1', 'active', 'released', 'disabled', '', true]) {
      record.status = status
      assert.equal((await current()).status, 401, `status ${JSON.stringify(status)}`)
    }
    delete record.status
  }
  row.organizationId = randomUUID()
  assert.equal((await current()).status, 401)
  row.organizationId = f.organizationId
  f.rows.delete(f.organizationId)
  assert.equal((await current()).status, 401)
})

test('remote draft CRUD, member isolation and restart', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  t.after(f.cleanup)
  const start = () => createApi(openOrganization(f.organizationId, f.db))
  await checkApi(start(), f.organizationId, f.members[0], f.members[1])
  const list = await client(start(), f.members[0].token)('/agents')
  assert.equal((await list.json()).agents[0].name, 'Illustrator')
})
