// One model call on Anthropic's own Messages API with the payer's Claude key, in the shape the shared completion
// (editor-chat.ts) reads from OpenAI: the same messages, tools and streaming in, the same Completion out. A refused
// request returns nothing, so the caller can fall back to the gateway before anything reached the person.

type Call = { id?: string; type?: string; function?: { name?: string; arguments?: string } }
type Message = {role:'user'; content: [{type:'text'; text:string}, {type:'image_url'; image_url:{url:string}}]} | { role: string; content: string; tool_call_id?: string; tool_calls?: Call[] }
type Tool = { type: string; function: { name: string; description: string; parameters: object } }
type Block = { type:'image'; source:{type:'base64';media_type:'image/jpeg';data:string} } | { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string }
type Turn = { role: 'user' | 'assistant'; content: Block[] }
export type AnthropicCompletion = { choices: { message: { content?: string; tool_calls?: Call[] }; finish_reason: string }[]
  usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details: { cached_tokens: number } } }
type Delta = (text: string, reset?: boolean) => void
type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }

export const ANTHROPIC_MESSAGES = 'https://api.anthropic.com/v1/messages'
const VERSION = '2023-06-01'
const EFFORT: Record<string, string> = { minimal: 'low', low: 'low', medium: 'medium', high: 'high' }

