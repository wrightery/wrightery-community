import type { MongoClient, MongoClientOptions } from 'mongodb'
import { BASIC, BEARER, HEADER, QUERY } from './catalog.js'

// The outbound calls a capability run makes. Tests pass their own fetch and MongoDB client, so no test reaches a
// real service; a server uses the platform's fetch and the mongodb driver.
export type MongoConnect = (uri: string, options: MongoClientOptions) => Pick<MongoClient, 'connect' | 'db' | 'close'>
export type Network = { fetch: typeof fetch; mongo?: MongoConnect }

// Cloud metadata services (AWS, Azure, Google Cloud and others) hand the host's own credentials to anything that can
// reach them, so an address a member types into a capability may never be one of them, directly or through a
// redirect. The URL parser already turns 2852039166, 0xA9FEA9FE and 169.254.43518 into 169.254.169.254 and shortens
// IPv6, so the parsed host name is what is compared. A DNS name that resolves to one of these addresses is not
// caught here.
const METADATA = new Set(['169.254.169.254', '[::ffff:a9fe:a9fe]', '[::a9fe:a9fe]', '[fd00:ec2::254]',
  'metadata.google.internal'])
export const metadataHost = (url: URL) => METADATA.has(url.hostname.toLowerCase().replace(/\.$/, ''))

export class Refused extends Error {}

// One outbound HTTP request. Redirects are followed here, at most five, so every address is checked. A hop to another
// origin keeps only `accept` and `content-type`, so no key in any header follows it; a 303 (or a 301 or 302 after a
// POST) turns into a GET, as fetch does.
export async function send(net: Network, target: string | URL, init: RequestInit & { headers?: Record<string, string> }) {
  let url = new URL(target), method = init.method ?? 'GET', body = init.body
  let headers: Record<string, string> = { ...init.headers }
  for (let hop = 0; ; hop++) {
    if (metadataHost(url)) throw new Refused('This address belongs to a cloud metadata service, which a capability may not call.')
    const response = await net.fetch(url, { ...init, method, body, headers, redirect: 'manual' })
    const location = response.status >= 300 && response.status < 400 && response.headers.get('location')
    if (!location || hop === 5) return response
    await response.body?.cancel()
    const next = new URL(location, url)
    if (next.origin !== url.origin)
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => ['accept', 'content-type'].includes(name.toLowerCase())))
    if (response.status === 303 || (response.status === 301 || response.status === 302) && method === 'POST') {
      method = 'GET'
      body = undefined
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'content-type'))
    }
    url = next
  }
}

// The member's key, where the capability says it goes. Placement 5 keeps it in the connection string.
export function authorize(headers: Record<string, string>, url: URL, placement: unknown, name: unknown, key?: string) {
  if (!key) return
  if (placement === BEARER) headers.authorization = `Bearer ${key}`
  else if (placement === BASIC) headers.authorization = `Basic ${Buffer.from(key).toString('base64')}`
  else if (placement === HEADER && typeof name === 'string') headers[name] = key
  else if (placement === QUERY && typeof name === 'string') url.searchParams.set(name, key)
}

// A failure's text before it leaves the server: the known secrets in every form they are sent in, then anything
// shaped like a credential that a service may echo back.
export function redact(message: string, ...secrets: (string | undefined)[]) {
  let out = message
  for (const secret of secrets) if (secret && secret.length >= 4)
    for (const form of [secret, Buffer.from(secret).toString('base64'), encodeURIComponent(secret)])
      out = out.split(form).join('[redacted]')
  return out
    .replace(/AccountKey=[^;'"`\s]+/gi, 'AccountKey=[redacted]')
    .replace(/mongodb(\+srv)?:\/\/[^\s'"`]+/gi, 'mongodb://[redacted]')
    .replace(/(postgres(ql)?|mysql|rediss?|cassandra):\/\/[^\s'"`]+/gi, '$1://[redacted]')
    .replace(/(authorization|api-?key|x-cassandra-token)\s*[:=]\s*[^\s'"`,]+/gi, '$1: [redacted]')
    .replace(/(Signature=)[A-Za-z0-9+/=%]+/g, '$1[redacted]')
}

// What went wrong with a call, said once: a timeout by its limit, a failed connection with its cause.
export function reason(error: unknown, seconds: number) {
  const e = error as { name?: string; message?: string; cause?: { message?: string } }
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `No answer within ${seconds} seconds.`
  return (e?.message ?? String(error)) + (e?.cause?.message ? ` (${e.cause.message})` : '')
}
