import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture, remoteFixture } from '@wrightery/api/testing'

const provider = 'clerk:example:https://issuer.example.org'
function prepare(f: ReturnType<typeof fixture>) {
  for (const key of f.members) f.rows.get(key.userId)!.authProvider = provider
  const api = createApi(openOrganization(f.organizationId, f.db, (_, p) => p === provider ? 'example' : undefined))
  return f.members.map(m => client(api,m.token))
}

test('reject invalid drafts, reserved ids, request-supplied scope and malformed conversation owners', async () => {
  const f = fixture()
  const [alice,bob] = prepare(f)
  const path = '/v1/works/' + randomUUID()
  const draft = { entityName: 'Context', entityType: 'Article', title: 'Test' }
  for (const values of [{ title: 'x' },{ body: 'x'.repeat(400001) }, { createdBy: f.members[1].userId },
    { kind:'Secret' },{ entityName:'Artifact' },{ entityType:'Unknown' },{ citations: { abcd: { title:'X', status:'verified' } } },{ citations:{ bad:{} } }])
    assert.equal((await alice(path,'PUT',{ ...draft,...values })).status,400)
  assert.equal((await alice('/v1/works/' + f.organizationId,'PUT',draft)).status,409)
  const settings = '/v1/organizations/' + f.organizationId + '/members/' + f.members[0].userId
  assert.equal((await bob(settings + '/chats')).status,404)
  assert.equal((await alice(settings + '/chats?ownerId=missing')).status,400)
  assert.equal((await alice(settings + '/chat-settings','PATCH',{navMode:'auto'})).status,400)
  for (const appearance of [{ mode:'dark', background:0 },{ mode:2, background:0 },{ mode:1, background:23 },{ mode:1 },{ mode:1, background:1.5 }])
    assert.equal((await alice(settings + '/chat-settings','PATCH',{ appearance })).status,400)
  const chosen = await alice(settings + '/chat-settings','PATCH',{ navMode:1, appearance:{ mode:-1, background:16 } })
  assert.equal(chosen.status,200)
  assert.deepEqual((await chosen.json()).settings,{ navMode:1, appearance:{ mode:-1, background:16 } })
  assert.deepEqual((await (await alice(settings + '/chat-settings','PATCH',{ appearance:null })).json()).settings,{ navMode:1 })
  assert.equal((await alice(settings + '/chats/' + randomUUID(),'PUT',{ title:'Start', messages:[null] })).status,400)
})

test('remote drafts survive restart, preserve omitted fields and never expose private conversations', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const [alice,bob] = prepare(f)
  const org = f.organizationId
  const [a,b] = f.members
  const id = randomUUID()
  const work = '/v1/works/' + id
  const root = '/v1/organizations/' + org + '/members/'
  const chat = root + a.userId + '/chats/' + id
  const doc = { entityName:'Context', entityType:'Article', title:'Morning', body:'## Hello', idea:'Initial idea', citations:{ abcd:{ title:'Title', status:1 } } }
  t.after(async () => {
    for (const key of [id,'example-chat-' + id]) {
      const item = f.db.data.item(key,org)
      if ((await item.read()).resource) await item.delete()
    }
  })
  assert.equal((await alice(work,'PUT',doc)).status,201)
  assert.equal((await bob(work,'PUT',doc)).status,409)
  assert.equal((await bob(work,'DELETE')).status,404)
  assert.equal((await alice(work,'PUT',{ entityName:'Context', entityType:'Article',title:'Evening' })).status,200)
  const [restarted] = prepare(f)
  const saved = (await (await restarted(work)).json()).work
  assert.equal(saved.entityName,'Context')
  assert.equal(saved.entityType,'Article')
  assert.ok(!('kind' in saved))
  assert.equal(saved.body,doc.body)
  assert.deepEqual(saved.citations,doc.citations)
  assert.equal(saved.idea,doc.idea)
  const input = { title:'Chat', ownerId:id, ownerEntityName:'Article', messages:[{ system:true },{text:'Hi'}] }
  const answer = await alice(chat,'PUT',input)
  assert.equal(answer.status,200)
  assert.deepEqual((await answer.json()).chat.messages,[{text:'Hi'}])
  assert.equal((await bob(chat.replace(a.userId,b.userId),'PUT',input)).status,403)
  assert.equal((await bob(chat.replace(a.userId,b.userId))).status,404)
  assert.equal((await bob(chat)).status,404)
  assert.equal((await alice(chat + '?shared=true','PUT',input)).status,404)
  assert.equal((await alice(chat,'PUT',{ ...input, messages:[{ text:'x'.repeat(1500001) }] })).status,413)
  const list = root + a.userId + '/chats'
  assert.deepEqual((await (await restarted(list)).json()).chats,[])
  const scoped = await restarted(list + '?latest=true&ownerEntityName=Article&ownerId=' + id)
  assert.equal((await scoped.json()).latest.id,id)
  assert.equal((await alice(chat,'DELETE')).status,204)
  assert.equal((await alice(work,'DELETE')).status,204)
  assert.equal((await alice(work)).status,404)
})

test('chapter writes belong to one book, reject stale orders, and survive restart', { skip: !process.env.TEST_REMOTE }, async t => {
  const f = remoteFixture()
  const [alice,bob] = prepare(f)
  const path = '/v1/works/' + randomUUID()
  const list = path + '/chapters'
  t.after(async () => {
    const { resources } = await f.db.data.items.query<string>(
      "SELECT VALUE c.id FROM c WHERE c.draftVersion = 1", { partitionKey: f.organizationId }).fetchAll()
    for (const id of resources) await f.db.data.item(id,f.organizationId).delete()
  })
  assert.equal((await alice(path,'PUT',{ entityName:'Context', entityType:'Book',title:'The beach' })).status,201)
  assert.equal((await bob(list,'POST',{})).status,404)
  assert.equal((await alice(list,'POST',{ title:'x'.repeat(201) })).status,400)
  const create = await alice(list,'POST',{ title:'High tide',body:'Waves at noon' })
  assert.equal(create.status,201)
  const { chapter } = await create.json()
  const item = list + '/' + chapter.id
  const [again] = prepare(f)
  assert.equal((await (await again(item)).json()).chapter.words,3)
  assert.equal((await bob(item,'DELETE')).status,404)
  assert.equal((await again(item,'PUT',{ headerImageLight:'file:///private' })).status,400)
  assert.equal((await again(item,'PUT',{ headerImageLight:'https://example.org/pic' })).status,200)
  assert.equal((await (await again(item,'PUT',{ headerImageLight:null })).json()).chapter.headerImageLight,undefined)
  assert.equal((await again(list+'/order','PUT',{ ids:[] })).status,400)
  assert.equal((await again(item,'DELETE')).status,204)
  assert.equal((await again(item)).status,404)
  assert.equal((await again(path,'DELETE')).status,204)
})
