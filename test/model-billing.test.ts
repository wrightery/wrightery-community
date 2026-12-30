import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, creditsFor, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

const input = { messages: [{ role: 'user', content: 'Hello' }] }
const answer = (cost?: number) => Response.json({ choices: [{ message: { content: 'Hello!' } }],
  usage: { prompt_tokens: 16, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 8 }, cost } })
const direct = 'https://api.openai.com/v1/chat/completions'
const router = 'https://router.example/v1/chat/completions'

async function setup(owner = true) {
  const f = fixture()
  const who = owner ? f.issue(f.ownerId) : f.members[0]
  const api = createApi(openOrganization(f.organizationId, f.db))
  const send = client(api, who.token)
  const { agent } = await (await send('/v1/agents', 'POST', { name: 'Test', defaultModel: '@default:standard' })).json()
  const path = '/v1/agents/' + agent.id + '/chat'
  const account = () => f.rows.get(f.organizationId)!
  const usage = () => [...f.rows.values()].filter(r => r.entityName === 'CreditUsage')
  const calls: Request[] = []
  f.db.gateway = { url: 'https://router.example/v1', key: 'gateway-only' }
  const network = (handler: (request: Request) => Response | Promise<Response>) => {
    f.db.fetch = async (url, init) => {
      const request = new Request(url, init)
      calls.push(request)
      return handler(request)
    }
  }
  return { f, who, api, send, agent, path, calls, network, account, usage }
}

for (const owner of [true, false]) test('zero balance permits direct GPT calls by ' + (owner ? 'a signed-in app owner' : 'a member'), async () => {
  const { f, who, send, path, calls, network, usage, account } = await setup(owner)
  f.saveOpenAIKey(who.userId, 'synthetic-personal')
  network(() => answer(1))
  const result = await send(path, 'POST', input)
  assert.equal(result.status, 200)
  assert.deepEqual(calls.map(c => c.url), [direct])
  assert.equal(calls[0].headers.get('authorization'), 'Bearer synthetic-personal')
  assert.equal(calls[0].redirect, 'error')
  assert.match((await calls[0].json()).model, /^gpt-/)
  assert.equal(account().creditReservations, undefined)
  assert.equal(account().creditBalance, undefined)
  assert.equal(usage().length, 1)
  const [row] = usage()
  assert.equal(row.actorUserId, who.userId)
  assert.equal(row.credits, 0)
  assert.deepEqual(row.breakdown, [{ model: 'openai/gpt-6.1-terra', gateway: 1, service: 1, calls: 1,
    usd: 0, credits: 0, inputTokens: 8, cachedInputTokens: 8, outputTokens: 3 }])
  assert.doesNotMatch(JSON.stringify(row) + await result.text(), /synthetic-personal/)
})

for (const status of [401, 429, 500]) test('app owner pays once on OpenAI refusal ' + status, async () => {
  const { f, who, send, path, network, calls, account, usage } = await setup()
  f.saveOpenAIKey(who.userId, 'synthetic-personal')
  account().creditBalance = 1000
  network(req => req.url === direct ? new Response(null, { status }) : answer(0.003))
  assert.equal((await send(path, 'POST', { ...input, payer: f.members[1], organizationId: 'forged' })).status, 200)
  assert.deepEqual(calls.map(c => c.url), [direct, router])
  assert.equal(calls[1].headers.get('authorization'), 'Bearer gateway-only')
  assert.doesNotMatch(await calls[1].text(), /synthetic-personal|forged/)
  assert.equal(account().creditBalance, 1000 - creditsFor(0.003))
  assert.equal(account().creditReservations, undefined)
  assert.equal(usage().length, 1)
  assert.equal(usage()[0].actorUserId, f.ownerId)
  assert.equal((usage()[0].breakdown as { gateway: number }[])[0].gateway, 3)
})

test('a private agent cannot use another member’s key or spend their balance', async () => {
  const { f, send, path, network, calls, account, usage } = await setup(false)
  f.saveOpenAIKey(f.ownerId, 'other-person')
  network(() => answer(0.002))
  assert.equal((await send(path, 'POST', input)).status, 402)
  assert.equal(calls.length, 0)
  account().creditBalance = 1000
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.deepEqual(calls.map(c => c.url), [router])
  assert.equal((usage()[0].breakdown as { gateway: number }[])[0].gateway, 2)
})

