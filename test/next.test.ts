import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { connect, host } from '@wrightery/api'
import { createNextHandlers, sessionResponse } from '@wrightery/api/next'
import { client } from '@wrightery/api/testing'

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

test('Clerk signed session only, no fallback from bad bearer to cookie', async () => {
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
  const get = (headers: Record<string, string>) => sessionResponse(new Request('https://example.org/api/me', { headers }))
  const cookie = '__session=' + jwt()
  assert.deepEqual(await (await get({ cookie })).json(), { userId: 'user_example' })
  assert.equal((await get({ authorization: 'Bearer ' + jwt() })).status, 200)
  for (const token of ['bad', jwt({ exp: 1 }), jwt({ iss: 'https://wrong.example' }), jwt({ azp: 'https://other.example' }), jwt({ sts: 'pending' })])
    assert.equal((await get({ cookie, authorization: 'Bearer ' + token })).status, 401)
})
