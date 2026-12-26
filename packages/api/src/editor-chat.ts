import { badBody, headers, json, objectWith } from './responses.js'
import type { Credential } from './credentials.js'
import type { Database } from './store.js'

// One trusted, deployment-configured completion service meters the authenticated member.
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

// A model call is the member's, paid with their own key (CLAUDE.md, the user pays): only a member's key may make one,
// as the shared credential check (auth.ts) says; that key is forwarded, never checked again here.
async function complete(db: Database, req: Request, credential: Credential, messages: Message[], actions: Action[] = [], model?: string): Promise<Response | Reply> {
  if (credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
  const authorization = req.headers.get('authorization')
  if (!authorization) return json({ error: 'insufficient-scope' }, 403)
  if (!db.memberChatOrigin) return unavailable()
  try {
    const result = await (db.fetch ?? fetch)(db.memberChatOrigin + '/api/v1/chat/completions', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.any([req.signal, AbortSignal.timeout(24000)]),
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ messages, model, stream: false, max_tokens: 2048,
        tools: actions.length ? actions.map(({ name, description, parameters }) =>
          ({ type: 'function', function: { name, description, parameters } })) : undefined }),
    })
    if (result.status === 402) return json({ error: 'insufficient-credits' }, 402)
    if (!result.ok) return unavailable()
    const choice = (await result.json()).choices?.[0]
    if (!choice?.message || choice.finish_reason === 'length') return unavailable()
    return choice.message as Reply
  } catch { return unavailable() }
}

const instructions: Record<string, string> = {
  tagline: 'Write one concise tagline under 200 characters. Return only the tagline.',
  text: 'Draft the requested field in the language of the submitted text. Return only the requested text.',
  'output-schema': 'Return a valid JSON schema matching the requested result. Output only JSON.',
  query: 'Draft a read-only query matching the requested data and engine. Return only the query.',
  postprocess: 'Write only the requested JavaScript postprocessing function.',
  'context-actions': 'Write concise instructions for using the described tools. Return only the instructions.',
}
export async function editorDraft(db: Database, req: Request, credential: Credential, kind: string) {
  const input = await req.json().catch(() => null)
  if (!Object.hasOwn(instructions, kind) || !input || typeof input !== 'object' || Array.isArray(input)) return badBody()
  // Keep connection URLs, credentials and arbitrary nested editor state out of the model request.
  const data = Object.fromEntries(['name','entity','field','tagline','description','instruction','guidance','existing',
    'query','recordSchema','tableName','databaseName','prompt','sample','response','text','schema','language','title']
    .flatMap(k => typeof input[k] === 'string' && input[k].trim() ? [[k, input[k]]] : []))
  if (!Object.keys(data).length || JSON.stringify(data).length > 64000) return badBody()
  const answer = await complete(db, req, credential, [{ role: 'system', content: instructions[kind] },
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

export async function editorChat(db: Database, req: Request, credential: Credential, member: { id: string; name: string; role: string },
  system: string, actions: Action[] = [], model?: string) {
  const body = await req.json().catch(() => null)
  const history = body?.messages
  if (!Array.isArray(history) || history.length > 30 || history.at(-1)?.role !== 'user' ||
      history.some(t => !t || !['user', 'assistant'].includes(t.role) || typeof t.content !== 'string' ||
        !t.content.trim() || t.content.length > 8000) || history.reduce((n,t) => n + t.content.length, 0) > 32000) return badBody()
  const messages = [{ role: 'system', content: system }, ...history.map(({ role, content }) => ({ role, content }))]
  const answer = await complete(db, req, credential, messages, actions, model)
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
