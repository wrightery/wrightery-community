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

test('templates are private works, shared releases and applied copies have independent lifetimes', async () => {
  const f=fixture()
  const [alice,bob]=prepare(f)
  const template=randomUUID(), video=randomUUID()
  const source='/v1/works/'+template, use='/v1/works/'+video+'/template'
  const draft={entityName:'Context',entityType:'Template',title:'Conversation',body:'Alternate turns.'}
  const save=await alice(source,'PUT',draft)
  assert.equal(save.status,201)
  const {work}=await save.json()
  assert.equal(work.body,draft.body)
  assert.equal((await bob(source)).status,404)
  assert.equal((await bob('/v1/works/'+video,'PUT',{entityName:'Context',entityType:'Video',title:'Our dogs'})).status,201)
  assert.equal((await alice(use)).status,404)
  assert.equal((await bob(use,'PUT',{templateId:template})).status,404)
  const pick={templateId:'shared:'+template}
  assert.equal((await bob(use,'PUT',pick)).status,404)
  assert.equal((await bob(use,'PUT',{templateId:'preset:conversation'})).status,200)
  const admin=client(createApi(openOrganization(f.organizationId,f.db,()=> 'example')),f.members[0].token)
  f.rows.get(f.organizationId)!.ownedBy=f.members[0].userId
  assert.equal((await admin(source+'/template','PUT',{share:true,version:work.updatedAt})).status,200)
  await alice(source,'PUT',{...draft,body:'Private edit'})
  assert.equal((await (await bob(use,'PUT',pick)).json()).selected.body,draft.body)
  assert.equal((await admin(source+'/template','PUT',{share:false})).status,200)
  assert.equal((await bob(use,'PUT',pick)).status,404)
  assert.equal((await (await bob(use)).json()).selected.body,draft.body)
  assert.equal((await (await bob(use,'PUT',{templateId:null})).json()).selected,null)
})

test('legacy audio selections survive a script save, stay per app and never change the original record',async()=>{
 const f=fixture(),[alice,bob]=prepare(f),id=randomUUID(),org=f.organizationId
 const row={id,partitionKey:org,organizationId:org,solutionId:'original',createdBy:f.members[0].userId,
   entityName:'Context',entityType:'Audio',name:'My show',updatedAt:new Date().toISOString()}
 f.rows.set(id,row)
 const path='/v1/works/'+id+'/template'
 assert.equal((await bob(path)).status,404)
 assert.equal((await alice(path,'PUT',{templateId:'preset:conversation'})).status,200)
 assert.deepEqual(f.rows.get(id),row)
 f.rows.set(id,{...row,name:'Saved show'})
 const casting={teamId:randomUUID(),teamName:'Science',cast:'Mina and Tom'}
 assert.equal((await alice(path,'PUT',{casting})).status,200)
 const selected=(await (await alice(path)).json()).selected
 assert.equal(selected.id,'preset:conversation')
 assert.deepEqual(selected.casting,casting)
 const other=client(createApi(openOrganization(org,f.db,()=> 'other')),f.members[0].token)
 assert.equal((await (await other(path)).json()).selected,null)
 assert.equal((await alice(path,'PUT',{templateId:null})).status,200)
 assert.equal((await (await alice(path)).json()).selected,null)
 f.rows.set(id,{...row,garbageBinAt:row.updatedAt})
 assert.equal((await alice(path)).status,404)
})

test('a second organization can apply only the explicitly released version for its application',async()=>{
 const {workTemplates}=await import('../packages/api/dist/work-templates.js')
 const source=fixture(),recipient=fixture()
 const org=source.organizationId,user=source.members[0].userId, to=recipient.organizationId, reader=recipient.members[1].userId
 const template=randomUUID(), work=randomUUID(), app='writing'
 const row={id:template,entityName:'Context',entityType:'Template',draftVersion:1,solutionId:app,
   partitionKey:org,organizationId:org,createdBy:user,name:'Dialogue',markdown:'Take turns.',updatedAt:'v1',_etag:'t1'}
 source.rows.set(template,row)
 recipient.rows.set(work,{id:work,entityName:'Context',entityType:'Video',draftVersion:1,solutionId:app,
   partitionKey:to,organizationId:to,createdBy:reader,_etag:'s1'})
 const local=recipient.db.data.item.bind(recipient.db.data)
 Object.assign(recipient.db.data,{item:(id:string,space:string)=>space===org?source.db.data.item(id,org):local(id,space)})
 const put=(value:object)=>new Request('https://example.test/',{method:'PUT',body:JSON.stringify(value)})
 const publish=workTemplates(source.db,org,user,app,org,async()=>true)
 const apply=workTemplates(recipient.db,to,reader,app,org,async()=>false)
 const selection={templateId:'shared:'+template}
 assert.equal((await apply(put(selection),work)).status,404)
 assert.equal((await publish(put({share:true,version:'old'}),template)).status,409)
 assert.equal((await publish(put({share:true,version:'v1'}),template)).status,200)
 const released=source.rows.get(template)!
 source.rows.set(template,{...released,markdown:'Private notes.',updatedAt:'v2'})
 assert.equal((await (await apply(put(selection),work)).json()).selected.body,'Take turns.')
 source.rows.set(template,{...released,solutionId:'elsewhere'})
 assert.equal((await apply(put(selection),work)).status,404)
 source.rows.set(template,released)
 assert.equal((await publish(put({share:false}),template)).status,200)
 assert.equal((await apply(put(selection),work)).status,404)
 assert.equal((await (await apply(new Request('https://example.test/'),work)).json()).selected.body,'Take turns.')
})

