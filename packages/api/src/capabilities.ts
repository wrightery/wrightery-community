import { editorChat, editorDraft, emailAction } from './editor-chat.js'
import type { Credential } from './credentials.js'
import { randomUUID } from 'node:crypto'
import { runCapability, type Saved } from './capability-run.js'
import { AUTH_PLACEMENTS, DATABASE_ENGINES, DATABASE_OPERATIONS, EMAIL_PROVIDERS, PARAMETER_KINDS, codes } from './catalog.js'
import { seal, unseal, uuidPattern, type Sealed, owns, editable } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { allowed, badBody, condition, empty, invalid, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

// API 08. A Capability is something an agent can do with real effects: change a database, call a web API,
// send an email. Only rows written by this design (capabilityVersion 1) are read.
export const CAPABILITY_KINDS = ['Database', 'WebApi', 'SendEmail'] as const
type Kind = typeof CAPABILITY_KINDS[number]
type Row = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  entityType: Kind; capabilityVersion: number; ownedBy: string; createdBy: string; createdAt: string; updatedAt: string
  solutionId?: string; uriEncrypted?: Sealed; apiKeyEncrypted?: Sealed; _etag: string }

// The body checks Contexts (API 09) share: each returns the value to store or BAD.
export const BAD = Symbol('bad')
export type Check = (value: unknown) => unknown
export const text = (max: number): Check => v => typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : BAD
export const code = (allowed: Set<number>): Check => v => typeof v === 'number' && allowed.has(v) ? v : BAD
export const word = (allowed: string[]): Check => v => typeof v === 'string' && allowed.includes(v) ? v : BAD
export const list = (item: Check, max: number): Check => v => {
  if (!Array.isArray(v) || !v.length || v.length > max) return BAD
  const out = v.map(item)
  return out.includes(BAD) || new Set(out).size !== out.length ? BAD : out
}
// A secret may be set (string) or cleared (null) in a request; it is never stored as null.
export const secret = (max: number): Check => v => v === null ? null : typeof v === 'string' && v.length && v.length <= max ? v : BAD
export const onOff: Check = v => v === 1 || v === -1 ? v : BAD

export function fields(input: unknown, checks: Record<string, Check>) {
  if (!objectWith(input, Object.keys(checks))) return
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(input)) {
    const checked = checks[name](value)
    if (checked === BAD) return
    out[name] = checked
  }
  return out
}

const parameter: Check = v => fields(v, { name: text(64), label: text(120), description: text(1000),
  required: onOff, kind: code(codes(PARAMETER_KINDS)), default: text(280), format: text(64) }) ?? BAD
export const parameters: Check = v => {
  const out = list(parameter, 50)(v)
  if (out === BAD) return BAD
  const items = out as { name?: string; required?: number; kind?: number }[]
  if (items.some(p => !p.name || p.required === undefined || p.kind === undefined) ||
      new Set(items.map(p => p.name)).size !== items.length) return BAD
  return items
}
const engines = new Set([...codes(DATABASE_ENGINES)].filter(c => c !== 0))
const common: Record<string, Check> = { entityType: word([...CAPABILITY_KINDS]), name: text(80), description: text(4000),
  tagline: text(200), authPlacement: code(codes(AUTH_PLACEMENTS)), authParameterName: text(120),
  uri: secret(2048), apiKey: secret(8192) }
const byKind: Record<Kind, Record<string, Check>> = {
  Database: { parameters, engine: code(engines), databaseName: text(128), tableName: text(128),
    recordSchema: text(50000), query: text(50000), operations: list(code(codes(DATABASE_OPERATIONS)), 5) },
  WebApi: { parameters, httpMethod: word(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) },
  SendEmail: { emailProvider: code(codes(EMAIL_PROVIDERS)), emailFrom: text(320), emailFromName: text(200),
    emailReplyTo: text(320), emailRegion: text(40), emailAccessKeyId: text(128),
    emailRecipients: list(text(320), 50), emailSubject: text(500), httpMethod: word(['POST', 'PUT', 'PATCH']) },
}

function body(input: unknown) {
  const kind = (input as { entityType?: unknown } | null)?.entityType
  if (typeof kind !== 'string' || !CAPABILITY_KINDS.includes(kind as Kind)) return
  const out = fields(input, { ...common, ...byKind[kind as Kind] })
  return out && 'authPlacement' in out ? out as Record<string, unknown> & { entityType: Kind } : undefined
}

