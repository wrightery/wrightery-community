import type { Document, MongoClientOptions } from 'mongodb'
import { capped, ROW_LIMIT, type Runner } from './common.js'

// MongoDB through the native driver, the one engine not reached over HTTP. The connection string carries the
// credential. A fresh client per run, short timeouts and a row limit; the client is closed even when the run fails.
// The query is JSON or MongoDB Extended JSON ({ "$date": … }, { "$oid": … }) in one of two shapes:
// { "collection": "orders", "filter": { "status": {{status}} }, "projection": …, "sort": …, "limit": 20 } to find,
// { "collection": "orders", "pipeline": [ … ] } to aggregate.
const OPTIONS: MongoClientOptions = { serverSelectionTimeoutMS: 5_000, socketTimeoutMS: 15_000 }
const QUERY_MS = 10_000
const SHAPES = 'Expected `{ "collection": "<name>", "pipeline": [...] }` for aggregate, or `{ "collection": "<name>", "filter": { ... } }` for find.'

export const mongodb: Runner = async (c, query, net) => {
  const driver = await import('mongodb')
  const text = query.trim()
  if (!text) throw Error('Query is empty.')
  let parsed: unknown
  try { parsed = driver.BSON.EJSON.parse(text) } catch (error) {
    throw Error(`MongoDB query must be valid JSON / Extended JSON: ${(error as Error).message}. ${SHAPES}`)
  }
  if (Array.isArray(parsed)) throw Error('MongoDB needs a collection name. Wrap your pipeline as `{ "collection": "<name>", "pipeline": [...] }` and run again.')
  if (!parsed || typeof parsed !== 'object') throw Error('Expected a JSON object like `{ "collection": "<name>", "pipeline": [...] }`.')
  const body = parsed as Record<string, unknown>
  if (typeof body.collection !== 'string' || !body.collection) throw Error('Missing required string field "collection".')
  if ('pipeline' in body && !Array.isArray(body.pipeline)) throw Error('"pipeline" must be an array of stage objects.')
  if (!('pipeline' in body) && !['filter', 'projection', 'sort', 'limit'].some(k => k in body))
    throw Error('Expected either a `pipeline` (aggregate) or a `filter` / `projection` / `sort` / `limit` (find) alongside `collection`.')

  const client = (net.mongo ?? ((uri, options) => new driver.MongoClient(uri, options)))(c.uri, OPTIONS)
  try {
    await client.connect()
    // The record's database name, else the one in the connection string.
    const collection = client.db(c.databaseName?.trim() || undefined).collection(body.collection)
    if (Array.isArray(body.pipeline)) {
      const pipeline = body.pipeline as Document[]
      const limited = pipeline.some(stage => stage && typeof stage === 'object' && '$limit' in stage)
      const rows = await collection.aggregate(limited ? pipeline : [...pipeline, { $limit: ROW_LIMIT }]).maxTimeMS(QUERY_MS).toArray()
      // Exactly the limit without a $limit of the author's own may mean more were left: said as capped.
      return capped(rows, rows.length > ROW_LIMIT || !limited && rows.length === ROW_LIMIT)
    }
    const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(body.limit, ROW_LIMIT) : ROW_LIMIT
    const rows = await collection.find((body.filter ?? {}) as Document, { projection: body.projection as Document | undefined,
      sort: body.sort as Document | undefined, maxTimeMS: QUERY_MS }).limit(limit).toArray()
    return capped(rows, rows.length === ROW_LIMIT)
  } finally {
    await client.close().catch(() => {})
  }
}
