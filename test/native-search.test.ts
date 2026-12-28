import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, creditsFor, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

const path = '/native-search', query = 'Public search terms'
const citation = { type: 'url_citation', url: 'https://example.org/source' }
function setup() {
  const f = fixture(), member = f.members[0]
  const api = createApi(openOrganization(f.organizationId, f.db))
  const send = client(api, member.token)
  const org = f.rows.get(f.organizationId)!
  const calls: Request[] = []
  const mock = (reply: (req: Request) => Response) => {
    f.db.fetch = async (url, init) => {
      const req = new Request(url, init)
      calls.push(req)
      return reply(req)
    }
  }
  f.db.gateway = { url: 'https://router.example/v1', key: 'gateway-only' }
  const usage = () => [...f.rows.values()].filter(r => r.entityName === 'CreditUsage')
  return { f, member, org, send, calls, usage, mock, run: () => send(path, 'POST', { query }),
    app: client(api, f.orgKey.token) }
}
function routed(url = citation.url) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Verified',
    annotations: [{ type: 'url_citation', url_citation: { url } }] } }],
    usage: { server_tool_use: { web_search_requests: 1 }, prompt_tokens: 23, prompt_tokens_details: { cached_tokens: 3 },
      completion_tokens: 4, cost: 0.018 } })
}

test('member only, bounded query, no forged route or payer, no paid dispatch without credit', async () => {
  const { app, send, run, mock, calls } = setup()
  mock(() => routed())
  assert.equal((await app(path,'POST',{ query })).status,404)
  assert.equal((await send(path)).status,405)
  for (const data of [{ query, userId: 'fake' }, { query, model: 'fake' }, { query: ' ' }, { query: 'a'.repeat(321) }])
    assert.equal((await send(path, 'POST', data)).status,400)
  assert.equal((await run()).status,402)
  assert.equal(calls.length,0)
})

test('personal Responses search requires a completed search and provider citation, no credit hold', async () => {
  const { f, member, mock, run, usage, org, calls } = setup()
  f.saveOpenAIKey(member.userId, 'personal')
  for (const status of ['completed','failed']) {
    mock(() => Response.json({ status: 'completed', output: [{ type: 'web_search_call', status },
      { type: 'message', content: [{ type: 'output_text', text: 'Found', annotations: [citation] }] }],
      usage: { input_tokens: 50, output_tokens: 5 } }))
    const body = await (await run()).json()
    assert.equal(body.text,status === 'completed' ? 'Found\n\n<' + citation.url + '>' : undefined)
    assert.equal(body.cost.credits,0)
  }
  assert.equal(calls.length,2)
  assert.equal(calls[0].headers.get('authorization'),'Bearer personal')
  assert.equal(calls[0].url,'https://api.openai.com/v1/responses')
  const data = await calls[0].json()
  assert.equal(data.tools[0].type,'web_search')
  assert.equal(data.max_tool_calls,1)
  assert.equal(data.store,false)
  assert.equal(org.creditReservations,undefined)
  assert.deepEqual(usage().map(row => row.outcome),[1,-1])
})

for (const personal of [true,false]) test('native gateway, one inclusive charge, with personal key refused = '+personal, async () => {
  const { f, member, org, run, mock, usage, calls } = setup()
  if (personal) f.saveOpenAIKey(member.userId,'personal')
  org.creditBalance = 1000
  mock(r => r.url.endsWith('/responses') ? new Response(null, { status:429 }) : routed())
  const response = await (await run()).json()
  assert.match(response.text,/example.org/)
  assert.equal(calls.length,personal ? 2 : 1)
  const last = calls.at(-1)!
  assert.equal(last.headers.get('authorization'),'Bearer gateway-only')
  const payload = await last.json()
  assert.deepEqual(payload.tools,[{ type:'openrouter:web_search', parameters:{ engine:'perplexity',max_uses:1, max_results:5, max_characters:2000 } }])
  assert.equal(payload.max_tool_calls,1)
  assert.equal(response.cost.credits,creditsFor(0.018))
  assert.equal(response.cost.breakdown[0].service,'web-search')
  assert.equal(usage().length,1)
  const [row] = usage()
  assert.equal(row.actorUserId,member.userId)
  assert.equal(row.outcome,1)
  assert.deepEqual(row.breakdown,[
    { model:'perplexity', service:2, gateway:personal ? 3 : 2, calls:1, usd:0.005, credits:creditsFor(0.005) },
    { model:payload.model, service:1, gateway:personal ? 3 : 2, calls:1,
    inputTokens:20,cachedInputTokens:3,outputTokens:4,usd:0.018-0.005,credits:creditsFor(0.018-0.005) }])
  assert.equal(f.rows.get(f.organizationId)!.creditBalance,1000-creditsFor(0.018))
  assert.equal(f.rows.get(f.organizationId)!.creditReservations,undefined)
})

