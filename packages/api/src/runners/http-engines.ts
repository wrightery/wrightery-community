import { createHmac } from 'node:crypto'
import { base, call, capped, keyOf, need, parseObject, ROW_LIMIT, type Runner } from './common.js'
import { QUERY, statementVerb } from './operations.js'

// The engines reached over HTTP with an address and a key. Each saved query is JSON (ClickHouse also takes bare SQL)
// whose values were bound as JSON literals, and each engine carries them as real parameters, never as query text.

const failed = (engine: string, status: number, detail: unknown) => Error(`${engine} query failed (HTTP ${status}): ${detail}`)

/**
 * PostgreSQL through Supabase's PostgREST. The address is the project URL and the key the project API key, sent as
 * both `apikey` and a bearer token. The query is a filter, not SQL; each `where` becomes one URL parameter:
 * { "select": "id,status", "where": [{ "col": "status", "op": "eq", "value": {{status}} }], "order": "id.desc", "limit": 50 }
 */
export const postgres: Runner = async (c, query, net) => {
  const table = need(c.tableName, 'Set the Table name — PostgREST needs it to know what to read.')
  const body = parseObject(query, '{ "select": "*", "where": [{ "col": "x", "op": "eq", "value": … }], "limit": 50 }')
  const search = new URLSearchParams()
  if (typeof body.select === 'string' && body.select.trim()) search.set('select', body.select.trim())
  if (Array.isArray(body.where)) for (const w of body.where as { col?: unknown; op?: unknown; value?: unknown }[])
    if (w && typeof w.col === 'string' && typeof w.op === 'string')
      search.append(w.col, `${w.op}.${typeof w.value === 'string' ? w.value : JSON.stringify(w.value)}`)
  if (typeof body.order === 'string' && body.order.trim()) search.set('order', body.order.trim())
  search.set('limit', String(typeof body.limit === 'number' ? Math.min(body.limit, ROW_LIMIT) : ROW_LIMIT))
  const key = keyOf(c)
  const res = await call(net, `${base(c)}/rest/v1/${encodeURIComponent(table)}?${search}`, { method: 'GET',
    headers: { accept: 'application/json', ...key ? { apikey: key, authorization: `Bearer ${key}` } : {} } })
  if (!res.ok) throw failed('PostgREST', res.status, (res.json as { message?: string })?.message ?? res.text)
  return capped(Array.isArray(res.json) ? res.json : [])
}

/**
 * Azure Cosmos DB for NoSQL over its REST API, signed with the account key from the connection string. The query is
 * SQL with @parameters, and may name its container (else the record's table):
 * { "query": "SELECT * FROM c WHERE c.status = @status", "parameters": [{ "name": "@status", "value": {{status}} }] }
 */
export const cosmos: Runner = async (c, query, net) => {
  let endpoint = '', key = ''
  for (const part of c.uri.split(';')) {
    const eq = part.indexOf('=')
    const field = part.slice(0, eq).trim().toLowerCase(), value = part.slice(eq + 1).trim()
    if (eq > 0 && field === 'accountendpoint') endpoint = value.replace(/\/+$/, '')
    else if (eq > 0 && field === 'accountkey') key = value
  }
  if (!endpoint || !key) throw Error('Cosmos connection string must include AccountEndpoint and AccountKey.')
  const db = need(c.databaseName, 'Set the Database name — Cosmos DB needs it to locate the container.')
  const body = parseObject(query, '{ "query": "SELECT * FROM c …", "parameters": [{ "name": "@x", "value": … }] }')
  if (typeof body.query !== 'string' || !body.query.trim()) throw Error('Missing required string field "query".')
  const container = typeof body.container === 'string' && body.container || c.tableName?.trim()
  if (!container) throw Error('No container to query. Set the Container name, or include "container" in the query body.')
  const resource = `dbs/${db}/colls/${container}`
  const date = new Date().toUTCString()
  const signature = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`post\ndocs\n${resource}\n${date.toLowerCase()}\n\n`, 'utf8').digest('base64')
  const res = await call(net, `${endpoint}/${resource}/docs`, { method: 'POST', headers: {
    authorization: encodeURIComponent(`type=master&ver=1.0&sig=${signature}`), 'x-ms-date': date, 'x-ms-version': '2018-12-31',
    'content-type': 'application/query+json', 'x-ms-documentdb-isquery': 'true', 'x-ms-documentdb-query-enablecrosspartition': 'true',
  }, body: JSON.stringify({ query: body.query, parameters: Array.isArray(body.parameters) ? body.parameters : [] }) })
  if (!res.ok) throw failed('Cosmos', res.status, (res.json as { message?: string })?.message ?? res.text)
  return capped((res.json as { Documents?: unknown[] })?.Documents ?? [])
}

/**
 * Redis through the Upstash REST API, with the REST token as a bearer token. The query is one command, or a pipeline
 * of commands, as JSON arrays whose values are bare slots: ["GET", {{key}}] or [["SET", {{key}}, {{value}}], ["GET", {{key}}]].
 */
