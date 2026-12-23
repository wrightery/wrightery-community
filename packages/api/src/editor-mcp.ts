import { runCapability, type Saved } from './capability-run.js'
import { allowed, headers, json, missing } from './responses.js'
import type { Database } from './store.js'
import type { capabilities } from './capabilities.js'
import type { contexts } from './contexts.js'

// Stateless Streamable HTTP. Resolve the record in the caller's scope before advertising or invoking it.
export function editorMcp(db: Database, contextsApi: ReturnType<typeof contexts>, capabilitiesApi: ReturnType<typeof capabilities>) {
  return async (req: Request, group: string, id: string) => {
    if (req.method !== 'POST') return allowed('POST')
    const capability = group === 'capabilities' ? await capabilitiesApi.lookup(id) : undefined
    const context = group === 'contexts' ? await contextsApi.lookup(id) : undefined
    const row = capability ?? context
    if (!row) return missing()
    const body = await req.json().catch(() => null)
    const rpc = { jsonrpc: '2.0', id: body?.id ?? null }
    const error = (code: number, message: string) => json({ ...rpc, error: { code, message } })
    if (body?.jsonrpc !== '2.0' || typeof body.method !== 'string') return error(-32600, 'Invalid Request')
    if (body.id === undefined && body.method.startsWith('notifications/')) return new Response(null, { status: 202, headers })
    if (typeof body.id !== 'string' && typeof body.id !== 'number') return error(-32600, 'Request id required')
    if (body.method === 'initialize') return json({ ...rpc, result: { protocolVersion: '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'Wrightery', version: '1' } } })
    if (body.method === 'ping') return json({ ...rpc, result: {} })
    const name = capability ? { Database: 'execute', WebApi: 'call', SendEmail: 'send' }[capability.entityType]
      : ({ Database: 'query', API: 'call', Prompt: 'ask' } as Record<string,string>)[row.entityType]
    const parameters = (row.parameters ?? []) as { name: string; required: number; kind: number }[]
    const inputSchema = row.entityType === 'SendEmail' ?
      { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, html: { type: 'string' } }, required: ['html'] }
      : { type: 'object', properties: Object.fromEntries(parameters.map(p => [p.name, {
        type: p.kind === 1 ? 'number' : p.kind === 2 ? 'boolean' : 'string' }])),
        required: parameters.filter(p => p.required === 1).map(p => p.name) }
    if (body.method === 'tools/list') return json({ ...rpc, result: { tools: name ?
      [{ name, description: row.description ?? row.name ?? name, inputSchema }] : [] } })
    if (body.method !== 'tools/call') return error(-32601, 'Method not found')
    const args = body.params?.arguments ?? {}
    if (!name || name !== body.params?.name || typeof args !== 'object' || Array.isArray(args)) return error(-32602, 'Invalid params')
    const response = context ? await contextsApi.execute(context, { args }, req)
      : await runCapability(capability as unknown as Saved, args, db)
    const data = await response.json()
    return json({ ...rpc, result: { isError: !response.ok || data.ok === -1, content: [{ type: 'text', text: JSON.stringify(data) }] } })
  }
}
