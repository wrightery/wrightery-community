import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApi,openOrganization} from '@wrightery/api'
import {fixture,client} from '@wrightery/api/testing'
import {runVideo,makeClip,subtitles} from '@wrightery/api/video-worker'

const shot={id:'one',seconds:5,visual:'Daylight on a quiet lake',voice:'',caption:'First light'}
const start={revision:0,title:'A day by the lake',brief:'Vertical, quiet.',shots:[shot]}
function setup(id:string=randomUUID()){
 const f=fixture()
 const org=f.organizationId, member=f.members[0].userId
 const balance=f.rows.get(org)!
 Object.assign(balance,{creditBalance:100000,_etag:'initial'})
 const queue:string[]=[], files=new Map<string,Buffer>()
 const api=createApi(openOrganization(org,f.db))
 const [alice,bob]=f.members.map(m=>client(api,m.token))
 const path='/v1/works/'+id+'/video'
 f.db.sourceFiles={render:async (id:string)=>{queue.push(id)},read:async(k:string)=>files.get(k),
   put:async(k:string,b:Buffer)=>{files.set(k,b)},readUrl:async(k:string)=>'preview:'+k} as unknown as typeof f.db.sourceFiles
 Object.assign(f.db.data.items,{batch:async ([create,replace]:any[])=>{
   if(f.rows.get(id)?._etag!==replace.ifMatch)return {result:[{statusCode:412}]}
   await f.db.data.items.create(create.resourceBody)
   await f.db.data.item(id,org).replace(replace.resourceBody)
   return {result:[{statusCode:201},{statusCode:200}]}
 }})
 const render=async()=>{
   const {model,limit,cuts}=await (await alice(path)).json()
   return alice(path+'/render','POST',{model,limit,revision:cuts.at(-1).revision})
 }
 let paid=0
 const run=(index:number,actor=member,organization=org)=>runVideo(f.db.data,f.db.sourceFiles!,organization,actor,queue[index],
  new AbortController().signal,async()=>{paid++;return Buffer.from('media')},async(shots,load)=>{
   assert.equal((await load(0)).toString(),'media');return Buffer.from('assembled')})
 return {f,org,id,member,alice,bob,path,balance,queue,files,render,run,count:()=>paid}
}

test('existing video GUIDs still open for their owner only',async()=>{
 const {alice,bob,path}=setup('706b0006-1234-8abc-8000-123456789abc')
 assert.ok((await alice(path,'PUT',start)).ok)
 assert.equal((await alice(path)).status,200)
 assert.equal((await bob(path)).status,404)
})

test('changing the time allowed for speech requires a new voiced clip',async()=>{
 const {alice,path,render,run}=setup()
 const spoken={...shot,voice:'Morning.'}
 await alice(path,'PUT',{...start,shots:[spoken]})
 await render()
 assert.equal(await run(0),true)
 await alice(path,'PUT',{...start,revision:1,shots:[{...spoken,seconds:3}]})
 assert.equal((await (await alice(path)).json()).newClips,1)
})

test('video revisions, permissions, source ownership and valid shot lengths',async()=>{
 const {f,alice,bob,path,org}=setup()
 assert.equal((await alice(path,'PUT',start)).status,200)
 assert.equal((await bob(path)).status,404)
 assert.equal((await bob(path,'PUT',start)).status,404)
 assert.equal((await alice(path,'PUT',start)).status,409)
 assert.equal((await alice(path,'PUT',{...start,revision:1,shots:[shot,shot]})).status,400)
 assert.equal((await alice(path,'PUT',{...start,revision:1,shots:[{...shot,seconds:0}]})).status,400)
 assert.equal((await alice(path,'PUT',{...start,revision:1,sourceId:randomUUID()})).status,400)
 assert.equal((await alice(path+'/render','POST',{limit:0,revision:1})).status,409)
 const other=fixture()
 const otherApi=client(createApi(openOrganization(other.organizationId,other.db)),other.members[0].token)
 assert.notEqual(org,other.organizationId)
 assert.equal((await otherApi(path)).status,404)
 assert.equal((await client(createApi(openOrganization(org,f.db)),f.orgKey.token)(path)).status,404)
})

