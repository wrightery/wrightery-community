import { randomUUID } from 'node:crypto'
import { BAD, fields, list, text, word, words, type Check } from './capabilities.js'
import { uuidPattern, owns, editable, active, isUser, type RecordHeader } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { settingList, splitList } from './published.js'
import { allowed, badBody, condition, empty, invalid, json, missing } from './responses.js'
import { roster } from './roster.js'
import type { Database } from './store.js'

// API 11. A Team is a group of agents a member talks to together: for each message the best-matched members answer,
// at most `maxResponders`, each at or above `minMatch` percent (execution is in team-chat.ts). A team belongs to its
// owner: the owner, the organization's owner and its Admins read it, only its owner changes it (owner, 2026-12-26); for anyone else it does not exist
// (404). Its members are agents of the organization: one a save adds must be one the saving member reaches (their own,
// or any for the organization's owner and Admins), as the members list shows them; one already there stays while it is still an agent here. A team
// is published to the internet (`visibility` 1, `publishAudience` 1) by its own request, never by a save, and only in an
// organization this installation lets publish outward; `webSites` and `subscriptions` narrow to the organization's lists.
// Rows the serving Platform wrote are read as they are; a save keeps every field it does not set.
export const TEAM_MAX_MEMBERS = 50
export const TEAM_MAX_RESPONDERS = 10
const DEFAULTS = { maxResponders: 3, minMatch: 80 }
const MAX_SITES = 50
const MAX_PLANS = 50

type Member = { entityName: 'Agent'; id: string }
type Row = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  name: string; ownedBy?: string; createdBy?: string; createdAt: string; updatedAt: string; solutionId?: string
  members?: Member[]; visibility?: unknown; publishedAt?: string; _etag: string }

const id: Check = v => typeof v === 'string' && uuidPattern.test(v) ? v.toLowerCase() : BAD
const whole = (min: number, max: number): Check => v => Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v : BAD
const member: Check = v => {
  const out = fields(v, { entityName: word(['Agent']), id })
  return out && out.entityName && out.id ? out : BAD
}
// The agents on the team, in order, each once.
const members: Check = v => {
  if (!Array.isArray(v) || !v.length || v.length > TEAM_MAX_MEMBERS) return BAD
  const out = v.map(member)
  if (out.includes(BAD)) return BAD
  return new Set(out.map(m => (m as Member).id)).size === out.length ? out : BAD
}
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/
/** A web site's one spelling: its bare domain, lowercase, without scheme, path, port or `www.`; else undefined. */
export function siteDomain(input: string) {
  const host = input.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/, 1)[0]
    .replace(/^.*@/, '').replace(/:\d*$/, '').replace(/\.$/, '').replace(/^www\./, '')
  const labels = host.split('.')
  return host.length <= 253 && labels.length > 1 && labels.every(l => LABEL.test(l)) && TLD.test(labels.at(-1)!)
    ? host : undefined
}
const domain: Check = v => typeof v === 'string' && v.length <= 2048 ? siteDomain(v) ?? BAD : BAD
const plan: Check = v => typeof v === 'string' && v.trim() && v.length <= 200 ? v.trim().replace(/\s+/g, ' ') : BAD
const checks: Record<string, Check> = { name: text(160), description: text(4000), maxResponders: whole(1, TEAM_MAX_RESPONDERS),
  minMatch: whole(0, 100), members, webSites: list(domain, MAX_SITES), subscriptions: list(plan, MAX_PLANS) }
// What a save sets; every other field a row already has (its search text aside) is kept.
const EDITABLE = Object.keys(checks)

function body(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  // An empty list or text is the same as none: a form may send what it shows.
  const given = Object.fromEntries(Object.entries(input)
    .filter(([, v]) => !(Array.isArray(v) && !v.length) && !(typeof v === 'string' && !v.trim())))
  const out = fields(given, checks)
  return out && 'name' in out ? out as Record<string, unknown> & { name: string; members?: Member[] } : undefined
}

const searchOf = (input: Record<string, unknown>) => ({ searchTitle: input.name,
  searchContent: [input.name, input.description].filter(Boolean).join('\n\n') })
const hidden = new Set(['partitionKey', 'solutionId', 'searchTitle', 'searchContent'])
function present(row: Row) {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) if (!name.startsWith('_') && !hidden.has(name)) out[name] = value
  return out
}
/** A row without the database's own fields (`_etag`, `_ts`…), ready to write back. */
const stripped = (row: Row) => Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith('_')))

