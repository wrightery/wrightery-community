import { randomUUID } from 'node:crypto'
import { BAD, fields, list, onOff, text, words, type Check } from './capabilities.js'
import { uuidPattern, owns, editable } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { allowed, badBody, condition, empty, invalid, json, missing } from './responses.js'
import type { Database } from './store.js'

// API 10. A Role is a job members hold (agents, users, humans: a Member's `roleIds`, the first its primary one) and the
// Commands that come with it (`commandIds`, in menu order). A Role marked `common` (1) is held by every agent of the
// organization without being in anyone's roleIds; an organization may have several. Roles are the organization's:
// every member reads them; only their owner changes them (owner, 2026-12-26). Common roles are what an application gives every
// agent, so only an application's own organization has them, and only its owner and Admins make a role common or
// change or retire one that is (403 `common-not-allowed`). One held by anyone is retired (`archivedAt`) instead of
// deleted. The Admin role (the one named admin, any letter case: holding it makes a member an Admin, members.ts) keeps
// its name and is never retired or deleted, and no other role may take that name.
type Row = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  name: string; ownedBy?: string; createdBy?: string; createdAt: string; updatedAt: string; solutionId?: string
  archivedAt?: string; _etag: string }

const id: Check = v => typeof v === 'string' && uuidPattern.test(v) ? v.toLowerCase() : BAD
const checks: Record<string, Check> = { name: text(80), expertise: text(500), responsibilities: text(4000),
  commandIds: list(id, 50), common: onOff }
// What a save sets; every other field a row already has (its search text aside) is kept.
const EDITABLE = Object.keys(checks)

function body(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  // An empty list or text is the same as none: a form may send what it shows.
  const given = Object.fromEntries(Object.entries(input)
    .filter(([, v]) => !(Array.isArray(v) && !v.length) && !(typeof v === 'string' && !v.trim())))
  const out = fields(given, checks)
  return out && 'name' in out ? out as Record<string, unknown> & { name: string } : undefined
}

const isAdminName = (name: unknown) => typeof name === 'string' && name.trim().toLowerCase() === 'admin'
const searchOf = (input: Record<string, unknown>) => ({ searchTitle: input.name,
  searchContent: [input.name, input.expertise, input.responsibilities].filter(Boolean).join('\n\n') })
const hidden = new Set(['partitionKey', 'solutionId', 'searchTitle', 'searchContent'])
function present(row: Row) {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) if (!name.startsWith('_') && !hidden.has(name)) out[name] = value
  return out
}

