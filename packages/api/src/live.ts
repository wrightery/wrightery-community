import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Container } from '@azure/cosmos'
import { findModel } from '@wrightery/models'
import { ACTION_DICTATION, FAILED, SERVICE_TRANSCRIPTION, SUCCEEDED, credits, creditsFor, reserve, type Organization } from './credits.js'
import { withoutSoundNotes } from './dictation.js'
import { memberModelFor, readChoices, readMemberChoices } from './settings.js'
import { allowed, badBody, condition, json } from './responses.js'
import type { Database } from './store.js'

// Live dictation (API 06): the words appear while the person speaks. With their member key the browser asks
// POST /api/v1/dictation/live for a ticket, then opens a WebSocket to the same path with only the ticket, since a browser
// cannot send headers on one. The server relays the audio to the live variant of the person's dictation model through
// the gateway's realtime endpoint and sends the words back. The relay speaks ElevenLabs' realtime protocol, the one live
// model in the catalog; a live model of another maker needs its own.

export const LIVE_PATH = '/api/v1/dictation/live'
/** The session finishes by itself after 2 minutes, like the recording button; the hold covers that much. */
export const LIVE_MAX_SECONDS = 120
const TICKET_SECONDS = 60
const TICKET = 'live-dictation-ticket-'
const SAMPLE_RATE = 16000
/** Audio waiting for the model's session to start: far more than the few seconds a start takes. */
const MAX_PENDING_BYTES = 1024 * 1024

type Ticket = { id: string; partitionKey: string; entityName: string; entityType: string; userId: string; model: string
  language?: string; secretHash: string; expiresAt: string; _etag: string }
export type LiveTicket = { model: string; language?: string }

const digest = (secret: string) => createHash('sha256').update(secret).digest()
// Node's WebSocket client takes request headers as a second argument; the key goes in one, never in the address.
const Upstream = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket

/** The live model and its price for this person: the live variant of their dictation model, if it has one. */
async function liveModelFor(db: Database, organizationId: string, userId: string) {
  const [own, organization] = await Promise.all([readMemberChoices(db.settings, organizationId, userId),
    readChoices(db.settings, organizationId)])
  const live = findModel(memberModelFor('dictation', own, organization))?.live
  const price = live === undefined ? undefined : findModel(live)?.usdPerMinute
  return live !== undefined && price !== undefined ? { model: live, price } : undefined
}

// POST /api/v1/dictation/live: a ticket for one live session, bound to the organization, the person, the model and the
// language. Each person keeps at most one ticket record: a new ticket replaces the one before. Only its hash is stored.
export function liveTickets(db: Database, organizationId: string, userId: string) {
  const id = TICKET + userId
  const item = db.settings.item(id, organizationId)
  return async (request: Request) => {
    if (request.method !== 'POST') return allowed('POST')
    const params = new URL(request.url).searchParams
    const language = params.get('language') ?? undefined
    if ([...params.keys()].some(key => key !== 'language') || params.getAll('language').length > 1 ||
        (language !== undefined && !/^[a-z]{2}$/.test(language))) return badBody()
    const live = db.gateway?.realtimeUrl ? await liveModelFor(db, organizationId, userId) : undefined
    if (!live) return json({ error: 'live-unavailable' }, 409)
    const required = creditsFor(live.price * LIVE_MAX_SECONDS / 60)
    const { resource: org } = await db.data.item(organizationId, organizationId).read<Organization>()
    const check = org ? reserve(org, randomUUID(), required, required) : { short: 0 }
    if ('short' in check) return json({ error: 'insufficient-credits', balance: check.short, required }, 402)
    const secret = randomBytes(24).toString('hex')
    const now = new Date()
    const expiresAt = new Date(now.getTime() + TICKET_SECONDS * 1000).toISOString()
    const row = { id, partitionKey: organizationId, entityName: 'Ticket', entityType: 'LiveDictation', userId, model: live.model,
      ...(language ? { language } : {}), secretHash: digest(secret).toString('hex'), expiresAt,
      createdAt: now.toISOString(), createdBy: userId, updatedAt: now.toISOString(), updatedBy: userId }
    const { resource: existing } = await item.read()
    if (existing) await item.replace(row)
    else {
      try {
        await db.settings.items.create(row)
      } catch (error) {
        if ((error as { code?: number }).code !== 409) throw error
        await item.replace(row)
      }
    }
    return json({ ticket: `wu_${organizationId}_live_${userId}_${secret}`, path: LIVE_PATH, expiresAt, model: live.model,
      maxSeconds: LIVE_MAX_SECONDS })
  }
}