// Only the app owner's published team can authorize their key for another member. Recheck publication
// and membership on every execution, even if the app already checked availability.
export async function publishedTeamOwner(db: Database, org: string, solution: string | undefined, teamId: string, agentId: string, site?: string) {
  const { resource: tenant } = await db.data.item(org, org).read<RecordHeader>()
  if (!active(tenant, org, org) || tenant.entityName !== 'Organization' || !tenant.ownedBy ||
      !uuidPattern.test(tenant.ownedBy)) return
  const owner = tenant.ownedBy
  const { resource: team } = await db.data.item(teamId, org).read<Row>()
  if (!team || team.id !== teamId || team.organizationId !== org || team.partitionKey !== org ||
      team.entityName !== 'Team' || team.solutionId !== solution || team.ownedBy !== owner ||
      'garbageBinAt' in team || team.visibility !== 1 || team.publishAudience !== 1 ||
      !Array.isArray(team.members) || !team.members.some(m => m?.entityName === 'Agent' && m.id === agentId) ||
      !Array.isArray(team.webSites) || (team.subscriptions !== undefined &&
        (!Array.isArray(team.subscriptions) || team.subscriptions.length))) return
  const sites = await settingList(db, org, 'setting-web-sites', 'WebSites', 'domains')
  if (site && (team.webSites.length !== 1 || team.webSites[0] !== site)) return
  if (!team.webSites.some(site => sites.includes(site))) return
  const { resource: member } = await db.data.item(owner, org).read<RecordHeader>()
  if (active(member, org, owner) && isUser(member)) return owner
}