/** The Messages API model id for a catalog id: `anthropic/claude-opus-5.5` → `claude-opus-5-5`. */
export const anthropicModelId = (id: string) => id.replace(/:[\w-]+$/, '').replace(/^anthropic\//, '').replace(/\./g, '-')

function args(text: string | undefined): Record<string, unknown> {
  try {
    const value = JSON.parse(text || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

// System turns become the system prompt, a tool result a `tool_result` block in a user turn, and turns of the same
// role merge (tool results first in a user turn), as the Messages API requires.
export function toMessages(history: Message[]) {
  const system: string[] = []
  const messages: Turn[] = []
  const push = (role: Turn['role'], content: Block[]) => {
    if (!content.length) return
    const last = messages[messages.length - 1]
    if (last?.role !== role) { messages.push({ role, content }); return }
    const merged = [...last.content, ...content]
    last.content = role === 'user' ? [...merged.filter(b => b.type === 'tool_result'), ...merged.filter(b => b.type !== 'tool_result')] : merged
  }
  const text = (value: string): Block[] => value.trim() ? [{ type: 'text', text: value }] : []
  for (const message of history) {
    if (message.role === 'system') { if (message.content.trim()) system.push(message.content) }
    else if (message.role === 'assistant') push('assistant', [...text(message.content ?? ''),
      ...(message.tool_calls ?? []).map(call => ({ type: 'tool_use' as const, id: call.id ?? '', name: call.function?.name ?? '',
        input: args(call.function?.arguments) }))])
    else if (message.role === 'tool') push('user', [{ type: 'tool_result', tool_use_id: message.tool_call_id ?? '', content: message.content || '(no result)' }])
    else if (typeof message.content === 'string') push('user', text(message.content))
    else push('user', [...text(message.content[0].text), {type:'image',source:{type:'base64',media_type:'image/jpeg',
      data:message.content[1].image_url.url.slice('data:image/jpeg;base64,'.length)}}])
  }
  return { system: system.join('\n\n'), messages }
}

/**
 * The request body. A forced tool (`tool_choice` naming a function) becomes an instruction in the newest user turn with
 * `tool_choice: auto`, since the top Claude models refuse a forced one; `reasoning_effort` becomes `output_config.effort`.
 */
export function anthropicBody(payload: { messages: Message[]; tools?: Tool[]; tool_choice?: { function?: { name?: string } }; stream?: boolean },
  model: string, maxTokens: number, effort?: string) {
  const { system, messages } = toMessages(payload.messages)
  const forced = payload.tool_choice?.function?.name
  if (forced) {
    const ask: Block = { type: 'text', text: `Call the ${forced} tool now.` }
    const last = messages[messages.length - 1]
    if (last?.role === 'user') last.content = [...last.content, ask]
    else messages.push({ role: 'user', content: [ask] })
  }
  const tools = (payload.tools ?? []).map(({ function: f }) => ({ name: f.name, description: f.description,
    input_schema: { type: 'object', ...f.parameters } }))
  return { model: anthropicModelId(model), max_tokens: maxTokens, messages, ...(system ? { system } : {}),
    ...(tools.length ? { tools, tool_choice: { type: 'auto' } } : {}), ...(payload.stream ? { stream: true } : {}),
    ...(effort && EFFORT[effort] ? { output_config: { effort: EFFORT[effort] } } : {}) }
}

export const anthropicHeaders = (key: string) => ({ 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' })

const STOP: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length',
  pause_turn: 'error', refusal: 'content_filter' }
const count = (n?: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0
function usageOf(usage: Usage) {
  const cached = count(usage.cache_read_input_tokens)
  return { prompt_tokens: count(usage.input_tokens) + cached + count(usage.cache_creation_input_tokens),
    completion_tokens: count(usage.output_tokens), prompt_tokens_details: { cached_tokens: cached } }
}
function result(blocks: Block[], stop: string, usage: Usage): AnthropicCompletion {
  const content = blocks.map(b => b.type === 'text' ? b.text : '').join('')
  const calls = blocks.flatMap(b => b.type === 'tool_use' ? [{ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }] : [])
  return { choices: [{ message: calls.length ? { tool_calls: calls } : { content }, finish_reason: STOP[stop] ?? 'error' }], usage: usageOf(usage) }
}

/**
 * The answer as a Completion. Streamed, visible prose goes to `delta` as it arrives, as on the OpenAI path: once a tool
 * call starts, what was shown is reset and tool input stays private until the call is complete. An error event, a
 * stream without its stop reason or a tool call cut off throws.
 */
export async function anthropicCompletion(response: Response, delta?: Delta): Promise<AnthropicCompletion | null> {
  if (!delta || !response.headers.get('content-type')?.includes('text/event-stream')) {
    const body = await response.json().catch(() => null) as { content?: Block[]; stop_reason?: string; usage?: Usage } | null
    return body && Array.isArray(body.content) ? result(body.content, body.stop_reason ?? '', body.usage ?? {}) : null
  }
  if (!response.body) return null
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const blocks: (Block & { json?: string })[] = []
  const usage: Usage = {}
  let buffer = '', shown = '', stop = ''
  const parse = (line: string) => {
    if (!line.startsWith('data:')) return
    const event = JSON.parse(line.slice(5).trim())
    if (event.type === 'error') throw Error('Model stream failed')
    if (event.type === 'message_start') Object.assign(usage, event.message?.usage ?? {})
    if (event.type === 'message_delta') { Object.assign(usage, event.usage ?? {}); if (event.delta?.stop_reason) stop = event.delta.stop_reason }
    const index = event.index
    if (event.type === 'content_block_start') {
      if (!Number.isInteger(index) || index < 0 || index > 63) throw Error('Invalid block index')
      const block = event.content_block
      if (block?.type === 'tool_use') {
        if (shown && !blocks.some(b => b.type === 'tool_use')) { delta!('', true); shown = '' }
        blocks[index] = { type: 'tool_use', id: block.id, name: block.name, input: {}, json: '' }
      } else if (block?.type === 'text') blocks[index] = { type: 'text', text: '' }
    }
    if (event.type === 'content_block_delta') {
      const block = blocks[index]
      if (block?.type === 'text' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
        block.text += event.delta.text
        if (!blocks.some(b => b?.type === 'tool_use')) { shown += event.delta.text; delta!(event.delta.text) }
      }
      if (block?.type === 'tool_use' && event.delta?.type === 'input_json_delta') block.json += event.delta.partial_json ?? ''
    }
  }
  try {
    for (;;) {
      const piece = await reader.read()
      if (piece.done) { if (buffer) parse(buffer); break }
      buffer += piece.value
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      lines.forEach(parse)
    }
  } finally { await reader.cancel().catch(() => {}) }
  if (!stop) throw Error('Incomplete model stream')
  const done = blocks.filter(Boolean).map(b => b.type === 'tool_use' ? { type: 'tool_use' as const, id: b.id, name: b.name, input: args(b.json) } : b)
  if (done.some(b => b.type === 'tool_use') && stop !== 'tool_use') throw Error('Incomplete tool call')
  return result(done as Block[], stop, usage)
}
