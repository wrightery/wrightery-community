import { conversationHeaders } from './responses.js'

type Prepare = (reply:{text:string}) => Promise<void | false>
export type AskVideo = (request:Request, agentId:string, prepare:Prepare, shortForm?:boolean, referenceGuide?:string) => Promise<Response>

// A video turn has one responder. Preview human-readable fields while the model
// writes. Only the validated, persisted edit can supply the final action.
function preview(raw: string) {
  const start = raw.trimStart()
  if (!start || start === '`' || start === '``') return ''
  if (!/^(?:\x60{3}|\{)/.test(start)) return raw
  const lines: string[] = []
  for (const match of raw.matchAll(/"(?:summary|continuity|visual|voice|caption)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/g)) {
    try { lines.push(JSON.parse('"' + match[1] + '"')) } catch { break }
  }
  return lines.join('\n\n')
}

export function streamVideoReply(result: Response, finish: Prepare, settle?: (success:boolean)=>Promise<void>, signal?: AbortSignal) {
  if (!result.body) return result
  let buffer = '', raw = '', shown = '', finished = false
  async function line(value: string, out: TransformStreamDefaultController<string>) {
    if (!value.trim()) return
    const event = JSON.parse(value)
    if (event.type === 'delta') {
      if (finished) return
      if (event.reset) raw = shown = ''
      raw += event.delta
      // A complete payload delivered in one packet can be validated immediately.
      if (!shown && /^\s*(?:\x60{3}(?:json)?\s*)?\{/.test(raw) && /\}\s*(?:\x60{3})?\s*$/.test(raw)) {
        try {
          JSON.parse(raw.trim().replace(/^\x60{3}(json)?|\x60{3}$/gi,''))
          if (!event.reset) return
        } catch { /* a nested object closed, the response is still streaming */ }
      }
      const next = preview(raw)
      if (!event.reset && (next === shown || !next.startsWith(shown))) return
      event.delta = next.slice(shown.length)
      shown = next
    } else if (event.type === 'reply') {
      if (finished) return
      finished = true
      try {
        signal?.throwIfAborted()
        const valid = await finish(event)
        signal?.throwIfAborted()
        await settle?.(valid !== false)
      } catch {
        await settle?.(false)
        out.enqueue(JSON.stringify({type:'error',message:'The team could not save the proposal. Your video is unchanged.'})+'\n')
        return
      }
    } else if (event.type === 'memberError' || event.type === 'error' || event.type === 'done' && !finished) {
      await settle?.(false)
    }
    out.enqueue(JSON.stringify(event) + '\n')
  }
  // Node implements cancellation on the transformer, ahead of the bundled DOM type.
  const transform: Transformer<string,string> & {cancel():Promise<void>} = {
    async transform(chunk, out) {
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const item of lines) await line(item, out)
    },
    async flush(out) {
      if (buffer) await line(buffer, out)
      if (!finished) await settle?.(false)
    },
    async cancel() { await settle?.(false) },
  }
  const body = result.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream(transform)).pipeThrough(new TextEncoderStream())
  return new Response(body, { headers: conversationHeaders })
}
