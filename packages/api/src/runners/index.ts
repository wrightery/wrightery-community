import type { Network } from '../network.js'
import type { Connection, Runner } from './common.js'
import { cassandra, clickhouse, cosmos, elasticsearch, postgres, redis } from './http-engines.js'
import { mongodb } from './mongodb.js'

export { type Connection, type Rows, ROW_LIMIT } from './common.js'
export { bindQuery, classifyOperation, gateOperation } from './operations.js'

// The engines that can run, by their code (API 08). Engines 8 to 14 can be chosen but have no runner yet.
const RUNNERS: Record<number, Runner> = { 1: postgres, 2: mongodb, 3: cosmos, 4: redis, 5: cassandra, 6: elasticsearch, 7: clickhouse }

export const hasRunner = (engine: unknown) => typeof engine === 'number' && Object.hasOwn(RUNNERS, engine)

/** Runs a bound query on its engine. Throws with the engine's own words; redact them before they leave the server. */
export async function runQuery(c: Connection, query: string, net: Network) {
  if (!hasRunner(c.engine)) throw Error('This database engine has no runner yet.')
  return RUNNERS[c.engine](c, query, net)
}