test('no replay after cancellation, truncated content, a tool call or a usage write failure', async () => {
  for (const scenario of ['abort', 'length', 'tool', 'storage']) {
    const { f, who, api, path, network, calls, account } = await setup()
    f.saveOpenAIKey(who.userId, 'synthetic')
    account().creditBalance = 1000
    const controller = new AbortController()
    network(() => {
      if (scenario === 'abort') { controller.abort(); throw Error('cancelled') }
      if (scenario === 'length') return Response.json({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] })
      if (scenario === 'tool') return Response.json({ choices: [{ message: { tool_calls: [{ function: { name: 'unknown' } }] } }] })
      f.db.data.items.create = async () => { throw Error('offline') }
      return answer()
    })
    const response = await api(new Request('http://localhost/api' + path, { method: 'POST', signal: controller.signal,
      headers: { authorization: 'Bearer ' + who.token }, body: JSON.stringify(input) }))
    assert.equal(response.status, 503, scenario)
    assert.deepEqual(calls.map(c => c.url), [direct], scenario)
    assert.equal(account().creditBalance, 1000)
  }
})

test('a refused gateway releases the member hold and never retries a failed dispatch', async () => {
  const { f, who, send, path, network, calls, account, usage } = await setup()
  f.saveOpenAIKey(who.userId, 'personal')
  account().creditBalance = 1000
  network(req => req.url === direct ? new Response(null, { status: 429 }) : Response.json({ error: 'unavailable' }))
  assert.equal((await send(path, 'POST', input)).status, 503)
  assert.deepEqual(calls.map(c => c.url), [direct, router])
  assert.equal(account().creditReservations, undefined)
  assert.equal(account().creditBalance, 1000)
  assert.equal(usage()[0].status, -1)
  assert.equal(usage()[0].credits, 0)
})

test('an unsupported model never receives the personal key, and editor drafts use the same member routing', async () => {
  const { f, who, send, path, network, calls, agent } = await setup()
  f.saveOpenAIKey(who.userId, 'personal')
  f.db.memberChatOrigin = 'https://meter.example'
  network(() => answer())
  assert.equal((await send('/v1/agents/' + agent.id, 'PUT', { defaultModel: 'openai/gpt-oss-120b' })).status, 200)
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.equal(calls[0].url, 'https://meter.example/api/v1/chat/completions')
  assert.equal(calls[0].headers.get('authorization'), 'Bearer ' + who.token)
  for (const editor of ['agents', 'contexts', 'capabilities']) {
    assert.equal((await send('/v1/' + editor + '/ai/tagline', 'POST', { name: 'Editor' })).status, 200)
  }
  assert.deepEqual(calls.slice(1).map(req => req.url), [direct, direct, direct])
})

test('members sharing one organization pay for app-provided tokens while the signed-in key owner is exempt', async () => {
  const { f, api, who, agent, network, calls, account, usage } = await setup()
  const teamId = crypto.randomUUID()
  const scope = { organizationId: f.organizationId, partitionKey: f.organizationId, ownedBy: f.ownerId }
  f.rows.set(teamId, { ...scope, id: teamId, entityName: 'Team', members: [{ entityName: 'Agent', id: agent.id }],
    visibility: 1, publishAudience: 1, webSites: ['example.org'] })
  f.rows.set('setting-web-sites', { ...scope, id: 'setting-web-sites', entityName: 'Setting',
    entityType: 'WebSites', value: { domains: ['example.org'] } })
  const path = '/v1/teams/' + teamId + '/agents/' + agent.id + '/chat'
  f.saveOpenAIKey(who.userId, 'app')
  network(() => answer(0))
  account().creditBalance = 1000
  assert.equal((await client(api, who.token)(path, 'POST', input)).status, 200)
  assert.equal(account().creditBalance, 1000)
  assert.equal(usage()[0].credits, 0)
  assert.equal((await client(api, f.members[0].token)(path, 'POST', input)).status, 200)
  assert.equal(usage()[1].actorUserId, f.members[0].userId)
  const charge = creditsFor((8 * 2 + 8 * 0.1 + 3 * 10) / 1e6)
  assert.equal(usage()[1].credits, charge)
  assert.equal(account().creditBalance, 1000 - charge)
  assert.deepEqual(calls.map(req => req.url), [direct, direct])
})

// A person's upgrade setting (their member model settings row's `upgradeOnOwnKey`).
const upgradeSetting = (f: ReturnType<typeof fixture>, userId: string, upgradeOnOwnKey: 1 | -1) =>
  f.rows.set('member-model-settings-' + userId, { id: 'member-model-settings-' + userId, partitionKey: f.organizationId,
    entityName: 'Setting', entityType: 'MemberModelSettings', userId, models: {}, upgradeOnOwnKey, _etag: 'v0' })

