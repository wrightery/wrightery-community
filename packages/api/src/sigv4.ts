import { createHash, createHmac } from 'node:crypto'

// AWS Signature Version 4 over node:crypto, so no AWS SDK is needed. The URL's path is the canonical URI as given
// (already RFC 3986 encoded); query parameters are re-sorted and re-encoded, so the request goes to `url`.
export type AwsRequest = { method: string; url: string; headers: Record<string, string>; body: string; region: string
  service: string; accessKeyId: string; secretAccessKey: string; date: Date }

// RFC 3986 encoding, stricter than encodeURIComponent: ! ' ( ) * are escaped too, or the signature won't match.
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest()
const sha256 = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex')

export function signAwsV4(req: AwsRequest) {
  const url = new URL(req.url)
  const stamp = req.date.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
  const day = stamp.slice(0, 8)
  const payload = sha256(req.body)
  const query = [...url.searchParams].map(([k, v]) => [encode(k), encode(v)])
    .sort(([a, av], [b, bv]) => a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0).map(p => p.join('=')).join('&')
  const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payload, 'x-amz-date': stamp,
    ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v])) }
  const signed = Object.keys(headers).sort()
  const canonical = [req.method.toUpperCase(), url.pathname || '/', query,
    signed.map(h => `${h}:${headers[h].trim()}\n`).join(''), signed.join(';'), payload].join('\n')
  const scope = `${day}/${req.region}/${req.service}/aws4_request`
  const key = hmac(hmac(hmac(hmac('AWS4' + req.secretAccessKey, day), req.region), req.service), 'aws4_request')
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n'), 'utf8').digest('hex')
  return { url: url.origin + (url.pathname || '/') + (query ? '?' + query : ''), headers: { ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${signature}` } }
}