test('one render and debit, no second charge for a trim or caption, only changed visuals regenerate',async()=>{
 const {alice,f,path,balance,queue,run,count,render}=setup()
 await alice(path,'PUT',start)
 const first=await render()
 assert.equal(first.status,202)
 assert.equal((await render()).status,202)
 assert.equal(queue.length,1)
 assert.equal(await run(0,f.members[1].userId),false)
 assert.equal(await run(0,f.members[0].userId,randomUUID()),false)
 assert.equal(count(),0)
 assert.equal(await run(0),true)
 assert.equal(await run(0),true)
 assert.equal(count(),1)
 const after=Number(balanceOf(f))
 assert.ok(after<100000)
 const cut={...start,revision:1,shots:[{...shot,seconds:3,caption:'Sunrise'}]}
 await alice(path,'PUT',cut)
 const preview=await (await alice(path)).json()
 assert.equal(preview.limit,0)
 assert.equal(preview.renderedRevision,1)
 assert.equal((await render()).status,202)
 assert.equal(await run(1),true)
 assert.equal(count(),1)
 assert.equal(balanceOf(f),after)
 await alice(path,'PUT',{...cut,revision:2,shots:[shot,{...shot,id:'two',visual:'A boat'}]})
 assert.equal((await (await alice(path)).json()).newClips,1)
 await render()
 assert.equal(await run(2),true)
 assert.equal(count(),2)
 assert.ok(Number(balanceOf(f))<after)
})
test('one invoice counts only generated clips, including on settlement replay',async()=>{
 const {alice,f,path,queue,render,run,count}=setup()
 await alice(path,'PUT',{...start,shots:[shot,{...shot,id:'two',visual:'A boat'},{...shot,id:'copy'}]})
 assert.equal((await render()).status,202)
 assert.equal(await run(0),true)
 assert.equal(await run(0),true)
 assert.equal(count(),2)
 const job=f.rows.get(queue[0])!
 const rows=[...f.rows.values()].filter(row=>row.entityName==='CreditUsage' && row.ownerId===queue[0])
 assert.equal(rows.length,1)
 const bill=rows[0]
 assert.equal(bill.actorUserId,f.members[0].userId)
 assert.equal(bill.organizationId,f.organizationId)
 assert.deepEqual(bill.breakdown,[{service:9,model:job.model,gateway:2,calls:2,
   seconds:2*Number(job.clipSeconds),usd:bill.usd,credits:bill.credits}])
 assert.equal(Number(balanceOf(f)),100000-Number(bill.credits))
})
function balanceOf(f:ReturnType<typeof fixture>){return f.rows.get(f.organizationId)?.creditBalance}

