import { createHash, createHmac, randomBytes } from 'node:crypto'
import { AZURE_EMAIL, CUSTOM_EMAIL, EMAIL_PROVIDERS, SES } from './catalog.js'
import { authorize, reason, redact, Refused, send, type Network } from './network.js'
import { signAwsV4 } from './sigv4.js'

// API 08, a Send Email run: one message through the capability's own service over plain fetch, no provider SDKs.
// The service's credential comes from the capability, never from the call. A send never throws: a failure comes back
// as { error } with the service's own words, scrubbed of every secret.
export const RESEND = 0, SENDGRID = 1
export const EMAIL_TIMEOUT_MS = 20_000
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const AZURE_API_VERSION = '2023-03-31'

export type Address = { address: string; name?: string }
export type Attachment = { filename: string; contentType: string; contentBase64: string }
export type Message = { from: Address; to: string[]; cc: string[]; bcc: string[]; replyTo?: string; subject: string
  html: string; text: string; attachments: Attachment[] }
export type Service =
  | { provider: typeof RESEND; apiKey: string } | { provider: typeof SENDGRID; apiKey: string }
  | { provider: typeof SES; accessKeyId: string; secretAccessKey: string; region: string }
  | { provider: typeof AZURE_EMAIL; endpoint: string; accessKey: string }
  | { provider: typeof CUSTOM_EMAIL; url: string; method: string; authPlacement: number; authParameterName?: string; apiKey?: string }
export type Sent = { status: number; messageId?: string } | { error: string; status?: number }

export type EmailSource = { emailProvider?: number; emailAccessKeyId?: string; emailRegion?: string; httpMethod?: string
  authPlacement?: number; authParameterName?: string; emailRecipients?: string[]; emailFrom?: string; emailFromName?: string
  emailReplyTo?: string; emailSubject?: string }

const choice = (code: number) => EMAIL_PROVIDERS.find(p => p.code === code)
const name = (provider: number) => provider === CUSTOM_EMAIL ? 'The email endpoint' : choice(provider)!.label
const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined
// A list the agent (or the run form) may send as an array or as one string split on commas, semicolons or lines.
const addresses = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,;\n]/) : [])
  .map(a => a.trim()).filter(Boolean)
const base64 = (s: string) => s.replace(/\s+/g, '')

const ATOM = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]+$/
/** "Name <address>", or the address alone; a name that needs it is quoted (RFC 5322). */
export function formatAddress(a: Address) {
  const display = a.name?.replace(/[\r\n]+/g, ' ').trim()
  if (!display) return a.address
  return ATOM.test(display) ? `${display} <${a.address}>` : `"${display.replace(/(["\\])/g, '\\$1')}" <${a.address}>`
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–',
  mdash: '—', hellip: '…', copy: '©', reg: '®', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }
