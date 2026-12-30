import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// An agent's gender, for casting it in videos (Gary, 2026-12-30): one of three stated values, and the form's options
// say the API stores it, so an older API's form never asks for what it would drop.
test("an agent's gender is one of the stated values, and the form's options offer them", async () => {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const app = client(api, f.orgKey.token)
  const agent = (await (await app('/v1/agents', 'POST', { name: 'Leo Brandt', gender: 'man' })).json()).agent
  assert.equal(f.rows.get(agent.id)!.gender, 'man')
  for (const gender of ['male', 'Woman', 1, ''])
    assert.equal((await app('/v1/agents/' + agent.id, 'PUT', { gender })).status, 400)
  assert.equal((await app('/v1/agents/' + agent.id, 'PUT', { gender: 'nonbinary' })).status, 200)
  assert.equal(f.rows.get(agent.id)!.gender, 'nonbinary')
  assert.equal((await app('/v1/agents/' + agent.id, 'PUT', { gender: null })).status, 200)
  assert.equal(f.rows.get(agent.id)!.gender, undefined)
  const options = await (await app('/v1/agents/options')).json()
  assert.deepEqual(options.genders.map((g: { value: string }) => g.value), ['woman', 'man', 'nonbinary'])
})