export function roles(db: Database, organizationId: string, userId: string, solutionId: string | undefined,
  runsOrganization: () => Promise<boolean>, applicationOrganization: boolean) {
  const org = organizationId
  // Whether this caller makes roles common: the owner or an Admin of an application's own organization.
  const commonAllowed = async () => applicationOrganization && await runsOrganization()
  const scope = () => {
    const where = ["c.entityName = 'Role'", 'c.organizationId = @org', 'c.partitionKey = @org', 'NOT IS_DEFINED(c.garbageBinAt)',
      solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
    const args: { name: string; value: string | string[] | number }[] = [{ name: '@org', value: org },
      ...(solutionId ? [{ name: '@app', value: solutionId }] : [])]
    return { where, args }
  }
  async function lookup(id: string) {
    const { resource: row } = await db.data.item(id, org).read<Row>()
    if (row && row.id === id && row.organizationId === org && row.partitionKey === org && row.entityName === 'Role' &&
        row.solutionId === solutionId && row.garbageBinAt === undefined) return row
  }
  // Only a role's owner changes it (owner, 2026-12-26); every member reads it. `editable` says which.
  const mayChange = (row: Row) => owns(row, userId)
  const shown = (row: Row) => ({ ...present(row), editable: editable(row, userId) })

  // Two roles in use may not share a name.
  async function taken(name: string, except?: string) {
    const { where, args } = scope()
    const { resources } = await db.data.items.query<string>({
      query: `SELECT VALUE c.id FROM c WHERE ${where.join(' AND ')} AND NOT IS_DEFINED(c.archivedAt) AND c.name = @name`,
      parameters: [...args, { name: '@name', value: name }],
    }, { partitionKey: org }).fetchAll()
    return resources.some(other => other !== except)
  }

  // A role's commands must be this organization's and app's.
  async function references(input: Record<string, unknown>) {
    const ids = input.commandIds as string[] | undefined
    if (!ids?.length) return true
    const { resources } = await db.data.items.query<string>({
      query: `SELECT VALUE c.id FROM c WHERE c.entityName = 'Command' AND c.commandVersion = 1 AND c.organizationId = @org
        AND ${solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)'} AND ARRAY_CONTAINS(@ids, c.id)`,
      parameters: [{ name: '@org', value: org }, ...(solutionId ? [{ name: '@app', value: solutionId }] : []),
        { name: '@ids', value: ids }],
    }, { partitionKey: org }).fetchAll()
    return ids.every(i => resources.includes(i))
  }

  async function held(id: string) {
    const { resources } = await db.data.items.query<string>({
      query: `SELECT TOP 1 VALUE c.id FROM c WHERE c.organizationId = @org AND IS_DEFINED(c.roleIds) AND ARRAY_CONTAINS(c.roleIds, @id)`,
      parameters: [{ name: '@org', value: org }, { name: '@id', value: id }],
    }, { partitionKey: org }).fetchAll()
    return resources.length > 0
  }

  async function page(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'ids', 'archived'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const archived = params.get('archived')
    if (archived !== null && archived !== '1') return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const { where, args } = scope()
    if (!archived) where.push('NOT IS_DEFINED(c.archivedAt)')
    const idsParam = params.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(i => i.trim().toLowerCase()).filter(Boolean)
      if (!ids.length || ids.length > 50 || ids.some(i => !uuidPattern.test(i))) return json({ error: 'invalid-ids' }, 400)
      const { resources } = await db.data.items.query<Row>({
        query: `SELECT * FROM c WHERE ${scope().where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        parameters: [...args, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()
      const byId = new Map(resources.map(r => [r.id, r]))
      return json({ roles: [...new Set(ids)].flatMap(i => byId.has(i) ? [shown(byId.get(i)!)] : []), next: null })
    }
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const terms = words(q)
    if (q && !terms.length) return json({ roles: [], next: null })
    terms.forEach((term, i) => {
      where.push(`CONTAINS(c.name, @w${i}, true)`)
      args.push({ name: `@w${i}`, value: term })
    })
    const result = await pageByChange<Row>(db, org, f, where, args)
    return json({ roles: result.rows.map(shown), next: result.next })
  }

  const handle = async (req: Request, id?: string) => {
    const method = req.method
    const params = new URL(req.url).searchParams
    if (!id) {
      if (method === 'GET') return page(params)
      if (method !== 'POST') return allowed('GET, POST')
      if (params.size) return invalid()
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      if (isAdminName(input.name)) return json({ error: 'reserved-name' }, 409)
      if (input.common === 1 && !await commonAllowed()) return json({ error: 'common-not-allowed' }, 403)
      if (!await references(input)) return json({ error: 'invalid-reference' }, 400)
      if (await taken(input.name)) return json({ error: 'name-taken' }, 409)
      const now = new Date().toISOString()
      const row = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'Role', entityType: 'Role',
        ...(solutionId ? { solutionId } : {}), ...input, ...searchOf(input),
        createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, ownedBy: userId, ownedAt: now }
      const { resource } = await db.data.items.create(row)
      return json({ role: shown(resource as unknown as Row) }, 201)
    }
    if (id === 'options') {
      // What the caller may do with a role's form: `canSetCommon` 1 when they may make a role common, else -1.
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ canSetCommon: await commonAllowed() ? 1 : -1 })
    }
    if (!uuidPattern.test(id)) return missing()
    if (params.size) return invalid()
    const row = await lookup(id)
    if (!row) return missing()
    if (method === 'GET') return json({ role: shown(row) })
    if (method !== 'PUT' && method !== 'DELETE') return allowed('GET, PUT, DELETE')
    if (!mayChange(row)) return json({ error: 'forbidden' }, 403)
    // A common role is every agent's: its owner changes or retires it only while they still run the organization.
    if (row.common === 1 && !await runsOrganization()) return json({ error: 'common-not-allowed' }, 403)
    try {
      if (method === 'DELETE') {
        if (isAdminName(row.name)) return json({ error: 'built-in-role' }, 409)
        if (row.archivedAt) return empty()
        if (await held(id)) {
          const now = new Date().toISOString()
          await db.data.item(id, org).replace({ ...stripped(row), archivedAt: now, updatedAt: now, updatedBy: userId }, condition(row))
        } else await db.data.item(id, org).delete(condition(row))
        return empty()
      }
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      if (isAdminName(row.name) !== isAdminName(input.name))
        return json({ error: isAdminName(row.name) ? 'built-in-role' : 'reserved-name' }, 409)
      if (input.common === 1 && !await commonAllowed()) return json({ error: 'common-not-allowed' }, 403)
      if (!await references(input)) return json({ error: 'invalid-reference' }, 400)
      if (!row.archivedAt && await taken(input.name, id)) return json({ error: 'name-taken' }, 409)
      // A save replaces what the form edits; a role written before (its owner, when it was retired) keeps the rest.
      const kept = Object.fromEntries(Object.entries(stripped(row)).filter(([name]) => !EDITABLE.includes(name)))
      const next = { ...kept, ...input, ...searchOf(input), updatedAt: new Date().toISOString(), updatedBy: userId }
      const { resource } = await db.data.item(id, org).replace(next, condition(row))
      return json({ role: shown(resource as unknown as Row) })
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      if ((error as { code?: number }).code === 404) return missing()
      throw error
    }
  }
  return Object.assign(handle, { lookup })
}

/** A row without the database's own fields (`_etag`, `_ts`…), ready to write back. */
function stripped(row: Row) {
  return Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith('_')))
}