/** Plain text from HTML: tags stripped, common entities decoded, paragraph and line breaks kept. */
export function htmlToText(html: string) {
  return html.replace(/\r\n?/g, '\n')
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/?(p|div|h[1-6]|ul|ol|table|blockquote|section|article|header|footer|pre|hr)\b[^>]*>/gi, '\n\n')
    .replace(/<\/?(tr)\b[^>]*>/gi, '\n').replace(/<\/t[dh]\s*>/gi, '\t').replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    })
    .split('\n').map(l => l.replace(/[ \t]+/g, w => w.includes('\t') ? '\t' : ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()
}

// Attachments as the agent gives them, `text` or `contentBase64`, in the services' base64 shape.
function attachments(value: unknown): Attachment[] | string {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return '`attachments` must be a list.'
  const out: Attachment[] = []
  for (const item of value) {
    const a = (item ?? {}) as Record<string, unknown>
    const filename = text(a.filename)
    if (!filename) return 'Every attachment needs a `filename`.'
    const lower = filename.toLowerCase()
    const guessed = lower.endsWith('.csv') ? 'text/csv' : lower.endsWith('.md') ? 'text/markdown' : undefined
    if (typeof a.contentBase64 === 'string' && a.contentBase64)
      out.push({ filename, contentType: text(a.contentType) ?? guessed ?? 'application/octet-stream', contentBase64: a.contentBase64 })
    else if (typeof a.text === 'string')
      out.push({ filename, contentType: text(a.contentType) ?? guessed ?? 'text/plain', contentBase64: Buffer.from(a.text).toString('base64') })
    else return `Attachment "${filename}" has no content — give it \`text\` or \`contentBase64\`.`
  }
  return out
}

/**
 * The service and the message for one call. What the call leaves out (recipients, subject, sender, Reply-To) comes
 * from the capability. Saved recipients stand in only when the call names nobody at all. A sender the service fixes
 * is the capability's whatever the call says, and a sender name goes only where the service takes one.
 */
export function buildEmail(source: EmailSource, uri: string | undefined, apiKey: string | undefined,
  args: Record<string, unknown>): { service: Service; message: Message } | { error: string } {
  const provider = source.emailProvider ?? -1
  let chosen: Service
  if (provider === RESEND || provider === SENDGRID) {
    if (!apiKey) return { error: `This capability has no ${name(provider)} API key yet. Add it in the Email service card.` }
    chosen = { provider, apiKey }
  } else if (provider === SES) {
    if (!source.emailAccessKeyId || !apiKey || !source.emailRegion)
      return { error: 'Amazon SES needs an access key id, a secret access key and a region. Fill them in the Email service card.' }
    chosen = { provider, accessKeyId: source.emailAccessKeyId, secretAccessKey: apiKey, region: source.emailRegion }
  } else if (provider === AZURE_EMAIL) {
    if (!uri || !apiKey) return { error: 'Azure Communication Services needs its endpoint and access key. Fill them in the Email service card.' }
    chosen = { provider, endpoint: uri, accessKey: apiKey }
  } else if (provider === CUSTOM_EMAIL) {
    if (!uri) return { error: 'This capability has no endpoint URL configured.' }
    chosen = { provider, url: uri, method: source.httpMethod === 'PUT' || source.httpMethod === 'PATCH' ? source.httpMethod : 'POST',
      authPlacement: source.authPlacement ?? 0, authParameterName: source.authParameterName, apiKey }
  } else return { error: 'Choose an email service for this capability first.' }

  const to = addresses(args.to), cc = addresses(args.cc), bcc = addresses(args.bcc)
  const files = attachments(args.attachments)
  if (typeof files === 'string') return { error: files }
  const { senderName, senderReplaceable } = choice(provider)!
  const replaceable = senderReplaceable === 1
  const from = (replaceable ? text(args.from) : undefined) ?? source.emailFrom
  if (!from) return { error: 'No sender address. Set the sender email in the capability.' }
  const html = String(args.html ?? '')
  return { service: chosen, message: {
    from: { address: from, name: senderName === 1 ? (replaceable ? text(args.fromName) : undefined) ?? source.emailFromName : undefined },
    to: to.length + cc.length + bcc.length ? to : source.emailRecipients ?? [], cc, bcc,
    replyTo: text(args.replyTo) ?? source.emailReplyTo, subject: text(args.subject) ?? source.emailSubject ?? '',
    html, text: text(args.text) ?? htmlToText(html), attachments: files,
  } }
}

function check(m: Message) {
  if (!m.from.address.trim()) return 'The email needs a sender (from) address.'
  const all = [...m.to, ...m.cc, ...m.bcc]
  if (!all.length) return 'The email needs at least one recipient (to, cc or bcc).'
  const bad = [m.from.address, ...all, ...m.replyTo ? [m.replyTo] : []]
    .find(a => /[\r\n]/.test(a) || !/^[^\s@<>]+@[^\s@<>]+$/.test(a.trim()))
  if (bad) return `"${bad.replace(/[\r\n]/g, ' ')}" is not a valid email address.`
  let total = 0
  for (const a of m.attachments) {
    if (/[^A-Za-z0-9+/=\s]/.test(a.contentBase64)) return `Attachment "${a.filename}" is not valid base64.`
    const clean = base64(a.contentBase64)
    total += Math.floor(clean.length * 3 / 4) - (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0)
  }
  if (total > MAX_ATTACHMENT_BYTES) return `Attachments total ${(total / 1024 / 1024).toFixed(1)} MB; the limit is 10 MB.`
}

/* MIME for Amazon SES's raw content (RFC 5322 and 2045): CRLF lines, base64 wrapped at 76, RFC 2047 encoded words. */
const CRLF = '\r\n'
export const wrapBase64 = (b64: string) => base64(b64).match(/.{1,76}/g)?.join(CRLF) ?? ''
const ascii = (v: string) => /^[\x20-\x7e]*$/.test(v)
export function encodeHeaderWord(value: string) {
  if (ascii(value)) return value
  const words: string[] = []
  let chunk = ''
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch) > 45) { words.push(chunk); chunk = '' }
    chunk += ch
  }
  if (chunk) words.push(chunk)
  return words.map(w => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(`${CRLF} `)
}
const safe = (v: string) => v.replace(/[\r\n]+/g, ' ')
const quoted = (v: string) => `"${safe(v).replace(/(["\\])/g, '\\$1')}"`
const mimeAddress = (a: Address) => a.name?.trim() && !ascii(a.name.trim()) ? `${encodeHeaderWord(a.name.trim())} <${a.address}>` : formatAddress(a)
const part = (type: string, content: string) => [`Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '',
  wrapBase64(Buffer.from(content).toString('base64'))].join(CRLF)

export function buildMime(m: Message, date: Date, boundary = (kind: string) => `=_${kind}_${randomBytes(12).toString('hex')}`) {
  const mixed = boundary('mixed'), alt = boundary('alt')
  const headers = [`From: ${safe(mimeAddress(m.from))}`, `To: ${m.to.map(safe).join(', ')}`,
    ...m.cc.length ? [`Cc: ${m.cc.map(safe).join(', ')}`] : [],
    // Bcc is never written into the message; it travels only in the envelope.
    ...m.replyTo ? [`Reply-To: ${safe(m.replyTo)}`] : [],
    `Subject: ${encodeHeaderWord(safe(m.subject))}`, `Date: ${date.toUTCString().replace('GMT', '+0000')}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`]
  const parts = [[`Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, part('text/plain', m.text),
    `--${alt}`, part('text/html', m.html), `--${alt}--`].join(CRLF)]
  for (const a of m.attachments) {
    const file = quoted(encodeHeaderWord(safe(a.filename)))
    parts.push([`Content-Type: ${safe(a.contentType)}; name=${file}`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename=${file}`, '', wrapBase64(a.contentBase64)].join(CRLF))
  }
  return [...headers, '', ...parts.map(p => `--${mixed}${CRLF}${p}`), `--${mixed}--`, ''].join(CRLF)
}

/* The services. */
type Call = { net: Network; now: Date; secrets: string[] }
const json = (body: unknown) => JSON.stringify(body)
const signal = () => AbortSignal.timeout(EMAIL_TIMEOUT_MS)

async function read(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = JSON.parse(await response.text() || '{}')
    return body && typeof body === 'object' ? body as Record<string, unknown> : {}
  } catch { return {} }
}
const id = (v: unknown) => typeof v === 'string' && v ? v : undefined
// The service's own words for a failure, out of whichever error shape it answers with.
function said(raw: string) {
  const body = raw.trim()
  if (!body) return ''
  try {
    const j = JSON.parse(body) as Record<string, unknown>
    if (Array.isArray(j.errors) && j.errors.length)
      return j.errors.map(e => id((e as Record<string, unknown>)?.message) ?? JSON.stringify(e)).join('; ')
    const e = j.error
    if (typeof e === 'string') return e
    if (e && typeof e === 'object') return id((e as Record<string, unknown>).message) ?? id((e as Record<string, unknown>).code) ?? JSON.stringify(e)
    return id(j.message) ?? id(j.Message) ?? id(j.name) ?? body.slice(0, 500)
  } catch { return body.slice(0, 500) }
}
async function failure(provider: number, response: Response, secrets: string[]): Promise<Sent> {
  const words = said(await response.text().catch(() => ''))
  return { status: response.status, error: redact(`${name(provider)} returned ${response.status}${words ? `: ${words}` : '.'}`, ...secrets) }
}

async function resend(key: string, m: Message, c: Call): Promise<Sent> {
  const response = await send(c.net, 'https://api.resend.com/emails', { method: 'POST', signal: signal(),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
    body: json({ from: formatAddress(m.from), to: m.to, ...m.cc.length ? { cc: m.cc } : {}, ...m.bcc.length ? { bcc: m.bcc } : {},
      ...m.replyTo ? { reply_to: m.replyTo } : {}, subject: m.subject, html: m.html, text: m.text,
      ...m.attachments.length ? { attachments: m.attachments.map(a => ({ filename: a.filename, content: base64(a.contentBase64) })) } : {} }) })
  if (!response.ok) return failure(RESEND, response, c.secrets)
  return { status: response.status, messageId: id((await read(response)).id) }
}

async function sendgrid(key: string, m: Message, c: Call): Promise<Sent> {
  // SendGrid refuses empty lists, so each is left out when empty; a personalization needs a `to`.
  if (!m.to.length) return { error: "SendGrid needs at least one 'to' recipient." }
  const as = (list: string[]) => list.map(email => ({ email }))
  const response = await send(c.net, 'https://api.sendgrid.com/v3/mail/send', { method: 'POST', signal: signal(),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: json({ personalizations: [{ to: as(m.to), ...m.cc.length ? { cc: as(m.cc) } : {}, ...m.bcc.length ? { bcc: as(m.bcc) } : {} }],
      from: { email: m.from.address, ...m.from.name ? { name: m.from.name } : {} },
      ...m.replyTo ? { reply_to: { email: m.replyTo } } : {}, subject: m.subject,
      // text/plain must come before text/html.
      content: [{ type: 'text/plain', value: m.text }, { type: 'text/html', value: m.html }],
      ...m.attachments.length ? { attachments: m.attachments.map(a => ({ content: base64(a.contentBase64), filename: a.filename,
        type: a.contentType, disposition: 'attachment' })) } : {} }) })
  if (!response.ok) return failure(SENDGRID, response, c.secrets)
  return { status: response.status, messageId: response.headers.get('x-message-id') ?? undefined }
}

async function ses(s: Extract<Service, { provider: typeof SES }>, m: Message, c: Call): Promise<Sent> {
  if (!/^[a-z]{2}(-[a-z]+)+-\d+$/.test(s.region)) return { error: `"${s.region}" is not an AWS region (e.g. us-east-1).` }
  // With raw content SES reads the sender from the MIME; FromEmailAddress is still checked against the identity.
  const body = json({ FromEmailAddress: m.from.address,
    Destination: { ToAddresses: m.to, ...m.cc.length ? { CcAddresses: m.cc } : {}, ...m.bcc.length ? { BccAddresses: m.bcc } : {} },
    ...m.replyTo ? { ReplyToAddresses: [m.replyTo] } : {},
    Content: { Raw: { Data: Buffer.from(buildMime(m, c.now)).toString('base64') } } })
  const signed = signAwsV4({ method: 'POST', url: `https://email.${s.region}.amazonaws.com/v2/email/outbound-emails`,
    headers: { 'content-type': 'application/json' }, body, region: s.region, service: 'ses', accessKeyId: s.accessKeyId,
    secretAccessKey: s.secretAccessKey, date: c.now })
  const response = await send(c.net, signed.url, { method: 'POST', headers: signed.headers, body, signal: signal() })
  if (!response.ok) return failure(SES, response, c.secrets)
  return { status: response.status, messageId: id((await read(response)).MessageId) }
}