test('all work types retain, search and clear tags independently of the brief', async () => {
  const f = fixture()
  const [alice] = prepare(f)
  for (const entityType of ['Article','Book','Audio','Post','Document','Template']) {
    const id = randomUUID(), path = '/v1/works/' + id
    const work = {entityName: entityType === 'Document' ? 'Artifact' : 'Context', entityType, title:'Test draft'}
    const tags = ['Garden','城市生活']
    assert.ok((await alice(path,'PUT',{...work,description:'About trees',tags})).ok)
    assert.ok((await alice(path,'PUT',{...work,idea:'A private brief'})).ok)
    assert.deepEqual((await (await alice(path)).json()).work.tags,tags)
    assert.equal(f.rows.get(id)?.searchContent,'About trees\n\nGarden\n\n城市生活')
    for(const invalid of [['One','one'],[''],['a'.repeat(81)],'one',Array(51).fill('tag')])
      assert.equal((await alice(path,'PUT',{...work,tags:invalid})).status,400)
    assert.ok((await alice(path,'PUT',{...work,tags:[]})).ok)
    assert.equal(f.rows.get(id)?.searchContent,'About trees')
  }
})

test('template previews are read-only and a private video example follows ownership and its exact revision',async()=>{
  const f=fixture()
  const [alice,bob]=prepare(f)
  const video=randomUUID(), other=randomUUID(), template=randomUUID(), render=randomUUID()
  const path='/v1/works/'+video, dest='/v1/works/'+template
  const draft={entityName:'Context',entityType:'Video',title:'A video'}
  await alice(path,'PUT',draft)
  await bob('/v1/works/'+other,'PUT',draft)
  await alice(dest,'PUT',{entityName:'Context',entityType:'Template',title:'Test template',body:'Use short turns.'})
  const preview=(id:string)=>path+'/template?preview='+id
  assert.equal((await (await alice(preview('preset:interview'))).json()).template.title,'Interview')
  assert.equal((await (await alice(path+'/template')).json()).selected,null)
  assert.equal((await bob('/v1/works/'+other+'/template?preview='+template)).status,404)
  const row=f.rows.get(video)!
  row.cuts=[{revision:1,direction:{type:2,sound:3,participants:[randomUUID()],duration:6,voiceModel:'local/kokoro'}}]
  row.renderId=render
  f.rows.set(render,{id:render,entityName:'VideoRender',workId:video,ownedBy:row.createdBy,organizationId:f.organizationId,solutionId:row.solutionId,status:1,cut:{revision:1,direction:{production:1,participants:[randomUUID()]}}})
  Object.assign(f.db,{sourceFiles:{readUrl:async (file:string)=>'temporary/'+file}})
  assert.equal((await alice(dest+'/template','PUT',{videoId:other,revision:1})).status,404)
  assert.equal((await alice(dest+'/template','PUT',{videoId:video,revision:2})).status,404)
  await alice(path+'/template','PUT',{templateId:template})
  const prior=await (await alice(preview(template))).json()
  assert.equal(prior.library,true)
  assert.ok(prior.sample.endsWith(render+'.mp4'))
  const applied=await (await alice(path+'/template','PUT',{templateId:template})).json()
  assert.equal(applied.selected.videoSettings.production,1)
  assert.equal(applied.selected.videoSettings.participants,undefined)
  assert.equal((await alice(dest+'/template','PUT',{videoId:video,revision:1})).status,200)
  const result=await (await alice(preview(template))).json()
  assert.equal(result.library,false)
  assert.equal(result.sample,'temporary/'+f.organizationId+'/videos/'+video+'/'+render+'.mp4')
  assert.deepEqual(result.template.videoSettings,{type:2,format:0,sound:3,mood:0,pace:0,production:0,voiceModel:'local/kokoro'})
  const chosen=await (await alice(path+'/template','PUT',{templateId:template})).json()
  assert.deepEqual(chosen.selected.videoSettings,result.template.videoSettings)
  assert.ok(!JSON.stringify(chosen).includes(render))
  f.rows.get(video)!.garbageBinAt='now'
  assert.equal((await (await alice(dest+'/template?preview='+template)).json()).sample,undefined)
})

test('video instructions customize a single snapshot, keep casting and invalidate stale edits',async()=>{
  const f=fixture(), [alice]=prepare(f)
  const paths=[randomUUID(),randomUUID()].map(id=>'/v1/works/'+id)
  for(const path of paths)await alice(path,'PUT',{entityName:'Context',entityType:'Video',title:'Short video'})
  const url=paths[0]+'/template', templateId='preset:conversation'
  const source=async ()=>(await (await alice(url+'?preview='+templateId)).json()).template
  const initial=await source()
  const update=(instructions:string,version=initial.version)=>alice(url,'PUT',{templateId,instructions,version})
  const custom='Open with the guest.\n\nFinish on a question.'
  const first=(await (await update(custom)).json()).selected
  assert.equal(first.body,custom)
  assert.notEqual(first.version,initial.version)
  assert.deepEqual(await source(),initial)
  assert.equal((await update('A stale edit')).status,409)
  const casting={teamId:randomUUID(),teamName:'Test team',cast:'A host and guest'}
  assert.equal((await alice(url,'PUT',{casting})).status,200)
  assert.equal((await update('  ',first.version)).status,400)
  assert.equal((await update('x'.repeat(12001),first.version)).status,413)
  assert.equal((await update('Shorter turns.',first.version)).status,200)
  const saved=(await (await alice(url)).json()).selected
  assert.deepEqual(saved.casting,casting)
  assert.equal(saved.body,'Shorter turns.')
  assert.notEqual(saved.version,first.version)
  const second=await alice(paths[1]+'/template','PUT',{templateId})
  assert.equal((await second.json()).selected.body,initial.body)
})