test('on their own key a payer who turned the upgrade on runs one tier up; every fallback runs the chosen model', async () => {
  const { f, who, send, path, calls, network, usage, account } = await setup()
  f.saveOpenAIKey(who.userId, 'synthetic-personal')
  upgradeSetting(f, who.userId, 1)
  network(() => answer(1))
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.equal((await calls[0].json()).model, 'gpt-6.2-sol', 'Terra runs as Sol on the own key')
  assert.equal((usage()[0].breakdown as { model: string }[])[0].model, 'openai/gpt-6.2-sol')
  assert.equal(usage()[0].credits, 0)
  account().creditBalance = 1000
  network(req => req.url === direct ? new Response(null, { status: 401 }) : answer(0.003))
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.deepEqual(calls.slice(1).map(c => c.url), [direct, router])
  assert.equal((await calls[1].json()).model, 'gpt-6.2-sol')
  assert.equal((await calls[2].json()).model, 'openai/gpt-6.1-terra', 'the gateway runs the chosen model on credits')
  assert.equal(account().creditBalance, 1000 - creditsFor(0.003))
})

test('the upgrade turned off, or another member’s, leaves the chosen model on the own key', async () => {
  const { f, who, send, path, calls, network } = await setup()
  f.saveOpenAIKey(who.userId, 'synthetic-personal')
  upgradeSetting(f, who.userId, -1)
  upgradeSetting(f, f.members[1].userId, 1)
  network(() => answer(1))
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.equal((await calls[0].json()).model, 'gpt-6.1-terra')
})

test('agent chat streams immediately and retracts an interrupted reply', {timeout:3000}, async()=>{
  const {send,path,network,account}=await setup()
  account().creditBalance=2000
  let disconnect!:()=>void
  network(()=>new Response(new ReadableStream({start(out){
    out.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'))
    disconnect=()=>out.close()
  }}),{headers:{'content-type':'text/event-stream'}}))
  const reader=(await send(path,'POST',input)).body!.pipeThrough(new TextDecoderStream()).getReader()
  assert.match((await reader.read()).value!,/responders/)
  assert.match((await reader.read()).value!,/Partial/)
  disconnect()
  let rest=''
  for(;;){const chunk=await reader.read();if(chunk.done)break;rest+=chunk.value}
  assert.match(rest,/"reset":true/)
  assert.match(rest,/memberError/)
  assert.doesNotMatch(rest,/"type":"reply"/)
})

const improvePath = '/v1/improvements'
const edit = { text: ' A book about homes. ', prompt: ' Make it specific. ' }
test('Improve with AI uses the actual own-key model, costs zero credits and logs only model usage', async () => {
  const { f, who, send, network, calls, usage, account } = await setup(false)
  f.saveOpenAIKey(who.userId, 'personal-only')
  assert.equal((await send('/settings', 'PATCH', {upgradeOnOwnKey:1})).status, 200)
  network(() => Response.json({choices:[{message:{content:'\x60\x60\x60md\n“Buying a first home”\n\x60\x60\x60'}}],usage:{prompt_tokens:21,completion_tokens:8}}))
  const result = await send(improvePath,'POST',{...edit,model:'@default:assistant'})
  assert.equal(result.status,200)
  assert.deepEqual(await result.json(),{model:'openai/gpt-6.2-sol',text:'Buying a first home'})
  assert.equal(calls[0].url,direct)
  const req=await calls[0].json()
  assert.equal(req.model,'gpt-6.2-sol')
  assert.equal(req.messages[1].content,'Text:\nA book about homes.\n\nInstruction:\nMake it specific.')
  assert.equal(req.max_completion_tokens,6000)
  assert.equal(usage().length,1)
  assert.equal(usage()[0].credits,0)
  assert.equal(usage()[0].actorUserId,who.userId)
  const lines=usage()[0].breakdown
  assert.ok(Array.isArray(lines))
  assert.equal(lines[0].model,'openai/gpt-6.2-sol')
  assert.doesNotMatch(JSON.stringify(usage()),/personal-only|book about homes|Make it specific/)
  assert.equal(account().creditBalance,undefined)
  await send('/settings','PATCH',{upgradeOnOwnKey:-1})
  assert.equal((await (await send(improvePath,'POST',edit)).json()).model,'openai/gpt-6.1-terra')
})

