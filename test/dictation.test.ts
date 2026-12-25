import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture } from '@wrightery/api/testing'

type Sent = { url: string; body: { model: string; input_audio: { data: string; format: string }; language?: string
  provider?: { options: Record<string, Record<string, unknown>> } } }
function setup(balance = 100, answer: (sent: Sent) => Response = () => Response.json({ text: ' My idea is a book. ', usage: { seconds: 12, cost: 0.00066 } })) {
  const f = fixture()
  Object.assign(f.rows.get(f.organizationId)!, { creditBalance: balance, _etag: 'v0' })
  const sent: Sent[] = []
  f.db.gateway = { url: 'https://gateway.example/api/v1', key: 'k', fetch: (async (url: string, init: RequestInit) => {
    const call = { url, body: JSON.parse(String(init.body)) }
    sent.push(call)
    return answer(call)
  }) as typeof fetch }
  const api = host(() => openOrganization(f.organizationId, f.db))
  const dictate = (body: BodyInit | null, type = 'audio/webm;codecs=opus', query = '', token = f.members[0].token, headers = {}) =>
    api(new Request('http://localhost/api/v1/dictation' + query, { method: 'POST', body, headers: { authorization: 'Bearer ' + token, 'content-type': type, ...headers } }))
  const balanceNow = () => f.rows.get(f.organizationId)!.creditBalance as number
  return { f, sent, dictate, balanceNow }
}
const audio = new Uint8Array([26, 69, 223, 163, 1, 2, 3, 4])

test('a recording becomes text on the default dictation model, and the reported cost is charged once', async () => {
  const { sent, dictate, balanceNow, f } = setup()
  const response = await dictate(audio, undefined, '?language=en')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.text, 'My idea is a book.')
  assert.equal(body.model, 'elevenlabs/scribe-v3')
  assert.equal(body.seconds, 12)
  assert.ok(Math.abs(body.cost.credits - 0.66) < 1e-9)
  assert.equal(sent[0].url, 'https://gateway.example/api/v1/audio/transcriptions')
  assert.deepEqual([sent[0].body.model, sent[0].body.input_audio.format, sent[0].body.language], ['elevenlabs/scribe-v3', 'webm', 'en'])
  assert.deepEqual(Buffer.from(sent[0].body.input_audio.data, 'base64'), Buffer.from(audio))
  // Written text: ElevenLabs' own options, applied by the gateway only when ElevenLabs serves the call.
  assert.deepEqual(sent[0].body.provider, { options: { elevenlabs: { tag_audio_events: false, no_verbatim: true } } })
  assert.ok(Math.abs(balanceNow() - 99.34) < 1e-9)
  const usage = [...f.rows.values()].find(row => row.entityName === 'CreditUsage')!
  assert.deepEqual([usage.status, usage.actionType], [1, 1])
})

test("the organization's dictation choice is the model called", async () => {
  const { f, sent, dictate } = setup()
  f.rows.set('model-settings', { id: 'model-settings', partitionKey: f.organizationId, entityName: 'Setting', entityType: 'ModelSettings',
    models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
  assert.equal((await dictate(audio, 'audio/mp4')).status, 200)
  assert.deepEqual([sent[0].body.model, sent[0].body.input_audio.format], ['qwen/qwen-audio-3.1-asr-flash', 'm4a'])
})

test("a member's own dictation choice wins while it is offered; else the organization's, else the catalog default", async () => {
  const { f, sent, dictate } = setup()
  const [alice, bob] = f.members
  const mine = (userId: string, model: string) => f.rows.set('member-model-settings-' + userId, { id: 'member-model-settings-' + userId,
    partitionKey: f.organizationId, entityName: 'Setting', entityType: 'MemberModelSettings', userId, models: { dictation: model } })
  f.rows.set('model-settings', { id: 'model-settings', partitionKey: f.organizationId, entityName: 'Setting', entityType: 'ModelSettings',
    models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } })
  mine(alice.userId, 'assemblyai/universal-3-6-pro')
  assert.equal((await dictate(audio)).status, 200)
  assert.equal((await dictate(audio, undefined, '', bob.token)).status, 200)
  mine(alice.userId, 'retired/model')
  assert.equal((await dictate(audio)).status, 200)
  f.rows.set('model-settings', { ...f.rows.get('model-settings')!, models: { dictation: 'retired/model' } })
  assert.equal((await dictate(audio)).status, 200)
  assert.deepEqual(sent.map(call => call.body.model), ['assemblyai/universal-3-6-pro', 'qwen/qwen-audio-3.1-asr-flash',
    'qwen/qwen-audio-3.1-asr-flash', 'elevenlabs/scribe-v3'])
})

test("a member's choice saved through the API is the model called and the price held", async () => {
  const { f, sent, dictate, balanceNow } = setup(100, () => Response.json({ text: 'ok' }))
  const api = host(() => openOrganization(f.organizationId, f.db))
  const save = await api(new Request('http://localhost/api/v1/me/settings', { method: 'PATCH',
    headers: { authorization: 'Bearer ' + f.members[1].token, 'content-type': 'application/json' },
    body: JSON.stringify({ models: { dictation: 'qwen/qwen-audio-3.1-asr-flash' } }) }))
  assert.equal(save.status, 200)
  const response = await dictate(audio, undefined, '', f.members[1].token)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).model, 'qwen/qwen-audio-3.1-asr-flash')
  assert.equal(sent[0].body.model, 'qwen/qwen-audio-3.1-asr-flash')
  // No reported length or cost: the longest recording at this model's price, $0.0002 a minute for 2 minutes.
  assert.ok(Math.abs(balanceNow() - 99.6) < 1e-9)
})

