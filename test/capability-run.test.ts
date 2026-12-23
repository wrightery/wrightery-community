import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { bindQuery, classifyOperation, createApi, gateOperation, openOrganization, runQuery, type MongoConnect } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// No test reaches a real service: email services and HTTP engines answer from a stubbed fetch, Web API and custom
// email calls go to a local node:http server (any other host fails the test), and MongoDB is a stand-in client.
type Call = { url: string; method: string; headers: Record<string, string>; body: string }

function setup(reply?: (call: Call) => Response | Promise<Response>) {
  const f = fixture()
  const calls: Call[] = []
  f.db.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? 'GET', headers: { ...init.headers as Record<string, string> },
      body: typeof init.body === 'string' ? init.body : '' }
    calls.push(call)
    if (reply) return reply(call)
    assert.equal(new URL(call.url).hostname, 'localhost', 'only the local server may be called')
    return fetch(url, init)
  }) as typeof fetch
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const make = async (body: object) => {
    const response = await alice('/v1/capabilities', 'POST', body)
    assert.equal(response.status, 201, JSON.stringify(body))
    return (await response.json()).capability.id as string
  }
  const run = async (id: string, args?: object, who = alice) => {
    const response = await who(`/v1/capabilities/${id}/run`, 'POST', args === undefined ? {} : { args })
    return { status: response.status, body: await response.json() }
  }
  return { f, api, calls, alice, bob, make, run }
}

async function server(answer: (url: string, method: string) => { status: number; headers?: Record<string, string>; body?: string }) {
  const seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = []
  const s = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => body += chunk)
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
      const a = answer(req.url!, req.method!)
      res.writeHead(a.status, { 'content-type': 'application/json', ...a.headers })
      res.end(a.body ?? '')
    })
  })
  await new Promise<void>(resolve => s.listen(0, 'localhost', resolve))
  return { origin: `http://localhost:${(s.address() as AddressInfo).port}`, seen,
    close: () => new Promise<void>(resolve => s.close(() => resolve())) }
}

const answer = (body: Record<string, unknown>) => {
  assert.equal(typeof body.durationMs, 'number')
  const { durationMs: _d, ...rest } = body
  return rest
}
const PDF = Buffer.from('%PDF-1.4 fake').toString('base64')
const yesterday = () => {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 1)).toISOString().slice(0, 10)
}

test('capability run: a Web API call fills its slots, sends only declared values and adds the key on the server', async t => {
  const api = await server(url => url.startsWith('/moved') ? { status: 302, headers: { location: '/quote/MSFT' } }
    : { status: url.startsWith('/missing') ? 404 : 200, body: JSON.stringify({ seen: url }) })
  t.after(api.close)
  const { make, run } = setup()
  const quote = await make({ entityType: 'WebApi', name: 'Quote', authPlacement: 3, authParameterName: 'apikey', apiKey: 'web-secret-1',
    uri: api.origin + '/quote/{symbol}?series={series}', httpMethod: 'GET', parameters: [{ name: 'symbol', required: 1, kind: 0 },
      { name: 'series', required: -1, kind: 0, default: 'close' }, { name: 'limit', required: -1, kind: 1, default: '5' },
      { name: 'from', required: -1, kind: 3, default: '@today-1', format: 'MM/DD/YYYY' }] })
  const got = await run(quote, { symbol: 'BRK.B/x', extra: 'never sent' })
  assert.equal(got.status, 200)
  assert.deepEqual(answer(got.body), { ok: 1, kind: 'WebApi', status: 200, responseOk: 1, method: 'GET',
    body: { seen: api.seen[0].url } })
  const sent = new URL(api.seen[0].url, api.origin)
  assert.equal(sent.pathname, '/quote/BRK.B%2Fx')
  const [y, m, d] = yesterday().split('-')
  assert.deepEqual(Object.fromEntries(sent.searchParams), { series: 'close', limit: '5', from: `${m}/${d}/${y}`, apikey: 'web-secret-1' })

  const post = await make({ entityType: 'WebApi', authPlacement: 1, apiKey: 'web-secret-2', uri: api.origin + '/missing/{id}',
    httpMethod: 'POST', parameters: [{ name: 'id', required: 1, kind: 0 }, { name: 'note', required: -1, kind: 0 },
      { name: 'on', required: -1, kind: 2, default: 'yes' }] })
  // The endpoint's 404 is a run that happened: `ok` is the run's, `responseOk` the endpoint's.
  const notFound = await run(post, { id: '7', note: 'hi' })
  assert.deepEqual(answer(notFound.body), { ok: 1, kind: 'WebApi', status: 404, responseOk: -1, method: 'POST', body: { seen: '/missing/7' } })
  const last = api.seen.at(-1)!
  assert.equal(last.headers.authorization, 'Bearer web-secret-2')
  assert.equal(last.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(last.body), { note: 'hi', on: true })

  const before = api.seen.length
  const refused = await run(post, { note: 'no id' })
  assert.equal(refused.status, 200)
  assert.deepEqual(answer(refused.body), { ok: -1, error: 'run-failed', message: 'Missing required parameter: id.', missing: ['id'] })
  const slot = await make({ entityType: 'WebApi', authPlacement: 0, uri: api.origin + '/quote/{symbol}', httpMethod: 'GET',
    parameters: [{ name: 'symbol', required: -1, kind: 0 }] })
  const empty = await run(slot)
  assert.deepEqual(empty.body.missing, ['symbol'])
  assert.match(empty.body.message, /URL needs `symbol`/)
  assert.equal(api.seen.length, before)

  const moved = await make({ entityType: 'WebApi', authPlacement: 0, uri: api.origin + '/moved', httpMethod: 'GET' })
  assert.deepEqual((await run(moved)).body.body, { seen: '/quote/MSFT' }, 'a redirect is followed')
})