test('billed but uncited output is metered as failed and cannot replace the original', async () => {
  const { org, run, mock, usage } = setup()
  org.creditBalance = 1000
  mock(() => routed('javascript:alert(1)'))
  const result = await (await run()).json()
  assert.equal(result.text,undefined)
  assert.equal(result.cost.usd,0.018)
  assert.equal(usage()[0].outcome,-1)
})

test('gateway timeout releases hold and personal timeout never initiates a second provider call', async () => {
  const { f, org, run, mock, member, calls } = setup()
  org.creditBalance = 1000
  mock(() => { throw new DOMException('timeout','TimeoutError') })
  assert.equal((await run()).status,503)
  assert.equal(f.rows.get(f.organizationId)!.creditBalance,1000)
  assert.equal(f.rows.get(f.organizationId)!.creditReservations,undefined)
  f.saveOpenAIKey(member.userId,'personal')
  assert.equal((await run()).status,503)
  assert.equal(calls.length,2)
})

test('missing gateway total uses the catalog search fee plus actual token counts', async () => {
  const { org, run, mock, usage } = setup()
  org.creditBalance = 1000
  mock(() => Response.json({ usage: { server_tool_use: { web_search_requests: 1 }, prompt_tokens: 100,
    completion_tokens: 10 } }))
  const result = await (await run()).json()
  assert.equal(result.cost.usd,0.005 + (100 * 2 + 10 * 10) / 1e6)
  assert.equal(usage()[0].outcome,-1)
})

test('search follows the catalog, organization, and member in order, with an independent personal key', async () => {
  const { f, org, app, member, calls, mock, run, send } = setup()
  org.creditBalance = 2000
  mock(() => routed())
  const choose = async (model: string | null) => {
    const res = await send('/settings','PATCH',{ models:{ webSearch:model } })
    assert.equal(res.status,200)
  }
  const route = async () => {
    assert.equal((await run()).status,200)
    const req = await calls.at(-1)!.json()
    return [req.model, req.tools[0].parameters?.engine ?? req.tools[0].type]
  }
  const patch = async (models: object) => {
    const r = await app('/v1/settings','PATCH',{ models })
    assert.equal(r.status,200)
    return (await r.json()).useCases.find((u: { key: string }) => u.key === 'webSearch')
  }
  const view = await patch({ platform:'anthropic/claude-opus-5.5' })
  assert.equal(view.defaultModel,'perplexity')
  assert.equal(view.options[0].model,'perplexity')
  assert.equal(view.options[0].name,'Perplexity Search')
  assert.equal((await route())[1],'perplexity')
  await patch({ webSearch:'exa' })
  assert.equal((await route())[1],'exa')
  await choose('@default:platform')
  assert.deepEqual(await route(),['anthropic/claude-opus-5.5','native'])
  await choose('anthropic/claude-sonnet-5.5')
  assert.deepEqual(await route(),['anthropic/claude-sonnet-5.5','native'])
  const other = client(createApi(openOrganization(f.organizationId, f.db)), f.members[1].token)
  await other(path,'POST',{ query })
  assert.equal((await calls.at(-1)!.json()).tools[0].parameters.engine,'exa')
  await choose(null)
  assert.equal((await route())[1],'exa')
  await patch({webSearch:null})
  assert.equal((await route())[1],'perplexity')
  await choose('exa')
  f.saveOpenAIKey(member.userId, 'personal')
  assert.deepEqual(await route(),['gpt-6.1-terra','web_search'])
})

