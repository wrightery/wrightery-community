import type { Database } from './store.js'

export type Page = { limit: number; time?: string; id?: string }
export function parsePage(params: URLSearchParams, max: number): Page | string {
  const limit = Number(params.get('limit') ?? max)
  if (!Number.isInteger(limit) || limit < 1 || limit > max) return 'invalid-limit'
  const after = params.get('after')
  const match = after && /^([^|]+)\|([^|]{1,200})$/.exec(after)
  if (after && (!match || Number.isNaN(Date.parse(match[1])))) return 'invalid-after'
  return { limit, time: match?.[1], id: match?.[2] }
}

export async function pageByChange<Row extends { id: string; updatedAt: string }>(
  db: Database, org: string, f: Page, where: string[],
  parameters: { name: string; value: string | string[] | number | number[] }[], projection = '*') {
  const options = { partitionKey: org }
  // Use single-field indexes. Resolve the boundary timestamp in ID order even on the first page.
  async function read(count: number, time?: string, exact = false, id?: string) {
    const filters = [...where]
    const args = [...parameters, { name: '@count', value: count }]
    if (time) {
      filters.push(exact ? 'c.updatedAt = @time' : 'c.updatedAt < @time')
      args.push({ name: '@time', value: time })
    }
    if (id) {
      filters.push('c.id > @id')
      args.push({ name: '@id', value: id })
    }
    const order = exact ? 'c.id ASC' : 'c.updatedAt DESC'
    return (await db.data.items.query<Row>({
      query: `SELECT TOP @count ${projection} FROM c WHERE ${filters.join(' AND ')} ORDER BY ${order}`,
      parameters: args,
    }, options).fetchAll()).resources
  }
  const rows = f.time ? await read(f.limit + 1, f.time, true, f.id) : []
  if (rows.length <= f.limit) {
    const room = f.limit - rows.length
    const older = await read(room + 1, f.time)
    const boundary = older[room]?.updatedAt
    const complete = boundary ? older.filter(r => r.updatedAt > boundary) : older
    rows.push(...complete.sort((a,b) => a.updatedAt === b.updatedAt
      ? a.id < b.id ? -1 : 1 : a.updatedAt > b.updatedAt ? -1 : 1))
    if (boundary) rows.push(...await read(f.limit + 1 - rows.length, boundary, true))
  }
  const last = rows[f.limit - 1]
  return { rows: rows.slice(0, f.limit), next: rows.length > f.limit ? last.updatedAt + '|' + last.id : null }
}
