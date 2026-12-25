import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { WebSocketServer, type WebSocket as Peer } from 'ws'
import { catalog } from '@wrightery/models'
import { host, openOrganization, type LiveLimits } from '@wrightery/api'
import { liveUpgrade } from '@wrightery/api/server'
import { fixture } from '@wrightery/api/testing'

// A stand-in for the gateway's realtime endpoint, speaking ElevenLabs' protocol as it answered on 2026-12-24.
type Upstream = { url: string; requests: IncomingMessage[]; chunks: { audio: string; commit: boolean }[]; close(): Promise<void> }
async function upstream(behave: { start?: number; partial?: boolean; final?: string; fail?: boolean } = {}): Promise<Upstream> {
  const { start = 0, partial = true, final = 'I want a short book about the sea.', fail = false } = behave
  const server = new WebSocketServer({ port: 0 })
  await once(server, 'listening')
  const requests: IncomingMessage[] = []
  const chunks: { audio: string; commit: boolean }[] = []
  server.on('connection', (peer: Peer, request) => {
    requests.push(request)
    setTimeout(() => peer.send(JSON.stringify({ message_type: 'session_started', session_id: 's1' })), start)
    let heard = 0
    peer.on('message', raw => {
      const message = JSON.parse(raw.toString())
      chunks.push({ audio: message.audio_base_64, commit: message.commit })
      if (fail) return peer.send(JSON.stringify({ message_type: 'input_error', error: 'bad audio' }))
      if (message.commit) return setTimeout(() => peer.send(JSON.stringify({ message_type: 'committed_transcript', text: final })), 20)
      heard++
      if (partial) peer.send(JSON.stringify({ message_type: 'partial_transcript', text: 'I want'.slice(0, 1 + heard) }))
    })
  })
  const { port } = server.address() as AddressInfo
  return { url: `ws://127.0.0.1:${port}`, requests, chunks, close: () => new Promise(done => server.close(() => done())) }
}

