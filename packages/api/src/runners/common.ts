import { NO_AUTH } from '../catalog.js'
import { send, type Network } from '../network.js'

// What a database runner gets: the engine's code, the decrypted address and key, where the key goes, the database
// and table the record names, and the query with its values already bound. Capabilities and Contexts share it.
export type Connection = { engine: number; uri: string; apiKey?: string; authPlacement: number; authParameterName?: string
  databaseName?: string; tableName?: string }
// capped is on/off: 1 when the row limit cut the answer short, else -1.
export type Rows = { rowCount: number; rows: unknown[]; capped: number }
export type Runner = (c: Connection, query: string, net: Network) => Promise<Rows>

export const ROW_LIMIT = 100
export const TIMEOUT_MS = 12_000

// Each engine sends the key in its own scheme; placement 0 (None) sends no key at all.
export const keyOf = (c: Connection) => c.authPlacement === NO_AUTH ? undefined : c.apiKey
export const base = (c: Connection) => c.uri.replace(/\/+$/, '')
export function need(value: string | undefined, message: string) {
  if (!value?.trim()) throw Error(message)
  return value.trim()
}

export function capped(rows: unknown[], cut = rows.length > ROW_LIMIT): Rows {
  const kept = rows.slice(0, ROW_LIMIT)
  return { rowCount: kept.length, rows: kept, capped: cut ? 1 : -1 }
}

// The saved query parsed as a JSON object, or a sentence that says which shape the engine expects.
export function parseObject(raw: string, shape: string): Record<string, unknown> {
  const text = raw.trim()
  if (!text) throw Error('Query is empty.')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch (error) {
    throw Error(`Query must be valid JSON — ${shape}. (${(error as Error).message})`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error(`Expected a JSON object — ${shape}.`)
  return parsed as Record<string, unknown>
}

// One HTTP call to the engine, with 12 seconds to answer. The body is read as text first so an error page can be quoted.
export async function call(net: Network, url: string | URL, init: RequestInit & { headers?: Record<string, string> }) {
  const response = await send(net, url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const text = await response.text()
  let json: unknown
  try { json = text ? JSON.parse(text) : undefined } catch { /* not JSON */ }
  return { status: response.status, ok: response.ok, json, text }
}