test('an unbilled search-provider refusal tries one distinct backup, never an organization credit denial', async () => {
  const { org, mock, run, calls, usage } = setup()
  org.creditBalance = 1000
  mock(() => calls.length === 1 ? new Response(null,{ status:503 }) : routed())
  assert.equal((await run()).status,200)
  assert.equal(calls.length,2)
  assert.equal((await calls[0].json()).tools[0].parameters.engine,'perplexity')
  assert.equal((await calls[1].json()).tools[0].parameters.engine,'native')
  assert.deepEqual(usage().map(row=>row.outcome),[-1,1])
})

test('the agent requests web_search, then uses its own model and history to answer from tool evidence', async () => {
  const { org, mock, calls, send, usage } = setup()
  org.creditBalance = 2000
  const { agent } = await (await send('/v1/agents','POST',{ name:'Research' })).json()
  const url = '/v1/agents/' + agent.id
  const agentModel = 'openai/gpt-6.2-sol'
  assert.equal((await send(url,'PUT',{ webSearch:2, status:1, defaultModel:agentModel, instruction:'Act as a critic.' })).status,200)
  const messages = [{ role:'user', content:'My private draft' },{role:'assistant',content:'Understood'},
    { role:'user', content:'Look up independent reporting' }]
  const plan = { id:'call_7', type:'function', function:{ name:'web_search', arguments:JSON.stringify({ query }) } }
  const final = 'My analysis [source](' + citation.url + ')'
  mock(() => calls.length === 1 ? Response.json({ choices:[{ message:{ tool_calls:[plan] } }], usage:{cost:0.001} }) :
    calls.length === 2 ? routed() : Response.json({choices:[{ message:{ content:final } }], usage:{cost:0.003}}))
  const result = await send(url+'/chat','POST',{ messages })
  assert.equal(result.status,200)
  const raw = await result.text()
  assert.ok(raw.includes(final))
  assert.doesNotMatch(raw,/Verified|call_7/)
  const first = await calls[0].json()
  assert.equal(first.tool_choice.function.name,'web_search')
  const search = await calls[1].json()
  assert.equal(search.tools[0].parameters.engine,'perplexity')
  assert.equal(search.messages.at(-1).content,query)
  assert.doesNotMatch(JSON.stringify(search),/private draft|critic/)
  assert.notEqual(search.model,agentModel)
  const last = await calls[2].json()
  assert.equal(first.model,agentModel)
  assert.equal(last.model,agentModel)
  assert.match(last.messages[0].content,/critic/)
  assert.deepEqual(last.messages.slice(0,-2),first.messages)
  assert.deepEqual(last.messages.at(-2).tool_calls,[plan])
  assert.deepEqual(last.messages.at(-1),{role:'tool',tool_call_id:plan.id,content:'Verified\n\n<' + citation.url + '>'})
  assert.equal(last.tools,undefined)
  assert.equal(last.tool_choice,undefined)
  assert.equal(usage().length,3)
  await send(url+'/chat','POST',{ messages, webSearch:'off' })
  assert.equal(calls.length,4)
  assert.equal((await calls[3].json()).tools,undefined)
})