test('capability run: a value never changes the host, and cloud metadata addresses are refused, even by redirect', async t => {
  const api = await server(() => ({ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }))
  t.after(api.close)
  const { make, run } = setup()
  const tenant = await make({ entityType: 'WebApi', authPlacement: 0, uri: 'https://{tenant}.example.com/v1', httpMethod: 'GET',
    parameters: [{ name: 'tenant', required: 1, kind: 0 }] })
  const moved = await run(tenant, { tenant: 'evil' })
  assert.equal(moved.body.ok, -1)
  assert.match(moved.body.message, /changed the endpoint's host/)
  for (const uri of ['http://169.254.169.254/latest/meta-data/', 'http://2852039166/', 'http://[fd00:ec2::254]/latest/',
    'http://[::ffff:169.254.169.254]/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://METADATA.google.internal./']) {
    const got = await run(await make({ entityType: 'WebApi', authPlacement: 0, uri, httpMethod: 'GET' }))
    assert.deepEqual([got.status, got.body.ok, got.body.error], [200, -1, 'run-failed'], uri)
    assert.match(got.body.message, /cloud metadata service/, uri)
  }
  const redirect = await run(await make({ entityType: 'WebApi', authPlacement: 0, uri: api.origin + '/go', httpMethod: 'GET' }))
  assert.match(redirect.body.message, /cloud metadata service/)
  assert.equal(api.seen.length, 1)
  const ftp = await run(await make({ entityType: 'WebApi', authPlacement: 0, uri: 'ftp://files.example.com/x', httpMethod: 'GET' }))
  assert.match(ftp.body.message, /must start with https/)
})

test('capability run: a redirect to another origin carries no key, and a POST turned GET drops its body', async t => {
  const other = await server(url => ({ status: 200, body: JSON.stringify({ landed: url }) }))
  t.after(other.close)
  const first = await server(url => url === '/same' ? { status: 307, headers: { location: '/kept' } }
    : url === '/kept' ? { status: 200, body: '{}' } : { status: 302, headers: { location: other.origin + '/landed' } })
  t.after(first.close)
  const { make, run } = setup()
  const header = { authPlacement: 2, authParameterName: 'X-Api-Key', apiKey: 'header-secret', httpMethod: 'POST',
    parameters: [{ name: 'note', required: -1, kind: 0 }] }
  const away = await run(await make({ entityType: 'WebApi', uri: first.origin + '/away', ...header }), { note: 'hi' })
  assert.deepEqual(away.body.body, { landed: '/landed' })
  assert.equal(first.seen[0].headers['x-api-key'], 'header-secret')
  assert.deepEqual([other.seen[0].method, other.seen[0].headers['x-api-key'], other.seen[0].body], ['GET', undefined, ''])
  // A 307 on the same origin keeps the method, the body and the key.
  await run(await make({ entityType: 'WebApi', uri: first.origin + '/same', ...header }), { note: 'again' })
  const kept = first.seen.at(-1)!
  assert.deepEqual([kept.url, kept.method, kept.headers['x-api-key'], kept.body], ['/kept', 'POST', 'header-secret', '{"note":"again"}'])
})

test('capability run: Send Email through Resend, with the saved defaults and the call’s own recipients and sender', async () => {
  let reply = () => Response.json({ id: 're_123' })
  const { make, run, calls } = setup(() => reply())
  const id = await make({ entityType: 'SendEmail', name: 'News', authPlacement: 1, emailProvider: 0, apiKey: 're_secret_key',
    emailFrom: 'news@example.com', emailFromName: 'Wrightery News', emailRecipients: ['team@example.com'],
    emailReplyTo: 'reply@example.com', emailSubject: 'Weekly' })
  const sent = await run(id, { html: '<p>Hello &amp; welcome</p>', attachments: [{ filename: 'notes.md', text: '# Notes' },
    { filename: 'memo.pdf', contentType: 'application/pdf', contentBase64: PDF }] })
  assert.deepEqual(answer(sent.body), { ok: 1, kind: 'SendEmail', sent: 1, provider: 0, status: 200, messageId: 're_123',
    from: 'news@example.com', to: ['team@example.com'], attachments: ['notes.md', 'memo.pdf'] })
  const [first] = calls
  assert.deepEqual([first.url, first.method, first.headers.authorization], ['https://api.resend.com/emails', 'POST', 'Bearer re_secret_key'])
  assert.deepEqual(JSON.parse(first.body), { from: 'Wrightery News <news@example.com>', to: ['team@example.com'],
    reply_to: 'reply@example.com', subject: 'Weekly', html: '<p>Hello &amp; welcome</p>', text: 'Hello & welcome',
    attachments: [{ filename: 'notes.md', content: Buffer.from('# Notes').toString('base64') }, { filename: 'memo.pdf', content: PDF }] })

  // A call that names its own recipients means exactly those, and Resend lets it change the sender.
  const own = await run(id, { to: 'a@example.org; b@example.org', cc: ['c@example.org'], from: 'ceo@example.com',
    fromName: 'The CEO', subject: 'Hi', html: '<p>x</p>', text: 'plain' })
  assert.deepEqual([own.body.to, own.body.cc, own.body.from], [['a@example.org', 'b@example.org'], ['c@example.org'], 'ceo@example.com'])
  const second = JSON.parse(calls[1].body)
  assert.deepEqual([second.from, second.to, second.cc, second.subject, second.text],
    ['The CEO <ceo@example.com>', ['a@example.org', 'b@example.org'], ['c@example.org'], 'Hi', 'plain'])

  for (const [args, message] of [
    [{ to: 'a@example.org' }, 'Missing required parameter: html.'],
    [{ to: 'nobody', html: '<p>x</p>' }, '"nobody" is not a valid email address.'],
    [{ html: '<p>x</p>', attachments: [{ filename: 'big.bin', contentBase64: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') }] },
      'Attachments total 10.0 MB; the limit is 10 MB.'],
    [{ html: '<p>x</p>', attachments: [{ filename: 'empty.txt' }] }, 'Attachment "empty.txt" has no content — give it `text` or `contentBase64`.'],
  ] as const) {
    const refused = await run(id, args)
    assert.deepEqual([refused.status, refused.body.ok, refused.body.error, refused.body.message], [200, -1, 'run-failed', message])
  }
  assert.equal(calls.length, 2, 'a refused message is never sent')

  // The service's own words come back, without the key.
  reply = () => Response.json({ message: 'bad key re_secret_key', errors: [{ message: 'denied for re_secret_key' }] }, { status: 401 })
  const failed = await run(id, { html: '<p>x</p>' })
  assert.equal(failed.body.message, 'Resend returned 401: denied for [redacted]')
})

test('capability run: SendGrid, Amazon SES and Azure Communication Services sign and shape their requests', async () => {
  const replies: Record<string, () => Response> = {
    'api.sendgrid.com': () => new Response(null, { status: 202, headers: { 'x-message-id': 'sg-abc' } }),
    'email.eu-west-1.amazonaws.com': () => Response.json({ MessageId: 'ses-1' }),
    'res.communication.azure.com': () => Response.json({ id: 'op-1', status: 'Running' }, { status: 202 }),
  }
  const { make, run, calls } = setup(call => replies[new URL(call.url).host]())
  const grid = await make({ entityType: 'SendEmail', authPlacement: 1, emailProvider: 1, apiKey: 'SG.secret',
    emailFrom: 'reports@example.com', emailFromName: 'Reports' })
  const viaGrid = await run(grid, { to: ['a@example.org'], bcc: 'h@example.org', replyTo: 'r@example.com', html: '<p>Hi</p>', text: 'Hi there' })
  assert.deepEqual([viaGrid.body.ok, viaGrid.body.provider, viaGrid.body.status, viaGrid.body.messageId, viaGrid.body.bcc],
    [1, 1, 202, 'sg-abc', ['h@example.org']])
  assert.deepEqual([calls[0].url, calls[0].headers.authorization], ['https://api.sendgrid.com/v3/mail/send', 'Bearer SG.secret'])
  const gridBody = JSON.parse(calls[0].body)
  assert.deepEqual(gridBody.personalizations, [{ to: [{ email: 'a@example.org' }], bcc: [{ email: 'h@example.org' }] }])
  assert.deepEqual([gridBody.from, gridBody.reply_to], [{ email: 'reports@example.com', name: 'Reports' }, { email: 'r@example.com' }])
  assert.deepEqual(gridBody.content, [{ type: 'text/plain', value: 'Hi there' }, { type: 'text/html', value: '<p>Hi</p>' }])

  const ses = await make({ entityType: 'SendEmail', authPlacement: 0, emailProvider: 2, emailAccessKeyId: 'AKIDEXAMPLE',
    apiKey: 'ses/secret+key', emailRegion: 'eu-west-1', emailFrom: 'reports@example.com', emailFromName: 'Zoë Reports' })
  const viaSes = await run(ses, { to: 'a@example.org', bcc: 'hidden@example.org', subject: 'Résumé ✓', html: '<p>Hello</p>' })
  assert.deepEqual([viaSes.body.ok, viaSes.body.provider, viaSes.body.messageId], [1, 2, 'ses-1'])
  const signed = calls[1]
  assert.equal(signed.url, 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails')
  const h = signed.headers
  const hash = createHash('sha256').update(signed.body).digest('hex')
  assert.equal(h['x-amz-content-sha256'], hash)
  assert.match(h['x-amz-date'], /^\d{8}T\d{6}Z$/)
  const day = h['x-amz-date'].slice(0, 8)
  const canonical = ['POST', '/v2/email/outbound-emails', '', `content-type:application/json\nhost:email.eu-west-1.amazonaws.com\n` +
    `x-amz-content-sha256:${hash}\nx-amz-date:${h['x-amz-date']}\n`, 'content-type;host;x-amz-content-sha256;x-amz-date', hash].join('\n')
  const scope = `${day}/eu-west-1/ses/aws4_request`
  const mac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest()
  const key = mac(mac(mac(mac('AWS4ses/secret+key', day), 'eu-west-1'), 'ses'), 'aws4_request')
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', h['x-amz-date'], scope,
    createHash('sha256').update(canonical).digest('hex')].join('\n')).digest('hex')
  assert.equal(h.authorization, `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/${scope}, ` +
    `SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=${signature}`)
  const sesBody = JSON.parse(signed.body)
  assert.deepEqual(sesBody.Destination, { ToAddresses: ['a@example.org'], BccAddresses: ['hidden@example.org'] })
  const mime = Buffer.from(sesBody.Content.Raw.Data, 'base64').toString()
  assert.ok(mime.includes(`Subject: =?UTF-8?B?${Buffer.from('Résumé ✓').toString('base64')}?=`))
  assert.ok(mime.includes(`From: =?UTF-8?B?${Buffer.from('Zoë Reports').toString('base64')}?= <reports@example.com>`))
  assert.ok(!mime.includes('hidden@example.org'), 'Bcc travels only in the envelope')
  assert.ok(!/[^\r]\n/.test(mime), 'CRLF line endings only')

  const access = Buffer.from('azure-secret-key-bytes').toString('base64')
  const azure = await make({ entityType: 'SendEmail', authPlacement: 0, emailProvider: 3, uri: 'https://res.communication.azure.com/',
    apiKey: access, emailFrom: 'DoNotReply@res.azurecomm.net', emailFromName: 'Not sent' })
  // Azure fixes the sender: the call's is ignored, and it takes no sender name.
  const viaAzure = await run(azure, { to: 'a@example.org', from: 'spoof@example.com', html: '<p>Hi</p>' })
  assert.deepEqual([viaAzure.body.ok, viaAzure.body.from, viaAzure.body.status, viaAzure.body.messageId],
    [1, 'DoNotReply@res.azurecomm.net', 202, 'op-1'])
  const az = calls[2]
  assert.equal(az.url, 'https://res.communication.azure.com/emails:send?api-version=2023-03-31')
  const contentHash = createHash('sha256').update(az.body).digest('base64')
  assert.equal(az.headers['x-ms-content-sha256'], contentHash)
  const azureSignature = createHmac('sha256', Buffer.from(access, 'base64'))
    .update(`POST\n/emails:send?api-version=2023-03-31\n${az.headers['x-ms-date']};res.communication.azure.com;${contentHash}`).digest('base64')
  assert.equal(az.headers.authorization, `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${azureSignature}`)
  const azBody = JSON.parse(az.body)
  assert.deepEqual([azBody.senderAddress, azBody.recipients, azBody.content.plainText], ['DoNotReply@res.azurecomm.net',
    { to: [{ address: 'a@example.org' }] }, 'Hi'])

  const region = await make({ entityType: 'SendEmail', authPlacement: 0, emailProvider: 2, emailAccessKeyId: 'AKID', apiKey: 'x',
    emailRegion: 'nowhere', emailFrom: 'a@example.com' })
  assert.equal((await run(region, { to: 'b@example.com', html: '<p>x</p>' })).body.message, '"nowhere" is not an AWS region (e.g. us-east-1).')
  const keyless = await make({ entityType: 'SendEmail', authPlacement: 0, emailProvider: 2, emailRegion: 'us-east-1', emailFrom: 'a@example.com' })
  assert.match((await run(keyless, { to: 'b@example.com', html: '<p>x</p>' })).body.message, /Amazon SES needs an access key id/)
  assert.equal(calls.length, 3)
})

test('capability run: a custom email endpoint gets the message as JSON, over https or local http only', async t => {
  const hook = await server(() => ({ status: 200, body: JSON.stringify({ messageId: 'm-9' }) }))
  t.after(hook.close)
  const { make, run } = setup()
  const id = await make({ entityType: 'SendEmail', authPlacement: 2, authParameterName: 'X-Api-Key', apiKey: 'cust-secret',
    emailProvider: 4, httpMethod: 'PUT', uri: hook.origin + '/send', emailFrom: 'reports@example.com', emailFromName: 'Reports' })
  const sent = await run(id, { to: 'a@example.org', html: '<p>Hi</p>', attachments: [{ filename: 'a.csv', text: 'x,y' }] })
  assert.deepEqual([sent.body.ok, sent.body.provider, sent.body.messageId], [1, 4, 'm-9'])
  const [call] = hook.seen
  assert.deepEqual([call.method, call.url, call.headers['x-api-key']], ['PUT', '/send', 'cust-secret'])
  assert.deepEqual(JSON.parse(call.body), { from: { address: 'reports@example.com', name: 'Reports' }, to: ['a@example.org'], cc: [], bcc: [],
    subject: '', html: '<p>Hi</p>', text: 'Hi', attachments: [{ filename: 'a.csv', contentType: 'text/csv',
      contentBase64: Buffer.from('x,y').toString('base64') }] })
  const plain = await make({ entityType: 'SendEmail', authPlacement: 0, emailProvider: 4, uri: 'http://hooks.example.com/send',
    emailFrom: 'reports@example.com' })
  assert.equal((await run(plain, { to: 'a@example.org', html: '<p>x</p>' })).body.message,
    'The email endpoint must use https (http is allowed only for localhost).')
})

test('capability run: a service that cannot send, or an engine without a runner, answers 501', async () => {
  const { make, run, calls } = setup(() => Response.json({}))
  for (const [body, message] of [
    [{ entityType: 'SendEmail', authPlacement: 0, emailProvider: 5 }, /^Sending from a Microsoft 365 mailbox is coming soon/],
    [{ entityType: 'SendEmail', authPlacement: 0, emailProvider: 6 }, /^Sending from a Google Workspace mailbox/],
    [{ entityType: 'SendEmail', authPlacement: 0 }, /^Choose an email service/],
    [{ entityType: 'Database', authPlacement: 1, engine: 8, query: '{"size": 1}', operations: [0] }, /^Pinecone capabilities can be set up but can't run yet/],
    [{ entityType: 'Database', authPlacement: 1, engine: 14, query: '{"size": 1}', operations: [0] }, /^InfluxDB Cloud/],
    [{ entityType: 'Database', authPlacement: 1, query: '{"size": 1}', operations: [0] }, /^Choose a database engine/],
  ] as const) {
    const got = await run(await make(body), { html: '<p>x</p>', to: 'a@example.org' })
    assert.deepEqual([got.status, got.body.ok, got.body.error], [501, -1, 'not-callable'], JSON.stringify(body))
    assert.match(got.body.message, message)
  }
  assert.equal(calls.length, 0)
})

test('capability run: the route takes only args, only by POST, only for a capability the caller can reach', async () => {
  const { f, api, make, run, alice, bob, calls } = setup(() => Response.json({ id: 're_1' }))
  const id = await make({ entityType: 'SendEmail', authPlacement: 1, emailProvider: 0, apiKey: 're_key', emailFrom: 'a@example.com',
    emailRecipients: ['b@example.com'] })
  const path = `/v1/capabilities/${id}/run`
  assert.equal((await run(id, { html: '<p>x</p>' }, bob)).status, 404, "another member's capability")
  assert.equal((await bob(path, 'POST', { args: { html: '<p>x</p>' } })).status, 404)
  for (const body of [{ args: { html: '<p>x</p>' }, query: '["DEL", "k"]' }, { uri: 'https://elsewhere.example.com' }, { args: [] },
    { args: 'html' }, { args: null }, 'args', null])
    assert.equal((await alice(path, 'POST', body)).status, 400, JSON.stringify(body))
  const get = await alice(path)
  assert.deepEqual([get.status, get.headers.get('allow')], [405, 'POST'])
  assert.equal((await alice(path + '?dry=1', 'POST', {})).status, 400)
  assert.equal((await alice(`/v1/capabilities/${id}/test`, 'POST', {})).status, 404)
  assert.equal(calls.length, 0)
  // An organization key acts as the member who made it.
  const organization = client(api, f.orgKey.token)
  const got = await organization(path, 'POST', { args: { html: '<p>x</p>' } })
  assert.deepEqual([got.status, (await got.json()).ok], [200, 1])
  assert.match(got.headers.get('cache-control')!, /no-store/)
})

test('capability run: PostgREST, Cosmos DB, Redis, Astra, Elasticsearch and ClickHouse runs bind values and cap rows', async () => {
  const replies: Record<string, (call: Call) => Response> = {
    'ref.supabase.co': () => Response.json([{ id: 1 }, { id: 2 }]),
    'acct.documents.azure.com': () => Response.json({ Documents: [{ id: 'a' }] }),
    'name.upstash.io': () => Response.json({ result: 'OK' }),
    'db-region.apps.astra.datastax.com': () => Response.json({ data: [{ id: 1 }] }),
    'es.example.com:9243': () => Response.json({ hits: { hits: [...Array(150)].map((_, i) => ({ _source: { i } })) } }),
    'ch.example.com:8443': call => call.body.startsWith('INSERT') ? new Response('') : Response.json({ data: [{ n: 1 }] }),
  }
  const { make, run, calls } = setup(call => replies[new URL(call.url).host](call))
  const last = () => calls.at(-1)!
  const status = [{ name: 'status', required: 1, kind: 0 }]

  const pg = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'pg-anon-key', engine: 1, uri: 'https://ref.supabase.co/',
    tableName: 'orders', operations: [0, 1], parameters: [...status, { name: 'min', required: -1, kind: 1, default: '10' }],
    query: '{ "select": "id,status", "where": [{ "col": "status", "op": "eq", "value": {{status}} }, { "col": "total", "op": "gt", "value": {{min}} }], "order": "id.desc", "limit": 500 }' })
  assert.deepEqual(answer((await run(pg, { status: 'shipped' })).body), { ok: 1, kind: 'Database', rowCount: 2, rows: [{ id: 1 }, { id: 2 }], capped: -1 })
  const pgUrl = new URL(last().url)
  assert.equal(pgUrl.pathname, '/rest/v1/orders')
  assert.deepEqual([...pgUrl.searchParams], [['select', 'id,status'], ['status', 'eq.shipped'], ['total', 'gt.10'], ['order', 'id.desc'], ['limit', '100']])
  assert.deepEqual([last().headers.apikey, last().headers.authorization], ['pg-anon-key', 'Bearer pg-anon-key'])

  const cosmosKey = Buffer.from('cosmos-master-key').toString('base64')
  const cosmos = await make({ entityType: 'Database', authPlacement: 5, engine: 3, databaseName: 'shop', tableName: 'orders', operations: [0],
    uri: `AccountEndpoint=https://acct.documents.azure.com:443/;AccountKey=${cosmosKey};`, parameters: status,
    query: '{ "query": "SELECT * FROM c WHERE c.status = @status", "parameters": [{ "name": "@status", "value": {{status}} }] }' })
  assert.deepEqual((await run(cosmos, { status: 'open' })).body.rows, [{ id: 'a' }])
  assert.equal(last().url, 'https://acct.documents.azure.com/dbs/shop/colls/orders/docs')
  assert.deepEqual(JSON.parse(last().body), { query: 'SELECT * FROM c WHERE c.status = @status', parameters: [{ name: '@status', value: 'open' }] })
  const sig = createHmac('sha256', Buffer.from(cosmosKey, 'base64'))
    .update(`post\ndocs\ndbs/shop/colls/orders\n${last().headers['x-ms-date'].toLowerCase()}\n\n`).digest('base64')
  assert.equal(decodeURIComponent(last().headers.authorization), `type=master&ver=1.0&sig=${sig}`)
  assert.equal(last().headers['x-ms-documentdb-isquery'], 'true')

  const keyValue = [{ name: 'key', required: 1, kind: 0 }, { name: 'value', required: 1, kind: 0 }]
  const set = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'upstash-token', engine: 4, uri: 'https://name.upstash.io',
    operations: [2], query: '["SET", {{key}}, {{value}}]', parameters: keyValue })
  assert.deepEqual((await run(set, { key: 'k1', value: 'v"1' })).body.rows, ['OK'])
  assert.deepEqual([last().url, last().body, last().headers.authorization], ['https://name.upstash.io/', '["SET","k1","v\\"1"]', 'Bearer upstash-token'])
  const del = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'upstash-token', engine: 4, uri: 'https://name.upstash.io',
    operations: [2], query: '["DEL", {{key}}]', parameters: keyValue.slice(0, 1) })
  const deleted = await run(del, { key: 'k1' })
  assert.deepEqual([deleted.body.ok, deleted.body.error], [-1, 'run-failed'])
  assert.match(deleted.body.message, /performs a "delete" operation, which isn't allowed. It permits create\./)

  const astra = await make({ entityType: 'Database', authPlacement: 2, authParameterName: 'X-Cassandra-Token', apiKey: 'AstraCS:token',
    engine: 5, uri: 'https://db-region.apps.astra.datastax.com', databaseName: 'shop', tableName: 'orders', operations: [0],
    query: '{ "where": { "status": { "$eq": {{status}} } }, "fields": ["id", "status"] }', parameters: status })
  assert.deepEqual((await run(astra, { status: 'open' })).body.rows, [{ id: 1 }])
  const astraUrl = new URL(last().url)
  assert.equal(astraUrl.pathname, '/api/rest/v2/keyspaces/shop/orders/rows')
  assert.deepEqual(Object.fromEntries(astraUrl.searchParams), { where: '{"status":{"$eq":"open"}}', fields: 'id,status', 'page-size': '100' })
  assert.equal(last().headers['x-cassandra-token'], 'AstraCS:token')

  const es = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'es-api-key', engine: 6, uri: 'https://es.example.com:9243',
    tableName: 'articles', operations: [0], query: '{ "query": { "term": { "status": {{status}} } } }', parameters: status })
  const hits = await run(es, { status: 'live' })
  assert.deepEqual([hits.body.rowCount, hits.body.capped, hits.body.rows[99]], [100, 1, { i: 99 }])
  assert.deepEqual([last().url, last().headers.authorization], ['https://es.example.com:9243/articles/_search', 'ApiKey es-api-key'])
  assert.deepEqual(JSON.parse(last().body), { query: { term: { status: 'live' } } })

  const country = [{ name: 'country', required: 1, kind: 0 }]
  const ch = { entityType: 'Database', authPlacement: 4, apiKey: 'default:pw', engine: 7, uri: 'https://ch.example.com:8443',
    databaseName: 'analytics', parameters: country }
  const select = await make({ ...ch, operations: [0],
    query: '{ "sql": "SELECT * FROM events WHERE country = {country:String}", "params": { "country": {{country}} } }' })
  assert.deepEqual((await run(select, { country: 'US' })).body.rows, [{ n: 1 }])
  assert.deepEqual(Object.fromEntries(new URL(last().url).searchParams), { database: 'analytics', param_country: 'US' })
  assert.equal(last().body, 'SELECT * FROM events WHERE country = {country:String} FORMAT JSON')
  assert.equal(last().headers.authorization, 'Basic ' + Buffer.from('default:pw').toString('base64'))
  const insertQuery = '{ "sql": "INSERT INTO events (country) VALUES ({country:String})", "params": { "country": {{country}} } }'
  const insert = await make({ ...ch, operations: [2], query: insertQuery })
  assert.deepEqual(answer((await run(insert, { country: 'FR' })).body), { ok: 1, kind: 'Database', rowCount: 0, rows: [], capped: -1 })
  assert.equal(last().body, 'INSERT INTO events (country) VALUES ({country:String})', 'a write gets no output format')
  const readOnly = await make({ ...ch, operations: [0, 1], query: insertQuery })
  const before = calls.length
  assert.match((await run(readOnly, { country: 'FR' })).body.message, /performs a "create" operation, which isn't allowed. It permits read and query\./)
  const noOperations = await make({ ...ch, query: insertQuery })
  assert.match((await run(noOperations, { country: 'FR' })).body.message, /no allowed operations/)
  assert.equal(calls.length, before, 'a refused query never reaches the engine')
})