// A connection's password and any key, secret, token or signature value never leave the server.
export function maskUri(uri: string) {
  return uri.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/:@\s]*:)[^@/\s]+@/i, '$1****@')
    .replace(/(^|[?&;])([a-z0-9_.-]*(?:key|secret|token|password|pwd|sig|signature)[a-z0-9_.-]*)=([^&;]+)/gi,
      (_, start, name) => `${start}${name}=****`)
}

// Written only by an import: where the record came from.
export const PROVENANCE = ['fromId', 'fromTS', 'fromSyncedAt', 'lineageId', 'syncBase']
const hidden = new Set(['partitionKey', 'solutionId', 'capabilityVersion', 'uriEncrypted', 'apiKeyEncrypted'])
function present(row: Row, key: Buffer) {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) if (!name.startsWith('_') && !hidden.has(name)) out[name] = value
  if (row.uriEncrypted) out.uri = maskUri(unseal(row.uriEncrypted, key))
  out.hasApiKey = row.apiKeyEncrypted ? 1 : -1
  return out
}

// workSearchWords: lowercase words of letters, digits and marks, at most 8 of up to 60 characters.
export const words = (q: string) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean))]
  .slice(0, 8).map(w => w.slice(0, 60))

export function capabilities(db: Database, organizationId: string, userId: string, solutionId: string | undefined,
  runsOrganization: () => Promise<boolean>, credential: Credential) {
  const org = organizationId
  const shown = (row: Row) => ({ ...present(row, db.encryptionKey), editable: editable(row, userId) })
  const scope = () => {
    const where = ["c.entityName = 'Capability'", 'c.capabilityVersion = 1', 'c.organizationId = @org',
      'c.partitionKey = @org', solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
    const args: { name: string; value: string | string[] | number }[] = [{ name: '@org', value: org },
      ...(solutionId ? [{ name: '@app', value: solutionId }] : [])]
    return { where, args }
  }
  async function lookup(id: string) {
    const { resource: row } = await db.data.item(id, org).read<Row>()
    if (row && row.id === id && row.organizationId === org && row.partitionKey === org && row.entityName === 'Capability' &&
        row.capabilityVersion === 1 && row.solutionId === solutionId && CAPABILITY_KINDS.includes(row.entityType) &&
        (row.ownedBy === userId || await runsOrganization())) return row
  }
  function secrets(input: Record<string, unknown>, row?: Row) {
    const out: { uriEncrypted?: Sealed; apiKeyEncrypted?: Sealed } = {}
    const uri = input.uri, apiKey = input.apiKey
    if (uri === undefined ? row?.uriEncrypted : uri !== null) {
      const stored = row?.uriEncrypted && unseal(row.uriEncrypted, db.encryptionKey)
      if (typeof uri !== 'string' || stored && uri === maskUri(stored)) out.uriEncrypted = row!.uriEncrypted
      else if (uri.includes('****')) return
      else out.uriEncrypted = seal(uri, db.encryptionKey)
    }
    if (apiKey === undefined ? row?.apiKeyEncrypted : apiKey !== null)
      out.apiKeyEncrypted = typeof apiKey === 'string' ? seal(apiKey, db.encryptionKey) : row!.apiKeyEncrypted
    return out
  }
  const record = (input: Record<string, unknown>) => {
    const { uri: _uri, apiKey: _key, ...rest } = input
    return rest
  }

  async function page(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'kinds', 'ids'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const { where, args } = scope()
    if (!await runsOrganization()) {
      where.push('c.ownedBy = @me')
      args.push({ name: '@me', value: userId })
    }
    const kinds = params.get('kinds')?.split(',').map(k => k.trim()).filter(Boolean)
    if (kinds?.some(k => !CAPABILITY_KINDS.includes(k as Kind))) return json({ error: 'invalid-kinds' }, 400)
    if (kinds?.length) {
      where.push('ARRAY_CONTAINS(@kinds, c.entityType)')
      args.push({ name: '@kinds', value: kinds })
    }
    const idsParam = params.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(id => id.trim().toLowerCase()).filter(Boolean)
      if (!ids.length || ids.length > 50 || ids.some(id => !uuidPattern.test(id))) return json({ error: 'invalid-ids' }, 400)
      const { resources } = await db.data.items.query<Row>({
        query: `SELECT * FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        parameters: [...args, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()
      const byId = new Map(resources.map(r => [r.id, r]))
      return json({ capabilities: [...new Set(ids)].flatMap(id => byId.has(id) ? [shown(byId.get(id)!)] : []),
        next: null })
    }
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const terms = words(q)
    if (q && !terms.length) return json({ capabilities: [], next: null })
    terms.forEach((term, i) => {
      where.push(`CONTAINS(c.name, @w${i}, true)`)
      args.push({ name: `@w${i}`, value: term })
    })
    const result = await pageByChange<Row>(db, org, f, where, args)
    return json({ capabilities: result.rows.map(shown), next: result.next })
  }

  // The shared credential route's reveal (`POST /api/v1/me/secrets/capability { recordId }`), the only read of a key.
  async function reveal(recordId: unknown) {
    if (typeof recordId !== 'string' || !uuidPattern.test(recordId)) return
    const row = await lookup(recordId)
    if (row?.apiKeyEncrypted) return unseal(row.apiKeyEncrypted, db.encryptionKey)
  }

  const handle = async (req: Request, id?: string, sub?: string) => {
    const method = req.method
    const params = new URL(req.url).searchParams
    if (id === 'ai' && sub === 'tagline') return method === 'POST' ? editorDraft(db, req, credential, sub) : allowed('POST')
    if (id === 'options' && !sub) {
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ authPlacements: AUTH_PLACEMENTS, parameterKinds: PARAMETER_KINDS, operations: DATABASE_OPERATIONS,
        databaseEngines: DATABASE_ENGINES.filter(e => e.code !== 0), emailProviders: EMAIL_PROVIDERS })
    }
    if (!id) {
      if (method === 'GET') return page(params)
      if (method !== 'POST') return allowed('GET, POST')
      if (params.size) return invalid()
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      const sealed = secrets(input)
      if (!sealed) return json({ error: 'masked-uri' }, 400)
      const now = new Date().toISOString()
      const row = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'Capability', capabilityVersion: 1,
        ...(solutionId ? { solutionId } : {}), ...record(input), ...sealed,
        createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, ownedBy: userId }
      const { resource } = await db.data.items.create(row)
      return json({ capability: shown(resource as unknown as Row) }, 201)
    }
    if (!uuidPattern.test(id) || sub && sub !== 'run' && sub !== 'chat') return missing()
    if (params.size) return invalid()
    const row = await lookup(id)
    if (!row) return missing()
    if (sub === 'chat') {
      if (method !== 'POST') return allowed('POST')
      if (row.entityType !== 'SendEmail') return missing()
      return editorChat(db, req, credential, { id, name: String(row.name || 'Send Email'), role: 'Send Email' },
        'Help compose email. A tool call sends real mail. Only send on an explicit request. Ask about missing details. Saved recipients: ' +
          JSON.stringify(row.emailRecipients ?? []),
        [emailAction(args => runCapability(row as unknown as Saved, args, db))])
    }
    if (sub) {
      // A run takes values for the saved capability, never a query or an address of its own.
      if (method !== 'POST') return allowed('POST')
      const input: unknown = await req.json().catch(() => null)
      if (!objectWith(input, ['args'])) return badBody()
      const args = input.args === undefined ? {} : input.args
      if (!args || typeof args !== 'object' || Array.isArray(args)) return badBody()
      return runCapability(row as unknown as Saved, args as Record<string, unknown>, db)
    }
    if (method === 'GET') return json({ capability: shown(row) })
    // Only a capability's owner changes it (owner, 2026-12-26); running it is a use, open to whoever reaches it.
    if (!owns(row, userId)) return json({ error: 'forbidden' }, 403)
    try {
      if (method === 'DELETE') {
        await db.data.item(id, org).delete(condition(row))
        return empty()
      }
      if (method !== 'PUT') return allowed('GET, PUT, DELETE')
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      const sealed = secrets(input, row)
      if (!sealed) return json({ error: 'masked-uri' }, 400)
      // A save replaces every field. Who made and owns the capability, and an import's provenance, never change.
      const { id: _, partitionKey, organizationId: o, entityName, capabilityVersion, createdAt, createdBy, ownedBy } = row
      const provenance = Object.fromEntries(PROVENANCE.flatMap(f => row[f] === undefined ? [] : [[f, row[f]]]))
      const next = { id, partitionKey, organizationId: o, entityName, capabilityVersion, ...provenance,
        ...(solutionId ? { solutionId } : {}), ...record(input), ...sealed,
        createdAt, createdBy, ownedBy, updatedAt: new Date().toISOString(), updatedBy: userId }
      const { resource } = await db.data.item(id, org).replace(next, condition(row))
      return json({ capability: shown(resource as unknown as Row) })
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      if ((error as { code?: number }).code === 404) return missing()
      throw error
    }
  }
  return Object.assign(handle, { reveal, lookup })
}