async function azure(s: Extract<Service, { provider: typeof AZURE_EMAIL }>, m: Message, c: Call): Promise<Sent> {
  let endpoint: URL
  try { endpoint = new URL(s.endpoint) } catch {
    return { error: 'The Azure Communication Services endpoint must be a URL like https://<resource>.communication.azure.com.' }
  }
  if (endpoint.protocol !== 'https:') return { error: 'The Azure Communication Services endpoint must be https.' }
  const key = Buffer.from(s.accessKey, 'base64')
  if (!key.length) return { error: "The Azure Communication Services access key must be the base64 key from the resource's Keys page." }
  const as = (list: string[]) => list.map(address => ({ address }))
  // The service takes no sender name: it comes from the domain's verified MailFrom setting.
  const body = json({ senderAddress: m.from.address, content: { subject: m.subject, plainText: m.text, html: m.html },
    recipients: { to: as(m.to), ...m.cc.length ? { cc: as(m.cc) } : {}, ...m.bcc.length ? { bcc: as(m.bcc) } : {} },
    ...m.replyTo ? { replyTo: [{ address: m.replyTo }] } : {},
    ...m.attachments.length ? { attachments: m.attachments.map(a => ({ name: a.filename, contentType: a.contentType,
      contentInBase64: base64(a.contentBase64) })) } : {} })
  const path = `${endpoint.pathname.replace(/\/+$/, '')}/emails:send?api-version=${AZURE_API_VERSION}`
  const date = c.now.toUTCString()
  const hash = createHash('sha256').update(body, 'utf8').digest('base64')
  const signature = createHmac('sha256', key).update(`POST\n${path}\n${date};${endpoint.host};${hash}`, 'utf8').digest('base64')
  const response = await send(c.net, endpoint.origin + path, { method: 'POST', body, signal: signal(), headers: {
    'content-type': 'application/json', 'x-ms-date': date, 'x-ms-content-sha256': hash, host: endpoint.host,
    authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}` } })
  if (!response.ok) return failure(AZURE_EMAIL, response, [...c.secrets, signature])
  const answer = await read(response)
  return { status: response.status,
    messageId: id(answer.id) ?? response.headers.get('operation-location') ?? response.headers.get('x-ms-request-id') ?? undefined }
}

async function custom(s: Extract<Service, { provider: typeof CUSTOM_EMAIL }>, m: Message, c: Call): Promise<Sent> {
  let url: URL
  try { url = new URL(s.url) } catch { return { error: 'The email endpoint URL is not a valid URL.' } }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost'))
    return { error: 'The email endpoint must use https (http is allowed only for localhost).' }
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json' }
  authorize(headers, url, s.authPlacement, s.authParameterName, s.apiKey)
  const response = await send(c.net, url, { method: s.method, headers, signal: signal(),
    body: json({ from: { address: m.from.address, ...m.from.name ? { name: m.from.name } : {} }, to: m.to, cc: m.cc, bcc: m.bcc,
      ...m.replyTo ? { replyTo: m.replyTo } : {}, subject: m.subject, html: m.html, text: m.text, attachments: m.attachments }) })
  if (!response.ok) return failure(CUSTOM_EMAIL, response, c.secrets)
  const answer = await read(response)
  return { status: response.status, messageId: id(answer.id) ?? id(answer.messageId) }
}

export async function sendEmail(service: Service, message: Message, net: Network, now = new Date()): Promise<Sent> {
  const secrets = service.provider === SES ? [service.secretAccessKey] : service.provider === AZURE_EMAIL ? [service.accessKey]
    : service.apiKey ? [service.apiKey] : []
  const invalid = check(message)
  if (invalid) return { error: invalid }
  const c = { net, now, secrets }
  try {
    if (service.provider === RESEND || service.provider === SENDGRID) return await (service.provider === RESEND ? resend : sendgrid)(service.apiKey, message, c)
    if (service.provider === SES) return await ses(service, message, c)
    if (service.provider === AZURE_EMAIL) return await azure(service, message, c)
    return await custom(service, message, c)
  } catch (error) {
    if (error instanceof Refused) return { error: error.message }
    return { error: redact(`${name(service.provider)} could not be reached: ${reason(error, EMAIL_TIMEOUT_MS / 1000)}`, ...secrets) }
  }
}