test('a refused own-key rewrite pays once on the original model and preserves the requested effort',async()=>{
  const { f, who, send, network, calls, usage, account } = await setup(false)
  account().creditBalance=1000
  upgradeSetting(f,who.userId,1)
  f.saveOpenAIKey(who.userId,'personal-only')
  network(request=>request.url===direct ? new Response(null,{status:429}) : answer(0.003))
  const response=await send(improvePath,'POST',{...edit,model:'@default:remove-ai-tone'})
  assert.deepEqual(await response.json(),{model:'openai/gpt-6.2-sol',text:'Hello!'})
  assert.deepEqual(calls.map(c=>c.url),[direct,router])
  const [first,second]=await Promise.all(calls.map(c=>c.json()))
  assert.equal(first.model,'gpt-6.3-astra')
  assert.equal(first.reasoning_effort,'low')
  assert.equal(second.model,'openai/gpt-6.2-sol')
  assert.deepEqual(second.reasoning,{effort:'low'})
  assert.equal(account().creditBalance,1000-creditsFor(0.003))
  assert.equal(usage().length,1)
  const lines=usage()[0].breakdown
  assert.ok(Array.isArray(lines))
  assert.equal(lines[0].gateway,3)
  assert.equal(lines[0].model,'openai/gpt-6.2-sol')
})

test('rewrite settings support root follows, explicit overrides and non-GPT models on the shared gateway', async()=>{
  const { send, network, calls, account, f, who }=await setup()
  account().creditBalance=1000
  f.saveOpenAIKey(who.userId,'personal-only')
  upgradeSetting(f,who.userId,1)
  const chosen='anthropic/claude-sonnet-5.5'
  const settings=await send('/v1/settings','PATCH',{models:{improve:'@default:standard',standard:chosen}})
  assert.equal(settings.status,200)
  network(()=>answer(0.002))
  assert.equal((await (await send(improvePath,'POST',edit)).json()).model,chosen)
  assert.equal(calls[0].url,router)
  assert.equal((await calls[0].json()).model,chosen)
  for(const model of ['@default:fast','@default:translation','openai/gpt-6.1-terra']){
    const result=await send(improvePath,'POST',{...edit,model,reasoningEffort:'medium'})
    assert.equal((await result.json()).model,'openai/gpt-6.2-sol')
    assert.equal((await calls.at(-1)!.json()).reasoning_effort,'medium')
  }
})

test('rewrites refuse anonymous, app-funded, invalid, over-limit and unfunded requests before generation',async()=>{
  const { f, api, send, calls }=await setup()
  assert.equal((await client(api,f.orgKey.token)(improvePath,'POST',edit)).status,403)
  assert.equal((await client(api,'bad')(improvePath,'POST',edit)).status,401)
  assert.equal((await send(improvePath)).status,405)
  for(const invalid of [{text:''},{prompt:' '},{text:'x'.repeat(12001)},{prompt:'x'.repeat(4001)},
    {model:'@default:unknown'},{model:'openai/gpt-image-2.6-flare'},{reasoningEffort:'extreme'},{payer:f.ownerId}])
    assert.equal((await send(improvePath,'POST',{...edit,...invalid})).status,400)
  assert.equal((await send(improvePath,'POST',edit)).status,402)
  assert.equal(calls.length,0)
})

test('an empty improvement cannot trigger a paid replay or be applied',async()=>{
  const { f, who, send, network, calls, account }=await setup()
  account().creditBalance=1000
  f.saveOpenAIKey(who.userId,'personal-only')
  network(()=>Response.json({choices:[{message:{content:''}}],usage:{prompt_tokens:10}}))
  const response=await send(improvePath,'POST',edit)
  assert.equal(response.status,502)
  assert.deepEqual(calls.map(c=>c.url),[direct])
  assert.equal(account().creditBalance,1000)
})

// Claude on the member's own Anthropic key (Gary, 2026-12-27): the Messages API, streamed, zero credits.
const anthropic = 'https://api.anthropic.com/v1/messages'
const sse = (...events: { type: string }[]) => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
const claudeAgent = async (send: ReturnType<typeof client>, id: string, model = 'anthropic/claude-sonnet-5.5') =>
  assert.equal((await send('/v1/agents/' + id, 'PUT', { defaultModel: model })).status, 200)