async function setup(balance = 100, behave?: Parameters<typeof upstream>[0], limits?: LiveLimits) {
  const f = fixture()
  Object.assign(f.rows.get(f.organizationId)!, { creditBalance: balance, _etag: 'v0' })
  const up = await upstream(behave)
  f.db.gateway = { url: 'https://gateway.example/api/v1', key: 'gateway-key', realtimeUrl: up.url }
  const resolve = openOrganization(f.organizationId, f.db)
  const api = host(() => resolve)
  const relay = liveUpgrade(async () => resolve, limits)
  const server = createServer((_, response) => response.writeHead(404).end())
  server.on('upgrade', (request, socket, head) => { if (!relay(request, socket, head)) socket.destroy() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`
  const issue = (token = f.members[0].token, query = '') => api(new Request('http://localhost/api/v1/dictation/live' + query,
    { method: 'POST', headers: { authorization: 'Bearer ' + token } }))
  const ticket = async (query = '') => (await (await issue(undefined, query)).json()).ticket as string
  const balanceNow = () => f.rows.get(f.organizationId)!.creditBalance as number
  const usage = () => [...f.rows.values()].filter(row => row.entityName === 'CreditUsage')
  const done = async () => { server.close(); await up.close() }
  return { f, up, api, origin, issue, ticket, balanceNow, usage, done }
}

// A browser: connects with the ticket, collects every message, and resolves with them and the close code.
function browser(origin: string, ticket: string, act: (socket: WebSocket, message: Record<string, unknown>) => void = () => undefined) {
  const socket = new WebSocket(`${origin}/api/v1/dictation/live?ticket=${encodeURIComponent(ticket)}`)
  const messages: Record<string, unknown>[] = []
  const closed = new Promise<{ code: number; messages: Record<string, unknown>[] }>(resolve =>
    socket.onclose = event => resolve({ code: event.code, messages }))
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data))
    messages.push(message)
    act(socket, message)
  }
  return { socket, closed }
}
const audio = (n: number) => Buffer.alloc(3200, n)
const live = catalog.models.find(model => model.id === 'elevenlabs/scribe-v3-live')!

test('the catalog names Scribe v3 live, which no use case offers', () => {
  const scribe = catalog.models.find(model => model.id === 'elevenlabs/scribe-v3')!
  assert.equal(scribe.live, live.id)
  assert.ok(live.usdPerMinute && live.does.includes('audio.transcribe.live'))
  for (const model of catalog.models.filter(model => model.live))
    assert.ok(catalog.models.find(other => other.id === model.live)?.usdPerMinute, model.id)
  assert.ok(!catalog.useCases.some(useCase => live.does.includes(useCase.needs)))
})

test('a ticket: member key only, the language checked, bound to the live model; only its hash is stored', async () => {
  const s = await setup()
  try {
    const refused = await s.issue(s.f.orgKey.token)
    assert.equal(refused.status, 403)
    assert.equal((await refused.json()).error, 'insufficient-scope')
    for (const query of ['?language=english', '?model=x', '?language=en&language=fr'])
      assert.equal((await s.issue(undefined, query)).status, 400, query)
    const get = await s.api(new Request('http://localhost/api/v1/dictation/live', { headers: { authorization: 'Bearer ' + s.f.members[0].token } }))
    assert.equal(get.status, 405)
    const response = await s.issue(undefined, '?language=zh')
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'maxSeconds', 'model', 'path', 'ticket'])
    assert.deepEqual([body.path, body.model, body.maxSeconds], ['/api/v1/dictation/live', live.id, 120])
    assert.ok(Date.parse(body.expiresAt) - Date.now() <= 60_000 && Date.parse(body.expiresAt) > Date.now())
    const row = s.f.rows.get('live-dictation-ticket-' + s.f.members[0].userId)!
    assert.deepEqual([row.entityName, row.entityType, row.model, row.language, row.partitionKey], ['Ticket', 'LiveDictation', live.id, 'zh', s.f.organizationId])
    assert.ok(!JSON.stringify(row).includes(body.ticket.split('_').at(-1)), 'the secret is not stored')
    // A ticket is no API key: refused before it is looked at, so it is not used up.
    assert.equal((await s.api(new Request('http://localhost/api/v1/me/settings', { headers: { authorization: 'Bearer ' + body.ticket } }))).status, 401)
    assert.ok(s.f.rows.has('live-dictation-ticket-' + s.f.members[0].userId))
  } finally { await s.done() }
})

test('no live variant, no realtime endpoint or not enough credits: the browser falls back or is told', async () => {
  const s = await setup(5)
  try {
    const short = await s.issue()
    assert.equal(short.status, 402)
    const body = await short.json()
    assert.equal(body.error, 'insufficient-credits')
    assert.ok(Math.abs(body.required - 7.3334) < 1e-9, '2 minutes at $0.0036667 a minute')
    Object.assign(s.f.rows.get(s.f.organizationId)!, { creditBalance: 100 })
    s.f.rows.set('member-model-settings-' + s.f.members[0].userId, { id: 'member-model-settings-' + s.f.members[0].userId,
      partitionKey: s.f.organizationId, entityName: 'Setting', entityType: 'MemberModelSettings', userId: s.f.members[0].userId,
      models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
    const none = await s.issue()
    assert.equal(none.status, 409)
    assert.equal((await none.json()).error, 'live-unavailable')
    assert.equal((await s.issue(s.f.members[1].token)).status, 200, 'the other member still has Scribe')
    delete s.f.db.gateway!.realtimeUrl
    assert.equal((await s.issue(s.f.members[1].token)).status, 409)
  } finally { await s.done() }
})

test('words while speaking, then the final text on stop, charged for the session time', async () => {
  const s = await setup(100, { final: 'Um, [laughs] I want a short book about the sea.' })
  try {
    const ticket = await s.ticket('?language=en')
    const started = Date.now()
    const { closed } = browser(s.origin, ticket, (socket, message) => {
      if (message.type === 'ready') { socket.send(audio(1)); socket.send(audio(2)) }
      if (message.type === 'partial' && message.text === 'I w') socket.send(JSON.stringify({ type: 'stop' }))
    })
    const { code, messages } = await closed
    assert.equal(code, 1000)
    assert.deepEqual(messages.slice(0, 3).map(m => m.type), ['ready', 'partial', 'partial'])
    const final = messages.at(-1)!
    assert.equal(final.type, 'final')
    assert.equal(final.text, 'Um, I want a short book about the sea.')
    assert.equal(final.model, live.id)
    const seconds = final.seconds as number
    assert.ok(seconds > 0 && seconds <= (Date.now() - started) / 1000 + 0.01)
    const cost = final.cost as { usd: number; credits: number }
    assert.ok(Math.abs(cost.usd - live.usdPerMinute! * seconds / 60) < 1e-12)
    assert.ok(Math.abs(s.balanceNow() - (100 - cost.credits)) < 1e-9)
    const [usage] = s.usage()
    assert.deepEqual([usage.status, usage.actionType], [1, 1])
    const request = new URL(s.up.requests[0].url!, 'ws://x')
    assert.deepEqual(Object.fromEntries(request.searchParams), { model: live.id, audio_format: 'pcm_16000',
      commit_strategy: 'manual', no_verbatim: 'true', language_code: 'en' })
    assert.equal(s.up.requests[0].headers.authorization, 'Bearer gateway-key')
    assert.deepEqual(s.up.chunks.map(c => [Buffer.from(c.audio, 'base64').length, c.commit]), [[3200, false], [3200, false], [0, true]])
  } finally { await s.done() }
})

test('audio sent before the model is ready is kept and sent in order once it is', async () => {
  const s = await setup(100, { start: 150, partial: false })
  try {
    const { socket, closed } = browser(s.origin, await s.ticket())
    await new Promise(done => socket.addEventListener('open', done, { once: true }))
    for (const n of [1, 2, 3]) socket.send(audio(n))
    socket.send(JSON.stringify({ type: 'stop' }))
    const { messages } = await closed
    assert.deepEqual(messages.map(m => m.type), ['ready', 'final'])
    assert.deepEqual(s.up.chunks.map(c => c.commit ? 'commit' : Buffer.from(c.audio, 'base64')[0]), [1, 2, 3, 'commit'])
  } finally { await s.done() }
})

test('a ticket works once, for its own organization, before it expires', async () => {
  const s = await setup()
  try {
    const ticket = await s.ticket()
    const first = browser(s.origin, ticket, (socket, m) => { if (m.type === 'ready') socket.send(JSON.stringify({ type: 'cancel' })) })
    assert.equal((await first.closed).code, 1000)
    const again = await browser(s.origin, ticket).closed
    assert.deepEqual([again.code, again.messages], [1008, [{ type: 'error', code: 'ticket-invalid' }]])
    const expiring = await s.ticket()
    const row = s.f.rows.get('live-dictation-ticket-' + s.f.members[0].userId)!
    row.expiresAt = new Date(Date.now() - 1000).toISOString()
    assert.equal((await browser(s.origin, expiring).closed).messages[0].code, 'ticket-invalid')
    const replaced = await s.ticket()
    const newest = await s.ticket()
    assert.equal((await browser(s.origin, replaced).closed).messages[0].code, 'ticket-invalid', 'a new ticket replaces the last')
    const forged = newest.slice(0, -4) + (newest.endsWith('0000') ? '1111' : '0000')
    assert.equal((await browser(s.origin, forged).closed).messages[0].code, 'ticket-invalid')
    const foreign = newest.replace(s.f.organizationId, randomUUID())
    assert.equal((await browser(s.origin, foreign).closed).messages[0].code, 'ticket-invalid')
    assert.equal((await browser(s.origin, 'nonsense').closed).messages[0].code, 'ticket-invalid')
    assert.equal((await browser(s.origin, s.f.members[0].token).closed).messages[0].code, 'ticket-invalid', 'an API key is no ticket')
    const good = await browser(s.origin, newest, (socket, m) => { if (m.type === 'ready') socket.send(JSON.stringify({ type: 'cancel' })) }).closed
    assert.equal(good.code, 1000)
    // Another organization's resolver never accepts this organization's ticket.
    const g = fixture()
    const other = liveUpgrade(async () => openOrganization(g.organizationId, g.db))
    const server = createServer().on('upgrade', (q, socket, head) => other(q, socket, head))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const elsewhere = await browser(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, await s.ticket()).closed
    server.close()
    assert.equal(elsewhere.messages[0].code, 'ticket-invalid')
  } finally { await s.done() }
})

test('cancel throws the words away but pays for the connected time', async () => {
  const s = await setup()
  try {
    const { code, messages } = await browser(s.origin, await s.ticket(), (socket, m) => {
      if (m.type === 'ready') socket.send(audio(1))
      if (m.type === 'partial') socket.send(JSON.stringify({ type: 'cancel' }))
    }).closed
    assert.equal(code, 1000)
    assert.ok(!messages.some(m => m.type === 'final'))
    const [usage] = s.usage()
    assert.equal(usage.status, 1)
    assert.ok((usage.credits as number) > 0 && s.balanceNow() < 100)
  } finally { await s.done() }
})

test('the session finishes by itself at its time limit', async () => {
  const s = await setup(100, {}, { maxMs: 200 })
  try {
    const { code, messages } = await browser(s.origin, await s.ticket(), (socket, m) => { if (m.type === 'ready') socket.send(audio(1)) }).closed
    assert.equal(code, 1000)
    assert.equal(messages.at(-1)!.type, 'final')
    assert.ok((messages.at(-1)!.seconds as number) < 1)
  } finally { await s.done() }
})

test('a model error ends with an error message; a gateway that never answers is not charged', async () => {
  const s = await setup(100, { fail: true })
  try {
    const failed = await browser(s.origin, await s.ticket(), (socket, m) => { if (m.type === 'ready') socket.send(audio(1)) }).closed
    assert.deepEqual([failed.code, failed.messages.at(-1)], [1011, { type: 'error', code: 'failed' }])
    assert.equal(s.usage()[0].status, 1, 'the open session is paid for')
    const spent = s.balanceNow()
    await s.up.close()
    const unreachable = await browser(s.origin, await s.ticket()).closed
    assert.deepEqual(unreachable.messages, [{ type: 'error', code: 'unavailable' }])
    assert.equal(s.usage().find(row => row.status === -1)?.status, -1, 'the hold is given back')
    assert.ok(Math.abs(s.balanceNow() - spent) < 1e-9)
  } finally { await s.done() }
})

test('credits gone between the ticket and the connection: insufficient-credits', async () => {
  const s = await setup()
  try {
    const ticket = await s.ticket()
    s.f.rows.get(s.f.organizationId)!.creditBalance = 1
    const { messages } = await browser(s.origin, ticket).closed
    assert.deepEqual(messages, [{ type: 'error', code: 'insufficient-credits' }])
    assert.equal(s.up.requests.length, 0)
  } finally { await s.done() }
})