test('capability run: an engine failure comes back in its own words, without the key or the address', async () => {
  const { make, run } = setup(() => Response.json({ message: 'JWT invalid: pg-anon-key from https://ref.supabase.co' }, { status: 401 }))
  const pg = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'pg-anon-key', engine: 1, uri: 'https://ref.supabase.co',
    tableName: 'orders', operations: [0], query: '{ "select": "*" }' })
  const failed = await run(pg)
  assert.deepEqual([failed.status, failed.body.ok, failed.body.error], [200, -1, 'run-failed'])
  assert.equal(failed.body.message, 'PostgREST query failed (HTTP 401): JWT invalid: [redacted] from [redacted]')
  const noTable = await make({ entityType: 'Database', authPlacement: 1, apiKey: 'k', engine: 1, uri: 'https://ref.supabase.co',
    operations: [0], query: '{ "select": "*" }' })
  assert.equal((await run(noTable)).body.message, 'Set the Table name — PostgREST needs it to know what to read.')
  const noQuery = await make({ entityType: 'Database', authPlacement: 1, engine: 1, uri: 'https://ref.supabase.co', operations: [0] })
  assert.equal((await run(noQuery)).body.message, 'This capability has no saved query to run.')
})

test('capability run: MongoDB finds and aggregates through the driver, with Extended JSON and the row limit', async () => {
  const { f, make, run } = setup(() => assert.fail('MongoDB is not HTTP'))
  const seen: Record<string, unknown>[] = []
  let fail = false
  f.db.mongo = ((uri: string) => ({
    connect: async () => { if (fail) throw Error(`connection to ${uri} refused`) },
    close: async () => { seen.push({ closed: true }) },
    db: (name?: string) => ({ collection: (collection: string) => ({
      find: (filter: unknown, options: unknown) => ({ limit: (limit: number) => ({ toArray: async () => {
        seen.push({ uri, name, collection, filter, options, limit })
        return [{ _id: 1 }]
      } }) }),
      aggregate: (pipeline: unknown[]) => ({ maxTimeMS: () => ({ toArray: async () => {
        seen.push({ pipeline })
        return [...Array(100)].map((_, i) => ({ i }))
      } }) }),
    }) }),
  })) as unknown as MongoConnect
  const uri = 'mongodb+srv://reader:hunter2@cluster.example.net/shop'
  const find = await make({ entityType: 'Database', authPlacement: 5, engine: 2, uri, databaseName: 'sales', operations: [0],
    parameters: [{ name: 'status', required: 1, kind: 0 }],
    query: '{ "collection": "orders", "filter": { "status": {{status}}, "at": { "$gte": { "$date": "2026-01-01T00:00:00Z" } } }, "limit": 20 }' })
  assert.deepEqual(answer((await run(find, { status: 'open' })).body), { ok: 1, kind: 'Database', rowCount: 1, rows: [{ _id: 1 }], capped: -1 })
  const call = seen[0] as { uri: string; name: string; collection: string; filter: { status: string; at: { $gte: unknown } }; limit: number }
  assert.deepEqual([call.uri, call.name, call.collection, call.filter.status, call.limit], [uri, 'sales', 'orders', 'open', 20])
  assert.ok(call.filter.at.$gte instanceof Date, 'Extended JSON becomes BSON types')
  assert.deepEqual(seen[1], { closed: true })

  const pipeline = await make({ entityType: 'Database', authPlacement: 5, engine: 2, uri, operations: [1],
    parameters: [{ name: 'status', required: 1, kind: 0 }], query: '{ "collection": "orders", "pipeline": [{ "$match": { "status": {{status}} } }] }' })
  const aggregated = await run(pipeline, { status: 'open' })
  assert.deepEqual([aggregated.body.rowCount, aggregated.body.capped], [100, 1])
  assert.deepEqual(seen[2], { pipeline: [{ $match: { status: 'open' } }, { $limit: 100 }] })
  fail = true
  const failed = await run(pipeline, { status: 'open' })
  assert.equal(failed.body.message, 'connection to [redacted] refused')
  assert.ok(!JSON.stringify(failed.body).includes('hunter2'))
})

