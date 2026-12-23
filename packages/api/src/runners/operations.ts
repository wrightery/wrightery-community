import { DATABASE_OPERATIONS } from '../catalog.js'

// A Database capability may do only what its `operations` allow (API 08), so the operation is read from the saved
// query itself, not from a declaration that could drift from it. It is read before any value is bound: every slot is
// read as null, so a value the agent supplies can never change the verb. A query whose shape isn't recognised is
// refused, never passed: an unreadable query is no evidence of a safe one.
export const READ = 0, QUERY = 1, CREATE = 2, UPDATE = 3, DELETE = 4

const SQL: [RegExp, number][] = [
  [/^(?:select|with|show|describe|desc|explain)\b/i, READ],
  [/^insert\b/i, CREATE],
  [/^(?:update|upsert|merge|alter)\b/i, UPDATE],
  [/^(?:delete|drop|truncate)\b/i, DELETE],
]
// Redis commands that change data; every other command reads.
const REDIS: [string[], number][] = [
  [['SET', 'SETEX', 'SETNX', 'MSET', 'MSETNX', 'HSET', 'HMSET', 'HSETNX', 'LPUSH', 'RPUSH', 'SADD', 'ZADD', 'XADD', 'APPEND',
    'SETRANGE', 'COPY', 'RESTORE'], CREATE],
  [['INCR', 'INCRBY', 'INCRBYFLOAT', 'DECR', 'DECRBY', 'HINCRBY', 'HINCRBYFLOAT', 'EXPIRE', 'PEXPIRE', 'EXPIREAT', 'PERSIST',
    'RENAME', 'GETSET'], UPDATE],
  [['DEL', 'UNLINK', 'HDEL', 'LPOP', 'RPOP', 'SPOP', 'SREM', 'ZREM', 'LREM', 'FLUSHALL', 'FLUSHDB', 'XDEL'], DELETE],
]

// Leading line and block comments are skipped, so `-- note\nDELETE …` is a delete.
export const statementVerb = (sql: string) =>
  SQL.find(([verb]) => verb.test(sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '')))?.[1] ?? QUERY
const redis = (command: unknown[]) => typeof command[0] === 'string'
  ? REDIS.find(([verbs]) => verbs.includes((command[0] as string).toUpperCase()))?.[1] ?? READ : undefined

/** The operation a saved query performs, or undefined when its shape isn't one the runners take. */
export function classifyOperation(query: string): number | undefined {
  const text = query.trim()
  if (!text) return
  let parsed: unknown
  try { parsed = JSON.parse(text.replace(/\{\{[^{}]*\}\}/g, 'null')) } catch {
    // Bare SQL (ClickHouse takes it): read its verb.
    return /^\s*(?:--|\/\*|[a-z])/i.test(text) ? statementVerb(text) : undefined
  }
  if (Array.isArray(parsed)) return redis(parsed)
  if (!parsed || typeof parsed !== 'object') return
  const body = parsed as Record<string, unknown>
  if (Array.isArray(body.command)) return redis(body.command)
  // ClickHouse, Cassandra and Cosmos DB carry their statement in an envelope.
  const statement = ['sql', 'statement', 'cql', 'query'].map(k => body[k]).find(v => typeof v === 'string' && v.trim())
  if (typeof statement === 'string') return statementVerb(statement.trim())
  // MongoDB: an aggregate pipeline queries, a find reads. Its runner takes only these two.
  if (typeof body.collection === 'string') return Array.isArray(body.pipeline) ? QUERY : READ
  // PostgREST filters, Stargate rows and Elasticsearch Query DSL bodies only read.
  if (['select', 'where', 'fields', 'aggs', 'size', 'from'].some(k => k in body) ||
      body.query && typeof body.query === 'object') return READ
}

const label = (code: number) => DATABASE_OPERATIONS.find(o => o.code === code)!.label.toLowerCase()
const prose = (codes: number[]) => codes.length === 1 ? label(codes[0])
  : `${codes.slice(0, -1).map(label).join(', ')} and ${label(codes.at(-1)!)}`

/** The capability's query checked against its `operations`: undefined when it may run, else why not. */
export function gateOperation(query: string, operations: number[] | undefined) {
  if (!operations?.length)
    return 'This capability has no allowed operations. Open it and select at least one under "Allowed operations" before it can run.'
  const operation = classifyOperation(query)
  if (operation === undefined)
    return "Couldn't tell what this capability's query does, so it wasn't run. Check that the query body matches the shape this engine expects."
  if (!operations.includes(operation))
    return `This capability's query performs a "${label(operation)}" operation, which isn't allowed. It permits ${prose(operations)}. ` +
      `Add "${label(operation)}" under "Allowed operations" if that's intended.`
}

// Each value goes into its {{name}} slot as a JSON literal, so it lands in a value position and can't change the
// query's structure. An optional value left out is null.
export function bindQuery(query: string, parameters: { name: string }[], args: Record<string, unknown>) {
  let out = query
  for (const p of parameters) out = out.split(`{{${p.name}}}`).join(JSON.stringify(args[p.name] ?? null))
  return out
}
