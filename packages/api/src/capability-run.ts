import { DATABASE_ENGINES, EMAIL_PROVIDERS } from './catalog.js'
import { unseal, type Sealed } from './credentials.js'
import { buildEmail, sendEmail, type EmailSource } from './email.js'
import { authorize, reason, redact, Refused, send, type Network } from './network.js'
import { json } from './responses.js'
import { bindQuery, gateOperation, hasRunner, runQuery } from './runners/index.js'
import type { Database } from './store.js'

// API 08, running a capability: what is saved runs, never a query or an address sent with the request. Defaults fill
// the values left out, and a run still missing a required one is refused with their names. A run has real effects,
// makes no model call and is not charged. A run that reached the service and failed answers 200 { ok: -1 }, so an
// agent reads the failure as data; a kind that can't run answers 501.
export type Parameter = { name: string; kind: number; required: number; default?: string; format?: string }
export type Saved = EmailSource & { entityType: string; authPlacement: number; authParameterName?: string
  uriEncrypted?: Sealed; apiKeyEncrypted?: Sealed; parameters?: Parameter[]; httpMethod?: string; engine?: number
  databaseName?: string; tableName?: string; query?: string; operations?: number[] }
type Result = Record<string, unknown> & { error?: string; missing?: string[] }
type Executor = (row: Saved, uri: string | undefined, apiKey: string | undefined, values: Record<string, unknown>,
  net: Network) => Promise<Result>

const NUMBER = 1, YES_NO = 2, DATE = 3
export const WEB_API_TIMEOUT_MS = 15_000

const blank = (v: unknown) => v === undefined || v === null || typeof v === 'string' && !v.trim()

// A date's default may be relative: @today, or shifted by whole days (@today-1, @today+7), resolved in UTC when the
// run happens.
const TODAY = /^@today(?:([+-])(\d{1,5}))?$/i
function day(value: string, now: Date) {
  const m = TODAY.exec(value.trim())
  if (!m) return value
  const shift = m[1] ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 0
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + shift)).toISOString().slice(0, 10)
}
function fallback(p: Parameter, now: Date) {
  const raw = p.default?.trim()
  if (!raw) return
  if (p.kind === NUMBER) return Number.isFinite(Number(raw)) ? Number(raw) : undefined
  if (p.kind === YES_NO) return /^(true|yes|1)$/i.test(raw)
  return p.kind === DATE ? day(raw, now) : raw
}

/** The call's values with each declared default filled in where the call gave nothing; a relative date is resolved. */
export function withDefaults(parameters: Parameter[], args: Record<string, unknown>, now = new Date()) {
  const out = { ...args }
  for (const p of parameters) {
    const v = out[p.name]
    if (blank(v)) {
      const d = fallback(p, now)
      if (d !== undefined) out[p.name] = d
    } else if (p.kind === DATE && typeof v === 'string' && TODAY.test(v.trim())) out[p.name] = day(v, now)
  }
  return out
}

// A date in the wire format its parameter names (YYYY, YY, MM, DD, M, D); ISO when it names none.
export function formatDate(iso: string, format: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return iso
  const [, y, mo, d] = m
  const parts: Record<string, string> = { yyyy: y, yy: y.slice(2), mm: mo, dd: d, m: String(+mo), d: String(+d) }
  return format.replace(/yyyy|yy|mm|dd|m|d/gi, t => parts[t.toLowerCase()])
}

// {name} slots in an address, also in the %7Bname%7D form the URL parser writes into a path. Each value is escaped,
// so it is one path segment or one query value and never adds a segment, a parameter or an authority. A slot with no
// value is reported, not blanked.
const SLOT = /\{([A-Za-z0-9_.-]+)\}|%7B([A-Za-z0-9_.-]+)%7D/gi
export function fillSlots(uri: string, args: Record<string, unknown>) {
  const consumed = new Set<string>(), missing: string[] = []
  const filled = uri.replace(SLOT, (whole, a?: string, b?: string) => {
    const name = (a ?? b)!
    if (blank(args[name])) {
      if (!missing.includes(name)) missing.push(name)
      return whole
    }
    consumed.add(name)
    return encodeURIComponent(String(args[name]))
  })
  return { uri: filled, consumed, missing }
}

const failure = (error: unknown, seconds: number, ...secrets: (string | undefined)[]): Result =>
  ({ error: error instanceof Refused ? error.message : redact(reason(error, seconds), ...secrets) })

const database: Executor = async (row, uri, apiKey, values, net) => {
  const query = row.query?.trim()
  if (!query) return { error: 'This capability has no saved query to run.' }
  if (!uri) return { error: 'This capability has no connection address configured.' }
  // The verb is read from the saved text before binding, so no value can change it.
  const refused = gateOperation(query, row.operations)
  if (refused) return { error: refused }
  try {
    return await runQuery({ engine: row.engine!, uri, apiKey, authPlacement: row.authPlacement,
      authParameterName: row.authParameterName, databaseName: row.databaseName, tableName: row.tableName },
    bindQuery(query, row.parameters ?? [], values), net)
  } catch (error) { return failure(error, 12, apiKey, uri) }
}

