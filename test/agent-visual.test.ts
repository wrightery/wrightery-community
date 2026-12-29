import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createApi,openOrganization} from '@wrightery/api'
import {fixture,client} from '@wrightery/api/testing'
import {runVisual,generateVisual} from '@wrightery/api/video-worker'

function setup(){
 const f=fixture(),org=f.organizationId,member=f.members[0].userId
 const queue:string[]=[], files=new Map<string,Buffer>()
 Object.assign(f.rows.get(org)!,{creditBalance:100000,_etag:'initial'})
 const [alice,bob]=f.members.map(m=>client(createApi(openOrganization(org,f.db,()=> 'writing')),m.token))
 Object.assign(f.db,{publicFiles:{readPortrait:async()=>Buffer.from([255,216,255,217])},
   sourceFiles:{visual:async (id:string)=>{queue.push(id)},read:async(k:string)=>files.get(k),
   remove:async(k:string)=>files.delete(k),put:async(k:string,b:Buffer)=>{files.set(k,b)}}})
 Object.assign(f.db.data.items,{batch:async ([create,replace]:any[])=>{
   if(f.rows.get(replace.id)?._etag!==replace.ifMatch)return {result:[{statusCode:412}]}
   await f.db.data.items.create(create.resourceBody)
   await f.db.data.item(replace.id,org).replace(replace.resourceBody)
   return {result:[{statusCode:201},{statusCode:200}]}
 }})

 let calls=0
 const run=(id:string,fail=false)=>runVisual(f.db.data,f.db.sourceFiles!,org,member,id,new AbortController().signal,async(prompt,photo)=>{
   calls++
   if(fail)throw Error('refused')
   assert.equal(!!photo,prompt==='Sheet')
   return {bytes:Buffer.from('private'),cost:0.1}
 })
 return {alice,bob,run,org,files,queue,calls:()=>calls,f}
}
test('owner previews privately, attaches a sheet only to its source and clears it on replacement',async()=>{
 const {alice,bob,run,org,files,queue,calls,f}=setup()
 const {agent}=await (await alice('/v1/agents','POST',{name:'Maya',age:37})).json()
 assert.equal(agent.age,37)
 const path='/v1/agents/'+agent.id, endpoint=path+'/visuals'
 const {model,limit}=await (await alice(endpoint)).json()
 const request=(entityType:string,avatar?:string)=>alice(endpoint,'POST',{model,limit,entityType,prompt:entityType,...(avatar?{avatar}:{})})
 assert.equal((await bob(endpoint)).status,404)
 assert.equal((await alice(path,'PUT',{age:0})).status,400)
 assert.equal((await request('Sheet')).status,409)
 assert.equal((await request('Portrait')).status,202)
 assert.equal((await request('Portrait')).status,409)
 assert.equal(queue.length,1)
 const id=queue[0]
 assert.equal((await alice(endpoint+'?image='+id)).status,404)
 assert.ok(await run(id))
 assert.ok(await run(id))
 assert.equal(calls(),1)
 assert.equal(f.rows.get(id)?.prompt,undefined)
 assert.equal((await bob(endpoint+'?image='+id)).status,404)
 assert.equal(await (await alice(endpoint+'?image='+id)).text(),'private')
 assert.equal((await alice(path,'PUT',{sheetId:id})).status,400)
 const avatar='https://example.com/'+org+'/portraits/12345678-1234-4567-8123-123456789abc/avatar/'+agent.id+'.jpeg?v=1'
 assert.equal((await alice(path,'PUT',{avatar})).status,200)
 assert.equal((await request('Sheet',avatar+'2')).status,409)
 assert.equal((await request('Sheet',avatar)).status,202)
 const sheetId=queue[1]
 assert.ok(await run(sheetId))
 assert.ok(![...files.keys()].some(k=>k.endsWith('.jpeg')))
 assert.equal((await (await alice(path,'PUT',{sheetId})).json()).agent.sheetId,sheetId)
 assert.equal((await (await alice(path,'PUT',{avatar:avatar+'2',age:null})).json()).agent.sheetId,undefined)
 assert.equal((await alice(endpoint+'?image='+sheetId)).status,404)
 assert.equal((await request('Portrait')).status,202)
 const before=f.rows.get(org)?.creditBalance as number
 assert.equal(await run(queue[2],true),false)
 assert.equal(f.rows.get(org)?.creditBalance,before+limit)
 assert.equal(f.rows.get(queue[2])?.status,-1)
})
test('sheet requests carry only the saved jpeg as a reference',async()=>{
 const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(32)])
 const result=await generateVisual('test','Sheet',Buffer.from('jpg'),new AbortController().signal,async(url,init)=>{
   assert.equal(url,'https://openrouter.ai/api/v1/images')
   const body=JSON.parse(String(init?.body))
   assert.equal(body.aspect_ratio,'3:2')
   assert.equal(body.input_references[0].image_url.url,'data:image/jpeg;base64,anBn')
   return Response.json({usage:{cost:1},data:[{b64_json:bytes.toString('base64')}]})
 })
 assert.equal(result.cost,0.5)
 assert.deepEqual(result.bytes,bytes)
})

