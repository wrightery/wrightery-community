import { pageByChange, parsePage } from './paging.js'
import type { Database } from './store.js'
import { ACTIVE, DISABLED, usable } from './credentials.js'

const kinds = ['User', 'Human', 'Agent']
const searchable = ['name','displayName','firstName','lastName','nickName','email','specialty','tagline','description']
export type Filters = { kinds: string[]; ids?: string[]; role: string; q: string; limit: number; time?: string; id?: string }

export function parseFilters(params: URLSearchParams): Filters | string {
  const list = (key: string) => params.get(key)?.split(',').map(v => v.trim()).filter(Boolean)
  const selected = list('kinds') ?? kinds
  if (selected.some(kind => !kinds.includes(kind))) return 'invalid-kinds'
  const ids = list('ids')
  if (ids && ids.length > 50) return 'invalid-ids'
  const page = parsePage(params, 50)
  if (typeof page === 'string') return page
  const term = (key: string) => params.get(key)?.trim().slice(0, 200) ?? ''
  return { kinds: selected, ids, role: term('roleId'), q: term('q'), ...page }
}

type Row = Record<string, unknown> & { id: string; updatedAt: string; entityName: string; entityType: string }
function project(row: Row) {
  const kind = row.entityName === 'Member' ? row.entityType : row.entityName
  const fields = ['id','organizationId','createdAt','updatedAt','avatar','handle','specialty','description','tagline']
  if (kind === 'User') fields.push('firstName','lastName','displayName','email','isRootAdmin','solutionIds')
  else if (kind === 'Human') fields.push('firstName','lastName','name','nickName','email','phone','gender','language','timezone')
  else fields.push('name','agentType','greeting','language')
  return { kind, [kind.toLowerCase()]: {
    ...Object.fromEntries(fields.map(key => [key, row[key]])),
    entityName: 'Member', entityType: kind, roleIds: row.roleIds ?? [], status: usable(row.status) ? ACTIVE : DISABLED,
    ...(kind === 'User' ? { pending: !!row.pending } : {}),
  } }
}

export async function roster(db: Database, org: string, f: Filters, owner?: string, solutionId?: string) {
  if (!f.kinds.length || f.ids?.length === 0) return { members: [], next: null }
  const options = { partitionKey: org }
  const parameters: { name: string; value: string | string[] | number }[] = [{ name: '@org', value: org }]
  const where = ['c.organizationId = @org', 'NOT IS_DEFINED(c.garbageBinAt)', 'IS_STRING(c.updatedAt)']
  if (solutionId && f.kinds.includes('Agent')) parameters.push({ name: '@app', value: solutionId })
  const choices = [...new Set(f.kinds)].map(kind => {
    // kind has already been validated. All caller-supplied values remain query parameters.
    if (!kinds.includes(kind)) throw Error('Invalid kind')
    let clause = `(c.entityName = '${kind}' OR (c.entityName = 'Member' AND c.entityType = '${kind}'))`
    if (kind === 'Agent') clause += ` AND ((NOT IS_DEFINED(c.agentVersion) AND NOT IS_DEFINED(c.solutionId)) OR ${solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)'}) AND (NOT IS_DEFINED(c.agentType) OR c.agentType != 'User')
      AND (NOT IS_DEFINED(c.entityType) OR c.entityType != 'User')`
    if (kind !== 'User' && owner) {
      clause += ' AND (c.ownedBy = @owner OR (NOT IS_DEFINED(c.ownedBy) AND c.createdBy = @owner))'
    }
    return '(' + clause + ')'
  })
  if (owner && f.kinds.some(kind => kind !== 'User')) parameters.push({ name: '@owner', value: owner })
  where.push('(' + choices.join(' OR ') + ')')
  if (f.ids) {
    where.push('ARRAY_CONTAINS(@ids, c.id)')
    parameters.push({ name: '@ids', value: f.ids })
  }
  if (f.role) {
    where.push('ARRAY_CONTAINS(c.roleIds, @role)')
    parameters.push({ name: '@role', value: f.role })
  }
  if (f.q) {
    parameters.push({ name: '@q', value: f.q })
    const { resources } = await db.data.items.query<string>({
      query: `SELECT VALUE c.id FROM c WHERE c.organizationId = @org AND c.entityName = 'Role'
        AND NOT IS_DEFINED(c.garbageBinAt) AND CONTAINS(c.name, @q, true)`,
      parameters: [{ name: '@org', value: org }, { name: '@q', value: f.q }],
    }, options).fetchAll()
    const terms = searchable.map(name => `CONTAINS(c.${name}, @q, true)`)
    if (resources.length) {
      terms.push('EXISTS(SELECT VALUE r FROM r IN c.roleIds WHERE ARRAY_CONTAINS(@roles, r))')
      parameters.push({ name: '@roles', value: resources })
    }
    where.push('(' + terms.join(' OR ') + ')')
  }

  const page = await pageByChange<Row>(db, org, f, where, parameters)
  return { members: page.rows.map(project), next: page.next }
}