const webApi: Executor = async (row, uri, apiKey, values, net) => {
  const parameters = row.parameters ?? []
  const wire = { ...values }
  for (const p of parameters) if (p.kind === DATE && p.format && typeof wire[p.name] === 'string' && wire[p.name])
    wire[p.name] = formatDate(wire[p.name] as string, p.format)
  const filled = fillSlots(uri ?? '', wire)
  if (filled.missing.length) {
    const one = filled.missing.length === 1
    return { error: `This endpoint's URL needs ${filled.missing.map(n => `\`${n}\``).join(', ')}, which ${one ? 'was' : 'were'} not supplied. ` +
      `Provide ${one ? 'it' : 'them'}, or give the parameter a default.`, missing: filled.missing }
  }
  let url: URL, origin: string
  try {
    url = new URL(filled.uri)
    origin = new URL(uri!).origin
  } catch { return { error: 'This capability has no valid endpoint URL configured.' } }
  if (!['http:', 'https:'].includes(url.protocol)) return { error: 'The endpoint URL must start with https:// or http://.' }
  // A capability changes things, so a value may never send the request to another host.
  if (url.origin !== origin)
    return { error: "A parameter changed the endpoint's host, which isn't allowed. Put `{placeholders}` in the path or query only." }
  const method = row.httpMethod ?? 'POST'
  const hasBody = method !== 'GET' && method !== 'DELETE'
  // Only the declared values go out, each once: in the query string for GET and DELETE, else in a JSON body.
  const declared = new Set(parameters.map(p => p.name))
  const body: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(wire)) {
    if (!declared.has(name) || filled.consumed.has(name)) continue
    if (hasBody) body[name] = value
    else url.searchParams.set(name, String(value))
  }
  const headers: Record<string, string> = { accept: 'application/json', ...hasBody ? { 'content-type': 'application/json' } : {} }
  authorize(headers, url, row.authPlacement, row.authParameterName, apiKey)
  try {
    const response = await send(net, url, { method, headers, body: hasBody ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(WEB_API_TIMEOUT_MS) })
    const text = await response.text()
    let answer: unknown = text
    try { answer = JSON.parse(text) } catch { /* not JSON: the text itself */ }
    // `ok` is the run's; whether the endpoint itself answered 2xx is `responseOk`.
    return { status: response.status, responseOk: response.ok ? 1 : -1, method, body: answer }
  } catch (error) { return failure(error, WEB_API_TIMEOUT_MS / 1000, apiKey, uri) }
}

const email: Executor = async (row, uri, apiKey, values, net) => {
  const built = buildEmail(row, uri, apiKey, values)
  if ('error' in built) return built
  const sent = await sendEmail(built.service, built.message, net)
  if ('error' in sent) return { error: sent.error }
  const m = built.message
  return { sent: 1, provider: row.emailProvider, status: sent.status, ...sent.messageId ? { messageId: sent.messageId } : {},
    from: m.from.address, to: m.to, ...m.cc.length ? { cc: m.cc } : {}, ...m.bcc.length ? { bcc: m.bcc } : {},
    attachments: m.attachments.map(a => a.filename) }
}

// Why a capability can't run at all: an email service that can't send yet, none chosen, or an engine without a runner.
function notCallable(row: Saved) {
  if (row.entityType === 'SendEmail') {
    const provider = EMAIL_PROVIDERS.find(p => p.code === row.emailProvider)
    if (!provider) return 'Choose an email service for this capability first.'
    if (provider.canSend !== 1)
      return `Sending from a ${provider.label} mailbox is coming soon. Choose Resend, SendGrid, Amazon SES, Azure or Custom to send now.`
  }
  if (row.entityType === 'Database' && !hasRunner(row.engine)) {
    const engine = DATABASE_ENGINES.find(e => e.code === row.engine)
    return engine ? `${engine.label} capabilities can be set up but can't run yet.` : 'Choose a database engine for this capability first.'
  }
}

export async function runCapability(row: Saved, args: Record<string, unknown>, db: Database) {
  const blocked = notCallable(row)
  if (blocked) return json({ ok: -1, error: 'not-callable', message: blocked }, 501)
  const started = Date.now()
  const net: Network = { fetch: db.fetch ?? globalThis.fetch, ...db.mongo ? { mongo: db.mongo } : {} }
  const uri = row.uriEncrypted && unseal(row.uriEncrypted, db.encryptionKey)
  const apiKey = row.apiKeyEncrypted && unseal(row.apiKeyEncrypted, db.encryptionKey)
  const parameters = row.parameters ?? []
  const values = withDefaults(parameters, args)
  // A Send Email needs its body; the other kinds need their required parameters.
  const missing = row.entityType === 'SendEmail' ? blank(values.html) || typeof values.html !== 'string' ? ['html'] : []
    : parameters.filter(p => p.required === 1 && blank(values[p.name])).map(p => p.name)
  const run = row.entityType === 'Database' ? database : row.entityType === 'WebApi' ? webApi : email
  const result: Result = missing.length
    ? { error: `Missing required parameter${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`, missing }
    : await run(row, uri, apiKey, values, net)
  const durationMs = Date.now() - started
  if (typeof result.error === 'string') return json({ ok: -1, error: 'run-failed', message: redact(result.error, apiKey, uri),
    ...result.missing ? { missing: result.missing } : {}, durationMs })
  return json({ ok: 1, kind: row.entityType, durationMs, ...result })
}
