import assert from 'node:assert/strict'
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { seal } from './credentials.js'
import { connect, type Database } from './store.js'

// A small evaluator for the Cosmos SQL the API sends, enough for isolated tests: SELECT [TOP n] *, VALUE c.f,
// VALUE COUNT(1) or c.a, c.b FROM c [WHERE …] [ORDER BY c.f ASC|DESC, …]. Remote tests check the real database.
type Value = (...args: unknown[]) => unknown
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const within = (a: unknown, b: unknown) => !!a && typeof a === 'object' && !!b && typeof b === 'object' &&
  Object.entries(b).every(([k, v]) => same((a as Record<string, unknown>)[k], v))
const text = (v: unknown): v is string => typeof v === 'string'
const functions: Record<string, Value> = {
  IS_DEFINED: v => v !== undefined, IS_STRING: text,
  ARRAY_CONTAINS: (list, v, partial) => Array.isArray(list) && list.some(x => partial ? within(x, v) : same(x, v)),
  CONTAINS: (s, t, ci) => text(s) && text(t) && (ci ? s.toLowerCase().includes(t.toLowerCase()) : s.includes(t)),
  STARTSWITH: (s, t) => text(s) && text(t) && s.startsWith(t),
  ENDSWITH: (s, t) => text(s) && text(t) && s.endsWith(t),
  LOWER: s => text(s) ? s.toLowerCase() : undefined, TRIM: s => text(s) ? s.trim() : undefined,
}
const get = (row: Record<string, unknown>, path: string) =>
  path.split('.').reduce<unknown>((v, k) => v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined, row)