export const redis: Runner = async (c, query, net) => {
  const text = query.trim()
  if (!text) throw Error('Query is empty.')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch (error) {
    throw Error(`Redis command must be a JSON array — e.g. ["GET", "mykey"] or [["SET","k","v"],["GET","k"]]. (${(error as Error).message})`)
  }
  if (!Array.isArray(parsed)) throw Error('Expected a JSON array — a single command ["GET", …] or a pipeline of commands.')
  const pipeline = Array.isArray(parsed[0])
  const key = keyOf(c)
  const res = await call(net, base(c) + (pipeline ? '/pipeline' : ''), { method: 'POST', body: JSON.stringify(parsed),
    headers: { 'content-type': 'application/json', ...key ? { authorization: `Bearer ${key}` } : {} } })
  if (!res.ok) throw failed('Redis', res.status, (res.json as { error?: string })?.error ?? res.text)
  // Upstash answers { result } for one command and [{ result } or { error }, …] for a pipeline.
  return capped(pipeline ? (res.json as { result?: unknown; error?: string }[]).map(r => r.error ? { error: r.error } : r.result)
    : [(res.json as { result?: unknown })?.result])
}

/**
 * Cassandra through Astra DB's Stargate REST API, with an application token in `X-Cassandra-Token`. The database name
 * is the keyspace. The query maps to the `rows` parameters: { "where": { "status": { "$eq": {{status}} } }, "fields": ["id"] }
 */
export const cassandra: Runner = async (c, query, net) => {
  const keyspace = need(c.databaseName, 'Set the Keyspace (Database name) — Astra needs it to locate the table.')
  const table = need(c.tableName, 'Set the Table name — Astra needs it to know what to read.')
  const search = new URLSearchParams()
  let size = ROW_LIMIT
  if (query.trim()) {
    const body = parseObject(query, '{ "where": { "col": { "$eq": … } }, "page-size": 50 } (a Stargate REST query)')
    if (body.where && typeof body.where === 'object') search.set('where', JSON.stringify(body.where))
    if (Array.isArray(body.fields)) search.set('fields', body.fields.join(','))
    if (typeof body['page-size'] === 'number') size = Math.min(body['page-size'], ROW_LIMIT)
  }
  search.set('page-size', String(size))
  const key = keyOf(c)
  const res = await call(net, `${base(c)}/api/rest/v2/keyspaces/${encodeURIComponent(keyspace)}/${encodeURIComponent(table)}/rows?${search}`,
    { method: 'GET', headers: { accept: 'application/json', 'content-type': 'application/json', ...key ? { 'x-cassandra-token': key } : {} } })
  if (!res.ok) throw failed('Astra', res.status, (res.json as { description?: string })?.description ?? res.text)
  return capped((res.json as { data?: unknown[] })?.data ?? [])
}

/**
 * Elasticsearch or OpenSearch through `_search`, with the key in the ApiKey scheme. The record's table is the index
 * and the query a Query DSL body: { "query": { "term": { "status": {{status}} } }, "size": 20 }
 */
export const elasticsearch: Runner = async (c, query, net) => {
  const index = need(c.tableName, 'Set the Index name — Elasticsearch needs it to know what to search.')
  const body = parseObject(query, '{ "query": { … }, "size": 20 } (an Elasticsearch Query DSL body)')
  const key = keyOf(c)
  const res = await call(net, `${base(c)}/${encodeURIComponent(index)}/_search`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', accept: 'application/json', ...key ? { authorization: `ApiKey ${key}` } : {} } })
  if (!res.ok) throw failed('Elasticsearch', res.status, (res.json as { error?: { reason?: string } })?.error?.reason ?? res.text)
  return capped(((res.json as { hits?: { hits?: { _source?: unknown }[] } })?.hits?.hits ?? []).map(h => h._source ?? h))
}

/**
 * ClickHouse over its HTTP interface, with `user:password` as Basic authentication and the database name as the
 * `database` parameter. The query is bare SQL or an envelope whose values bind through ClickHouse's own {name:Type}
 * parameters: { "sql": "SELECT * FROM events WHERE country = {country:String}", "params": { "country": {{country}} } }
 */
export const clickhouse: Runner = async (c, query, net) => {
  const text = query.trim()
  if (!text) throw Error('Query is empty.')
  let sql = text, params: Record<string, unknown> = {}
  if (text.startsWith('{')) {
    let envelope: Record<string, unknown>
    try { envelope = JSON.parse(text) } catch (error) {
      throw Error(`ClickHouse query envelope must be valid JSON — { "sql": "…", "params": { … } }. (${(error as Error).message})`)
    }
    if (typeof envelope.sql !== 'string' || !envelope.sql.trim()) throw Error('Missing required string field "sql".')
    sql = envelope.sql
    if (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params)) params = envelope.params as Record<string, unknown>
  }
  const url = new URL(base(c) + '/')
  if (c.databaseName?.trim()) url.searchParams.set('database', c.databaseName.trim())
  for (const [k, v] of Object.entries(params)) url.searchParams.set('param_' + k, typeof v === 'string' ? v : JSON.stringify(v))
  // A read answers as JSON rows. A statement that writes gets no output format: FORMAT there would name its input.
  const reads = statementVerb(sql) <= QUERY
  const key = keyOf(c)
  const res = await call(net, url, { method: 'POST', headers: { 'content-type': 'text/plain',
    ...key ? { authorization: `Basic ${Buffer.from(key).toString('base64')}` } : {} },
    body: reads && !/\bformat\s+\w+\s*;?\s*$/i.test(sql) ? `${sql.replace(/;\s*$/, '')} FORMAT JSON` : sql })
  if (!res.ok) throw failed('ClickHouse', res.status, res.text || res.status)
  return capped((res.json as { data?: unknown[] })?.data ?? [])
}
