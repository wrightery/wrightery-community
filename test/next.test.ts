import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNextHandlers } from '@wrightery/api/next'
import { member, client } from '@wrightery/api/testing'

test('host reads settings lazily, fails closed and reuses successful initialization', async t => {
  const configKey = 'WRIGHTERY_TEST_CONFIG'
  const options = { example: 'test' }
  const previous = process.env[configKey]
  t.after(() => {
    if (previous === undefined) delete process.env[configKey]
    else process.env[configKey] = previous
  })
  delete process.env[configKey]
  let starts = 0
  const handlers = createNextHandlers({
    configKey,
    open(input, directory) {
      starts++
      assert.deepEqual(input, options)
      assert.equal(directory, process.env.WRIGHTERY_DATA_DIR || '.data')
      return { resolve: () => undefined }
    },
  })
  const user = member('alice')
  assert.equal((await client(handlers.GET, user.token)()).status, 503)
  process.env[configKey] = '{broken'
  const failure = await client(handlers.GET, user.token)()
  assert.equal(failure.status, 503)
  assert.deepEqual(await failure.json(), { error: 'service-unavailable' })
  assert.equal(starts, 0)
  process.env[configKey] = JSON.stringify(options)
  for (const [method, api] of Object.entries(handlers))
    assert.equal((await client(api, user.token)('/agents', method)).status, 401)
  assert.equal(starts, 1)
})
