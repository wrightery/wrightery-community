import { test } from 'node:test'
import assert from 'node:assert/strict'
import { developmentEnv, developmentPort } from '../packages/api/dev.mjs'

test('port priority is CLI, process, file, default', () => {
  const env = developmentEnv({ PORT: '3200' }, { PORT: '3150' })
  assert.equal(developmentPort('3101', env.PORT, ['--','-p','3300']), '3300')
  assert.equal(developmentPort('3101', env.PORT, ['--port=3301']), '3301')
  assert.equal(developmentPort('3101', env.PORT, []), '3200')
  assert.equal(developmentPort('3101', developmentEnv({}, { PORT: '3150' }).PORT, []), '3150')
  assert.equal(developmentPort('3101', undefined, []), '3101')
  for (const value of ['-1','0','65536','bad','3.5']) assert.throws(() => developmentPort('3102',value,[]))
  assert.throws(() => developmentPort('3102',undefined,['--port']))
})

test('dev imports only remote adapter values and rejects production or local storage', () => {
  const env = developmentEnv({}, { WRIGHTERY_DEV_SETTINGS: 'lab', DATABASE_ID: 'custom' }, () => ({
    DATABASE_URI: 'https://sample-dev.documents.azure.com', DATABASE_ID: 'other', PORT: '9999',
    OTHER_SECRET: 'unrelated', WRIGHTERY_ORGANIZATION: 'other',
  }))
  assert.equal(env.DATABASE_ID,'custom')
  assert.equal(env.WRIGHTERY_PROFILE,'development')
  assert.equal(env.PORT,undefined)
  assert.equal(env.OTHER_SECRET,undefined)
  assert.equal(env.WRIGHTERY_ORGANIZATION,undefined)
  assert.throws(() => developmentEnv({}, { WRIGHTERY_PROFILE: 'production' }))
  for (const DATABASE_URI of ['file:test', 'http://localhost','https://sample-prod.documents.azure.com'])
    assert.throws(() => developmentEnv({}, { DATABASE_URI }))
})