/**
 * The ticket's session, once: the record is deleted on a write conditional on its version, so a second use finds it
 * gone or changed. Undefined for an unknown, expired, foreign or used ticket.
 */
export async function redeemTicket(settings: Container, organizationId: string, userId: string, secret: string):
  Promise<LiveTicket | undefined> {
  const item = settings.item(TICKET + userId, organizationId)
  const { resource: row } = await item.read<Ticket>()
  if (!row || row.id !== TICKET + userId || row.partitionKey !== organizationId || row.userId !== userId ||
      row.entityName !== 'Ticket' || row.entityType !== 'LiveDictation' || typeof row.model !== 'string' ||
      typeof row.secretHash !== 'string' || !(Date.parse(row.expiresAt) > Date.now())) return
  const expected = Buffer.from(row.secretHash, 'hex')
  const given = digest(secret)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return
  try {
    await item.delete(condition(row))
  } catch (error) {
    if ([404, 412].includes((error as { code?: number }).code ?? 0)) return
    throw error
  }
  return { model: row.model, ...(typeof row.language === 'string' ? { language: row.language } : {}) }
}

/** The browser's side of the session, as the server hands it over. Messages that came before a listener are kept. */
export type LiveClient = {
  send(text: string): void
  close(code: number, reason?: string): void
  onMessage(listener: (data: Buffer, binary: boolean) => void): void
  onClose(listener: () => void): void
}
/** Time limits, in milliseconds: the whole session, the model's start and its answer to the last words. */
export type LiveLimits = { maxMs?: number; startMs?: number; commitMs?: number }

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u
const join = (parts: string[]) => parts.map(part => part.trim()).filter(Boolean).reduce((text, part) =>
  !text ? part : text + (WIDE.test(text.at(-1)!) || WIDE.test(part[0]) ? '' : ' ') + part, '')

/**
 * One live session on the ticket's model. Credits for 2 minutes are held at the start and settled at the end on the
 * session's time at the model's price, the time the model's provider charges for, pauses included. A cancel or a
 * closed browser still pays for that time; a session the gateway never opened is not charged.
 */