test('readPortrait keeps the exact length of a small Azure JPEG',async(t)=>{
 const {Readable}=await import('node:stream')
 const {publicStorage}=await import('../packages/api/dist/public-storage.js')
 const {ContainerClient}=await import(new URL('../packages/api/node_modules/@azure/storage-blob/dist/esm/index.js',import.meta.url).href)
 const jpeg=Buffer.from([255,216,255,217])
 t.mock.method(ContainerClient.prototype,'getBlobClient',()=>({
   download:async(offset:number,count:number)=>{
     assert.equal(offset,0)
     assert.equal(count,2097153)
     return {readableStreamBody:Readable.from([jpeg.subarray(0,2),jpeg.subarray(2)])}
   }
 }))
 const storage=publicStorage({STORAGE_URI:'https://exampledev.blob.core.windows.net',STORAGE_KEY:'test',
   STORAGE_PUBLIC_CONTAINER:'public',WRIGHTERY_PROFILE:'development'})
 assert.deepEqual(await storage!.readPortrait('fixture.jpeg'),jpeg)
})

test('keep the identity first, use a second style input privately and save an illustration separately',async()=>{
 const {alice,org,queue,files,f}=setup()
 const {agent}=await (await alice('/v1/agents','POST',{name:'Presenter'})).json()
 const path='/v1/agents/'+agent.id,endpoint=path+'/visuals'
 const {model,limit}=await (await alice(endpoint)).json()
 const avatar='https://example.com/'+org+'/avatar/'+agent.id+'.jpeg?v=1'
 const style=Buffer.from([255,216,255,1,255,217])
 const request={model,limit,avatar,entityType:'Illustration',prompt:'Keep the same hair.',styleJpeg:style.toString('base64')}
 assert.equal((await alice(endpoint,'POST',request)).status,409)
 assert.equal((await alice(path,'PUT',{avatar})).status,200)
 assert.equal((await alice(endpoint,'POST',{...request,styleJpeg:'https://example.com/p.jpg'})).status,400)
 assert.equal((await alice(endpoint,'POST',request)).status,202)
 const id=queue[0]
 assert.equal(f.rows.get(id)?.styleJpeg,undefined)
 const ok=await runVisual(f.db.data,f.db.sourceFiles!,org,f.members[0].userId,id,new AbortController().signal,
   (prompt,photo,signal,type,second)=>generateVisual('test',prompt,photo,signal,async(_,init)=>{
     const body=JSON.parse(String(init?.body))
     assert.equal(body.aspect_ratio,'1:1')
     assert.deepEqual(body.input_references.map((v:any)=>v.image_url.url),[Buffer.from([255,216,255,217]),style].map(b=>'data:image/jpeg;base64,'+b.toString('base64')))
     const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(32)])
     return Response.json({usage:{cost:0.03},data:[{b64_json:bytes.toString('base64')}]})
   },type,second))
 assert.ok(ok)
 assert.ok(![...files.keys()].some(k=>k.endsWith('.jpeg')))
 assert.equal((await alice(path,'PUT',{sheetId:id})).status,400)
 const saved=(await (await alice(path,'PUT',{illustrationId:id})).json()).agent
 assert.equal(saved.illustrationId,id)
 assert.equal(saved.avatar,avatar)
 assert.equal((await (await alice(path,'PUT',{avatar:null})).json()).agent.illustrationId,undefined)
})
