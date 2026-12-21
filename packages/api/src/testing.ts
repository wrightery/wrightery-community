import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

export function member(userId: string) {
  return { userId, token: randomBytes(32).toString('hex') }
}

type Handler = (req: Request) => Promise<Response>

export function client(api: Handler, token: string) {
  return (path = '', method = 'GET', body?: unknown) => api(new Request(
    'http://localhost/api/v1/me' + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
}

export async function checkApi(api: Handler, organizationId: string,
  first: ReturnType<typeof member>, second: ReturnType<typeof member>) {
  const alice = client(api, first.token)
  const bob = client(api, second.token)
  const me = await alice()
  assert.deepEqual(await me.json(), { organizationId, userId: first.userId })
  assert.match(me.headers.get('cache-control')!, /no-store/)
  assert.equal((await client(api, member('unknown').token)()).status, 401)
  assert.equal((await alice('/agents?organizationId=other')).status, 400)
  assert.equal((await alice('/agents', 'POST', { name: 'Ignored', organizationId: 'other' })).status, 400)
  assert.equal((await alice('/agents', 'POST', { name: '  ' })).status, 400)
  assert.deepEqual((await (await alice('/agents')).json()).agents, [])
  const draft = { name: 'Editor', instructions: 'Review a draft.' }
  const created = await alice('/agents', 'POST', draft)
  assert.equal(created.status, 201)
  const { agent } = await created.json()
  const path = '/agents/' + agent.id
  assert.deepEqual(agent, { ...draft, id: agent.id })
  assert.equal((await bob(path)).status, 404)
  assert.equal((await bob(path, 'PUT', { name: 'Hidden' })).status, 404)
  assert.equal((await bob(path, 'DELETE')).status, 404)
  assert.deepEqual((await (await bob('/agents')).json()).agents, [])
  assert.deepEqual(await (await alice(path)).json(), { agent })
  assert.equal((await alice(path, 'PUT', { userId: second.userId })).status, 400)
  assert.deepEqual(await (await alice(path, 'PUT', { name: 'Writer' })).json(),
    { agent: { ...agent, name: 'Writer' } })
  await alice('/agents', 'POST', { name: 'Illustrator' })
  const page = await (await alice('/agents?limit=1')).json()
  assert.equal(page.agents.length, 1)
  assert.equal(page.next, page.agents[0].id)
  const last = await (await alice('/agents?after=' + page.next)).json()
  assert.equal(last.agents.length, 1)
  assert.notEqual(last.agents[0].id, page.next)
  assert.equal(last.next, null)
  assert.equal((await (await alice('/agents?q=writer')).json()).agents.length, 1)
  assert.equal((await alice(path, 'DELETE')).status, 204)
  assert.equal((await alice(path)).status, 404)
}
