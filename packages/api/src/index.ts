import { createHash } from 'node:crypto'
import { openStore } from './store.js'
export type { Agent } from './store.js'

function objectWith(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k))
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
}

function fingerprint(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function parseOrganization(input: unknown) {
  if (!objectWith(input, ['organizationId', 'members']) || !validId(input.organizationId) ||
      !Array.isArray(input.members) || !input.members.length) throw Error('Expected one organization')
  const users = new Map<string, string>()
  for (const member of input.members) {
    if (!objectWith(member, ['userId', 'token']) || !validId(member.userId) ||
        typeof member.token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(member.token))
      throw Error('Invalid member configuration')
    const key = fingerprint(member.token)
    if (users.has(key)) throw Error('Duplicate credential')
    users.set(key, member.userId)
  }
  return { organizationId: input.organizationId, users }
}

export type Scope = { organizationId: string; userId: string; store: ReturnType<typeof openStore> }
export type Resolve = (credential: string) => Scope | undefined

export function openOrganization(config: ReturnType<typeof parseOrganization>, directory: string) {
  const { organizationId, users } = config
  const store = openStore(directory, organizationId)
  const resolve: Resolve = credential => {
    const userId = users.get(credential)
    return userId ? { organizationId, userId, store } : undefined
  }
  return { resolve, close: store.close }
}

const headers = { 'Cache-Control': 'private, no-store' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
const invalid = () => json({ error: 'invalid-request' }, 400)
const missing = () => json({ error: 'not-found' }, 404)

function allowed(methods: string) {
  return new Response(null, { status: 405, headers: { ...headers, Allow: methods } })
}

export function createApi(resolve: Resolve) {
  return async (request: Request) => {
    const token = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(request.headers.get('authorization') ?? '')
    const principal = token && resolve(fingerprint(token[1]))
    if (!principal) return json({ error: 'unauthorized' }, 401)
    const { organizationId, userId, store } = principal
    const { pathname, searchParams: params } = new URL(request.url)
    const method = request.method
    const path = pathname.replace(/\/$/, '')
    if (path === '/api/v1/me') {
      if (params.size) return invalid()
      return method === 'GET' ? json({ organizationId, userId }) : allowed('GET')
    }
    const route = /^\/api\/v1\/me\/agents(?:\/([a-z0-9-]+))?$/.exec(path)
    if (!route) return missing()
    const id = route[1]
    if (!id && method === 'GET') {
      for (const key of params.keys()) {
        if (!['q', 'after', 'limit'].includes(key) || params.getAll(key).length !== 1) return invalid()
      }
      const limit = Number(params.get('limit') ?? 50)
      const after = params.get('after') ?? ''
      const query = params.get('q')?.trim() ?? ''
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || query.length > 200 ||
          (after && !validId(after))) return invalid()
      return json(store.list(userId, after, limit, query))
    }
    if (params.size) return invalid()
    if (id && method === 'GET') {
      const agent = store.get(userId, id)
      return agent ? json({ agent }) : missing()
    }
    if (id && method === 'DELETE')
      return store.remove(userId, id) ? new Response(null, { status: 204, headers }) : missing()
    if (id ? method !== 'PUT' : method !== 'POST')
      return allowed(id ? 'GET, PUT, DELETE' : 'GET, POST')

    const body: unknown = await request.json().catch(() => null)
    if (!objectWith(body, ['name', 'instructions']) || !Object.keys(body).length) return invalid()
    const { name, instructions } = body
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 160)) return invalid()
    if (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 32000))
      return invalid()
    if (!id) {
      if (!name) return invalid()
      return json({ agent: store.add(userId, { name: name.trim(), instructions: instructions ?? '' }) }, 201)
    }
    const agent = store.update(userId, id, { name: name?.trim(), instructions })
    return agent ? json({ agent }) : missing()
  }
}

// Load credentials only on the server, never at build time.
export function host(start: () => Resolve) {
  let api: ReturnType<typeof createApi> | undefined
  return async (request: Request) => {
    try {
      api ??= createApi(start())
      return await api(request)
    } catch {
      return json({ error: 'service-unavailable' }, 503)
    }
  }
}
