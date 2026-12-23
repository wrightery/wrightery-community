import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { fixture, client } from '@wrightery/api/testing'

function setup() {
  const f = fixture()
  const api = (name: string) => createApi(openOrganization(f.organizationId, f.db, () => name))
  const alice = client(api('writing'), f.members[0].token)
  const bob = client(api('writing'), f.members[1].token)
  const other = client(api('research'), f.members[0].token)
  const create = async (path: string, draft: object) => {
    const response = await alice('/v1/' + path, 'POST', draft)
    assert.equal(response.status, 201, path)
    return (await response.json())[path === 'capabilities' ? 'capability' : path.slice(0,-1)]
  }
  return { f, alice, bob, other, create }
}

test('editor records and draft ids stay scoped to the application and owner', async () => {
  const { alice, bob, other, create, f } = setup()
  const draft = (await (await alice('/agents', 'POST', { name: 'Draft' })).json()).agent
  assert.equal((await other('/agents/' + draft.id)).status, 404)
  assert.deepEqual((await (await other('/agents')).json()).agents, [])
  const context = await create('contexts', { entityType: 'Text', content: 'British English', name: 'Style' })
  const cap = await create('capabilities', { entityType: 'SendEmail', authPlacement: 1, name: 'News' })
  const agent = await create('agents', { name: 'Writer' })
  const path = '/v1/agents/' + agent.id
  assert.equal((await alice('/v1/agents/options')).status, 200)
  const changes = { instruction: 'Write briefly', webSearch: 0, apiMode: 1, callableByAgents: -1,
    capabilityIds: [cap.id], instructionContextIds: [context.id], status: 1, outputFormat: 0 }
  assert.equal((await alice(path, 'PUT', changes)).status, 200)
  const read = await (await alice(path)).json()
  assert.equal(read.agent.instruction, changes.instruction)
  assert.equal(read.references.capabilities[0].id, cap.id)
  assert.equal(read.references.contexts[0].name, 'Style')
  const list = await (await alice('/v1/me/members?kinds=Agent')).json()
  assert.equal(list.members[0].agent.id, agent.id)
  assert.equal(f.rows.get(agent.id)?.agentVersion, 1)
  for (const who of [bob, other]) {
    assert.deepEqual((await (await who('/v1/me/members?kinds=Agent')).json()).members, [])
    assert.equal((await who(path)).status, 404)
    assert.equal((await who(path,'PUT',changes)).status, 404)
    assert.equal((await who(path,'DELETE')).status, 404)
    assert.deepEqual((await (await who('/v1/agents')).json()).agents, [])
    assert.equal((await who('/v1/agents', 'POST', { name: 'Other', ...changes })).status, 400)
  }
  for (const body of [{ owner: 'other' }, { status: true }, { webSearch: 'auto' }, { name: null },
    { capabilityIds: [context.id] }, { instructionContextIds: [cap.id] }])
    assert.equal((await alice(path, 'PUT', body)).status, 400)
  assert.equal((await alice(path, 'PUT', { capabilityIds: null })).status, 200)
  assert.equal((await (await alice(path)).json()).agent.capabilityIds, undefined)
  assert.equal((await alice(path, 'DELETE')).status, 204)
})

test('chat and drafts use the member, restrict saved tools and send no real email', async () => {
  const { alice, bob, create, f } = setup()
  const cap = await create('capabilities', { entityType: 'SendEmail', name: 'News', authPlacement: 1,
    emailProvider: 0, apiKey: 'fixture-key', emailFrom: 'sender@example.com', emailFromName: 'Sender',
    emailRecipients: ['team@example.com'] })
  const agent = await create('agents', { name: 'Assistant', capabilityIds: [cap.id] })
  const tools = await (await alice('/v1/agents/' + agent.id + '/tools', 'POST', { capabilityIds: [cap.id] })).json()
  assert.equal(tools.tools[0].contextId, cap.id)
  assert.equal((await alice('/v1/agents/' + agent.id, 'PUT', { enabledToolNames: [tools.tools[0].name] })).status, 200)
  const messages = [{ role: 'user', content: 'Send the weekly summary to the team.' }]
  const path = '/v1/capabilities/' + cap.id + '/chat'
  assert.equal((await bob(path, 'POST', { messages })).status, 404)
  assert.equal((await alice(path, 'POST', { messages: [] })).status, 400)
  assert.equal((await alice(path, 'POST', { messages })).status, 503)
  f.db.memberChatOrigin = 'https://meter.example'
  let sends = 0
  f.db.fetch = async (url, init) => {
    const request = new Request(url, init)
    if (request.url === 'https://api.resend.com/emails') {
      assert.equal(request.headers.get('authorization'), 'Bearer fixture-key')
      sends++
      return Response.json({ id: 'test-message' })
    }
    assert.equal(request.url, 'https://meter.example/api/v1/chat/completions')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + f.members[0].token)
    assert.equal(request.redirect, 'error')
    const data = await request.json()
    assert.ok(!JSON.stringify(data).includes('fixture-key'))
    const tool = data.tools?.[0]?.function
    const message = tool ? { tool_calls: [{ function: { name: tool.name, arguments:
      JSON.stringify({ subject: 'Summary', html: '<p>Weekly summary</p>' }) } }] } : { content: 'A short tagline' }
    return Response.json({ choices: [{ message }] })
  }
  const result = await alice('/v1/capabilities/ai/tagline', 'POST', { name: 'News' })
  assert.deepEqual(JSON.parse(await result.text()), { type: 'text', delta: 'A short tagline' })
  for (const url of [path, '/v1/agents/' + agent.id + '/chat']) {
    const reply = await alice(url, 'POST', { messages })
    assert.equal(reply.status, 200)
    assert.match(await reply.text(), /"type":"reply"/)
  }
  assert.equal(sends, 2)
  f.db.fetch = async () => new Response(null, { status: 402 })
  assert.equal((await alice(path, 'POST', { messages })).status, 402)
})