test('refuses an untrusted polling URL before any second provider call',async()=>{
 let calls=0
 await assert.rejects(makeClip('test','bytedance/seedance-2.0',shot,new AbortController().signal,async()=>{
   calls++;return Response.json({id:'x',polling_url:'https://example.org/invalid'})
 }),/Unexpected provider link/)
 assert.equal(calls,1)
})
test('only an approved crew can propose changes, with reference data and unmodified saved draft until Apply',async t=>{
  const {f,org,member,files,path,alice,bob}=setup()
  const agentId=randomUUID(),teamId=randomUUID(),src=randomUUID()
  const env={VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'}
  for(const [name,value] of Object.entries(env)){
    const previous=process.env[name];process.env[name]=value
    t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
  }
  const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
  const crew={...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1}
  f.rows.set(teamId,crew)
  f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org','other.org']}})
  f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Test direction',defaultModel:'@default:standard'})
  f.rows.set(src,{...scope,id:src,createdBy:member,ownedBy:member,entityName:'Source',sourceVersion:1,
    videoVersion:1,jobId:'source',videoReady:1,url:'https://www.youtube.com/watch?v=abcdefghijk',status:1})
  files.set(org+'/sources/'+src+'/video-dna.json',Buffer.from(JSON.stringify({taskId:'source',dna:{summary:'Timed visual evidence'}})))
  const reused=await alice('/sources','POST',{kind:'video',authorized:true,reuse:1,url:'https://youtu.be/abcdefghijk'})
  assert.equal((await reused.json()).source?.id,src)
  assert.equal((await alice(path,'PUT',{...start,sourceId:src})).status,200)
  let calls=0
  f.db.gateway={url:'https://router.example/v1',key:'router'}
  f.db.fetch=async(_,init)=>{
    calls++
    if(calls===1)assert.match(String(init?.body),/Timed visual evidence/)
    else {
      assert.match(String(init?.body),/Target exactly 30 seconds/)
      assert.match(String(init?.body),/playable action/)
      assert.match(String(init?.body),/fast cuts at 2s/)
      assert.doesNotMatch(String(init?.body),/Timed visual evidence|SECRET TRANSCRIPT/)
    }
    return Response.json({choices:[{message:{content:JSON.stringify({summary:'Shorter',continuity:'Blue cabin in fog',shots:[{...shot,seconds:2}]})}}],usage:{cost:0.001}})
  }
  const request={messages:[{role:'user',content:'Shorten the first shot'}],agentId}
  const ask=()=>alice(path+'/chat','POST',request)
  assert.equal((await bob(path+'/chat','POST',request)).status,404)
  crew.webSites.push('other.org')
  assert.equal((await ask()).status,404)
  crew.webSites.pop()
  assert.equal((await alice(path+'/chat','POST',{...request,agentId:randomUUID()})).status,404)
  assert.equal(calls,0)
  const response=await ask(), text=await response.text()
  assert.equal(response.status,200,text)
  const prop=text.match(/Edit #([0-9a-f-]{36})/)?.[1]
  assert.ok(prop,text)
  assert.equal((await (await alice(path+'/'+prop)).json()).shots[0].seconds,2)
  assert.equal((await bob(path+'/'+prop)).status,404)
  assert.equal((await (await alice(path)).json()).cuts[0].shots[0].seconds,5)
  assert.equal(calls,1)
  const edit=await (await alice(path+'/'+prop)).json()
  assert.equal(edit.continuity,'Blue cabin in fog')
  files.set(org+'/sources/'+src+'/video-dna.json',Buffer.from(JSON.stringify({taskId:'source',dna:{
    summary:'Timed visual evidence',transcript:'SECRET TRANSCRIPT',visualStyle:{pacing:'fast cuts at 2s'}}})))
  assert.equal((await alice(path,'PUT',{...start,revision:1,sourceId:src,direction:{type:3,duration:2,inspiration:2}})).status,200)
  assert.equal((await ask()).status,200)
  assert.equal(calls,2)
})


test('the idea works without a sample, choices use numbers and review catches timing problems',async()=>{
 const {alice,path}=setup()
 for(const direction of [{type:'3'},{pace:9},{mood:null},{duration:-1},{sound:1.5},{format:3},{language:5},{audience:'a'.repeat(161)}]){
   assert.equal((await alice(path,'PUT',{...start,direction})).status,400)
 }
 const direction={type:1,format:1,duration:1,audience:'Gardeners',language:'中文',continuity:'Brass robot'}
 const s={...shot,seconds:1,caption:'需要更多时间才能读完这段字幕',voice:'This is too long for a single second.'}
 assert.equal((await alice(path,'PUT',{...start,shots:[{...s,camera:'1'}]})).status,400)
 assert.equal((await alice(path,'PUT',{...start,direction,shots:[s]})).status,200)
 const data=await (await alice(path)).json()
 assert.deepEqual(data.cuts[0].direction,direction)
 assert.equal(data.options.type[3].label,'Game trailer')
 assert.equal(data.review.length,3)
})

test('provider receives a single shot, format, camera, language and continuity with supported duration',async()=>{
 let sent: {aspect_ratio:string;duration:number;resolution:string;generate_audio:boolean;prompt:string}|undefined
 await assert.rejects(makeClip('test','google/veo-3.1',{...shot,framing:3,camera:2,voice:'欢迎'},new AbortController().signal,async(_,init)=>{
   sent=JSON.parse(String(init?.body))
   return Response.json({}, {status:400})
 },{type:2,format:1,language:'Mandarin',continuity:'Blue cabin in fog'}),/refused/)
 assert.ok(sent)
 assert.equal(sent.aspect_ratio,'16:9')
 assert.equal(sent.duration,6)
 assert.equal(sent.resolution,'720p')
 assert.equal(sent.generate_audio,true)
 for(const word of ['Stylized 3D','Close-up','Slow push in','Blue cabin in fog','Mandarin'])assert.ok(sent.prompt.includes(word))
})

test('a model without the requested format or speech cannot queue or debit, and Veo bills the quoted six seconds',async()=>{
 const {alice,path,f,org,queue,render,run}=setup()
 const select=(video:string)=>f.rows.set('model-settings',{id:'model-settings',partitionKey:org,entityName:'Setting',entityType:'ModelSettings',models:{video}})
 await alice(path,'PUT',{...start,shots:[{...shot,voice:'Good morning.'}]})
 select('minimax/hailuo-2.3')
 assert.match((await (await alice(path)).json()).issue,/16:9/)
 assert.equal((await render()).status,422)
 select('runway/gen-4.5')
 assert.match((await (await alice(path)).json()).issue,/speech/)
 assert.equal((await render()).status,422)
 assert.equal(queue.length,0)
 assert.equal(balanceOf(f),100000)
 select('google/veo-3.1')
 const quote=await (await alice(path)).json()
 assert.equal(quote.clipSeconds,6)
 assert.equal((await render()).status,202)
 assert.equal(await run(0),true)
 assert.equal(balanceOf(f),100000-quote.limit)
})

test('changing camera regenerates the shot, changing creative notes alone leaves the clip cached',async()=>{
 const {alice,path,render,run}=setup()
 await alice(path,'PUT',start)
 await render()
 await run(0)
 for(const [i,direction] of [{audience:'Teachers',pace:1},{format:2},{continuity:'A birch tree'},{}].entries()){
   const shots=i===3?[{...shot,camera:1}]:[shot]
   assert.equal((await alice(path,'PUT',{...start,shots,direction,revision:i+1})).status,200)
   assert.equal((await (await alice(path)).json()).newClips,i===0?0:1)
 }
})

test('long captions are paged, bounded by the actual trim and treated as text',()=>{
 const srt=subtitles('湖'.repeat(34),3)
 assert.match(srt,/00:00:00,000 --> 00:00:01,500/)
 assert.match(srt,/00:00:01,500 --> 00:00:03,000/)
 assert.deepEqual(srt.split('\n').filter(s=>s.startsWith('湖')).map(s=>s.length),[16,16,2])
 assert.doesNotMatch(subtitles('<b>{hello}</b>',1).split('\n').at(-1)!,/[{}<>]/)
})

function savedSection(ctx:ReturnType<typeof setup>,owner=ctx.member){
 const {f,org}=ctx, workId=randomUUID(), renderId=randomUUID()
 const scope={partitionKey:org,organizationId:org,createdBy:owner,ownedBy:owner}
 f.rows.set(workId,{...scope,id:workId,entityName:'Context',entityType:'Video',draftVersion:1,renderId,updatedAt:'2026-12-27'})
 const shots=Array.from({length:12},(_,i)=>({...shot,id:'s'+i,visual:'Walk to the red door '+i}))
 f.rows.set(renderId,{...scope,id:renderId,entityName:'VideoRender',workId,status:1,cut:{...start,revision:1,shots}})
 return {workId,part:{renderId,label:start.title,start:0,end:60,length:60}}
}

test('library only shows finished videos in scope, validates ranges and never reserves generation credits for a join',async()=>{
 const ctx=setup(),{alice,bob,path,f,render,queue}=ctx
 const {part,workId}=savedSection(ctx)
 const other=savedSection(ctx,f.members[1].userId)
 await alice(path,'PUT',{...start,shots:[]})
 const library=await (await alice(path+'/library')).json()
 assert.equal(library.videos.length,1)
 assert.deepEqual(library.videos[0].parts,[part])
 assert.equal((await bob(path+'/library')).status,404)
 const save=(parts:unknown[])=>alice(path,'PUT',{...start,shots:[],revision:1,direction:{duration:6},parts})
 assert.equal((await save([other.part])).status,409)
 for(const value of [{end:61},{start:-1},{sound:true},{label:''},{start:60},{fade:2},{url:'https://example.com'}]){
   assert.equal((await save([{...part,...value}])).status,400)
 }
 assert.equal((await save([{...part,length:59,end:59}])).status,409)
 assert.equal((await save(Array(11).fill(part))).status,400)
 assert.equal((await save(Array(31).fill({...part,end:1}))).status,400)
 assert.equal((await save([part,{...part,start:5,sound:-1},{...part,end:40,fade:1}])).status,200)
 const data=await (await alice(path)).json()
 assert.equal(data.duration,155)
 assert.equal(data.targetSeconds,180)
 assert.equal(data.newClips,0)
 assert.equal(data.limit,0)
 assert.equal((await render()).status,202)
 assert.equal(queue.length,1)
 assert.equal(balanceOf(f),100000)
 // Revoke the work after queueing. The worker must recheck before reading any media.
 f.rows.get(workId)!.garbageBinAt='2026-12-28'
 assert.equal(await ctx.run(0),false)
 assert.equal(f.rows.get(queue[0])!.status,-1)
 assert.equal(ctx.count(),0)
})

test('a finished first section plus new shots only quotes new footage and preserves the original revision',async()=>{
 const ctx=setup(),{alice,path,render,run,count}=ctx
 await alice(path,'PUT',{...start,chapter:'Morning'})
 await render()
 assert.equal(await run(0),true)
 const {readyParts}=await (await alice(path)).json()
 assert.equal(readyParts[0].label,'Morning')
 await alice(path,'PUT',{...start,revision:1,parts:readyParts,shots:[{...shot,visual:'Sunset'}]})
 const next=await (await alice(path)).json()
 assert.equal(next.duration,10)
 assert.equal(next.newClips,1)
 assert.equal(next.cuts[0].shots[0].visual,shot.visual)
 assert.equal(count(),1)
})

test('timeline proposals can remove a middle interval and preserve remaining sections without exposing render ids',async t=>{
 const ctx=setup(),{alice,f,path,org}=ctx
 const {part}=savedSection(ctx)
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Help beginners',defaultModel:'@default:standard'})
 await alice(path,'PUT',{...start,parts:[part,part],shots:[],direction:{duration:6}})
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 let invalid=false
 f.db.fetch=async(_,init)=>{
   const body=String(init?.body)
   assert.ok(!body.includes(part.renderId))
   assert.match(body,/1:00–2:00/)
   assert.match(body,/Walk to the red door/)
   assert.match(body,/Target exactly 60 seconds/)
   const parts=invalid?[{part:3}]:[{part:1},{part:2,end:15},{part:2,start:18}]
   return Response.json({choices:[{message:{content:JSON.stringify({summary:'I kept both sides of the pause.',parts})}}],usage:{cost:0.001}})
 }
 const ask=async()=>await (await alice(path+'/chat','POST',{messages:[{role:'user',content:'Cut the pause from 1:15 to 1:18'}],agentId})).text()
 const text=await ask()
 assert.match(text,/2:00 → 1:57/)
 const proposal=text.match(/Edit #([0-9a-f-]{36})/)![1]
 const result=await (await alice(path+'/'+proposal)).json()
 assert.deepEqual(result.parts,[part,{...part,end:15},{...part,start:18}])
 assert.equal((await (await alice(path)).json()).duration,120)
 invalid=true
 assert.doesNotMatch(await ask(),/Edit #|I kept both/)
})

test('ten one-minute sections produce one synchronized movie without another provider call', {
 skip:process.env.VIDEO_FFMPEG_TEST!=='1',timeout:300_000
},async t=>{
 const {mkdtemp,readFile,rm,copyFile}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const {promisify}=await import('node:util')
 const {execFile}=await import('node:child_process')
 const run=promisify(execFile)
 const dir=await mkdtemp(join(tmpdir(),'video-test-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const source=join(dir,'minute.mp4'),file=join(dir,'combined.mp4')
 await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=320x180:r=30:d=60',
   '-f','lavfi','-i','sine=frequency=660:duration=60','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',source])
 const ctx=setup(),{alice,org,member,f,path,render,queue}=ctx
 const {part}=savedSection(ctx)
 const files={...f.db.sourceFiles!,read:async (key:string)=>{
   assert.ok(key.endsWith(part.renderId+'.mp4'))
   return readFile(source)
 },putVideo:async (_key:string,name:string)=>copyFile(name,file)}
 const parts=Array.from({length:10},(_,i)=>({...part,sound:i%2?1:-1,fade:i%2?1:-1}))
 assert.equal((await alice(path,'PUT',{...start,shots:[],parts,direction:{format:1,duration:8}})).status,200)
 assert.equal((await render()).status,202)
 assert.ok(await runVideo(f.db.data,files,org,member,queue[0],t.signal,async()=>assert.fail('Unexpected video generation')))
 assert.equal(f.rows.get(queue[0])!.joined,10)
 assert.equal(balanceOf(f),100000)
 const {stdout}=await run('ffprobe',['-v','error','-show_entries','stream=codec_name,duration,nb_frames','-of','json',file])
 const {streams}=JSON.parse(stdout)
 assert.equal(Number(streams[0].nb_frames),18000)
 assert.equal(streams.length,2)
 for(const s of streams)assert.ok(Math.abs(Number(s.duration)-600)<0.04)
 const {stderr}=await run('ffmpeg',['-hide_banner','-i',file,'-vn','-af','silencedetect=noise=-55dB:d=2','-f','null','-'])
 const boundaries=[...stderr.matchAll(/silence_(?:start|end): ([\d.]+)/g)].map(m=>Math.round(Number(m[1])))
 assert.deepEqual(boundaries,Array.from({length:10},(_,i)=>60*i))
})

test('a video edit shows readable fields before the complete proposal and never offers the raw JSON', {timeout:3000},async()=>{
 const {streamVideoReply}=await import('../packages/api/dist/video-chat.js')
 let send!:(event:object)=>void, close!:()=>void
 let saved=0
 const response=streamVideoReply(new Response(new ReadableStream({start(out){
   send=event=>out.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'))
   close=()=>out.close()
 }})),async reply=>{saved++;reply.text=JSON.parse(reply.text).summary+'\n\nEdit #test'})
 const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader()
 const first='{"summary":"Trim the'
 send({type:'delta',delta:first})
 const part=JSON.parse((await reader.read()).value!)
 assert.equal(part.delta,'Trim the')
 assert.equal(saved,0)
 const second=' opening","remove":[0]}'
 send({type:'delta',delta:second})
 send({type:'reply',text:first+second})
 send({type:'done'})
 close()
 assert.equal(JSON.parse((await reader.read()).value!).delta,' opening')
 assert.equal(JSON.parse((await reader.read()).value!).text,'Trim the opening\n\nEdit #test')
 assert.equal(saved,1)
 assert.equal(JSON.parse((await reader.read()).value!).type,'done')
})

test('a complete vertical short survives the writer, proposal, Apply and worker at three minutes',async t=>{
 const {f,org,path,alice,render,run,count}=setup()
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Help beginners',webSearch:1,defaultModel:'@default:standard'})
 const direction={shortForm:1,duration:6,format:0,sound:1}
 const shots=Array.from({length:36},(_,i)=>({...shot,id:'s'+i,voice:'A new morning.',visual:'Scene '+i+' over the lake. '+ 'Blue sky. '.repeat(24).trim()}))
 for(const invalid of [{...direction,duration:7},{...direction,format:1},{...direction,shortForm:2}]){
   assert.equal((await alice(path,'PUT',{...start,direction:invalid})).status,400)
 }
 assert.equal((await alice(path,'PUT',{...start,direction})).status,200)
 const ask=()=>alice(path+'/chat','POST',{messages:[{role:'user',content:'I need better information, and easy to understand transcript, longer video'}],agentId})
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 const call={id:'web',type:'function',function:{name:'web_search',arguments:'{"query":"public data"}'}}
 const response=(message:object)=>Response.json({choices:[{message}],usage:{cost:0.001}})
 let parallel,requested
 f.db.fetch=async(_,init)=>{
   const body=JSON.parse(String(init?.body))
   requested=body.messages[1].content
   parallel=body.parallel_tool_calls
   return response({tool_calls:[call,{...call,function:{name:'unexpected'}}]})
 }
 const refused=await ask()
 assert.equal(refused.status,503)
 assert.equal((await refused.json()).error,'invalid-tool-call')
 assert.equal(parallel,false)
 assert.match(String(requested),/Target exactly 180 seconds/)
 assert.doesNotMatch(String(requested),/next section|12 shots/)
 assert.equal(balanceOf(f),100000)
 const clear=()=>{
   assert.equal(f.rows.get(org)?.creditReservations,undefined)
   assert.equal(balanceOf(f),100000)
 }
 clear()
 let n=0
 f.db.fetch=async()=>++n===1?response({tool_calls:[call]}):response({content:'No supporting sources'})
 const failed=await ask()
 assert.equal(failed.status,503)
 assert.equal((await failed.json()).error,'search-unavailable')
 clear()
 f.db.fetch=async()=>response({content:JSON.stringify({summary:'Bad timing',shots:[{...shot,seconds:6}]})})
 assert.doesNotMatch(await (await ask()).text(),/Edit #/)
 clear()
 const lookup=()=>Response.json({choices:[{finish_reason:'stop',message:{content:'Public evidence',annotations:[
   {type:'url_citation',url_citation:{url:'https://example.org/test'}}]}}],usage:{cost:0.002,server_tool_use:{web_search_requests:1}}})
 n=0
 f.db.fetch=async()=>++n===1?response({tool_calls:[call]}):n===2?lookup():new Response(null,{status:503})
 assert.equal((await ask()).status,503)
 clear()
 n=0
 f.db.fetch=async()=>++n===1?response({tool_calls:[call,call]}):n===2?lookup():response({content:JSON.stringify({summary:'A full story',shots})})
 const events=(await (await ask()).text()).trim().split('\n').map(s=>JSON.parse(s))
 const text=events.find(e=>e.type==='reply').text
 assert.equal(n,3)
 assert.ok(text.length<=8000)
 assert.match(text,/3:00/)
 assert.equal(balanceOf(f),99996)
 assert.equal(f.rows.get(org)?.creditReservations,undefined)
 const proposal=text.match(/Edit #([0-9a-f-]{36})/)![1]
 const draft=await (await alice(path+'/'+proposal)).json()
 assert.deepEqual(draft.shots,shots)
 assert.equal((await (await alice(path)).json()).duration,5)
 const update={...start,revision:1,direction,shots}
 assert.equal((await alice(path,'PUT',{...update,direction:undefined})).status,400)
 assert.equal((await alice(path,'PUT',{...update,shots:[...shots,shot]})).status,400)
 assert.equal((await alice(path,'PUT',{...update,parts:[{renderId:randomUUID(),start:0,end:1,label:'Extra',length:1}]})).status,400)
 assert.equal((await alice(path,'PUT',update)).status,200)
 assert.equal((await (await alice(path)).json()).duration,180)
 assert.equal((await render()).status,202)
 assert.ok(await run(0))
 assert.equal(count(),36)
})
