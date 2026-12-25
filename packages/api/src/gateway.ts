// The model gateway: one OpenRouter-compatible endpoint the installation's models are called through, set by
// MODEL_GATEWAY_URL (default https://openrouter.ai/api/v1) and MODEL_GATEWAY_KEY. Live sessions use its realtime
// WebSocket endpoint, MODEL_GATEWAY_REALTIME_URL, by default OpenRouter's wss://openrouter.ai/api/alpha/realtime. It
// never logs the key or the audio.

export type Gateway = { url: string; key: string; realtimeUrl?: string; fetch?: typeof fetch }

const OPENROUTER = 'https://openrouter.ai/api/v1'

export function gatewayFrom(env: Partial<Record<string, string>>): Gateway | undefined {
  const key = env.MODEL_GATEWAY_KEY?.trim()
  if (!key) return
  const url = (env.MODEL_GATEWAY_URL?.trim() || OPENROUTER).replace(/\/+$/, '')
  if (!/^https:\/\//.test(url)) throw Error('MODEL_GATEWAY_URL must be https')
  const realtimeUrl = env.MODEL_GATEWAY_REALTIME_URL?.trim() ||
    (url === OPENROUTER ? 'wss://openrouter.ai/api/alpha/realtime' : undefined)
  if (realtimeUrl !== undefined && !/^wss:\/\//.test(realtimeUrl)) throw Error('MODEL_GATEWAY_REALTIME_URL must be wss')
  return { url, key, ...(realtimeUrl ? { realtimeUrl } : {}) }
}

/** A failed gateway call, with the cost the provider reported for it when it reported one. */
export class GatewayError extends Error {
  constructor(readonly status: number, readonly usd?: number) {
    super(`Gateway call failed: ${status}`)
  }
}

export const AUDIO_FORMATS = ['webm', 'm4a', 'ogg', 'wav', 'mp3'] as const
export type AudioFormat = (typeof AUDIO_FORMATS)[number]

/**
 * Options for model providers, one object per provider under its gateway name (`elevenlabs`), each option in the
 * provider's own spelling (`tag_audio_events`), an external format. Sent as OpenRouter's `provider.options`: the gateway
 * applies a provider's options only when that provider serves the call, so other models ignore them.
 */
export type ProviderOptions = Record<string, Record<string, unknown>>

/** Speech to text: `{ text, usd?, seconds? }`, the cost and length as the provider reports them. */
export async function transcribe(gateway: Gateway, input: { model: string; audio: Uint8Array; format: AudioFormat
  language?: string; providerOptions?: ProviderOptions; signal?: AbortSignal }) {
  const response = await (gateway.fetch ?? fetch)(`${gateway.url}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${gateway.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: input.model, input_audio: { data: Buffer.from(input.audio).toString('base64'), format: input.format },
      ...(input.language ? { language: input.language } : {}),
      ...(input.providerOptions ? { provider: { options: input.providerOptions } } : {}) }),
    signal: input.signal,
  })
  const body = await response.json().catch(() => null) as { text?: unknown; usage?: { cost?: unknown; seconds?: unknown } } | null
  const usd = typeof body?.usage?.cost === 'number' && body.usage.cost >= 0 ? body.usage.cost : undefined
  if (!response.ok || typeof body?.text !== 'string') throw new GatewayError(response.status, usd)
  const seconds = typeof body.usage?.seconds === 'number' && body.usage.seconds >= 0 ? body.usage.seconds : undefined
  return { text: body.text, usd, seconds }
}