export function teams(db: Database, organizationId: string, userId: string, solutionId: string | undefined,
  runsOrganization: () => Promise<boolean>) {
  const org = organizationId
  const mayPublish = () => splitList(process.env.ORGANIZATION_IDS_FOR_PUBLISH ?? '').includes(org.toLowerCase())
  const mine = (row: Row) => owns(row, userId)
  // The organization's owner and Admins read every team; only a team's owner changes it (owner, 2026-12-26).
  const shown = (row: Row) => ({ ...present(row), editable: editable(row, userId) })
  async function lookup(id: string) {
    const { resource: row } = await db.data.item(id, org).read<Row>()
    if (row && row.id === id && row.organizationId === org && row.partitionKey === org && row.entityName === 'Team' &&
        row.solutionId === solutionId && row.garbageBinAt === undefined && (mine(row) || await runsOrganization())) return row
  }
  // The organization's teams the caller reaches: their own, or every one for its owner and Admins.
  async function scope() {
    const where = ["c.entityName = 'Team'", 'c.organizationId = @org', 'c.partitionKey = @org', 'NOT IS_DEFINED(c.garbageBinAt)',
      solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
    const args: { name: string; value: string | string[] | number }[] = [{ name: '@org', value: org },
      ...(solutionId ? [{ name: '@app', value: solutionId }] : [])]
    if (!await runsOrganization()) {
      where.push('(c.ownedBy = @me OR (NOT IS_DEFINED(c.ownedBy) AND c.createdBy = @me))')
      args.push({ name: '@me', value: userId })
    }
    return { where, args }
  }

  /** The organization's agents among `ids`, by the members list's rule: `owner`'s own, or anyone's when undefined. */
  async function agents(ids: string[], owner?: string) {
    if (!ids.length) return []
    const page = await roster(db, org, { kinds: ['Agent'], ids, role: '', q: '', limit: TEAM_MAX_MEMBERS }, owner, solutionId)
    return page.members.map(entry => (entry as unknown as { agent: Record<string, unknown> & { id: string } }).agent)
  }
  // An agent a save adds must be one the saving member reaches; one already on the team must still be an agent here.
  async function references(input: { members?: Member[] }, row?: Row) {
    const ids = (input.members ?? []).map(m => m.id)
    const had = new Set((row?.members ?? []).map(m => m?.id))
    const added = ids.filter(i => !had.has(i)), kept = ids.filter(i => had.has(i))
    const reached = new Set([...await agents(added, await runsOrganization() ? undefined : userId), ...await agents(kept)].map(a => a.id))
    return ids.every(i => reached.has(i))
  }
  // The organization's lists a team's web sites and subscriptions narrow to, in their spelling and order.
  const sites = async () => [...new Set((await settingList(db, org, 'setting-web-sites', 'WebSites', 'domains'))
    .map(siteDomain).filter((d): d is string => !!d))]
  const plans = () => settingList(db, org, 'setting-subscriptions', 'Subscriptions', 'names')
  async function narrowed(input: Record<string, unknown>) {
    const out = { ...input }
    if (out.webSites) {
      const wanted = new Set(out.webSites as string[])
      out.webSites = (await sites()).filter(d => wanted.has(d))
    }
    if (out.subscriptions) {
      const wanted = new Set((out.subscriptions as string[]).map(s => s.toLowerCase()))
      out.subscriptions = (await plans()).filter(s => wanted.has(s.trim().toLowerCase()))
    }
    for (const name of ['webSites', 'subscriptions']) if (Array.isArray(out[name]) && !(out[name] as unknown[]).length) delete out[name]
    return { ...DEFAULTS, ...out }
  }

  async function page(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'ids'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const { where, args } = await scope()
    const idsParam = params.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(i => i.trim().toLowerCase()).filter(Boolean)
      if (!ids.length || ids.length > 50 || ids.some(i => !uuidPattern.test(i))) return json({ error: 'invalid-ids' }, 400)
      const { resources } = await db.data.items.query<Row>({
        query: `SELECT * FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        parameters: [...args, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()
      const byId = new Map(resources.map(r => [r.id, r]))
      return json({ teams: [...new Set(ids)].flatMap(i => byId.has(i) ? [shown(byId.get(i)!)] : []), next: null })
    }
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const terms = words(q)
    if (q && !terms.length) return json({ teams: [], next: null })
    terms.forEach((term, i) => {
      where.push(`(CONTAINS(c.name, @w${i}, true) OR CONTAINS(c.description, @w${i}, true))`)
      args.push({ name: `@w${i}`, value: term })
    })
    const result = await pageByChange<Row>(db, org, f, where, args)
    return json({ teams: result.rows.map(shown), next: result.next })
  }

  // Who is on the team, in the team's order: who each agent is, never its instruction or settings. An agent that is
  // gone is left out.
  async function people(row: Row) {
    const ids = (row.members ?? []).filter(m => m?.entityName === 'Agent' && typeof m.id === 'string').map(m => m.id)
    const byId = new Map((await agents(ids)).map(a => [a.id, a]))
    return ids.flatMap(i => {
      const agent = byId.get(i)
      if (!agent) return []
      const out: Record<string, unknown> = { id: i, name: agent.name, status: agent.status }
      for (const field of ['specialty', 'tagline', 'avatar']) if (typeof agent[field] === 'string' && agent[field]) out[field] = agent[field]
      return [out]
    })
  }

  // Publishing is the team's own request, at once; a save never changes it.
  async function publish(row: Row, on: boolean) {
    if (on && !mayPublish()) return json({ error: 'internet-not-allowed' }, 403)
    if (on ? row.visibility === 1 && row.publishAudience === 1 : row.visibility !== 1) return json({ team: shown(row) })
    const now = new Date().toISOString()
    const { publishedAt: _at, publishAudience: _audience, ...rest } = stripped(row)
    const next = on
      ? { ...rest, visibility: 1, publishAudience: 1, publishedAt: row.visibility === 1 && row.publishedAt ? row.publishedAt : now }
      : { ...rest, visibility: -1 }
    const { resource } = await db.data.item(row.id, org).replace({ ...next, updatedAt: now, updatedBy: userId }, condition(row))
    return json({ team: shown(resource as unknown as Row) })
  }

  return async (req: Request, id?: string, sub?: string) => {
    const method = req.method
    const params = new URL(req.url).searchParams
    if (!id) {
      if (method === 'GET') return page(params)
      if (method !== 'POST') return allowed('GET, POST')
      if (params.size) return invalid()
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      if (!await references(input)) return json({ error: 'invalid-reference' }, 400)
      const now = new Date().toISOString()
      const values = await narrowed(input)
      const row = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'Team', entityType: 'Team',
        ...(solutionId ? { solutionId } : {}), ...values, ...searchOf(values),
        createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, ownedBy: userId, ownedAt: now }
      const { resource } = await db.data.items.create(row)
      return json({ team: shown(resource as unknown as Row) }, 201)
    }
    if (id === 'options') {
      // What a team's form needs: the limits, the organization's web sites and subscriptions, and whether it may publish.
      if (sub) return missing()
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ maxMembers: TEAM_MAX_MEMBERS, maxResponders: TEAM_MAX_RESPONDERS, webSites: await sites(),
        subscriptions: await plans(), canPublish: mayPublish() ? 1 : -1 })
    }
    if (!uuidPattern.test(id)) return missing()
    if (params.size) return invalid()
    const row = await lookup(id)
    if (!row) return missing()
    try {
      if (sub === 'members') return method === 'GET' ? json({ members: await people(row) }) : allowed('GET')
      if (method !== 'GET' && !mine(row)) return json({ error: 'forbidden' }, 403)
      if (sub === 'publish') {
        if (method !== 'POST' && method !== 'DELETE') return allowed('POST, DELETE')
        return await publish(row, method === 'POST')
      }
      if (sub) return missing()
      if (method === 'GET') return json({ team: shown(row) })
      if (method === 'DELETE') {
        await db.data.item(id, org).delete(condition(row))
        return empty()
      }
      if (method !== 'PUT') return allowed('GET, PUT, DELETE')
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      if (!await references(input, row)) return json({ error: 'invalid-reference' }, 400)
      // A save replaces what the form edits; a team written before (its owner, its publication) keeps the rest.
      const values = await narrowed(input)
      const kept = Object.fromEntries(Object.entries(stripped(row)).filter(([name]) => !EDITABLE.includes(name)))
      const next = { ...kept, ...values, ...searchOf(values), updatedAt: new Date().toISOString(), updatedBy: userId }
      const { resource } = await db.data.item(id, org).replace(next, condition(row))
      return json({ team: shown(resource as unknown as Row) })
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      if ((error as { code?: number }).code === 404) return missing()
      throw error
    }
  }
}