test('operations gate: the verb comes from the saved query, read before any value is bound', async () => {
  for (const [query, expected] of [
    ['{ "select": "*", "where": [{ "col": "id", "op": "eq", "value": {{id}} }] }', 0],
    ['{ "collection": "orders", "filter": { "id": {{id}} } }', 0],
    ['{ "collection": "orders", "pipeline": [] }', 1],
    ['{ "query": "SELECT * FROM c WHERE c.id = @id", "parameters": [{ "name": "@id", "value": {{id}} }] }', 0],
    ['{ "query": { "match": { "title": {{q}} } } }', 0],
    ['{ "where": { "id": { "$eq": {{id}} } } }', 0],
    ['["GET", {{key}}]', 0], ['["set", {{key}}, 1]', 2], ['{ "command": ["INCR", "n"] }', 3], ['["DEL", {{key}}]', 4],
    ['{ "sql": "-- note\\nDELETE FROM events" }', 4], ['/* x */ INSERT INTO t VALUES (1)', 2], ['UPDATE t SET a = {{a}}', 3],
    ['{ "sql": "WITH x AS (SELECT 1) SELECT * FROM x" }', 0], ['OPTIMIZE TABLE t', 1],
    ['[["SET", "a", 1], ["GET", "a"]]', undefined], ['{ "page-size": 5 }', undefined], ['42', undefined], ['', undefined],
    ['{ not json', undefined],
  ] as const) assert.equal(classifyOperation(query), expected, query)
  assert.match(gateOperation('["GET", "k"]', undefined)!, /no allowed operations/)
  assert.match(gateOperation('["GET", "k"]', [])!, /no allowed operations/)
  assert.match(gateOperation('{ nope', [0])!, /^Couldn't tell what this capability's query does/)
  assert.equal(gateOperation('["DEL", "k"]', [2, 3]), 'This capability\'s query performs a "delete" operation, which isn\'t allowed. ' +
    'It permits create and update. Add "delete" under "Allowed operations" if that\'s intended.')
  assert.equal(gateOperation('["DEL", "k"]', [4]), undefined)
  // A value is a JSON literal in its slot, so it can't add a command or change the verb.
  assert.deepEqual(JSON.parse(bindQuery('["GET", {{key}}]', [{ name: 'key' }], { key: '"] ["DEL", "x' })), ['GET', '"] ["DEL", "x'])
  assert.equal(bindQuery('{"a": {{a}}, "b": {{b}}}', [{ name: 'a' }, { name: 'b' }], { a: 1, c: 2 }), '{"a": 1, "b": null}')
  await assert.rejects(runQuery({ engine: 9, uri: 'https://x.example.com', authPlacement: 0 }, '{}', { fetch }), /no runner/)
})