export function liveSession(db: Database, organizationId: string, userId: string, ticket: LiveTicket, solutionId?: string) {
  const pay = credits(db.data, organizationId, userId, solutionId)
  return async (client: LiveClient, limits: LiveLimits = {}) => {
    const { maxMs = LIVE_MAX_SECONDS * 1000, startMs = 10_000, commitMs = 10_000 } = limits
    const say = (message: Record<string, unknown>) => { try { client.send(JSON.stringify(message)) } catch { /* gone */ } }
    const refuse = (code: string) => { say({ type: 'error', code }); client.close(1011) }
    const price = findModel(ticket.model)?.usdPerMinute
    const gateway = db.gateway
    if (price === undefined || !gateway?.realtimeUrl) return refuse('unavailable')

    const id = randomUUID()
    const most = creditsFor(price * LIVE_MAX_SECONDS / 60)
    const held = await pay.hold(id, ACTION_DICTATION, most, most)
    if ('status' in held) return refuse(held.status === 402 ? 'insufficient-credits' : 'unavailable')

    // The client keeps what the browser sent during the hold and hands it over when the listeners are set below.
    const pending: Buffer[] = []
    let pendingBytes = 0
    let opened = false, ready = false, stopping = false, finished = false
    let partial = ''
    const committed: string[] = []
    const timers: ReturnType<typeof setTimeout>[] = []
    let upstream: WebSocket | undefined
    let started = Date.now()
    const chunk = (audio: Buffer, commit: boolean) => upstream?.readyState === WebSocket.OPEN && upstream.send(JSON.stringify(
      { message_type: 'input_audio_chunk', audio_base_64: audio.toString('base64'), commit, sample_rate: SAMPLE_RATE }))

    async function end(outcome: 'final' | 'cancel' | { error: string }) {
      if (finished) return
      finished = true
      timers.forEach(clearTimeout)
      try { upstream?.close(1000) } catch { /* already closed */ }
      // Rounded up to the hundredth: never free.
      const seconds = Math.max(1, Math.ceil((Date.now() - started) / 10)) / 100
      const usd = price! * seconds / 60
      try {
        // A session the person cancelled did its work; only an error is a failed action.
        const result = typeof outcome === 'object' ? FAILED : SUCCEEDED
        if (opened) await pay.settle(id, [{ model: ticket.model, service: SERVICE_TRANSCRIPTION, usd, seconds }], result)
        else await pay.release(id, typeof outcome === 'object' ? FAILED : undefined)
      } catch {
        outcome = { error: 'failed' }
      }
      if (typeof outcome === 'object') {
        say({ type: 'error', code: outcome.error })
        return client.close(1011)
      }
      if (outcome === 'final') say({ type: 'final', text: withoutSoundNotes(join(committed.length ? committed : [partial])),
        model: ticket.model, seconds, cost: { usd, credits: creditsFor(usd) } })
      client.close(1000)
    }
    function stop() {
      if (stopping || finished) return
      stopping = true
      if (!ready) return
      chunk(Buffer.alloc(0), true)
      timers.push(setTimeout(() => void end('final'), commitMs))
    }
    client.onClose(() => void end('cancel'))
    client.onMessage((data, binary) => {
      if (finished) return
      if (binary) {
        if (stopping) return
        if (ready) chunk(data, false)
        else if ((pendingBytes += data.length) > MAX_PENDING_BYTES) void end({ error: 'failed' })
        else pending.push(data)
        return
      }
      let message: { type?: unknown }
      try { message = JSON.parse(data.toString()) } catch { return }
      if (message?.type === 'stop') stop()
      else if (message?.type === 'cancel') void end('cancel')
    })
    if (finished) return

    const query = new URLSearchParams({ model: ticket.model, audio_format: 'pcm_16000', commit_strategy: 'manual',
      no_verbatim: 'true', ...(ticket.language ? { language_code: ticket.language } : {}) })
    started = Date.now()
    const socket = upstream = new Upstream(`${gateway.realtimeUrl}?${query}`, { headers: { authorization: `Bearer ${gateway.key}` } })
    socket.binaryType = 'arraybuffer'
    timers.push(setTimeout(() => { if (!ready) void end({ error: 'unavailable' }) }, startMs))
    timers.push(setTimeout(stop, maxMs))
    socket.onopen = () => { opened = true }
    socket.onerror = () => void end({ error: opened ? 'failed' : 'unavailable' })
    socket.onclose = () => void (stopping && ready ? end('final') : end({ error: opened ? 'failed' : 'unavailable' }))
    socket.onmessage = event => {
      let message: { message_type?: unknown; type?: unknown; text?: unknown; error?: unknown }
      try { message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString()) } catch { return }
      const kind = typeof message.message_type === 'string' ? message.message_type : typeof message.type === 'string' ? message.type : ''
      if (kind === 'session_started') {
        if (ready) return
        ready = true
        say({ type: 'ready' })
        for (const audio of pending.splice(0)) chunk(audio, false)
        if (stopping) { stopping = false; stop() }
      } else if (kind === 'partial_transcript' && typeof message.text === 'string') {
        partial = message.text
        if (!finished) say({ type: 'partial', text: withoutSoundNotes(join([...committed, partial])) })
      } else if (kind === 'committed_transcript' && typeof message.text === 'string') {
        committed.push(message.text)
        partial = ''
        if (stopping) void end('final')
      } else if (kind.includes('error') || message.error !== undefined) void end({ error: 'failed' })
    }
  }
}
