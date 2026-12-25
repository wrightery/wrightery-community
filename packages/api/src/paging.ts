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

type Parameters = { name: string; value: string | string[] | number | number[] }[]

/**
 * One page of rows, newest first by `field` (a timestamp every row has), read by the database after the cursor
 * `time|id`. Rows that share the boundary timestamp are read in ID order, so none is skipped or repeated.
 */
export async function pageByTime<Row extends { id: string }>(db: Database, org: string, f: Page, where: string[],
  parameters: Parameters, projection = '*', field: 'updatedAt' | 'createdAt' = 'updatedAt') {
  const options = { partitionKey: org }
  const at = (row: Row) => (row as unknown as Record<string, string>)[field]
  // Use single-field indexes. Resolve the boundary timestamp in ID order even on the first page.
  async function read(count: number, time?: string, exact = false, id?: string) {
    const filters = [...where]
    const args = [...parameters, { name: '@count', value: count }]
    if (time) {
      filters.push(exact ? `c.${field} = @time` : `c.${field} < @time`)
      args.push({ name: '@time', value: time })
    }
    if (id) {
      filters.push('c.id > @id')
      args.push({ name: '@id', value: id })
    }
    const order = exact ? 'c.id ASC' : `c.${field} DESC`
    return (await db.data.items.query<Row>({
      query: `SELECT TOP @count ${projection} FROM c WHERE ${filters.join(' AND ')} ORDER BY ${order}`,
      parameters: args,
    }, options).fetchAll()).resources
  }
  const rows = f.time ? await read(f.limit + 1, f.time, true, f.id) : []
  if (rows.length <= f.limit) {
    const room = f.limit - rows.length
    const older = await read(room + 1, f.time)
    const boundary = older[room] && at(older[room])
    const complete = boundary ? older.filter(r => at(r) > boundary) : older
    rows.push(...complete.sort((a,b) => at(a) === at(b)
      ? a.id < b.id ? -1 : 1 : at(a) > at(b) ? -1 : 1))
    if (boundary) rows.push(...await read(f.limit + 1 - rows.length, boundary, true))
  }
  const last = rows[f.limit - 1]
  return { rows: rows.slice(0, f.limit), next: rows.length > f.limit ? at(last) + '|' + last.id : null }
}

/** One page of rows, the most recently changed first (`updatedAt`). */
export const pageByChange = <Row extends { id: string; updatedAt: string }>(db: Database, org: string, f: Page,
  where: string[], parameters: Parameters, projection = '*') => pageByTime<Row>(db, org, f, where, parameters, projection)