test('sound notes in brackets are taken out of the text, with the spaces and punctuation around them', async () => {
  const cases: [string, string][] = [
    ['Okay. Um, [laughs] I don\'t know how you want to spend your holiday.', 'Okay. Um, I don\'t know how you want to spend your holiday.'],
    ['[background noise] So the plan is fine.', 'So the plan is fine.'],
    ['Okay [laughs]. Yes [applause] [music], fine. [chuckles]', 'Okay. Yes, fine.'],
    ['好的。【笑声】我们开始【掌声】吧。', '好的。我们开始吧。'],
    ['在那个 [笑声] conversation 的 UI 里', '在那个 conversation 的 UI 里'],
    ['[laughs]', ''],
  ]
  for (const [text, expected] of cases) {
    const { dictate, sent } = setup(100, () => Response.json({ text, usage: { seconds: 3, cost: 0.0002 } }))
    const response = await dictate(audio, undefined, '', undefined, {})
    assert.equal(response.status, 200)
    assert.equal((await response.json()).text, expected, text)
    assert.equal(sent.length, 1)
  }
})

test('ordinary text, parentheses and brackets holding numbers are left as they are', async () => {
  for (const text of ['Plain text, untouched.  Two  spaces stay.', 'See (laughs) here, and (Pennkin) too.',
    'Speaker [Speaker 1] said the price is [5 dollars].', '把 status 改成数字，零是默认值。', '[' + 'a'.repeat(20000)]) {
    const { dictate } = setup(100, () => Response.json({ text, usage: { seconds: 3, cost: 0.0002 } }))
    assert.equal((await (await dictate(audio)).json()).text, text)
  }
})

test('not enough credits for the longest recording is 402 and nothing is sent', async () => {
  const { sent, dictate } = setup(5)
  const response = await dictate(audio)
  assert.equal(response.status, 402)
  const body = await response.json()
  assert.equal(body.error, 'insufficient-credits')
  assert.equal(body.balance, 5)
  assert.ok(Math.abs(body.required - 6.6) < 1e-9, '2 minutes at $0.0033 a minute')
  assert.equal(sent.length, 0)
})

test('bad requests are refused before anything is held or sent', async () => {
  const { f, sent, dictate, balanceNow } = setup()
  assert.equal((await dictate(audio, 'text/plain')).status, 400)
  assert.equal((await dictate(new Uint8Array())).status, 400)
  assert.equal((await dictate(audio, undefined, '?language=english')).status, 400)
  assert.equal((await dictate(audio, undefined, '?model=x')).status, 400)
  assert.equal((await dictate(audio, undefined, '', undefined, { 'idempotency-key': 'not-a-uuid' })).status, 400)
  assert.equal((await dictate(new Uint8Array(5 * 1024 * 1024 + 1))).status, 413)
  assert.equal((await dictate(audio, undefined, '', f.orgKey.token)).status, 403)
  assert.equal(sent.length, 0)
  assert.equal(balanceNow(), 100)
})

test('a provider failure without cost gives the hold back; one with a reported cost is charged', async () => {
  const refused = setup(100, () => Response.json({ error: 'bad audio' }, { status: 400 }))
  assert.equal((await refused.dictate(audio)).status, 502)
  assert.equal(refused.balanceNow(), 100)
  const usage = [...refused.f.rows.values()].find(row => row.entityName === 'CreditUsage')!
  assert.equal(usage.status, -1)
  const costly = setup(100, () => Response.json({ error: 'timeout', usage: { cost: 0.001 } }, { status: 502 }))
  assert.equal((await costly.dictate(audio)).status, 502)
  assert.ok(Math.abs(costly.balanceNow() - 99) < 1e-9)
})

test('a finished action ID is 409; no gateway is 503', async () => {
  const { dictate, f } = setup()
  const key = randomUUID()
  assert.equal((await dictate(audio, undefined, '', undefined, { 'idempotency-key': key })).status, 200)
  assert.equal((await dictate(audio, undefined, '', undefined, { 'idempotency-key': key })).status, 409)
  delete f.db.gateway
  assert.equal((await dictate(audio)).status, 503)
})