test('auto only searches on a tool call, and a failed final pass never returns the research notes or calls another tool', async () => {
  const { org, mock, calls, send } = setup()
  org.creditBalance = 2000
  const { agent } = await (await send('/v1/agents','POST',{name:'Research'})).json()
  const url = '/v1/agents/' + agent.id
  assert.equal((await send(url,'PUT',{webSearch:1,status:1})).status,200)
  const ask = () => send(url+'/chat','POST',{messages:[{role:'user',content:'Question'}]})
  const message = (reply:object) => Response.json({choices:[{message:reply}],usage:{cost:0.001}})
  mock(() => message({content:'No search needed'}))
  assert.match(await (await ask()).text(),/No search needed/)
  assert.equal(calls.length,1)
  const request = {tool_calls:[{id:'call_8',type:'function',function:{name:'web_search',arguments:JSON.stringify({query})}}]}
  for (const failure of [() => new Response(null,{status:503}), () => message(request)]) {
    const before: number = calls.length
    mock(() => calls.length === before + 1 ? message(request) : calls.length === before + 2 ? routed() : failure())
    const result = await ask()
    assert.equal(result.status,503)
    assert.doesNotMatch(await result.text(),/Verified|example.org|call_8/)
    assert.equal(calls.length,before+3)
  }
})

test('a personal search runs one tier up when the member turned the upgrade on', async () => {
  const { f, member, mock, run, calls } = setup()
  f.saveOpenAIKey(member.userId, 'personal')
  f.rows.set('member-model-settings-' + member.userId, { id: 'member-model-settings-' + member.userId,
    partitionKey: f.organizationId, entityName: 'Setting', entityType: 'MemberModelSettings', userId: member.userId,
    models: {}, upgradeOnOwnKey: 1, _etag: 'v0' })
  mock(() => Response.json({ status: 'completed', output: [{ type: 'web_search_call', status: 'completed' },
    { type: 'message', content: [{ type: 'output_text', text: 'Found', annotations: [citation] }] }],
    usage: { input_tokens: 50, output_tokens: 5 } }))
  const body = await (await run()).json()
  assert.equal((await calls[0].json()).model, 'gpt-6.2-sol')
  assert.equal(body.cost.credits, 0)
  assert.equal(body.cost.breakdown[0].model, 'openai/gpt-6.2-sol')
})

test('a Claude agent on its own Anthropic key asks for web_search by instruction, then answers from the tool result', async () => {
  const { f, member, org, mock, calls, send } = setup()
  org.creditBalance = 2000
  f.saveAnthropicKey(member.userId, 'claude-own')
  const { agent } = await (await send('/v1/agents','POST',{ name:'Research' })).json()
  const url = '/v1/agents/' + agent.id
  assert.equal((await send(url,'PUT',{ webSearch:2, status:1, defaultModel:'anthropic/claude-sonnet-5.5', instruction:'Act as a critic.' })).status,200)
  const final = 'My analysis [source](' + citation.url + ')'
  const claude = (content: object[], stop: string) => Response.json({ content, stop_reason: stop, usage: { input_tokens: 30, output_tokens: 6 } })
  const anthropic = 'https://api.anthropic.com/v1/messages'
  mock(req => req.url !== anthropic ? routed() : calls.filter(c => c.url === anthropic).length === 1
    ? claude([{ type:'tool_use', id:'toolu_7', name:'web_search', input:{ query } }], 'tool_use')
    : claude([{ type:'text', text: final }], 'end_turn'))
  const result = await send(url+'/chat','POST',{ messages:[{ role:'user', content:'Look up independent reporting' }] })
  assert.equal(result.status,200)
  const raw = await result.text()
  assert.ok(raw.includes(final))
  assert.doesNotMatch(raw,/toolu_7|claude-own/)
  const own = calls.filter(c => c.url === anthropic)
  assert.equal(own.length, 2)
  assert.ok(own.every(c => c.headers.get('x-api-key') === 'claude-own'))
  const first = await own[0].json()
  assert.equal(first.tool_choice.type, 'auto', 'a forced tool becomes an instruction')
  assert.match(JSON.stringify(first.messages.at(-1)), /Call the web_search tool now/)
  assert.equal(first.tools[0].name, 'web_search')
  assert.match(first.system, /critic/)
  const last = await own[1].json()
  assert.deepEqual(last.messages.at(-2).content.map((b: { type: string }) => b.type), ['tool_use'])
  assert.deepEqual(last.messages.at(-1).content.map((b: { type: string }) => b.type), ['tool_result'])
})
