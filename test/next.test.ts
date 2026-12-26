import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { connect, createApi, host, openOrganization } from '@wrightery/api'
import { createNextHandlers } from '@wrightery/api/next'
import { client, fixture } from '@wrightery/api/testing'

test('no database fallback, retry failed initialization and share success', async () => {
  assert.throws(() => connect({}))
  const config = { DATABASE_KEY: 'test', DATABASE_ID: 'test', DATABASE_CONTAINER_ID_FOR_DATA: 'data',
    DATABASE_CONTAINER_ID_FOR_SETTINGS: 'settings', ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') }
  for (const [profile, account] of [['development','example-prod'],['production','example-dev'],['development','localhost']])
    assert.throws(() => connect({ ...config, NODE_ENV: 'production', WRIGHTERY_PROFILE: profile,
      DATABASE_URI: 'https://' + account + '.documents.azure.com' }))
  const missing = createNextHandlers({ configKey: 'TEST_MISSING_CONFIG', open: () => async () => undefined })
  assert.equal((await client(missing.GET, 'none')()).status, 503)
  let starts = 0
  const call = client(host(async () => {
    if (++starts === 1) throw Error('unavailable')
    return async () => undefined
  }), 'none')
  assert.equal((await call()).status, 503)
  assert.equal((await call()).status, 401)
  assert.equal((await call()).status, 401)
  assert.equal(starts, 2)
})

test('a Clerk session goes through the shared check: GET /api/me names the account its sign-in is, nothing else opens', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  process.env.CLERK_JWT_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const iss = process.env.CLERK_ISSUER = 'https://example.clerk.accounts.dev'
  const azp = process.env.CLERK_AUTHORIZED_PARTIES = 'https://example.org'
  function jwt(overrides = {}) {
    const now = Math.floor(Date.now() / 1000)
    const payload = [{ alg: 'RS256', typ: 'JWT', kid: 'test' },
      { sub: 'user_example', sid: 'sess_test', iss, azp, exp: now + 60, iat: now, nbf: now - 1, ...overrides }]
      .map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.')
    return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')
  }
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const [alice, bob] = f.members.map(m => f.rows.get(m.userId)!)
  // Alice's account answers to the session's sign-in through a linked sign-in; Bob's email is the same, and never counts.
  alice.signIns = [{ authProvider: 'clerk:writing:' + iss, externalId: 'user_example' }]
  bob.email = alice.email = 'same@example.com'
  const me = (token: string, path = '/api/me', headers: Record<string, string> = {}) =>
    api(new Request('https://example.org' + path, { headers: { authorization: 'Bearer ' + token, ...headers } }))
  const answer = await me(jwt())
  assert.equal(answer.status, 200)
  assert.deepEqual(await answer.json(), { organizationId: f.organizationId, userId: alice.id })
  // A session opens nothing else yet: the member's key does.
  assert.equal((await me(jwt(), '/api/v1/agents')).status, 401)
  assert.equal((await me(f.members[0].token, '/api/v1/agents')).status, 200)
  // A key answers /api/me too, as its own user.
  assert.deepEqual(await (await me(f.members[1].token)).json(), { organizationId: f.organizationId, userId: bob.id })
  // Never a cookie, never a bad, expired, foreign or pending session, never another issuer's sign-in, never two accounts.
  assert.equal((await api(new Request('https://example.org/api/me', { headers: { cookie: '__session=' + jwt() } }))).status, 401)
  for (const token of ['bad', jwt({ exp: 1 }), jwt({ iss: 'https://wrong.example' }), jwt({ azp: 'https://other.example' }),
    jwt({ sts: 'pending' }), jwt({ sub: 'user_nobody' })])
    assert.equal((await me(token)).status, 401)
  alice.signIns = [{ authProvider: 'clerk:writing:https://other.clerk.accounts.dev', externalId: 'user_example' }]
  assert.equal((await me(jwt())).status, 401)
  alice.signIns = [{ authProvider: 'clerk:writing:' + iss, externalId: 'user_example' }]
  bob.authProvider = 'clerk:writing:' + iss
  bob.externalId = 'user_example'
  assert.equal((await me(jwt())).status, 401)
  delete process.env.CLERK_JWT_KEY
  delete bob.authProvider
  delete bob.externalId
  assert.equal((await me(jwt())).status, 401)
})
