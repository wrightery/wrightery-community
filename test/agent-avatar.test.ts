import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// An agent's photo (moved from the platform, 2026-12-26): short-lived upload addresses for `{org}/avatar/{id}.jpeg` and
// its thumb, only for the agent's owner, and the agent's `avatar` only ever its own upload.
test("an agent's photo: upload addresses for its owner only, the old photo retired first, and only its own upload saved", async () => {
  const f = fixture()
  const retired: string[] = []
  const base = 'https://wrighterydev.blob.core.windows.net/public'
  Object.assign(f.db, { publicFiles: {
    address: (path: string) => `${base}/${path}`,
    uploadUrl: (path: string, contentType: string) => ({ uploadUrl: `${base}/${path}?sas=${contentType}`, publicUrl: `${base}/${path}`,
      expiresOn: new Date(Date.now() + 300000).toISOString() }),
    retire: async (path: string) => { retired.push(path) },
  } })
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const app = client(api, f.orgKey.token)
  const agent = (await (await app('/v1/agents', 'POST', { name: 'Maya Bennett' })).json()).agent
  const path = '/v1/agents/' + agent.id + '/avatar/upload-url'
  assert.equal((await app(path, 'POST', { contentType: 'image/png' })).status, 400)
  assert.equal((await app(path, 'POST', { contentType: 'image/jpeg', extra: 1 })).status, 400)
  assert.equal((await app(path)).status, 405)
  const urls = await (await app(path, 'POST', { contentType: 'image/jpeg' })).json()
  const key = `${f.organizationId}/avatar/${agent.id}.jpeg`
  assert.equal(urls.publicUrl, `${base}/${key}`)
  assert.equal(urls.key, key)
  assert.match(urls.thumbUploadUrl, new RegExp(`/${f.organizationId}/avatar/${agent.id}\\.thumb\\.jpeg\\?`))
  assert.deepEqual(retired.sort(), [key, `${f.organizationId}/avatar/${agent.id}.thumb.jpeg`].sort())
  // Someone else's agent is not theirs to reach.
  assert.equal((await alice(path, 'POST', { contentType: 'image/jpeg' })).status, 404)
  // The agent's own upload saves; any other address never does.
  for (const avatar of ['https://example.com/me.jpeg', `${base}/${f.organizationId}/avatar/${f.members[0].userId}.jpeg`])
    assert.equal((await (await app('/v1/agents/' + agent.id, 'PUT', { avatar })).json()).error, 'invalid-avatar')
  const saved = await app('/v1/agents/' + agent.id, 'PUT', { avatar: urls.publicUrl + '?v=2' })
  assert.equal(saved.status, 200)
  assert.equal(f.rows.get(agent.id)!.avatar, urls.publicUrl + '?v=2')
  const replacement = await (await app(path, 'POST', { contentType: 'image/jpeg' })).json()
  assert.notEqual(replacement.key, key)
  assert.ok(replacement.thumbUploadUrl.startsWith(replacement.publicUrl.replace(/\.jpeg$/, '.thumb.jpeg?')))
  assert.equal(retired.length, 2, 'replacement leaves the saved photo and thumbnail in place')
  const save = (avatar: string, extra = {}) => app('/v1/agents/' + agent.id, 'PUT', { avatar, ...extra })
  assert.equal((await save(replacement.publicUrl, { name: '' })).status, 400)
  assert.equal(f.rows.get(agent.id)!.avatar, urls.publicUrl + '?v=2')
  assert.equal((await save(replacement.publicUrl.replace(agent.id, f.members[0].userId))).status, 400)
  assert.equal((await save(replacement.publicUrl.replace(f.organizationId, f.members[0].userId))).status, 400)
  assert.equal((await save(replacement.publicUrl + '?v=3')).status, 200)
  assert.equal(f.rows.get(agent.id)!.avatar, replacement.publicUrl + '?v=3')
  assert.equal((await app('/v1/agents/' + agent.id, 'PUT', { avatar: null })).status, 200)
  assert.equal(f.rows.get(agent.id)!.avatar, undefined)
  // Without public storage settings there are no upload addresses.
  delete (f.db as { publicFiles?: unknown }).publicFiles
  assert.equal((await app(path, 'POST', { contentType: 'image/jpeg' })).status, 503)
  void bob
})