test('a Claude agent streams on the member’s own Anthropic key at zero credits, before the stream ends', {timeout:3000}, async () => {
  const { f, who, send, path, agent, calls, network, usage, account } = await setup()
  f.saveAnthropicKey(who.userId, 'synthetic-claude')
  await claudeAgent(send, agent.id)
  let finish!: () => void
  network(() => new Response(new ReadableStream({ start(out) {
    const say = (text: string) => out.enqueue(new TextEncoder().encode(text))
    say(sse({ type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 5 } } } as never,
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as never,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } as never))
    finish = () => { say(sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' there' } } as never,
      { type: 'content_block_stop', index: 0 } as never,
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } } as never,
      { type: 'message_stop' })); out.close() }
  } }), { headers: { 'content-type': 'text/event-stream' } }))
  const reader = (await send(path, 'POST', input)).body!.pipeThrough(new TextDecoderStream()).getReader()
  let seen = ''
  while (!/Hello/.test(seen)) seen += (await reader.read()).value
  assert.doesNotMatch(seen, /there/, 'the first words show while the rest is still withheld')
  finish()
  let rest = ''
  for (;;) { const chunk = await reader.read(); if (chunk.done) break; rest += chunk.value }
  assert.match(seen + rest, /there/)
  assert.deepEqual(calls.map(c => c.url), [anthropic])
  const [call] = calls
  assert.equal(call.headers.get('x-api-key'), 'synthetic-claude')
  assert.equal(call.headers.get('authorization'), null)
  assert.ok(call.headers.get('anthropic-version'))
  assert.equal(call.redirect, 'error')
  const body = await call.json()
  assert.equal(body.model, 'claude-sonnet-5-5')
  assert.equal(body.stream, true)
  assert.ok(body.messages.every((m: { role: string }) => m.role === 'user' || m.role === 'assistant'))
  assert.equal(account().creditReservations, undefined)
  assert.equal(usage().length, 1)
  assert.equal(usage()[0].credits, 0)
  assert.deepEqual(usage()[0].breakdown, [{ model: 'anthropic/claude-sonnet-5.5', gateway: 1, service: 1, calls: 1,
    usd: 0, credits: 0, inputTokens: 20, cachedInputTokens: 5, outputTokens: 4 }])
  assert.doesNotMatch(JSON.stringify(usage()) + seen + rest, /synthetic-claude/)
})

test('a refused Claude key falls back once to the gateway on credits; the upgrade runs one tier up only on the key', async () => {
  const { f, who, send, path, agent, calls, network, account } = await setup()
  f.saveAnthropicKey(who.userId, 'synthetic-claude')
  await claudeAgent(send, agent.id)
  upgradeSetting(f, who.userId, 1)
  account().creditBalance = 1000
  network(req => req.url === anthropic ? new Response(null, { status: 401 }) : answer(0.003))
  assert.equal((await send(path, 'POST', input)).status, 200)
  assert.deepEqual(calls.map(c => c.url), [anthropic, router])
  assert.equal((await calls[0].json()).model, 'claude-opus-5-5', 'Sonnet runs as Opus on the own key')
  assert.equal((await calls[1].json()).model, 'anthropic/claude-sonnet-5.5', 'the gateway runs the chosen model')
  assert.doesNotMatch(await calls[1].text().catch(() => ''), /synthetic-claude/)
  assert.equal(account().creditBalance, 1000 - creditsFor(0.003))
})

test('an OpenAI key never pays for Claude, nor an Anthropic key for GPT', async () => {
  for (const [save, model] of [['openai', 'anthropic/claude-sonnet-5.5'], ['anthropic', '@default:standard']] as const) {
    const { f, who, send, path, agent, calls, network, account } = await setup()
    if (save === 'openai') f.saveOpenAIKey(who.userId, 'synthetic-key')
    else f.saveAnthropicKey(who.userId, 'synthetic-key')
    await claudeAgent(send, agent.id, model)
    account().creditBalance = 1000
    network(() => answer(0.003))
    assert.equal((await send(path, 'POST', input)).status, 200, model)
    assert.deepEqual(calls.map(c => c.url), [router], model)
    assert.equal(calls[0].headers.get('authorization'), 'Bearer gateway-only')
  }
})

test('photo briefs use the member model, refuse links and never put image bytes in usage records',async()=>{
  const { f, who, send, network, calls, usage } = await setup(false)
  f.saveOpenAIKey(who.userId,'personal-only')
  network(()=>Response.json({choices:[{message:{content:'Animated scene with warm light.'}}],usage:{prompt_tokens:20,completion_tokens:7}}))
  const photo='data:image/jpeg;base64,'+Buffer.from([255,216,255,224,0,0,255,217]).toString('base64')
  for(const value of ['https://example.org/private','data:image/jpeg;base64,notvalid',photo.repeat(5000)])
    assert.equal((await send(improvePath,'POST',{videoPhoto:value})).status,400)
  assert.equal(calls.length,0)
  const response=await send(improvePath,'POST',{videoPhoto:photo})
  assert.equal(response.status,200)
  assert.equal((await response.json()).text,'Animated scene with warm light.')
  assert.equal((await calls[0].json()).messages[1].content[1].image_url.url,photo)
  assert.ok(!JSON.stringify(usage()).includes(photo))
})