test('an editor archive copies dependencies without stored keys and cannot be applied by another member or reused', async () => {
  const { f, alice, create } = setup()
  const cap = await create('capabilities', { entityType: 'WebApi', authPlacement: 1, apiKey: 'hidden-token',
    uri: 'https://service.example/hidden-path', name: 'Quotes' })
  const context = await create('contexts', { entityType: 'Text', content: 'Short replies' })
  const agent = await create('agents', { name: 'Writer', capabilityIds: [cap.id], instructionContextIds: [context.id] })
  const out = await alice('/v1/portability/export', 'POST', { refs: [{ entity: 'Agent', id: agent.id }] })
  assert.equal(out.status, 200)
  assert.equal(out.headers.get('x-bundle-records'), '3')
  const zip = await out.blob()
  assert.doesNotMatch(await zip.text(), /hidden-token|hidden-path/)
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const form = new FormData()
  form.set('file', zip, 'editors.zip')
  const plan = await api(new Request('http://localhost/api/v1/portability/import/plan', {
    method: 'POST', body: form, headers: { authorization: 'Bearer ' + f.members[0].token } }))
  assert.equal(plan.status, 200)
  const { stagingId } = await plan.json()
  const apply = (idx: number) => client(api, f.members[idx].token)('/v1/portability/import','POST',{ stagingId, decisions: {} })
  assert.equal((await apply(1)).status, 410)
  const result = await (await apply(0)).json()
  assert.equal(result.summary.imported, 3)
  const copy = (await (await alice('/v1/agents/' + result.outcomes[2].id)).json()).agent
  assert.notEqual(copy.capabilityIds[0], cap.id)
  assert.notEqual(copy.instructionContextIds[0], context.id)
  assert.equal((await apply(0)).status, 410)
})

test('MCP advertises only the scoped saved resource and refuses unexpected methods and tool names', async () => {
  const { f, create } = setup()
  const api = createApi(openOrganization(f.organizationId, f.db, () => 'writing'))
  const cap = await create('capabilities', { entityType: 'SendEmail', authPlacement: 1, name: 'Mail' })
  const call = (method: string, member = 0) => api(new Request('http://localhost/api/mcp/capabilities/' + cap.id, {
    method: 'POST', headers: { authorization: 'Bearer ' + f.members[member].token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'wrong' } }) }))
  assert.equal((await call('tools/list',1)).status, 404)
  assert.equal((await (await call('tools/list')).json()).result.tools[0].name, 'send')
  assert.equal((await (await call('tools/call')).json()).error.code, -32602)
  assert.equal((await (await call('not-a-method')).json()).error.code, -32601)
})

test('only an owned legacy agent selects the previous editor, never a miss or another application', async () => {
  const { create, f, alice, bob, other } = setup()
  const agent = await create('agents', { name: 'Legacy' })
  const path = '/v1/agents/' + agent.id
  delete f.rows.get(agent.id)!.agentVersion
  const result = await alice(path)
  assert.equal(result.status, 409)
  assert.deepEqual(await result.json(), { error: 'legacy-agent' })
  assert.equal((await bob(path)).status, 404)
  assert.equal((await other(path)).status, 404)
  assert.equal((await alice(path, 'DELETE')).status, 404)
  assert.deepEqual((await (await other('/v1/me/members?kinds=Agent')).json()).members, [])
})