function predicate(where: string) {
  const tokens = where.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|@\w+|[A-Za-z_]\w*(?:\.\w+)*|!=|<=|>=|-?\d+(?:\.\d+)?|\S/g) ?? []
  const js = tokens.map(t => {
    const word = t.toUpperCase()
    if (/^['"]/.test(t)) return t
    if (t.startsWith('@')) return `p[${JSON.stringify(t)}]`
    if (word === 'AND') return '&&'
    if (word === 'OR') return '||'
    if (word === 'NOT') return '!'
    if (['TRUE', 'FALSE', 'NULL'].includes(word)) return t.toLowerCase()
    if (word in functions) return `f.${word}`
    if (t === '=') return '==='
    if (t === '!=') return '!=='
    if (/^c(\.\w+)+$/.test(t)) return `get(c, ${JSON.stringify(t.slice(2))})`
    return t
  }).join(' ')
  const run = new Function('c', 'p', 'f', 'get', `return (${js})`)
  return (row: Record<string, unknown>, p: Record<string, unknown>) => !!run(row, p, functions, get)
}
export function select(sql: string, parameters: { name: string; value: unknown }[], rows: Record<string, unknown>[]) {
  const m = /^\s*SELECT\s+(?:TOP\s+(@\w+|\d+)\s+)?([\s\S]+?)\s+FROM\s+c\b(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?\s*$/i
    .exec(sql)
  if (!m) throw Error('Unsupported query: ' + sql)
  const p = Object.fromEntries(parameters.map(x => [x.name, x.value]))
  const keep = m[3] ? predicate(m[3]) : () => true
  let out = rows.filter(r => keep(r, p))
  for (const order of (m[4]?.split(',') ?? []).reverse()) {
    const [, field, direction] = /^\s*c\.(\w+)(?:\s+(ASC|DESC))?\s*$/i.exec(order)!
    const sign = direction?.toUpperCase() === 'DESC' ? -1 : 1
    out = out.toSorted((a, b) => a[field] === b[field] ? 0 : (a[field] as string) < (b[field] as string) ? -sign : sign)
  }
  const projection = m[2].trim()
  if (/^VALUE\s+COUNT\(1\)$/i.test(projection)) return [out.length]
  out = out.slice(0, m[1] ? Number(m[1].startsWith('@') ? p[m[1]] : m[1]) : undefined).map(r => structuredClone(r))
  if (projection === '*') return out
  const value = /^VALUE\s+c\.(\w+)$/i.exec(projection)
  if (value) return out.map(r => r[value[1]])
  const names = projection.split(',').map(f => /^\s*c\.(\w+)\s*$/.exec(f)![1])
  return out.map(r => Object.fromEntries(names.flatMap(n => r[n] === undefined ? [] : [[n, r[n]]])))
}

// Synthetic identity and key responses only. Agent CRUD integration tests use real development Cosmos.
export function fixture(organizationId = randomUUID(), firstId = randomUUID(), encryptionKey: Buffer = randomBytes(32)) {
  const rows = new Map<string, Record<string, unknown>>()
  function put(id: string, entityName: string, fields = {}) {
    rows.set(id, { id, organizationId, partitionKey: organizationId, entityName, ...fields })
  }
  function issue(userId: string, organization = false) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
    const secret = randomBytes(24).toString('hex')
    const encrypted = Buffer.concat([cipher.update(secret), cipher.final()])
    const secretEncrypted = { version: 1, iv: iv.toString('base64'), cipher: encrypted.toString('base64'),
      tag: cipher.getAuthTag().toString('base64') }
    const keyId = randomUUID()
    const fields = { keyId, secretEncrypted, entityType: 'Bearer' }
    if (organization) put('organization-api-key', 'OrganizationApiKey', { ...fields, createdBy: userId })
    else put('user-api-key-' + userId, 'UserApiKey', { ...fields, userId })
    const prefix = organization ? 'wo_' + organizationId : 'wu_' + organizationId + '_' + userId
    return { userId, token: prefix + '_' + keyId + '_' + secret }
  }
  // The organization's owner (an application's app user): the organization key acts as them (auth.ts), and the two
  // members are neither the owner nor Admins unless a test makes them so.
  const ownerId = randomUUID()
  put(organizationId, 'Organization', { ownedBy: ownerId })
  put(ownerId, 'Member', { entityType: 'User' })
  const members = [firstId, randomUUID()].map(id => {
    put(id, 'Member', { entityType: 'User' })
    return issue(id)
  })
  const orgKey = issue(ownerId, true)
  let version = 0
  const item = (id: string, partition: string) => ({
    read: async () => ({ resource: partition === organizationId ? rows.get(id) : undefined }),
    async replace(row: Record<string, unknown>, options?: { accessCondition?: { condition: string } }) {
      const current = partition === organizationId ? rows.get(id) : undefined
      if (!current) throw { code: 404 }
      if (options?.accessCondition && options.accessCondition.condition !== current._etag) throw { code: 412 }
      rows.set(id, { ...row, _etag: 'v' + ++version })
      return { resource: rows.get(id) }
    },
    async delete(options?: { accessCondition?: { condition: string } }) {
      const current = partition === organizationId ? rows.get(id) : undefined
      if (!current) throw { code: 404 }
      if (options?.accessCondition && options.accessCondition.condition !== current._etag) throw { code: 412 }
      rows.delete(id)
      return {}
    },
  })
  const items = { async create(row: Record<string, unknown> & { id: string }) {
    assert.equal(row.partitionKey, organizationId)
    if (rows.has(row.id)) throw { code: 409 }
    rows.set(row.id, { ...row, _etag: 'v' + ++version })
    return { resource: rows.get(row.id) }
  },
  query(spec: string | { query: string; parameters?: { name: string; value: unknown }[] }, options?: { partitionKey?: string }) {
    const { query, parameters = [] } = typeof spec === 'string' ? { query: spec } : spec
    const partition = [...rows.values()].filter(r => options?.partitionKey === undefined || r.partitionKey === options.partitionKey)
    return { fetchAll: async () => ({ resources: select(query, parameters, partition) }) }
  } }
  const db = { encryptionKey, data: { item, items }, settings: { item, items } } as unknown as Database
  const saveOpenAIKey = (userId: string, value: string) => put('setting-user-openai-' + userId, 'Setting',
    { entityType: 'UserOpenAI', ownedBy: userId, apiKeyEncrypted: seal(value, encryptionKey) })
  const saveAnthropicKey = (userId: string, value: string) => put('setting-user-anthropic-' + userId, 'Setting',
    { entityType: 'UserAnthropic', ownedBy: userId, apiKeyEncrypted: seal(value, encryptionKey) })
  return { organizationId, ownerId, members, orgKey, rows, issue, db, saveOpenAIKey, saveAnthropicKey }
}

type Member = { userId: string; token: string }

type Handler = (req: Request) => Promise<Response>

export function client(api: Handler, token: string) {
  return (path = '', method = 'GET', body?: unknown) => api(new Request(
    'http://localhost/api/v1' + (path.startsWith('/v1/') ? path.slice(3) : '/me' + path), {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
}

export async function checkApi(api: Handler, organizationId: string,
  first: Member, second: Member) {
  const alice = client(api, first.token)
  const bob = client(api, second.token)
  const me = await alice()
  assert.deepEqual(await me.json(), { organizationId, userId: first.userId })
  assert.match(me.headers.get('cache-control')!, /no-store/)
  assert.equal((await client(api, 'invalid')()).status, 401)
  assert.equal((await alice('/agents?organizationId=other')).status, 400)
  assert.equal((await alice('/agents', 'POST', { name: 'Ignored', organizationId: 'other' })).status, 400)
  assert.equal((await alice('/agents', 'POST', { name: '  ' })).status, 400)
  assert.deepEqual((await (await alice('/agents')).json()).agents, [])
  const draft = { name: 'Editor', instructions: 'Review a draft.' }
  const created = await alice('/agents', 'POST', draft)
  assert.equal(created.status, 201)
  const { agent } = await created.json()
  const path = '/agents/' + agent.id
  assert.deepEqual(agent, { ...draft, id: agent.id })
  assert.equal((await bob(path)).status, 404)
  assert.equal((await bob(path, 'PUT', { name: 'Hidden' })).status, 404)
  assert.equal((await bob(path, 'DELETE')).status, 404)
  assert.deepEqual((await (await bob('/agents')).json()).agents, [])
  assert.deepEqual(await (await alice(path)).json(), { agent })
  assert.equal((await alice(path, 'PUT', { userId: second.userId })).status, 400)
  assert.deepEqual(await (await alice(path, 'PUT', { name: 'Writer' })).json(),
    { agent: { ...agent, name: 'Writer' } })
  await alice('/agents', 'POST', { name: 'Illustrator' })
  const page = await (await alice('/agents?limit=1')).json()
  assert.equal(page.agents.length, 1)
  assert.equal(page.next, page.agents[0].id)
  const last = await (await alice('/agents?after=' + page.next)).json()
  assert.equal(last.agents.length, 1)
  assert.notEqual(last.agents[0].id, page.next)
  assert.equal(last.next, null)
  assert.equal((await (await alice('/agents?q=writer')).json()).agents.length, 1)
  assert.equal((await alice(path, 'DELETE')).status, 204)
  assert.equal((await alice(path)).status, 404)
}

// Use a fresh partition and synthetic identity responses. No real account or key is provisioned.
export function remoteFixture(firstId = randomUUID(), encryptionKey?: Buffer) {
  if (process.env.WRIGHTERY_PROFILE !== 'development') throw Error('Development only')
  const live = connect({ ...process.env, ENCRYPTION_KEY: randomBytes(32).toString('base64') })
  const f = fixture(randomUUID(), firstId, encryptionKey)
  const { data } = live
  const db = { ...f.db, data: {
    items: data.items,
    item: (id: string, partition: string) => f.rows.has(id)
      ? f.db.data.item(id, partition) : data.item(id, partition),
  } } as Database
  const cleanup = async () => {
    const { resources } = await data.items.query<string>(
      "SELECT VALUE c.id FROM c WHERE c.entityName = 'MemberAgentDraft'",
      { partitionKey: f.organizationId }).fetchAll()
    for (const id of resources) await data.item(id, f.organizationId).delete()
  }
  return { ...f, db, cleanup }
}
