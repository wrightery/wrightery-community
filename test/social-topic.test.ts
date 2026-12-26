import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { host, openOrganization } from '@wrightery/api'
import { fixture } from '@wrightery/api/testing'
import { runSocial, socialRequest } from '@wrightery/api/social-worker'

const start = { topic:'finance', about:'Business and finance', network:3, days:7 }
const path = 'http://localhost/api/v1/social/topic'
function setup() {
  const f = fixture()
  const balance = f.rows.get(f.organizationId)!
  Object.assign(balance,{ creditBalance:500, _etag:'initial' })
  const queue: string[] = []
  f.db.enqueueSocial = async id => { queue.push(id) }
  const api = host(() => openOrganization(f.organizationId,f.db))
  const send = (id = '', token = f.members[0].token, body: unknown = start) =>
    api(new Request(path + (id ? '/' + id : ''), { headers:{ authorization:'Bearer ' + token },
      ...(id ? {} : { method:'POST', body:JSON.stringify(body) }) }))
  const run = (request:typeof fetch, member = f.members[0].userId, org = f.organizationId) =>
    runSocial(f.db.data,'test',org,member,queue[0],new AbortController().signal,request)
  return { f, balance, queue, send, run }
}

test('all six networks walk up to three pages with their own settings, one common ceiling and no per-reel fee', () => {
  const expected = ['sort','timeframe','sortBy','sort_rows','sort_by','numericFilters']
  for (const [network, param] of expected.entries()) {
    const q = socialRequest({ ...start,network,createdAt:'2027-01-02T00:00:00Z' }).searchParams
    assert.equal(q.get('max_pages'),'3')
    assert.equal(q.get('max_credits'),'12')
    assert.equal(q.get('include'), null)
    assert.equal(q.get('relevant_to'),start.about)
    const expectedQuery = network === 0 ? 'finance since_time:' + Date.parse('2026-12-26T00:00:00Z') / 1000
      : network === 3 ? 'finance January 2027' : 'finance'
    assert.equal(q.get('query'),expectedQuery)
    assert.ok(q.has(param))
    if (network === 3) assert.equal(q.get('since'),'2026-12-26T00:00:00.000Z')
  }
})

test('only the owner sees results, one billed request survives duplicate delivery and reads', async () => {
  const { f, send, queue, balance, run } = setup()
  assert.equal((await send('',f.orgKey.token)).status,401)
  assert.equal((await send('',undefined,{ ...start,max_pages:20 })).status,400)
  const response = await send()
  assert.equal(response.status,202)
  const { id } = await response.json()
  assert.deepEqual(queue,[id])
  assert.equal((await send(id)).status,202)
  assert.equal((await send(id,f.members[1].token)).status,404)
  let calls = 0
  const post = { url:'https://www.instagram.com/reel/abc/', published_at:new Date().toISOString(),
    content:{ text:'Finance' }, engagement:{ views:123456 } }
  const mock = async () => {
    calls++
    return Response.json({ data:{ walk:{ request_ids:['a','b','c'] }, items:[{ post },{ post },
      { post:{ ...post,url:post.url+'old',published_at:'2020-01-01' } }] } }, { headers:{ 'x-credits-used':'4' } })
  }
  assert.equal(await run(mock,f.members[1].userId),false)
  assert.equal(await run(mock,undefined,randomUUID()),false)
  assert.equal(await run(mock),true)
  assert.equal(await run(mock),true)
  assert.equal(calls,1)
  const result = await (await send(id)).json()
  assert.equal(result.pages,3)
  assert.equal(result.posts.length,1)
  assert.equal(result.credits,30.4)
  const invoice = f.rows.get(result.actionId)!
  assert.equal(invoice.credits,result.credits)
  assert.equal(invoice.actorUserId,f.members[0].userId)
  assert.equal((invoice.breakdown as {service:number}[])[0].service,6)
  assert.equal(f.rows.get(f.organizationId)!.creditBalance,500 - result.credits)
  assert.equal((await send(id,f.members[1].token)).status,404)
})

test('insufficient funds never enqueue, failed enqueue restores balance, missing counts stay missing', async () => {
  const { f, send, queue, balance, run } = setup()
  balance.creditBalance = 1
  assert.equal((await send()).status,402)
  assert.equal(queue.length,0)
  balance.creditBalance = 500
  const enqueue = f.db.enqueueSocial
  f.db.enqueueSocial = async () => { throw Error('queue') }
  assert.equal((await send()).status,503)
  assert.equal(f.rows.get(f.organizationId)!.creditBalance,500)
  f.db.enqueueSocial = enqueue
  const { id } = await (await send()).json()
  await run(async () => Response.json({ data:{ items:[{ post:{ url:'https://www.instagram.com/reel/abc/',
    published_at:new Date().toISOString(),content:{text:'No views'} } }] } },{headers:{'x-credits-used':'0'}}))
  assert.equal((await (await send(id)).json()).posts[0].views,undefined)
  assert.equal(f.rows.get(f.organizationId)!.creditBalance,500)
})

test('a billed provider error is recorded once, never returned as an empty page', async () => {
  const { f, send, run } = setup()
  const { id } = await (await send()).json()
  let calls = 0
  const failure = async () => {
    calls++
    return Response.json({}, { status:502, headers:{'x-credits-used':'1'} })
  }
  assert.equal(await run(failure), false)
  assert.equal(await run(failure), false)
  assert.equal(calls,1)
  assert.equal((await send(id)).status,502)
  const usage = f.rows.get(String(f.rows.get(id)!.actionId))!
  assert.equal(usage.outcome,-1)
  assert.equal(usage.credits,7.6)
})

test('time and reach hints apply only at discovery, for every time window', () => {
  const createdAt = '2027-01-02T12:34:56.789Z'
  for (const days of [1,3,7,30]) {
    const since = Math.floor(Date.parse(createdAt)/1000) - days*86400
    const topic = 'AI min_faves:100'
    const x = socialRequest({ ...start, days, createdAt, topic, network:0 }).searchParams
    assert.equal(x.get('query'), topic + ' since_time:' + since)
    assert.equal(x.get('sort'),'top')
    assert.equal(x.get('relevant_to'),start.about)
    const hn = socialRequest({ ...start, days, createdAt, network:5, minScore:250 }).searchParams
    assert.equal(hn.get('numericFilters'),'created_at_i>' + since + ',points>=250')
    assert.equal(hn.get('query'),start.topic)
  }
  for (const [network,topic] of [[0,'gardening since:2026-12-31'],[3,'travel 2025']] as const)
    assert.equal(socialRequest({ ...start, createdAt, network,topic }).searchParams.get('query'),topic)
})

test('Hacker News uses the selected points upstream, and rejects misplaced or unsafe filters before billing', async () => {
  const { send, queue, run, balance } = setup()
  for (const minScore of [0, -1, 1.5, '250', null])
    assert.equal((await send('',undefined,{ ...start,network:5,minScore })).status,400)
  assert.equal((await send('',undefined,{ ...start,network:1,minScore:1000 })).status,400)
  assert.equal(balance.creditBalance,500)
  assert.equal(queue.length,0)
  assert.equal((await send('',undefined,{ ...start,network:5,minScore:250 })).status,202)
  let url = ''
  await run(async input => {
    url = String(input)
    return Response.json({ data:{ items:[] } }, { headers:{ 'x-credits-used':'0' } })
  })
  assert.match(new URL(url).searchParams.get('numericFilters')!,/^created_at_i>\d+,points>=250$/)
})
