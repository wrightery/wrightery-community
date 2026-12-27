import { badBody, headers, json, objectWith } from './responses.js'
import { randomUUID } from 'node:crypto'
import { findModel, type Model } from '@wrightery/models'
import { openAIKey, type Credential } from './credentials.js'
import { ACTION_CHAT, credits, creditsFor, FAILED, SUCCEEDED } from './credits.js'
import { modelFor, readChoices } from './settings.js'
import type { Database } from './store.js'

// The deployment may delegate other model providers to a metered member service.
// Never resolve a target from a request, an editor field or a forwarded host.
export function chatOrigin(value: string | undefined, development: boolean) {
  if (!value) return
  const u = new URL(value)
  if (u.origin !== value.replace(/\/$/, '') || u.protocol !== 'https:' &&
    !(development && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)))
    throw Error('Invalid member completion origin')
  return u.origin
}

type Message = { role: string; content: string }
type Action = { name: string; description: string; parameters: object; run: (args: Record<string, unknown>) => Promise<Response> }
type Reply = { content?: string; tool_calls?: { function?: { name?: string; arguments?: string } }[] }

const frames = (...events: object[]) => new Response(events.map(e => JSON.stringify(e) + '\n').join(''),
  { headers: { ...headers, 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
const unavailable = () => json({ error: 'model-unavailable' }, 503)

// These identities come from openOrganization and the authorized team lookup, never from the message body.
type Account = { organizationId: string; userId: string }
export type ModelCall = { payer: Account; executor: Account; solutionId?: string; credential: Credential
  storyboard?: 1
  owner?: { entityName: string; id: string } }
type Completion = { choices?: { message?: Reply; finish_reason?: string }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number } }
const count = (n?: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0
function tokens(model: string, usage: Completion['usage']) {
  const prompt = count(usage?.prompt_tokens)
  const cachedInputTokens = Math.min(prompt, count(usage?.prompt_tokens_details?.cached_tokens))
  return { model, service: 1, calls: 1, inputTokens: prompt - cachedInputTokens, cachedInputTokens,
    outputTokens: count(usage?.completion_tokens) }
}
function reply(body: Completion | null) {
  const choice = body?.choices?.[0]
  const message = choice?.message
  return message && (message.content || message.tool_calls?.length) && choice?.finish_reason !== 'length'
    ? message : unavailable()
}

async function complete(db: Database, req: Request, call: ModelCall, messages: Message[], actions: Action[] = [], requested?: string): Promise<Response | Reply> {
  const { payer, executor, credential, solutionId, owner } = call
  const maxTokens = call.storyboard === 1 ? 4096 : 2048
  if (credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
  const payload = { messages, stream: false, tools: actions.length ? actions.map(({ name, description, parameters }) =>
    ({ type: 'function', function: { name, description, parameters } })) : undefined }
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(24000)])
  const post = (url: string, authorization: string, body: object, send = db.fetch ?? fetch) =>
    send(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal,
      headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    const choices = !requested || requested.startsWith('@default:') ? await readChoices(db.settings, executor.organizationId) : {}
    const selected = requested || modelFor('chat', choices)
    const model = (/^@default:(standard|platform|fast)$/.test(selected) ? modelFor(selected.slice(9), choices) : selected)
      .replace(/:[\w-]+$/, '')
    const spec = findModel(model)
    const eligible = spec?.does.includes('chat') && /^openai\/gpt-\d/.test(model)
    const pay = credits(db.data, payer.organizationId, payer.userId, solutionId, executor.organizationId)
    const id = randomUUID()
    const delegated = executor.userId !== payer.userId || executor.organizationId !== payer.organizationId
    const personalKey = eligible ? await openAIKey(db, payer) : undefined
    const appKey = eligible && delegated && !personalKey ? await openAIKey(db, executor) : undefined

    // A refused direct attempt can fall back. A completed answer, tool call or truncated reply cannot be replayed.
    const direct = async (key: string) => {
      signal.throwIfAborted()
      const response = await post('https://api.openai.com/v1/chat/completions', 'Bearer ' + key,
        { ...payload, model: model.slice(7), max_completion_tokens: maxTokens }).catch(() => undefined)
      if (!response?.ok) {
        await response?.body?.cancel().catch(() => {})
        return
      }
      const body = await response.json().catch(() => null) as Completion | null
      const choice = body?.choices?.[0]
      if (body && (choice?.message?.content || choice?.message?.tool_calls?.length || choice?.finish_reason === 'length'))
        return body
    }
    // Only a requester supplying their own key is exempt from Wrightery model charges.
    if (personalKey) {
      const body = await direct(personalKey)
      if (body) {
        const answer = reply(body)
        await pay.personalChat(id, tokens(model, body.usage), owner, answer instanceof Response ? FAILED : SUCCEEDED)
        return answer
      }
    }
    signal.throwIfAborted()
    const gateway = db.gateway
    if (!spec || !eligible || (!gateway && !appKey)) {
      const authorization = req.headers.get('authorization')
      if (personalKey || !db.memberChatOrigin || !authorization) return unavailable()
      const result = await post(db.memberChatOrigin + '/api/v1/chat/completions', authorization,
        { ...payload, model: requested, max_tokens: maxTokens })
      if (result.status === 402) return json({ error: 'insufficient-credits' }, 402)
      return result.ok ? reply(await result.json()) : unavailable()
    }

    const request = { ...payload, model, max_tokens: maxTokens }
    // The app can use its own key or the gateway. Reserve the member's credits before either provider and settle once.
    return await paidCompletion(pay, id, owner, spec, request, async () => {
      if (appKey) {
        const body = await direct(appKey)
        if (body) return { route: 1, body, ok: true }
      }
      signal.throwIfAborted()
      if (!gateway) return { route: 3, body: null, ok: false }
      const result = await post(gateway.url + '/chat/completions', 'Bearer ' + gateway.key, request,
        gateway.fetch ?? db.fetch ?? fetch)
      return { route: personalKey || appKey ? 3 : 2, body: await result.json().catch(() => null), ok: result.ok }
    })
  } catch { return unavailable() }
}

// The hold, any refund, and the invoice all use the same authenticated payer.
async function paidCompletion(pay: ReturnType<typeof credits>, id: string, owner: ModelCall['owner'], spec: Model,
  request: { max_tokens: number }, send: () => Promise<{ route: 1 | 2 | 3; body: Completion | null; ok: boolean }>) {
  const input = spec.usdPerMillionInput, output = spec.usdPerMillionOutput
  if (input === undefined || output === undefined) return unavailable()
  const model = spec.id
  // Bound the prompt by its UTF-8 bytes plus message framing. Settle at the gateway's actual cost.
  const estimate = (Buffer.byteLength(JSON.stringify(request)) * input + request.max_tokens * output) / 1e6
  const reserve = creditsFor(estimate)
  const held = await pay.hold(id, ACTION_CHAT, reserve, reserve, owner)
  if ('status' in held) return held.status === 402 ? json({ error: 'insufficient-credits' }, 402) : unavailable()
  const result = await send().catch(() => undefined)
  if (!result) {
    await pay.release(id, FAILED)
    return unavailable()
  }
  const { body, ok, route } = result
  const used = tokens(model, body?.usage)
  const answer = ok ? reply(body) : unavailable()
  // Subscription grants affect our upstream bill only. Price app-funded OpenAI tokens at the catalog rate.
  const reported = route === 1 ? undefined : body?.usage?.cost
  const tokenUsd = (used.inputTokens * input + used.cachedInputTokens * (spec.usdPerMillionCachedInput ?? input) +
    used.outputTokens * output) / 1e6
  const usd = typeof reported === 'number' && Number.isFinite(reported) && reported > 0 ? reported :
    ok ? tokenUsd : 0
  if (!usd) {
    // Never charge the maximum reservation for a malformed reply with no usage.
    await pay.release(id, FAILED)
    return unavailable()
  }
  const settlement = await pay.settle(id, [{ ...used, gateway: route, usd }],
    answer instanceof Response ? FAILED : SUCCEEDED)
  return 'status' in settlement ? unavailable() : answer
}

const instructions: Record<string, string> = {
  tagline: 'Write one concise tagline under 200 characters. Return only the tagline.',
  text: 'Draft the requested field in the language of the submitted text. Return only the requested text.',
  'output-schema': 'Return a valid JSON schema matching the requested result. Output only JSON.',
  query: 'Draft a read-only query matching the requested data and engine. Return only the query.',
  postprocess: 'Write only the requested JavaScript postprocessing function.',
  'context-actions': 'Write concise instructions for using the described tools. Return only the instructions.',
}
export async function editorDraft(db: Database, req: Request, call: ModelCall, kind: string) {
  const input = await req.json().catch(() => null)
  if (!Object.hasOwn(instructions, kind) || !input || typeof input !== 'object' || Array.isArray(input)) return badBody()
  // Keep connection URLs, credentials and arbitrary nested editor state out of the model request.
  const data = Object.fromEntries(['name','entity','field','tagline','description','instruction','guidance','existing',
    'query','recordSchema','tableName','databaseName','prompt','sample','response','text','schema','language','title']
    .flatMap(k => typeof input[k] === 'string' && input[k].trim() ? [[k, input[k]]] : []))
  if (!Object.keys(data).length || JSON.stringify(data).length > 64000) return badBody()
  const answer = await complete(db, req, call, [{ role: 'system', content: instructions[kind] },
    { role: 'user', content: JSON.stringify(data) }])
  if (answer instanceof Response) return answer
  if (typeof answer.content !== 'string' || !answer.content.trim()) return unavailable()
  return frames({ type: 'text', delta: answer.content.trim() })
}

export function emailAction(run: Action['run']): Action {
  return { name: 'sendEmail', description: 'Actually send one email. Use only when explicitly asked to send. Omit to for saved recipients.',
    parameters: { type: 'object', additionalProperties: false, required: ['subject', 'html'],
      properties: { to: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, html: { type: 'string' } } },
    run: args => {
      if (!objectWith(args, ['to','subject','html']) || typeof args.subject !== 'string' || !args.subject.trim() ||
          typeof args.html !== 'string' || !args.html.trim() || args.to !== undefined &&
          (!Array.isArray(args.to) || !args.to.length || args.to.length > 50 ||
            args.to.some(t => typeof t !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)))) return Promise.resolve(badBody())
      return run(args)
    } }
}

export async function editorChat(db: Database, req: Request, call: ModelCall, member: { id: string; name: string; role: string },
  system: string, actions: Action[] = [], model?: string) {
  const body = await req.json().catch(() => null)
  const history = body?.messages
  if (!Array.isArray(history) || history.length > 30 || history.at(-1)?.role !== 'user' ||
      history.some(t => !t || !['user', 'assistant'].includes(t.role) || typeof t.content !== 'string' ||
        !t.content.trim() || t.content.length > 8000) || history.reduce((n,t) => n + t.content.length, 0) > 32000) return badBody()
  const messages = [{ role: 'system', content: system }, ...history.map(({ role, content }) => ({ role, content }))]
  const answer = await complete(db, req, call, messages, actions, model)
  if (answer instanceof Response) return answer
  let text = answer.content
  if (answer.tool_calls?.length) {
    // Never dispatch a guessed tool, a second action or a partially generated call.
    const fn = answer.tool_calls[0]?.function
    const action = actions.find(a => a.name === fn?.name)
    if (!action || answer.tool_calls.length !== 1 || req.signal.aborted) return unavailable()
    let args
    try { args = JSON.parse(fn?.arguments ?? '') } catch { return unavailable() }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return unavailable()
    const result = await action.run(args)
    if (!result.ok) return result
    const data = await result.json()
    text = data.ok === 1 ? (action.name === 'sendEmail' ? 'Email sent.' : JSON.stringify(data)) : data.message || 'The action failed.'
  }
  if (typeof text !== 'string' || !text.trim()) return unavailable()
  const memberId = member.id
  return frames({ type: 'responders', responders: [{ ...member, match: 1 }] }, { type: 'delta', memberId, delta: text },
    { type: 'reply', memberId, text, at: new Date().toISOString() }, { type: 'done' })
}
