export function objectWith(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k))
}

export const headers = { 'Cache-Control': 'private, no-store' }
export const conversationHeaders = {
  'Cache-Control': 'private, no-store, no-transform',
  'Content-Type': 'application/x-ndjson; charset=utf-8',
  'X-Accel-Buffering': 'no',
}
export const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
export const invalid = () => json({ error: 'invalid-request' }, 400)
export const missing = () => json({ error: 'not-found' }, 404)

export function allowed(methods: string) {
  return new Response(null, { status: 405, headers: { ...headers, Allow: methods } })
}

export const empty = () => new Response(null, { status: 204, headers })
export const badBody = () => json({ error: 'invalid-body' }, 400)

export function condition(row: { _etag: string }) {
  if (!row._etag) throw Error('Missing record version')
  return { accessCondition: { type: 'IfMatch', condition: row._etag } }
}
