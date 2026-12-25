import { randomUUID } from 'node:crypto'
import { findModel } from '@wrightery/models'
import { ACTION_DICTATION, FAILED, SERVICE_TRANSCRIPTION, credits, creditsFor } from './credits.js'
import { GatewayError, transcribe, type AudioFormat, type ProviderOptions } from './gateway.js'
import { memberModelFor, readChoices, readMemberChoices } from './settings.js'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, json } from './responses.js'
import type { Database } from './store.js'

// POST /api/v1/dictation (API 06): one recording to written text, without sound notes or filler words, on the member's
// own dictation model while it is offered, else the organization's, paid by the member's organization (API 07). The
// recording is sent to the gateway and never stored.
const TYPES: Record<string, AudioFormat> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3' }
export const DICTATION_MAX_BYTES = 5 * 1024 * 1024
/** The button stops recording at 2 minutes; the hold covers that much. */
export const DICTATION_MAX_SECONDS = 120

// Dictation is written text, not a transcript. ElevenLabs is asked for no sound notes such as [laughs] and no filler
// words or repeats. The gateway applies these only when ElevenLabs serves the call; the names are ElevenLabs' own.
const WRITTEN: ProviderOptions = { elevenlabs: { tag_audio_events: false, no_verbatim: true } }

// The safety net for any other model: a short note of a sound in square or full-width brackets, one to four words of
// letters and no digits, such as [laughs], [background noise] or 【笑声】, with the punctuation around it. Parentheses
// stay, since real content can be in them. The words are separated by required spaces, so matching cannot backtrack far.
const WORDS = String.raw`\s*[\p{L}\p{M}'’-]{1,24}(?:\s+[\p{L}\p{M}'’-]{1,24}){0,3}\s*`
const MARKS = '[.,!?;:…。，！？；：、]', PUNCTUATION = new RegExp(MARKS)
const NOTE = new RegExp(`(${MARKS}?)\\s*(?:\\[${WORDS}\\]|【${WORDS}】)\\s*(${MARKS}?)`, 'gu')
const GAP = '\u0000', GAPS = /\s*(?:\u0000\s*)+/g
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u

/**
 * The text without sound notes. Each note leaves one punctuation mark of those beside it and one space, or no space at
 * either end of the text, before punctuation and between two Chinese, Japanese or Korean characters. The rest of the
 * text is untouched.
 */
export function withoutSoundNotes(text: string) {
  return text.replace(NOTE, (_, before: string, after: string) => (before || after) + GAP)
    .replace(GAPS, (gap: string, at: number, whole: string) => {
      const previous = whole[at - 1], next = whole[at + gap.length]
      return !previous || !next || PUNCTUATION.test(next) || WIDE.test(previous) && WIDE.test(next) ? '' : ' '
    }).trim()
}

/** The body, or undefined when it is larger than `max` bytes (read no further than that). */
async function capped(request: Request, max: number) {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { await reader.cancel(); return }
    parts.push(value)
  }
  const audio = new Uint8Array(size)
  let at = 0
  for (const part of parts) { audio.set(part, at); at += part.byteLength }
  return audio
}

export function dictation(db: Database, organizationId: string, userId: string, solutionId?: string) {
  const pay = credits(db.data, organizationId, userId, solutionId)
  return async (request: Request) => {
    if (request.method !== 'POST') return allowed('POST')
    const params = new URL(request.url).searchParams
    const language = params.get('language') ?? undefined
    if ([...params.keys()].some(key => key !== 'language') || params.getAll('language').length > 1 ||
        (language !== undefined && !/^[a-z]{2}$/.test(language))) return badBody()
    const format = TYPES[(request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()]
    if (!format) return badBody()
    if (Number(request.headers.get('content-length') ?? 0) > DICTATION_MAX_BYTES) return json({ error: 'too-large' }, 413)
    const key = request.headers.get('idempotency-key')
    if (key !== null && !uuidPattern.test(key)) return badBody()
    const audio = await capped(request, DICTATION_MAX_BYTES)
    if (!audio) return json({ error: 'too-large' }, 413)
    if (!audio.byteLength) return badBody()
    if (!db.gateway) return json({ error: 'dictation-unavailable' }, 503)

    const [own, organization] = await Promise.all([readMemberChoices(db.settings, organizationId, userId),
      readChoices(db.settings, organizationId)])
    const model = memberModelFor('dictation', own, organization)
    const price = findModel(model)?.usdPerMinute
    if (price === undefined) return json({ error: 'dictation-unavailable' }, 503)
    const id = key ?? randomUUID()
    const most = creditsFor(price * DICTATION_MAX_SECONDS / 60)
    const held = await pay.hold(id, ACTION_DICTATION, most, most)
    if ('status' in held) {
      if (held.status === 402) return json({ error: 'insufficient-credits', balance: held.balance, required: held.required }, 402)
      return held.status === 409 ? json({ error: 'conflict' }, 409) : json({ error: 'credits-busy' }, 503)
    }
    try {
      const result = await transcribe(db.gateway, { model, audio, format, language, providerOptions: WRITTEN,
        signal: AbortSignal.timeout(60_000) })
      // Never free: without a reported cost, the reported length at the catalog price, else the longest recording.
      const usd = result.usd ?? price * (result.seconds ?? DICTATION_MAX_SECONDS) / 60
      await pay.settle(id, [{ model, service: SERVICE_TRANSCRIPTION, usd, ...(result.seconds !== undefined ? { seconds: result.seconds } : {}) }])
      return json({ text: withoutSoundNotes(result.text), model, ...(result.seconds !== undefined ? { seconds: result.seconds } : {}),
        cost: { usd, credits: creditsFor(usd) } })
    } catch (error) {
      if (error instanceof GatewayError && error.usd) await pay.settle(id, [{ model, service: SERVICE_TRANSCRIPTION, usd: error.usd }], FAILED)
      else await pay.release(id, FAILED)
      return json({ error: 'dictation-failed' }, 502)
    }
  }
}
