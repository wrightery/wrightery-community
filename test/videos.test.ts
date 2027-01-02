import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApi,openOrganization} from '@wrightery/api'
import {fixture,client} from '@wrightery/api/testing'
import {runVideo,makeClip,subtitles} from '@wrightery/api/video-worker'

function pcm(label='sample'){
 const bytes=Buffer.alloc(12000)
 for(let i=0;i<bytes.length;i+=2)bytes.writeInt16LE(i%4?1000:-1000,i)
 bytes.write(label)
 bytes[label.length]=0
 return bytes
}
const shot={id:'one',seconds:5,visual:'Daylight on a quiet lake',voice:'',caption:'First light'}
const start={revision:0,title:'A day by the lake',brief:'Vertical, quiet.',shots:[shot]}
function setup(id:string=randomUUID()){
 const f=fixture()
 const org=f.organizationId, member=f.members[0].userId
 const balance=f.rows.get(org)!
 Object.assign(balance,{creditBalance:100000,_etag:'initial'})
 const queue:string[]=[], files=new Map<string,Buffer<ArrayBuffer>>()
 const api=createApi(openOrganization(org,f.db))
 const [alice,bob]=f.members.map(m=>client(api,m.token))
 const path='/v1/works/'+id+'/video'
 f.db.sourceFiles={render:async (id:string)=>{queue.push(id)},read:async(k:string)=>files.get(k),
   put:async(k:string,b:Buffer)=>{files.set(k,Buffer.from(b))},readUrl:async(k:string)=>'preview:'+k} as unknown as typeof f.db.sourceFiles
 Object.assign(f.db.data.items,{batch:async ([create,replace]:any[])=>{
   if(f.rows.get(id)?._etag!==replace.ifMatch)return {result:[{statusCode:412}]}
   await f.db.data.items.create(create.resourceBody)
   await f.db.data.item(id,org).replace(replace.resourceBody)
   return {result:[{statusCode:201},{statusCode:200}]}
 }})
 const render=async()=>{
   const {model,limit,cuts,narration,castToken}=await (await alice(path)).json()
   return alice(path+'/render','POST',{model,limit,voiceModel:narration?.model,castToken,revision:cuts.at(-1).revision})
 }
 let paid=0
 const run=(index:number,actor=member,organization=org)=>runVideo(f.db.data,f.db.sourceFiles!,organization,actor,queue[index],
  new AbortController().signal,async()=>{paid++;return Buffer.from('media')},async(shots,load)=>{
   assert.equal((await load(0)).toString(),'media');return Buffer.from('assembled')})
 return {f,org,id,member,alice,bob,path,balance,queue,files,render,run,count:()=>paid}
}

test('video style is private, supports deliberate blanks and can return to platform defaults',async()=>{
 const {alice,bob,path}=setup()
 const key='/v1/me/video-style'
 const read=async()=> (await alice(key)).json()
 const initial=await read()
 assert.equal(initial.instructions,null)
 const markdown=readFileSync(new URL('../packages/api/prompts/video-instructions.md',import.meta.url),'utf8').replace(/\r\n?/g,'\n').trim()
 assert.ok(markdown)
 assert.equal(initial.defaultInstructions,markdown)
 assert.match(markdown,/player show cast names under portraits/)
 assert.match(markdown,/speaker labels .* out of speech and captions/)
 assert.ok(initial.defaultInstructions.length <= 2000)
 assert.ok((await alice(key,'PUT',{instructions:initial.defaultInstructions})).ok)
 assert.equal((await read()).instructions,initial.defaultInstructions)
 assert.equal((await alice(key,'PUT',{instructions:'x'.repeat(2001)})).status,400)
 assert.equal((await alice(key,'PUT',{instructions:'My personal style'})).status,200)
 assert.equal((await (await bob(key)).json()).instructions,null)
 assert.equal((await alice(path,'PUT',{...start,direction:{onScreenText:1,sound:2}})).status,400)
 assert.ok((await alice(path,'PUT',{...start,direction:{instructions:'',onScreenText:1}})).ok)
 const view=await (await alice(path)).json()
 assert.equal(view.videoInstructions,'My personal style')
 assert.equal(view.cuts[0].direction.instructions,'')
 assert.ok((await alice(key,'PUT',{instructions:''})).ok)
 assert.equal((await read()).instructions,'')
 assert.ok((await alice(key,'PUT',{instructions:null})).ok)
 assert.deepEqual(await read(),initial)
})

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
 await assert.rejects(makeClip('test','meta/muse-video-2',shot,new AbortController().signal,async()=>{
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
  const cached=await alice('/sources?videoUrl='+encodeURIComponent('https://www.youtube.com/shorts/abcdefghijk'))
  assert.equal((await cached.json()).sources[0].id,src)
  const reused=await alice('/sources','POST',{kind:'video',authorized:true,reuse:1,url:'https://youtu.be/abcdefghijk'})
  assert.equal((await reused.json()).source?.id,src)
  assert.equal((await alice(path,'PUT',{...start,sourceId:src})).status,200)
  let calls=0
  f.db.gateway={url:'https://router.example/v1',key:'router'}
  f.db.fetch=async(_,init)=>{
    calls++
    const {messages}=JSON.parse(String(init?.body))
    assert.equal(messages[0].role,'system')
    assert.match(messages[0].content,/creator decides WHAT/)
    assert.match(messages[0].content,/exact assigned cast label in speaker/)
    assert.doesNotMatch(messages[0].content,/Timed visual evidence|SECRET TRANSCRIPT/)
    if(calls===1){
      assert.equal(messages.at(-1).content[1].image_url.url,request.photo)
      assert.match(messages[0].content,/finished solution/)
      assert.match(String(init?.body),/Timed visual evidence/)
      assert.match(String(init?.body),/reference speech language/)
      assert.doesNotMatch(String(init?.body),/Use the language of the brief/)
    }
    else {
      assert.match(String(init?.body),/Target exactly 30 seconds/)
      assert.match(String(init?.body),/playable action/)
      assert.match(String(init?.body),/fast cuts at 2s/)
      assert.doesNotMatch(String(init?.body),/Timed visual evidence|SECRET TRANSCRIPT/)
    }
    return Response.json({choices:[{message:{content:JSON.stringify({summary:'Shorter',continuity:'Blue cabin in fog',shots:[{...shot,seconds:2}]})}}],usage:{cost:0.001}})
  }
  const request={messages:[{role:'user',content:'Shorten the first shot'}],agentId,photo:'data:image/jpeg;base64,/9j/4AAA/9k='}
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
  const bad=await alice(path+'/chat','POST',{...request,shortForm:1,planning:{mode:'chat',brief:'new',duration:'',revision:'2',sourceId:randomUUID(),inspiration:'',language:''}})
  assert.equal(bad.status,409)
  assert.equal(calls,2)
})

test('full style preserves the end of long videos and explicit options stay narrow',async()=>{
  const {directionText,reference,referenceGuide}=await import('../packages/api/dist/video-direction.js')
  const dna={timeline:Array.from({length:75},(_,i)=>({at:String(i),observation:'result '+i})),visualStyle:{medium:'3D',pacing:'fast'},audio:{speech:'solo'},transcript:'sample'}
  assert.equal(reference(dna)?.outcome,'result 74')
  assert.equal(reference(dna)?.timeline?.at(-1).observation,'result 74')
  assert.deepEqual(reference(dna,3),{visualStyle:dna.visualStyle})
  assert.equal(reference(dna,2)?.audio,undefined)
  assert.match(referenceGuide(),/ask what the creator wants to make and wait/)
  assert.match(directionText({language:'Spanish'},0,'',10,true),/Output language: Spanish/)
  assert.doesNotMatch(directionText({},0,'',10,true),/Draft the transcript first/)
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
 await assert.rejects(makeClip('test','bytedance/seedance-2.6',{...shot,framing:3,camera:2,voice:'欢迎'},new AbortController().signal,async(_,init)=>{
   sent=JSON.parse(String(init?.body))
   return Response.json({}, {status:400})
 },{type:2,format:1,language:'Mandarin',continuity:'Blue cabin in fog'}),/refused/)
 assert.ok(sent)
 assert.equal(sent.aspect_ratio,'16:9')
 assert.equal(sent.duration,5)
 assert.equal(sent.resolution,'720p')
 assert.equal(sent.generate_audio,true)
 for(const word of ['Stylized 3D','Close-up','Slow push in','Blue cabin in fog','Mandarin'])assert.ok(sent.prompt.includes(word))
})

test('retired defaults fall back to the catalog default, Mischief 2, and unsupported formats cannot queue or debit',async()=>{
 const {alice,path,f,org,queue,render,run}=setup()
 const select=(video:string)=>f.rows.set('model-settings',{id:'model-settings',partitionKey:org,entityName:'Setting',entityType:'ModelSettings',models:{video}})
 await alice(path,'PUT',{...start,direction:{format:2},shots:[{...shot,voice:'Good morning.'}]})
 select('tbc/mischief-2')
 assert.match((await (await alice(path)).json()).issue,/16:9/)
 assert.equal((await render()).status,422)
 assert.equal(queue.length,0)
 assert.equal(balanceOf(f),100000)
 await alice(path,'PUT',{...start,revision:1,direction:{format:1},shots:[{...shot,voice:'Good morning.'}]})
 select('bytedance/seedance-2.0')
 const quote=await (await alice(path)).json()
 assert.equal(quote.model,'tbc/mischief-2')
 assert.equal(quote.limit,100)
 assert.equal(quote.clipSeconds,5)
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
 const first='{"title":"Winter","summary":"Trim the'
 send({type:'delta',delta:first})
 const part=JSON.parse((await reader.read()).value!)
 assert.equal(part.delta,'Winter\n\nTrim the')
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

test('a researched idea keeps pasted evidence, offers title and brief, and waits for Apply before the team uses it',async t=>{
 const {f,org,path,alice,queue}=setup()
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_STUDIO_ENABLED:'1',VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Check sources',webSearch:1,defaultModel:'@default:standard'})
 const base={revision:0,title:'Untitled video',brief:'',shots:[],direction:{shortForm:1,duration:2,format:0,sound:1}}
 assert.equal((await alice(path,'PUT',base)).status,200)
 const material='Propose a film. '+'A'.repeat(3700)+' Check the oxygen below the ice. '+'B'.repeat(4100)
 const title='Where do fish breathe in winter?',brief='Start below the ice. Show the oxygen reading and explain its limits.'
 const ask=async(content:string)=> {
   const result=await alice(path+'/chat','POST',{agentId,messages:[{role:'user',content}],planning:{mode:'chat'}})
   assert.equal(result.status,200)
   return (await result.text()).trim().split('\n').map(line=>JSON.parse(line)).find(e=>e.type==='reply').text
 }
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 const response=(message:object)=>Response.json({choices:[{message,finish_reason:'stop'}],usage:{cost:0.001}})
 let calls=0
 f.db.fetch=async(_,init)=>{
   const body=JSON.parse(String(init?.body))
   if(++calls===1){
     assert.equal(body.messages.at(-1).content,material)
     assert.match(JSON.stringify(body.messages),/check key public claims/)
     assert.ok(body.tools.some((t:any)=>t.function.name==='web_search'))
     return response({tool_calls:[{id:'web',type:'function',function:{name:'web_search',arguments:'{"query":"winter lake oxygen"}'}}]})
   }
   if(calls===2)return response({content:'Lake study',annotations:[{type:'url_citation',url_citation:{url:'https://example.org/study'}}]})
   assert.match(body.messages.at(-1).content,/Lake study/)
   assert.match(JSON.stringify(body.messages),/styleId/)
   return response({content:JSON.stringify({pitch:true,title,brief,styleId:19,summary:'Lake study. Local conditions vary. https://fake.example/invented'})})
 }
 const text=await ask(material)
 assert.equal(calls,3)
 assert.ok(text.startsWith(title+'\n\n'+brief))
 assert.match(text,/https:\/\/example.org\/study/)
 assert.doesNotMatch(text,/fake.example/)
 const proposal=await (await alice(path+'/'+text.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.equal(proposal.title,title)
 assert.equal(proposal.styleId,19)
 assert.match(text,/Motion Graphics · Roundtable/)
 assert.equal(proposal.brief,brief)
 assert.deepEqual(proposal.shots,[])
 assert.equal((await (await alice(path)).json()).cuts.at(-1).title,base.title)
 assert.equal((await alice(path,'PUT',{...base,revision:1,title:proposal.title,brief:proposal.brief,direction:{...base.direction,type:proposal.styleId,production:1}})).status,200)
 let context=''
 f.db.fetch=async(_,init)=>{
   context=JSON.parse(String(init?.body)).messages.map((m:any)=>m.content).join('')
   return response({content:JSON.stringify({title:'Overwrite',brief:'Overwrite',summary:'One shot',shots:[shot]})})
 }
 const draft=await ask('Draft the first scene.')
 assert.ok(context.includes(title)&&context.includes(brief))
 assert.match(context,/at least three specialists/)
 assert.doesNotMatch(draft,/Overwrite/)
 const next=await (await alice(path+'/'+draft.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.equal(next.title,undefined)
 assert.equal(next.brief,undefined)
 assert.deepEqual(queue,[])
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
 const shots=Array.from({length:45},(_,i)=>({...shot,id:'s'+i,seconds:[3,4,5][i%3],voice:'A new morning.',visual:'Scene '+i+' over the lake. '+ 'Blue sky. '.repeat(24).trim()}))
 for(const invalid of [{...direction,duration:7},{...direction,format:1},{...direction,shortForm:2}]){
   assert.equal((await alice(path,'PUT',{...start,direction:invalid})).status,400)
 }
 assert.equal((await alice(path,'PUT',{...start,direction,shots:[],title:'Untitled video',brief:''})).status,200)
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
 assert.doesNotMatch(String(requested),/next section|1 to 12 shots/)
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
 f.db.fetch=async()=>response({content:JSON.stringify({summary:'Bad timing',shots:[{...shot,seconds:16}]})})
 assert.doesNotMatch(await (await ask()).text(),/Edit #/)
 clear()
 const lookup=()=>Response.json({choices:[{finish_reason:'stop',message:{content:'Public evidence',annotations:[
   {type:'url_citation',url_citation:{url:'https://example.org/test'}}]}}],usage:{cost:0.002,server_tool_use:{web_search_requests:1}}})
 n=0
 f.db.fetch=async()=>++n===1?response({tool_calls:[call]}):n===2?lookup():new Response(null,{status:503})
 assert.equal((await ask()).status,503)
 clear()
 n=0
 f.db.fetch=async()=>++n===1?response({tool_calls:[call,call]}):n===2?lookup():response({content:JSON.stringify({title:'First light on the lake',brief:'A dawn crossing.',summary:'A full story',shots})})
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
 assert.equal(draft.title,'First light on the lake')
 assert.equal(draft.brief,'A dawn crossing.')
 assert.match(text,/First light on the lake/)
 assert.match(text,/example.org\/test/)
 assert.equal((await (await alice(path)).json()).duration,0)
 const update={...start,revision:1,direction,shots,title:draft.title,brief:draft.brief}
 assert.equal((await alice(path,'PUT',{...update,direction:undefined})).status,400)
 assert.equal((await alice(path,'PUT',{...update,shots:[...shots,shot]})).status,400)
 assert.equal((await alice(path,'PUT',{...update,parts:[{renderId:randomUUID(),start:0,end:1,label:'Extra',length:1}]})).status,400)
 assert.equal((await alice(path,'PUT',update)).status,200)
 assert.equal((await (await alice(path)).json()).duration,180)
 assert.equal((await render()).status,202)
 assert.ok(await run(0))
 assert.equal(count(),45)
})

test('short planning asks for length, preserves existing shots and fills the exact requested time in one proposal',async t=>{
 const {f,org,path,alice,bob}=setup()
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Help beginners',defaultModel:'@default:standard'})
 const direction={shortForm:1,format:0,sound:1}
 const ask=(planning:object)=>alice(path+'/chat','POST',{messages:[{role:'user',content:'帮我生成分镜'}],agentId,planning})
 assert.equal((await alice(path,'PUT',{...start,shots:[],direction})).status,200)
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 let prompt='',generated:Array<typeof shot & {speaker?:string}>=[shot]
 const editorial=readFileSync(new URL('../packages/api/prompts/video-editorial.md',import.meta.url),'utf8').trim()
 assert.match(editorial,/Recommend a shorter cut/)
 assert.match(editorial,/Reject a technically correct but interchangeable draft/)
 assert.match(editorial,/how anyone enters or leaves/)
 const review={opening:'A cracked surface signals danger.',payoff:'The ice gives way beneath the reeds.',design:'One continuous close-up makes the sudden change visible.'}
 let verdict:object={directorReview:review}
 const dialogue=readFileSync(new URL('../packages/api/prompts/video-dialogue.md',import.meta.url),'utf8').trim()
 assert.match(dialogue,/exact assigned cast label in speaker/)
 assert.match(dialogue,/“Narrator:”, “Voice 1:”, “旁白：”/)
 f.db.fetch=async(_,init)=>{
   const messages=JSON.parse(String(init?.body)).messages as {role:string;content:string}[]
   // This check covers blank and custom styles, templates, selected cast and appending to an existing draft.
   assert.ok(messages.some(m=>m.role==='system'&&m.content.includes(dialogue)&&m.content.includes(editorial)))
   prompt=messages.map(m=>m.content).join(' ')
   assert.match(prompt,/"speaker":"assigned name or role for spoken shots","voice":"spoken words only or empty"/)
   const content=JSON.stringify({summary:'Across the lake',shots:generated,...verdict})
   return Response.json({choices:[{message:{content}}],usage:{cost:0.001}})
 }
 const reply=async(planning:object)=>{
   const res=await ask(planning)
   assert.equal(res.status,200)
   return (await res.text()).trim().split('\n').map(s=>JSON.parse(s)).find(e=>e.type==='reply').text as string
 }
 assert.match(await reply({mode:'fill',revision:'1',duration:'',brief:''}),/多长/)
 assert.match(prompt,/ask how long/)
 assert.equal(balanceOf(f),100000)
 assert.equal((await alice(path.replace(/video$/,'template'),'PUT',{templateId:'preset:conversation'})).status,200)
 const proposed=await reply({mode:'storyboard'})
 assert.match(proposed,/A cracked surface.*ice gives way.*One continuous close-up.*Edit #/s)
 assert.match(prompt,/directorReview/)
 const count=()=>[...f.rows.values()].filter(row=>row.entityName==='VideoProposal').length
 const before=count()
 verdict={hold:'Which lake is this footage from?'}
 assert.equal(await reply({mode:'storyboard'}),'Which lake is this footage from?')
 verdict={directorReview:{...review,payoff:review.opening}}
 assert.doesNotMatch(await reply({mode:'storyboard'}),/Edit #/)
 verdict={}
 assert.doesNotMatch(await reply({mode:'storyboard'}),/Edit #/)
 assert.equal(count(),before)
 verdict={directorReview:review}
 assert.match(prompt,/Choose a natural runtime/)
 assert.match(prompt,/two peers/)
 const defaults=(await (await alice('/v1/me/video-style')).json()).defaultInstructions
 assert.equal((await (await alice(path)).json()).videoInstructions,defaults)
 assert.ok(prompt.includes(defaults))
 assert.ok((await alice('/v1/me/video-style','PUT',{instructions:'Use warm colors'})).ok)
 await reply({mode:'storyboard'})
 assert.match(prompt,/Use warm colors/)
 assert.ok(!prompt.includes(defaults))
 const styleDraft={mode:'storyboard',revision:'1',duration:'',brief:'Sunrise',onScreenText:'1'}
 await reply({...styleDraft,duration:'2'})
 assert.match(prompt,/Target 30 seconds.*75 spoken English words/)
 assert.match(prompt,/Available duration presets in seconds: 15, 30, 45, 60, 120, 180\./)
 await reply({...styleDraft,instructions:'Blue palette'})
 assert.match(prompt,/Blue palette/)
 assert.match(prompt,/Leave caption empty/)
 assert.doesNotMatch(prompt,/Use warm colors/)
 await reply({...styleDraft,instructions:''})
 assert.doesNotMatch(prompt,/Blue palette|Use warm colors/)
 assert.ok(!prompt.includes(defaults))
 // Roles must be reviewable before the creator chooses the cast. A ten-second
 // timeline alone says nothing about how long the two spoken lines will last.
 generated=[{...shot,speaker:'Host',voice:'Host: What changed?'},
   {...shot,id:'two',speaker:'Engineer',voice:'Engineer: The pitch stayed the same.'}]
 const uncast=await reply({...styleDraft,seconds:'10'})
 assert.match(uncast,/Host · What changed\?.*Engineer · The pitch stayed the same\./s)
 assert.match(uncast,/Estimated running time 2\.8s · Target 10s/)
 const uncastId=uncast.match(/Edit #([0-9a-f-]{36})/)![1]
 const uncastPlan=await (await alice(path+'/'+uncastId)).json()
 assert.deepEqual(uncastPlan.shots.map((s:typeof generated[number])=>[s.speaker,s.voice]),
   [['Host','What changed?'],['Engineer','The pitch stayed the same.']])
 assert.equal(uncastPlan.requestedSeconds,10)
 assert.deepEqual((await (await alice(path)).json()).cuts.at(-1).shots,[])
 generated=[shot]
 const narrator=f.members[0].userId
 Object.assign(f.rows.get(narrator)!,{name:'Alex King'})
 const key='member-audio-'+narrator
 const fileId=randomUUID()
 f.rows.set(key,{...scope,ownedBy:narrator,id:key,memberId:narrator,fileId,entityName:'MemberAudioSample'})
 const voiceDraft={mode:'storyboard',revision:'1',duration:'',brief:'Meet Alex.',participants:narrator}
 assert.equal((await ask({...voiceDraft,participants:randomUUID()})).status,409)
 generated=[{...shot,voice:'Narrator: Welcome.',caption:'Voice 1: Sunrise'}]
 const story=await reply(voiceDraft)
 assert.match(prompt,/selected this cast in order.*Alex King/)
 assert.ok(!prompt.includes(narrator)&&!prompt.includes(fileId))
 const plan=await (await alice(path+'/'+story.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.equal(plan.shots[0].speaker,'Alex King')
 assert.equal(plan.shots[0].voice,'Welcome.')
 assert.equal(plan.shots[0].caption,'Sunrise')
 assert.deepEqual(plan.draft.participants,[narrator])
 generated=[shot]
 const first={...shot,camera:3,voice:'Early light.'}
 assert.equal((await alice(path,'PUT',{...start,shots:[first],revision:1,direction:{...direction,duration:0}})).status,200)
 const draft={revision:'2',brief:'Explore the lake',duration:'5',mode:'fill'}
 assert.equal((await ask({...draft,revision:'1'})).status,409)
 assert.equal((await ask({...draft,seconds:'181'})).status,400)
 const remainingBalance=balanceOf(f)
 assert.doesNotMatch(await reply(draft),/Edit #/)
 assert.equal(balanceOf(f),remainingBalance)
 generated=Array.from({length:23},(_,i)=>({...shot,id:i?'s'+i:'one',seconds:4,visual:'Action '+i,voice:'Line '+i}))
 const changed=await reply({...draft,seconds:'120'})
 const explicit=await (await alice(path+'/'+changed.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.equal(explicit.requestedSeconds,120)
 const full=await reply(draft)
 assert.match(prompt,/Append only new shots \(8 to 59\) after the existing 5 seconds/)
 assert.match(prompt,/Explore the lake/)
 assert.match(full,/0:05 → 2:00/)
 const edit=full.match(/Edit #([0-9a-f-]{36})/)![1]
 assert.equal((await bob(path+'/'+edit)).status,404)
 const proposal=await (await alice(path+'/'+edit)).json()
 assert.equal(proposal.requestedSeconds,undefined)
 assert.deepEqual(proposal.draft,{brief:draft.brief,duration:5})
 assert.equal(proposal.shots.length,24)
 assert.equal(new Set(proposal.shots.map((s:typeof shot)=>s.id)).size,24)
 assert.deepEqual(proposal.shots[0],first)
 assert.equal(proposal.shots.at(-1).voice,'Line 22')
 assert.equal((await (await alice(path)).json()).duration,5)
 assert.match(await reply({...draft,seconds:'118'}),/0:05 → 1:58/)
 assert.equal((await alice(path,'PUT',{...start,shots:[first],revision:2,direction:{...direction,duration:5}})).status,200)
 assert.match(await reply({mode:'fill'}),/0:05 → 2:00/)
 generated=[first,...generated]
 assert.doesNotMatch(await reply({mode:'storyboard'}),/Edit #/) // duplicate IDs within one response
 generated[1]={...generated[1],id:'new'}
 assert.match(await reply({mode:'fill'}),/0:05 → 2:00/) // repeated prefix
 assert.match(await reply({mode:'storyboard'}),/0:05 → 2:00/)
 assert.equal((await alice(path,'PUT',{...start,shots:proposal.shots,revision:3,direction:{...direction,duration:5}})).status,200)
 assert.equal((await (await alice(path)).json()).duration,120)
 assert.doesNotMatch(await reply({mode:'fill'}),/Edit #/)
})

test('shot timing includes trimmed parts and allows mixed durations at three minutes',async()=>{
 const {shotPlan,timedShots}=await import('../packages/api/dist/video-planning.js')
 const cut={...start,parts:[{renderId:randomUUID(),start:3,end:15,length:20,label:'Intro'}]}
 const plan=shotPlan(cut,{mode:'fill',seconds:25,draft:undefined})
 assert.equal(plan.remaining,8)
 const partial={...cut,parts:[{...cut.parts[0],end:15.1}]}
 const tail=shotPlan(partial,{mode:'fill',seconds:25,draft:undefined})
 assert.equal(tail.remaining,7)
 assert.deepEqual(timedShots(partial,[{...shot,id:'a'},{...shot,id:'b'}],tail,undefined)?.map(s=>s.seconds),[5,4,3])
 const added=[{...shot,id:'a'},{...shot,id:'b'}]
 assert.deepEqual(timedShots(cut,added,plan,undefined)?.map(s=>s.seconds),[5,4,4])
 assert.equal(timedShots(cut,[shot],plan,undefined),undefined)
 const automatic=shotPlan({...start,brief:'A leaf falls.',shots:[],direction:{duration:0}},{mode:'fill',seconds:0,draft:undefined})
 assert.equal(automatic.automatic,true)
 assert.equal(automatic.goal,0)
 assert.deepEqual(timedShots(start,added,automatic,undefined),added)
 const full={...start,shots:Array.from({length:60},(_,i)=>({...shot,id:'s'+i,seconds:2}))}
 const impossible=shotPlan(full,{mode:'fill',seconds:180,draft:undefined})
 assert.equal(impossible.possible,false)
 assert.equal(timedShots(full,added,impossible,undefined),undefined)
})

for(const status of ['rejected','failed'])test('a missing worker pack releases only an unstarted '+status+' render for its owner',async()=>{
 const {alice,bob,path,org,member,render,f,queue,run}=setup()
 await alice(path,'PUT',{...start,brief:'Script '.repeat(1000)})
 assert.equal((await render()).status,202)
 const job=f.rows.get(queue[0])!
 const taskId=String(job.taskId)
 const task={id:taskId,entityName:'WorkerTask',organizationId:org,type:'http.video.render',submittedBy:member,
   status,lastError:{code:'type-unavailable'},executionAttemptCount:0,input:{jobId:queue[0]}}
 const url=path+'/render', body={failedJobId:queue[0]}
 f.rows.set(taskId,{...task,executionAttemptCount:1})
 assert.equal((await (await alice(path)).json()).job.status,0)
 f.rows.set(taskId,task)
 assert.equal((await (await alice(path)).json()).job.status,-2)
 assert.equal((await bob(url,'POST',body)).status,404)
 assert.equal((await alice(url,'POST',{failedJobId:randomUUID()})).status,409)
 assert.ok(Number(balanceOf(f))<100000)
 assert.equal((await alice(url,'POST',body)).status,200)
 assert.equal((await (await alice(path)).json()).job.status,-1)
 assert.equal(balanceOf(f),100000)
 assert.equal(await run(0),false)
 assert.equal((await render()).status,202)
 assert.equal(queue.length,2)
})

test('video details stay searchable without changing the render revision or undo history',async()=>{
 const {alice,bob,path,f,id}=setup()
 assert.ok((await alice(path,'PUT',start)).ok)
 const change={revision:1,title:'Sunrise',description:'Lake reflections',tags:['Water','旅行']}
 assert.equal((await bob(path,'PUT',change)).status,404)
 assert.ok((await alice(path,'PUT',change)).ok)
 const project=await (await alice(path)).json()
 assert.deepEqual(project.cuts,[{...start,title:change.title,revision:1}])
 assert.deepEqual(project.tags,change.tags)
 assert.equal(project.description,change.description)
 assert.equal(f.rows.get(id)?.searchContent,'Lake reflections\n\nWater\n\n旅行\n\nVertical, quiet.')
 assert.equal((await alice(path,'PUT',{...change,revision:0})).status,409)
 assert.equal((await alice(path,'PUT',{...change,tags:['bad,tag']})).status,400)
 assert.ok((await alice(path,'PUT',{...start,revision:1})).ok)
 assert.deepEqual((await (await alice(path)).json()).tags,change.tags)
 assert.ok((await alice(path,'PUT',{...change,revision:2,description:'',tags:[]})).ok)
 assert.equal(f.rows.get(id)?.searchContent,start.brief)
})

test('the selected video model is scoped to a saved revision and drives the price and worker',async()=>{
 const {alice,path,render,queue,f}=setup()
 for(const videoModel of ['unknown','kwaivgi/kling-v4.0','heygen/heygen-avatar-6-turbo','google/gemini-omni-1.2-flash','openai/gpt-6.3-astra']){
   assert.equal((await alice(path,'PUT',{...start,direction:{videoModel}})).status,400)
 }
 const videoModel='alibaba/happywan'
 assert.equal((await alice(path,'PUT',{...start,direction:{videoModel}})).status,200)
 const view=await (await alice(path)).json()
 assert.equal(view.model,videoModel)
 assert.equal(view.videoModels.defaultModel,'tbc/mischief-2')
 assert.equal(view.limit,view.creditsPerUsd*0.1*5)
 assert.deepEqual(view.videoModels.options.map((o:any)=>o.model),[
   'tbc/mischief-2','meta/muse-video-2','alibaba/happywan','bytedance/seedance-2.6-flash','bytedance/seedance-2.6','kwaivgi/kling-v4.0'
 ])
 assert.ok(view.videoModels.options.at(-1).unavailable)
 assert.equal((await alice(path+'/render','POST',{revision:1,model:view.videoModels.defaultModel,limit:view.limit})).status,409)
 assert.equal((await render()).status,202)
 assert.equal(f.rows.get(queue[0])!.model,videoModel)
 const job=(await (await alice(path)).json()).job
 assert.equal(job.shots,1)
 assert.equal(job.reserved,view.limit)
 assert.equal(job.status,0)
 assert.equal((await alice(path,'PUT',{...start,revision:1})).status,200)
 assert.equal((await (await alice(path)).json()).model,view.videoModels.defaultModel)
})

test('a rejected render retries 42 mixed-duration shots, produces a playable short and settles once', {
 skip:process.env.VIDEO_SHORT_FFMPEG_TEST!=='1',timeout:300_000
},async t=>{
 const {mkdtemp,readFile,writeFile,rm}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const {promisify}=await import('node:util')
 const {execFile}=await import('node:child_process')
 const exec=promisify(execFile)
 const dir=await mkdtemp(join(tmpdir(),'video-short-test-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const source=join(dir,'input.mp4'),result=join(dir,'final.mp4')
 await exec('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=180x320:r=24:d=5',
   '-f','lavfi','-i','anoisesrc=d=5:a=0.1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',source])
 const input=await readFile(source)
 const {alice,org,member,path,render,queue,f,files}=setup()
 const shots=Array.from({length:42},(_,i)=>({...shot,id:'s'+i,visual:'Lake view '+i,seconds:i<12?5:4,voice:'Morning.',caption:'Shot '+(i+1)}))
 const direction={shortForm:1,duration:6,format:0,sound:1,videoModel:'meta/muse-video-2'}
 assert.equal((await alice(path,'PUT',{...start,shots,direction})).status,200)
 const quote=await (await alice(path)).json()
 assert.equal(quote.duration,180)
 assert.equal(quote.newClips,42)
 assert.equal((await render()).status,202)
 const taskId=String(f.rows.get(queue[0])!.taskId)
 f.rows.set(taskId,{id:taskId,entityName:'WorkerTask',organizationId:org,submittedBy:member,type:'http.video.render',
   input:{jobId:queue[0]},status:'rejected',executionAttemptCount:0})
 assert.equal((await alice(path+'/render','POST',{failedJobId:queue[0]})).status,200)
 assert.equal(balanceOf(f),100000)
 assert.equal((await render()).status,202)
 assert.equal((await render()).status,202)
 assert.equal(queue.length,2)
 let calls=0
 const run=()=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[1],t.signal,async()=>{calls++;return input})
 assert.equal(await run(),true)
 assert.equal(await run(),true)
 assert.equal(calls,42)
 const view=await (await alice(path)).json()
 assert.equal(view.job.completed,42)
 assert.equal(view.newClips,0)
 assert.equal(view.renderedRevision,1)
 assert.equal(balanceOf(f),100000-quote.limit)
 await writeFile(result,files.get(view.preview.slice('preview:'.length))!)
 const {stdout}=await exec('ffprobe',['-v','error','-show_streams','-of','json',result])
 const {streams}=JSON.parse(stdout)
 assert.deepEqual(streams.map((s:{codec_name:string})=>s.codec_name),['h264','aac'])
 assert.deepEqual([streams[0].width,streams[0].height],[720,1280])
 for(const stream of streams)assert.ok(Math.abs(Number(stream.duration)-180)<0.1,stream.duration)
 await exec('ffmpeg',['-v','error','-xerror','-i',result,'-f','null','-'])
})

test('Studio and Hybrid select the same chargeable shots at quote and execution',async t=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
 const {f,path,alice,org,member,render,queue}=setup()
 const shots=Array.from({length:6},(_,i)=>({...shot,id:'s'+i,visual:'Test '+i,voice:'Hello',speaker:'Name '+i,presenter:i%2+1}))
 const save=(revision:number,production:number,items=shots)=>alice(path,'PUT',{...start,revision,direction:{production,voiceModel:"local/kokoro"},shots:items})
 for(const bad of [{footage:0},{presenter:4},{speaker:'x'.repeat(41)}]){
  assert.equal((await save(0,1,[{...shots[0],...bad}])).status,400)
 }
 assert.equal((await save(0,42)).status,400)
 assert.equal((await save(0,1)).status,200)
 const get=async()=>await (await alice(path)).json()
 const view=await get()
 assert.equal(view.studioShots,6)
 assert.equal(view.limit,0)
 assert.equal(view.newClips,0)
 assert.equal((await render()).status,202)
 const generated:string[]=[]
 const execute=(n:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[n],t.signal,
   async(_,s)=>{generated.push(s.id);return Buffer.from('source')},async()=>Buffer.from('final'))
 assert.ok(await execute(0))
 assert.deepEqual(generated,[])
 assert.equal(balanceOf(f),100000)
 assert.equal((await save(1,2)).status,200)
 assert.equal((await get()).newClips,2)
 const custom=shots.map((s,i)=>({...s,footage:i===3?1:-1}))
 assert.equal((await save(2,2,custom)).status,200)
 const v=await get()
 assert.equal(v.newClips,1)
 assert.equal(v.studioShots,5)
 assert.equal(v.limit,100)
 assert.equal((await render()).status,202)
 assert.ok(await execute(1))
 assert.deepEqual(generated,['s3'])
 assert.equal(balanceOf(f),99900)
 assert.equal((await get()).newClips,0)
 assert.equal((await save(3,0,custom)).status,200)
 // A silent clip can be reused when narration is composed separately.
 assert.equal((await get()).newClips,5)
})

test('offline bilingual narration, timed cards and one synthetic Hybrid insert decode end to end', {
 skip:process.env.VIDEO_STUDIO_TEST!=='1',timeout:240000
},async t=>{
 const {mkdtemp,readFile,writeFile,rm}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const {promisify}=await import('node:util')
 const {execFile}=await import('node:child_process')
 const exec=promisify(execFile)
 const dir=await mkdtemp(join(tmpdir(),'studio-smoke-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 process.env.VIDEO_STUDIO_ENABLED='1'
 const source=join(dir,'input.mp4')
 await exec('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=180x320:r=24:d=5','-c:v','libx264','-pix_fmt','yuv420p',source])
 for(const production of [1,2]){
  const {f,path,org,member,alice,render,queue,files}=setup()
  const shots=[{...shot,speaker:'Alex',voice:'I have four dollars left on this card.',caption:'Who gets my $4?',presenter:1,footage:-1},
   {...shot,id:'two',seconds:3,voice:'你还可以使用它。',caption:'四美元还在卡上',presenter:2,speaker:'李明',footage:1},
   {...shot,id:'three',seconds:2,voice:'Really?',caption:'Really?',footage:-1}]
  assert.equal((await alice(path,'PUT',{...start,shots,direction:{production,voiceModel:"local/kokoro"}})).status,200)
  assert.equal((await render()).status,202)
  let calls=0
  assert.ok(await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[0],t.signal,async()=>{calls++;return readFile(source)}))
  assert.equal(calls,production===1?0:1)
  const view=await (await alice(path)).json()
  assert.equal(view.job.studioDone,3)
  const result=join(dir,production+'.mp4')
  await writeFile(result,files.get(view.preview.slice('preview:'.length))!)
  const {stdout}=await exec('ffprobe',['-v','error','-show_streams','-of','json',result])
  const {streams}=JSON.parse(stdout)
  assert.deepEqual(streams.map((s:{codec_name:string})=>s.codec_name),['h264','aac'])
  assert.deepEqual([streams[0].width,streams[0].height],[1080,1920])
  const actual=view.readyParts.at(-1).length
  assert.ok(actual>2&&actual<9,'the original ten-second plan should shrink to the reading')
  assert.equal(Math.round(actual*30),Number(streams[0].nb_frames))
  for(const stream of streams)assert.ok(Math.abs(Number(stream.duration)-actual)<0.05,stream.duration)
  const {stderr}=await exec('ffmpeg',['-hide_banner','-xerror','-i',result,'-af','volumedetect','-f','null','-'])
  assert.ok(Number(stderr.match(/max_volume: ([-.0-9]+)/)?.[1])>-20)
  console.log({production,width:streams[0].width,height:streams[0].height,duration:streams[0].duration,calls})
 }
})

test('narration follows Settings and rechecks sample ownership, quote and usage on the worker',async t=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
 const {f,path,alice,org,member,render,queue,files}=setup()
 const profile=(kind:string,name:string,owner=member)=>{
  const id=randomUUID(),fileId=randomUUID(),key='member-audio-'+id
  const scope={ownedBy:owner,createdBy:owner,organizationId:org,partitionKey:org}
  f.rows.set(id,{...scope,id,name,entityName:'Member',entityType:kind})
  f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId,transcript:'The reference.'})
  files.set(org+'/member-audio/'+id+'/'+fileId,Buffer.from('ID3'+name))
  return id
 }
 const a=profile('Agent','Sam Vale')
 profile('Human','Jo')
 profile('Human','Private',randomUUID())
 const shots=[{...shot,voice:'Hello.',speaker:'Sam Vale'},{...shot,id:'two',voice:'Hi.',speaker:'Jo',presenter:2}]
 const save=(revision:number,voiceModel?:string)=>alice(path,'PUT',{...start,revision,shots,direction:{production:1,voiceModel}})
 assert.equal((await save(0,'meta/muse-video-2')).status,400)
 assert.equal((await save(0)).status,200)
 const get=async()=>await (await alice(path)).json()
 const v=await get()
 assert.equal(v.voiceModels.defaultModel,'heygen/heygen-voice-1')
 assert.equal(v.limit,0.135)
 assert.equal(v.newClips,0)
 assert.equal(v.speakers.length,2)
 assert.deepEqual(v.voiceLabels,['Sam Vale · member sample','Jo · member sample'])
 assert.ok(!JSON.stringify(v).includes('The reference.'))
 assert.equal((await alice(path+'/render','POST',{revision:1,model:v.model,limit:v.limit,voiceModel:v.narration.model})).status,409)
 assert.equal((await render()).status,202)
 const seen:string[]=[]
 const execute=(i:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[i],t.signal,async()=>{throw Error('no clips')},
  async (rows,load,signal,direction,progress,read)=>{
   for(const row of rows)await read!(row)
   return Buffer.from('final')
  },async (model,row,sample)=>{
   assert.equal(sample?.transcript,'The reference.')
   seen.push(model+' '+sample?.audio.toString())
   return {bytes:pcm(),rate:44100}
  })
 assert.ok(await execute(0))
 assert.deepEqual(seen,['heygen/heygen-voice-1 ID3Sam Vale','heygen/heygen-voice-1 ID3Jo'])
 assert.equal(balanceOf(f),100000-0.135)
 assert.ok(await execute(0))
 assert.equal(seen.length,2)
 assert.equal((await save(1,'inworld/inworld-tts-2')).status,200)
 assert.equal((await get()).limit,0.18)
 assert.equal((await save(2)).status,200)
 assert.equal((await render()).status,202)
 f.rows.delete('member-audio-'+a)
 assert.equal(await execute(1),false)
 assert.equal(seen.length,2)
 assert.equal(balanceOf(f),100000-0.135)
 assert.match((await get()).job.error,/sample changed/)
})

test('mock speech endpoint uses presets or samples exclusively and measures the PCM rate',async t=>{
 const {speakLine}=await import('../packages/api/dist/video-voice.js')
 const seen:any[]=[]
 const send=async (_url:unknown,init?:RequestInit)=>{
  seen.push(JSON.parse(String(init?.body)))
  return new Response(new Uint8Array(pcm()),{headers:{'content-type':'audio/pcm; rate=44100'}})
 }
 const line={...shot,voice:'你好',presenter:2 as const}
 const result=await speakLine('test','heygen/heygen-voice-1',line,t.signal,undefined,send)
 assert.equal(result.rate,44100)
 assert.equal(seen[0].voice,'nadine')
 assert.equal(seen[0].provider.options.heygen.language,'zh')
 assert.equal(seen[0].input_references,undefined)
 await speakLine('test','heygen/heygen-voice-1',line,t.signal,{audio:Buffer.from('ID3')},send)
 assert.equal(seen[1].voice,undefined)
 assert.equal(seen[1].input_references.length,1)
 assert.equal(seen[1].response_format,'pcm')
})

test('a mixed render charges one completed turn and one clip if a later turn fails',async t=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
 const {f,path,alice,org,member,render,queue}=setup()
 const shots=[{...shot,voice:'Hello.',footage:1},{...shot,id:'two',voice:'Hi.',footage:-1}]
 assert.ok((await alice(path,'PUT',{...start,shots,direction:{production:2}})).ok)
 const view=await (await alice(path)).json()
 assert.equal(view.limit,100.135)
 assert.equal((await render()).status,202)
 const success=await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[0],t.signal,
  async()=>Buffer.from('clip'),async (rows,load,signal,direction,progress,read)=>{
   for(const row of rows)await read!(row)
   return Buffer.from('final')
  },async (_,row)=>{
   if(row.id==='two')throw Error('Speech refused')
   return {bytes:pcm(),rate:44100}
  })
 assert.equal(success,false)
 const invoice=[...f.rows.values()].find(row=>row.entityName==='CreditUsage'&&row.ownerId===queue[0])!
 assert.deepEqual((invoice.breakdown as any[]).map(({service,calls,usd})=>[service,calls,usd]),[[9,1,.1],[10,1,.00009]])
 assert.equal(balanceOf(f),100000-100.09)
 assert.match((await (await alice(path)).json()).job.error,/speech provider/)
})

test('different voices with a shared name need a selection, identical voices can match automatically',async()=>{
 const {castFor}=await import('../packages/api/dist/video-cast.js')
 const cut={...start,shots:[{...shot,voice:'Hello.',speaker:'Sam'}]}
 const a={name:'Sam Doe',id:randomUUID(),fileId:randomUUID(),kind:'Agent',digest:'a'}
 const b={...a,id:randomUUID(),fileId:randomUUID(),digest:'b'}
 const model='heygen/heygen-voice-1'
 assert.match(castFor(cut,[a,b],model).issue!,/Choose a voice/)
 assert.equal(castFor(cut,[a,{...b,digest:'a'}],model).bindings[0].id,a.id)
 assert.equal(castFor({...cut,direction:{voices:[{key:'Sam',id:b.id}]}},[a,b],model).bindings[0].id,b.id)
 assert.equal(castFor({...cut,direction:{voices:[{key:'Sam',id:'preset'}]}},[a,b],model).bindings.length,0)
})

// The transcript review cannot call a provider or debit credits. Exercise the actual
// submission and worker before authorizing any paid recording in the cast tests.
async function machineCheck(ctx:ReturnType<typeof setup>,v:any,signal:AbortSignal){
 const {alice,path,f,org,member,queue}=ctx
 const balance=balanceOf(f)
 assert.equal(v.pass.castReview,'machine')
 assert.equal(v.pass.limit,0)
 const req={model:v.model,voiceModel:v.narration.model,castToken:v.castToken,revision:v.cuts.at(-1).revision,
   stage:'picture',approved:true,castPreview:1,castReview:'machine',limit:0}
 assert.equal((await alice(path+'/render','POST',{...req,castReview:'record'})).status,409)
 assert.equal((await alice(path+'/render','POST',req)).status,202)
 const id=queue.at(-1)!
 assert.equal(f.rows.get(id)!.narration,undefined)
 const noProvider=async():Promise<never>=>{throw Error('unexpected provider')}
 assert.ok(await runVideo(f.db.data,f.db.sourceFiles!,org,member,id,signal,noProvider,
   async(rows,load,signal,direction,progress,read,pass)=>{
     assert.equal(read,undefined)
     assert.equal(pass?.stage,'picture')
     assert.equal(pass?.track,undefined)
     pass!.durations=rows.map(()=>4.5)
     return Buffer.from('temporary voice preview')
   },noProvider))
 const next=await (await alice(path)).json()
 assert.equal(next.pass.castReview,'record')
 assert.equal(next.pass.pictureId,id)
 assert.equal(next.pass.voiceId,undefined)
 assert.equal(next.pass.next,'picture')
 assert.equal(next.pass.pictureVoiced,1)
 assert.deepEqual(next.pass.shotDurations,next.cuts.at(-1).shots.map(()=>4.5))
 assert.equal(balanceOf(f),balance)
 assert.equal((await alice(path+'/render','POST',req)).status,409)
 return next
}

test('select the voice cast before writing, then bind an Agent, Human and my own User sample',async t=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
 const ctx=setup(),{f,path,org,member,files,alice,queue,render}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const sample=(id:string,name:string,kind:string)=>{
   const key='member-audio-'+id,fileId=randomUUID()
   if(kind==='User')Object.assign(f.rows.get(id)!,{name})
   else f.rows.set(id,{...scope,id,entityName:'Member',entityType:kind,name})
   f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId})
   files.set(org+'/member-audio/'+id+'/'+fileId,Buffer.from('ID3'+name))
   return id
 }
 const human=sample(randomUUID(),'Lee','Human')
 const agent=sample(randomUUID(),'Alex King','Agent')
 const mine=sample(member,'Sam','User')
 const foreign=sample(f.members[1].userId,'Not mine','User')
 const save=(participants:string[],revision=0,shots:any[]=[],voices?:object[])=>alice(path,'PUT',
  {...start,revision,shots,direction:{production:1,type:19,participants,voices}})
 assert.equal((await save([mine,mine])).status,400)
 assert.equal((await save([foreign])).status,409)
 assert.ok((await save([mine,agent,human])).ok)
 const view=async()=>await (await alice(path)).json()
 const blank=await view()
 assert.equal(blank.speakers.length,3)
 assert.deepEqual(blank.cuts[0].direction.participants,[mine,agent,human])
 assert.equal(blank.limit,0)
 const shots=['Host','Sam','Guest','Host'].map((speaker,i)=>({...shot,id:'s'+i,speaker,voice:'Line '+i}))
 assert.ok((await save([mine,agent,human],1,shots,[{key:'Host',id:agent},{key:'Guest',id:human}])).ok)
 assert.deepEqual((await view()).voiceLabels,['Host · Alex King','Sam · Sam','Guest · Lee'])
 assert.ok((await save([agent,mine,human],2,shots,[{key:'Host',id:human},{key:'Guest',id:agent}])).ok)
 assert.deepEqual((await view()).voiceLabels,['Host · Lee','Sam · Sam','Guest · Alex King'])
 assert.equal((await render()).status,409)
 f.db.sourceFiles!.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const v=await machineCheck(ctx,await view(),t.signal)
 assert.equal((await alice(path+'/render','POST',{model:v.model,voiceModel:v.narration.model,castToken:v.castToken,revision:3,
   stage:'picture',pictureId:v.pass.pictureId,approved:true,castPreview:1,castReview:'record',limit:v.pass.limit})).status,202)
 const heard:string[]=[]
 assert.ok(await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue.at(-1)!,t.signal,async()=>{throw Error('unexpected clip')},
   async(rows,load,signal,direction,progress,read,pass)=>{
    if(pass?.stage==='voice'){
      for(const row of rows)await read!(row)
      pass.durations=rows.map(s=>s.seconds)
    }
    return Buffer.from('mock')
   },async(_,row,sample)=>{
    heard.push(sample!.audio.toString())
    return {bytes:pcm(),rate:44100}
   }))
 assert.deepEqual(heard,['ID3Lee','ID3Sam','ID3Alex King','ID3Lee'])
 assert.ok((await save([mine,human],3,shots)).ok)
 assert.match((await view()).issue,/Choose a voice/)
 assert.equal((await render()).status,422)
})

// A real 1 × 1 PNG: the worker makes each keyframe's preview with ffmpeg.
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')
const studio=(t:{after:(f:()=>void)=>void})=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
}

test('review makes keyframes, a free rough cut, paid narration and the final video, never exposing drafts as finished videos',async t=>{
 studio(t)
 const {f,path,alice,bob,org,member,queue,files}=setup()
 const shots=[{...shot,voice:'Hello.',speaker:'Sam'}]
 assert.equal((await alice(path,'PUT',{...start,shots,direction:{production:1}})).status,200)
 assert.equal((await bob(path+'/render','POST',{frame:0})).status,404)
 const preview=await (await alice(path+'/render','POST',{frame:0})).json()
 assert.equal(preview.drawn,false)
 assert.match(preview.svg,/Keyframe not made yet/)
 const get=async()=>await (await alice(path)).json()
 const submit=async (v:any,extra={})=>alice(path+'/render','POST',{revision:1,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
    stage:v.pass.next,pictureId:v.pass.pictureId,voiceId:v.pass.voiceId,limit:v.pass.limit,approved:true,...extra})
 // Every picture starts as a keyframe: one paid pass (the visual bible, the establishing shot, then the shots), then
 // the free rough cut. A shot with nobody in it comes from the places model.
 const sketch=await get()
 assert.equal(sketch.pass.next,'keyframes')
 assert.deepEqual([sketch.pass.keyframes.total,sketch.pass.keyframes.missing,sketch.pass.keyframes.model],[1,1,'openai/gpt-image-2.6-flare'])
 // The shot (35; nobody in it, so no references), the establishing shot (35) the bible (20) and one composed frame check (5).
 assert.equal(sketch.pass.limit,95)
 assert.equal(sketch.pass.keyframes.reviewLimit,5)
 assert.equal(sketch.pass.keyframes.estimate,sketch.pass.limit)
 assert.equal((await submit(sketch,{approved:false})).status,409)
 assert.equal((await submit(sketch,{stage:'picture'})).status,409)
 let reads=0,made=0,checks=0
 const bibles:unknown[]=[]
 const play=(i:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[i],t.signal,async()=>{throw Error('no clips')},
   async(rows,load,signal,direction,progress,read,pass,slides)=>{
    assert.equal(pass?.stage,['keyframes','picture','voice','final'][i])
    assert.notEqual(i,0)
    if(i!==2){assert.ok(slides!.keyframe(rows[0])!.bytes.equals(PNG));assert.equal(slides!.animatic,i===1)}
    if(i===2){await read!(rows[0]);pass!.durations=[5]}
    else assert.equal(read,undefined)
    if(i===3){assert.equal(pass!.track!.toString(),'reviewed');assert.deepEqual(pass!.durations,[5])}
    return Buffer.from(i===2?'reviewed':'picture')
   },async()=>{reads++;return {bytes:pcm(),rate:24000}},
   async(model,prompt,aspect,refs)=>{
    made++
    assert.equal(model,'bytedance-seed/seedream-5-5')
    assert.equal(aspect,2)
    // The establishing shot comes first with no references; the shot follows it.
    if(made===1){assert.match(prompt,/Establishing shot: A wide shot of the café\./);assert.equal(refs.length,0)}
    else{assert.match(prompt,new RegExp('Shot: '+shot.visual));assert.match(prompt,/Setting: A café by the river\./);assert.equal(refs.length,0)}
    return {bytes:PNG,usd:.04}
   },async(model,input)=>{bibles.push([model,input.cast]);return {bible:{setting:'A café by the river.',wardrobe:{},seating:'One table.',establishing:'A wide shot of the café.'},usd:.01}},
   async(model,svg,visual)=>{
     checks++
     assert.equal(model,'openai/gpt-6.1-terra')
     assert.equal(visual,shot.visual)
     assert.match(svg,/data:image\/jpeg;base64,/)
     assert.match(svg,/Hello\./)
     return {review:{compact:true,issue:'cropping'},usd:.001}
   })
 assert.equal((await submit(sketch)).status,202)
 assert.ok(await play(0))
 assert.equal(made,2)
 assert.equal(checks,1)
 assert.deepEqual(bibles,[['openai/gpt-6.1-terra',[]]])
 assert.ok([...files.keys()].some(k=>k.includes('/keyframes/')&&k.endsWith('.jpg')))
 assert.ok([...files.keys()].some(k=>/\/keyframes\/bible-[0-9a-f]{64}\.json$/.test(k)))
 const invoice=[...f.rows.values()].find(row=>row.entityName==='CreditUsage'&&row.ownerId===queue[0])!
 assert.deepEqual((invoice.breakdown as any[]).map(({service,images,usd})=>[service,images,usd]),[[4,2,.08],[1,undefined,.001],[1,undefined,.01]])
 const first=await get()
 assert.equal(first.pass.next,'picture')
 assert.equal(first.pass.keyframes.missing,0)
 assert.equal(first.pass.keyframes.reviewLimit,0)
 assert.deepEqual(first.pass.keyframes.flagged,[0])
 assert.equal(first.pass.limit,0)
 const ready=await (await alice(path+'/render','POST',{frame:0})).json()
 assert.equal(ready.drawn,true)
 assert.deepEqual(ready.quality,{compact:true,issue:'cropping'})
 assert.match(ready.svg,/font-size="50"[^>]*>Hello\./)
 assert.match(ready.svg,/<image href="data:image\/jpeg;base64,/)
 assert.equal((await submit(first,{stage:'final'})).status,409)
 assert.equal((await submit(first,{approved:false})).status,409)
 assert.equal((await submit(first)).status,202)
 assert.ok(await play(1))
 assert.equal(reads,0)
 const voice=await get()
 assert.equal(voice.pass.next,'voice')
 assert.ok(voice.pass.picture && !voice.preview && !voice.readyParts)
 assert.ok(voice.pass.limit>0)
 assert.equal((await submit(first)).status,409)
 assert.equal((await submit(voice)).status,202)
 assert.ok(await play(2))
 const final=await get()
 assert.equal(final.pass.next,'final')
 assert.equal(final.pass.limit,0)
 assert.ok(final.pass.audio && !final.preview)
 assert.equal((await submit(final,{voiceId:randomUUID()})).status,409)
 assert.equal((await submit(final)).status,202)
 assert.ok(await play(3))
 assert.equal(reads,1)
 assert.equal(made,2)
 assert.ok((await get()).preview)
 // A new revision with the same picture keeps its keyframe; a changed picture gets a new one.
 assert.equal((await alice(path,'PUT',{...start,revision:1,shots,direction:{production:1}})).status,200)
 assert.equal((await get()).pass.next,'picture')
 assert.equal((await alice(path,'PUT',{...start,revision:2,shots:[{...shots[0],visual:'A paper receipt'}],direction:{production:1}})).status,200)
 assert.equal((await get()).pass.next,'keyframes')
})

for(const checks of [false,true])test((checks?'motion review holds defects and only replaces one take. ':'')+'full motion makes no clips before the final video, and each clip starts from its keyframe',async t=>{
 studio(t)
 const {f,path,alice,org,member,queue,files}=setup()
 if(checks)Object.assign(f.db.sourceFiles!,{motionChecks:true})
 let checksMade=0
 const shots=[{...shot,id:'s1',visual:'A green gift card on a café table'},{...shot,id:'s2',visual:'A ledger page with one new line'}]
 assert.equal((await alice(path,'PUT',{...start,shots})).status,200)
 const get=async()=>await (await alice(path)).json()
 const submit=async (v:any)=>alice(path+'/render','POST',{revision:v.cuts.at(-1).revision,motionLimit:v.pass.clips.reviewLimit,model:v.model,voiceModel:v.narration?.model,castToken:v.castToken,
    stage:v.pass.next,pictureId:v.pass.pictureId,voiceId:v.pass.voiceId,limit:v.pass.limit,approved:true})
 const anchors:boolean[]=[], starts:(Buffer|undefined)[]=[], cuts:boolean[]=[]
 const play=(i:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[i],t.signal,
   async(model,shot,signal,direction,frame)=>{starts.push(frame);return Buffer.from('clip '+shot.id)},
   async(rows,load,signal,direction,progress,read,pass,slides)=>{
    cuts.push(!!slides?.animatic)
    if(pass?.stage==='final')for(const i of [0,1])assert.equal((await load(i)).toString(),'clip '+rows[i]!.id)
    return Buffer.from('video')
   },undefined,
   async(model,prompt,aspect,refs)=>{anchors.push(/Establishing shot/.test(prompt));assert.equal(refs.length,0);return {bytes:PNG,usd:.035}},
   async()=>({bible:{setting:'A café.',wardrobe:{},seating:'One table.',establishing:'A wide shot.'},usd:.01}),undefined,async()=>{
     checksMade++
     return {review:{issue:checksMade===1?'anatomy':'none',sample:3},usd:.003}
   })
 const sketch=await get()
 assert.equal(sketch.model,'tbc/mischief-2')
 assert.deepEqual([sketch.pass.next,sketch.pass.keyframes.missing,sketch.pass.keyframes.total],['keyframes',2,2])
 assert.equal((await submit(sketch)).status,202)
 assert.ok(await play(0))
 // The establishing shot comes first; both shots follow it.
 assert.deepEqual(anchors,[true,false,false])
 const rough=await get()
 assert.equal(rough.pass.next,'picture')
 assert.equal(rough.pass.limit,0)
 const slide=await (await alice(path+'/render','POST',{frame:0})).json()
 assert.equal(slide.svg.match(/First light/g)?.length,1)
 assert.deepEqual([rough.pass.clips.count,rough.pass.clips.credits,rough.pass.clips.frames],[2,checks?210:200,1])
 assert.equal((await submit(rough)).status,202)
 assert.ok(await play(1))
 assert.deepEqual([starts.length,cuts],[0,[true]])
 const final=await get()
 assert.equal(final.pass.next,'final')
 assert.equal(final.pass.limit,checks?210:200)
 if(checks){
   assert.equal(final.pass.clips.reviewLimit,10)
   const key='wrightery-worker-development',item=f.db.data.item.bind(f.db.data)
   Object.assign(f.db.sourceFiles!,{guardDevRenders:true})
   Object.assign(f.db.data,{item:(id:string,pk:string)=>id===key&&pk===key?{read:async()=>({resource:f.rows.get(key)})}:item(id,pk)})
   const lease={id:key,entityName:'WorkerDevLease',session:'owner',expiresAt:new Date(Date.now()+90000).toISOString(),
     handlers:{'http.video.render':3},apiVersion:'0.74.18'}
   f.rows.set(key,lease)
   const balance=balanceOf(f)
   assert.equal((await submit(final)).status,503)
   assert.equal(balanceOf(f),balance)
   f.rows.set(key,{...lease,apiVersion:'0.74.19'})
   assert.equal((await submit({...final,pass:{...final.pass,clips:{}}})).status,409)
 }
 assert.equal((await submit(final)).status,202)
 assert.ok(await play(2))
 assert.equal(starts.length,2)
 assert.ok(starts.every(frame=>frame?.equals(PNG)))
 assert.deepEqual(cuts,[true,false])
 assert.equal([...files.keys()].filter(k=>/\/[0-9a-f]{64}\.mp4$/.test(k)).length,2)
 const review=await get()
 assert.equal(review.newClips,0)
 if(!checks){assert.equal(checksMade,0);return}
 assert.equal(checksMade,2)
 assert.deepEqual(f.rows.get(queue[2])?.motionUsage,{model:f.rows.get(queue[2])?.motionModel,calls:2,usd:.006})
 assert.deepEqual(review.motionReview.issues,[{index:0,issue:'anatomy',sample:3}])
 assert.equal(review.preview,undefined)
 assert.equal(review.readyParts,undefined)
 assert.equal((await submit(review)).status,409)
 const accept=(revision:number,approveMotion:string)=>alice(path+'/render','POST',{revision,approveMotion,approved:true})
 assert.equal((await accept(2,review.motionReview.id)).status,409)
 assert.equal((await accept(1,randomUUID())).status,409)
 assert.equal((await alice(path,'PUT',{...start,revision:1,shots:[{...shots[0],motionTake:randomUUID()},shots[1]]})).status,200)
 assert.equal((await accept(1,review.motionReview.id)).status,409)
 const repair=await get()
 assert.deepEqual([repair.pass.next,repair.pass.limit,repair.newClips],['final',105,1])
 assert.equal(repair.pass.pictureId,final.pass.pictureId)
 // A missing cached report requires human review without another provider request.
 for(const key of files.keys())if(key.endsWith('.motion-v1.json'))files.delete(key)
 assert.equal((await submit(repair)).status,202)
 assert.ok(await play(3))
 assert.equal(starts.length,3)
 assert.equal(checksMade,3)
 const redone=await get()
 assert.deepEqual(redone.motionReview.issues,[{index:1,issue:'unavailable',sample:1}])
 assert.equal((await accept(2,redone.motionReview.id)).status,200)
 const done=await get()
 assert.ok(done.preview&&done.readyParts)
 assert.equal(done.motionReview,undefined)
 assert.equal((await accept(2,redone.motionReview.id)).status,409)
 assert.equal(queue.length,4)
})

test('an edit reply lists only the shots it changes and says how many stayed the same',async t=>{
  const {f,org,path,alice}=setup()
  const agentId=randomUUID(),teamId=randomUUID()
  for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
    const previous=process.env[name];process.env[name]=value
    t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
  }
  const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
  f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
  f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
  f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Test direction',defaultModel:'@default:standard'})
  const rows=[{...shot,id:'s1',seconds:3,voice:'Sales went up.'},{...shot,id:'s2',seconds:3,voice:'But profit fell.'},{...shot,id:'s3',seconds:3,voice:'Why?'}]
  assert.equal((await alice(path,'PUT',{...start,shots:rows,direction:{shortForm:1,production:1}})).status,200)
  f.db.gateway={url:'https://router.example/v1',key:'router'}
  let summary='Moved the chart lower on slide 2.'
  f.db.fetch=async(_,init)=>{
    assert.match(String(init?.body),/becomes one keyframe picture and, when the shot moves, the first frame of its clip/)
    return Response.json({choices:[{message:{content:JSON.stringify({summary,shots:[rows[0],{...rows[1],visual:'A falling bar chart'},rows[2]]})}}],usage:{cost:0.001}})
  }
  const ask=async()=>await (await alice(path+'/chat','POST',{messages:[{role:'user',content:'Change slide 2'}],agentId})).text()
  const text=await ask()
  assert.match(text,/0:03–0:06\*\* But profit fell\. · A falling bar chart/)
  assert.doesNotMatch(text,/Sales went up|Why\?/)
  assert.match(text,/2 other shots unchanged\./)
  const assigned=rows.map((s,i)=>({...s,speaker:i===1?'Rae':'Adam',presenter:i===1?2:1}))
  assert.ok((await alice(path,'PUT',{...start,revision:1,shots:assigned,direction:{shortForm:1,production:1}})).ok)
  // The assistant drops the cast on a visual edit. Applying the proposal must retain the saved speakers.
  const response=await ask()
  const restored=await (await alice(path+'/'+response.match(/Edit #([0-9a-f-]{36})/)![1])).json()
  assert.deepEqual(restored.shots.map((s:any)=>[s.speaker,s.presenter]),[['Adam',1],['Rae',2],['Adam',1]])
  summary='把第 2 页的图表往下移。'
  assert.match(await ask(),/其余 2 个镜头不变。/)
})

test('dev renders require a live compatible worker before reserving keyframe credits. A version refusal can be released',async t=>{
 studio(t)
 const {videoTaskContract}=await import('../packages/api/dist/source-storage.js')
 assert.deepEqual(videoTaskContract('job'),{typeVersion:3,input:{jobId:'job',renderContract:3}})
 const {alice,path,f,queue,member,org}=setup()
 Object.assign(f.db.sourceFiles!,{guardDevRenders:true})
 assert.equal((await alice(path,'PUT',start)).status,200)
 const v=await (await alice(path)).json()
 assert.equal(v.pass.next,'keyframes')
 const submit=()=>alice(path+'/render','POST',{revision:1,model:v.model,voiceModel:v.narration?.model,castToken:v.castToken,
    stage:'keyframes',limit:v.pass.limit,approved:true})
 const key='wrightery-worker-development'
 // The fixture normally serves only the test tenant. Model the separate worker metadata partition.
 const item=f.db.data.item.bind(f.db.data)
 Object.assign(f.db.data,{item:(id:string,pk:string)=>id===key&&pk===key?{read:async()=>({resource:f.rows.get(key)})}:item(id,pk)})
 const lease={id:key,partitionKey:key,organizationId:key,entityName:'WorkerDevLease',session:'owner',
    expiresAt:new Date(Date.now()+90000).toISOString(),handlers:{'http.video.render':3}}
 for(const state of [undefined,{...lease,apiVersion:'0.74.12'},{...lease,session:null},{...lease,expiresAt:new Date().toISOString()},
    {...lease,handlers:{'http.video.render':1}}]){
   if(state)f.rows.set(key,state)
   assert.equal((await submit()).status,503)
   assert.equal(queue.length,0)
   assert.equal(balanceOf(f),100000)
 }
 f.rows.set(key,{...lease,apiVersion:'0.74.13'})
 assert.equal((await submit()).status,202)
 assert.ok(Number(balanceOf(f))<100000)
 const taskId=String(f.rows.get(queue[0])!.taskId)
 f.rows.set(taskId,{id:taskId,entityName:'WorkerTask',organizationId:org,submittedBy:member,type:'http.video.render',
   input:{jobId:queue[0],renderContract:2},status:'failed',lastError:{code:'type-version-unsupported'},executionAttemptCount:0})
 assert.equal((await alice(path+'/render','POST',{failedJobId:queue[0]})).status,200)
 assert.equal(balanceOf(f),100000)
})

test('approval of a short preview is specific to the measured time and precedes cast billing',async t=>{
 studio(t)
 const ctx=setup(),{alice,path,f,files,queue}=ctx
 f.db.sourceFiles!.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const {org,member}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const participants=['Alex','Kim'].map(name=>{
   const id=randomUUID(),key='member-audio-'+id
   f.rows.set(id,{...scope,id,entityName:'Member',entityType:'Agent',name})
   f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId:randomUUID()})
   return id
 })
 const shots=Array.from({length:6},(_,i)=>({...shot,id:'s'+i,voice:'The water has risen again.',speaker:i%2?'Alex':'Kim'}))
 assert.ok((await alice(path,'PUT',{...start,shots,direction:{production:1,duration:2,participants}})).ok)
 const initial=await (await alice(path)).json()
 assert.deepEqual(initial.pass.runtime,{target:30,seconds:12,measured:false})
 const v=await machineCheck(ctx,initial,t.signal)
 assert.equal(v.pass.runtime,undefined) // 27s is within 10%
 const picture=f.rows.get(v.pass.pictureId)!
 Object.assign(picture,{previewTimings:[2.9,3.3,3.7,4.9,2.8,3]})
 const review=await (await alice(path)).json()
 assert.deepEqual(review.pass.runtime,{target:30,seconds:20.6,measured:true})
 const submit=(acceptedSeconds?:number)=>alice(path+'/render','POST',{revision:1,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
   stage:v.pass.next,pictureId:v.pass.pictureId,limit:v.pass.limit,castPreview:1,castReview:'record',approved:true,acceptedSeconds})
 assert.equal((await submit()).status,409)
 assert.equal((await submit(20)).status,409)
 assert.equal(queue.length,1)
 assert.equal(balanceOf(f),100000)
 assert.equal((await submit(20.6)).status,202)
})

test('cast display names follow the authorized role and legacy narrator audio cannot advance',async t=>{
 studio(t)
 const ctx=setup(),{f,path,id,org,member,files,alice}=ctx
 const person=randomUUID(),sample='member-audio-'+person,scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 f.rows.set(person,{...scope,id:person,entityName:'Member',entityType:'Agent',name:'Kim Lee'})
 f.rows.set(sample,{...scope,id:sample,entityName:'MemberAudioSample',memberId:person,fileId:randomUUID()})
 f.db.sourceFiles!.read=async key=>files.get(key)??(key.endsWith('.png')?PNG:undefined)
 const line='Why did Barron’s pick Alcoa?'
 const direction={production:1,participants:[person]}
 const saved=await alice(path,'PUT',{...start,shots:[{...shot,voice:'Narrator: '+line,caption:'旁白：Opening'}],direction})
 assert.equal((await saved.json()).cut.shots[0].voice,line)
 const original=(f.rows.get(id) as any).cuts[0].shots[0]
 assert.equal(original.caption,'Opening')
 original.voice='Narrator: '+line
 const get=async()=> (await alice(path)).json()
 const fresh=await get()
 assert.equal(fresh.cuts[0].shots[0].voice,line)
 assert.deepEqual(fresh.displayNames,[['Voice 1','Kim Lee']])
 const preview=await (await alice(path+'/render','POST',{frame:0})).json()
 assert.match(preview.svg,/>Kim Lee</)
 assert.doesNotMatch(preview.svg,/Voice 1|Narrator:/)
 const key='wrightery-worker-development',item=f.db.data.item.bind(f.db.data)
 Object.assign(f.db.sourceFiles!,{guardDevRenders:true})
 Object.assign(f.db.data,{item:(id:string,pk:string)=>id===key&&pk===key?{read:async()=>({resource:f.rows.get(key)})}:item(id,pk)})
 const lease={id:key,partitionKey:key,organizationId:key,entityName:'WorkerDevLease',session:'owner',
   expiresAt:new Date(Date.now()+90000).toISOString(),handlers:{'http.video.render':3},apiVersion:'0.74.13'}
 f.rows.set(key,lease)
 assert.equal((await alice(path+'/render','POST',{model:fresh.model,voiceModel:fresh.narration.model,castToken:fresh.castToken,
   revision:1,stage:'picture',approved:true,castPreview:1,castReview:'machine',limit:0})).status,503)
 assert.equal(ctx.queue.length,0)
 f.rows.set(key,{...lease,apiVersion:'0.74.14'})
 const approved=await machineCheck(ctx,fresh,t.signal)
 const old=f.rows.get(approved.pass.pictureId) as any
 assert.equal(old.cut.shots[0].voice,line)
 assert.deepEqual(old.displayNames,fresh.displayNames)
 delete old.displayNames
 assert.equal((await get()).pass.pictureId,undefined)
 old.displayNames=fresh.displayNames
 old.cut.shots[0].voice='Narrator: '+line
 const retry=await get()
 assert.equal(retry.pass.pictureId,undefined)
 assert.equal(retry.pass.castReview,'machine')
 assert.equal(retry.pass.limit,0)
 assert.equal(retry.pass.keyframes.missing,0)
 assert.equal(retry.pass.refreshDialogue,1)
})

test('cast preview records assigned samples once, then retries and exports the same track',async t=>{
 studio(t)
 const ctx=setup(),{f,path,org,member,files,alice,queue}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const participants=['Adam','Rae'].map(name=>{
   const id=randomUUID(),key='member-audio-'+id,fileId=randomUUID()
   f.rows.set(id,{...scope,id,entityName:'Member',entityType:'Agent',name})
   f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId})
   files.set(org+'/member-audio/'+id+'/'+fileId,Buffer.from('ID3'+name))
   return id
 })
 f.db.sourceFiles!.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const shots=['Rae','Adam','Rae'].map((speaker,i)=>({...shot,id:'s'+i,speaker,voice:'Line '+i+'.',presenter:1}))
 const save=async(revision:number,rows:object[],extra={})=>{
   assert.ok((await alice(path,'PUT',{...start,revision,shots:rows,direction:{production:1,participants,...extra}})).ok)
   return (await alice(path)).json()
 }
 const roles=shots.map((s,i)=>({...s,speaker:i===1?'Guest':'Host'}))
 assert.deepEqual((await save(0,roles)).voiceLabels,['Host · Adam','Guest · Rae'])
 assert.deepEqual((await save(1,[roles[1],roles[0]])).voiceLabels,['Guest · Rae','Host · Adam'])
 assert.match((await save(2,shots,{voiceModel:'local/kokoro'})).issue,/HeyGen/)
 assert.match((await save(3,shots.map(s=>({...s,speaker:undefined,presenter:undefined})))).issue,/missing/)
 assert.match((await save(4,shots.map(s=>({...s,speaker:undefined})))).issue,/Every spoken line/)
 const initial=await save(5,shots,{duration:1})
 assert.equal(initial.pass.next,'picture')
 assert.equal(initial.pass.castPreview,1)
 assert.equal(initial.pass.limit,0)
 const submit=(v:any,extra={})=>alice(path+'/render','POST',{revision:6,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
   stage:v.pass.next,pictureId:v.pass.pictureId,voiceId:v.pass.voiceId,limit:v.pass.limit,castPreview:v.pass.castPreview,castReview:v.pass.castReview,approved:true,...extra})
 assert.equal((await submit(initial,{castPreview:undefined})).status,409)
 assert.equal((await submit(initial,{limit:1})).status,409)
 const key='wrightery-worker-development',item=f.db.data.item.bind(f.db.data)
 Object.assign(f.db.sourceFiles!,{guardDevRenders:true})
 Object.assign(f.db.data,{item:(id:string,pk:string)=>id===key&&pk===key?{read:async()=>({resource:f.rows.get(key)})}:item(id,pk)})
 const lease={id:key,partitionKey:key,organizationId:key,entityName:'WorkerDevLease',session:'owner',
   expiresAt:new Date(Date.now()+90000).toISOString(),handlers:{'http.video.render':3},apiVersion:'0.65.0'}
 f.rows.set(key,lease)
 assert.equal((await submit(initial)).status,503)
 assert.equal(queue.length,0)
 assert.equal(balanceOf(f),100000)
 f.rows.set(key,{...lease,apiVersion:'0.67.0'})
 assert.equal((await submit(initial)).status,503)
 f.rows.set(key,{...lease,apiVersion:'0.68.1'})
 assert.equal((await submit(initial)).status,503)
 f.rows.set(key,{...lease,apiVersion:'0.69.0'})
 assert.equal((await submit(initial)).status,503)
 f.rows.set(key,{...lease,apiVersion:'0.70.0'})
 assert.equal((await submit(initial)).status,503)
 f.rows.set(key,{...lease,apiVersion:'0.70.1'})
 const approved=await machineCheck(ctx,initial,t.signal)
 assert.ok(approved.pass.limit>0)
 for(const invalid of [{pictureId:undefined},{approved:false},{castReview:undefined},{stage:'final'}])
   assert.equal((await submit(approved,invalid)).status,409)
 const heard:string[]=[],stages:string[]=[]
 const run=(index:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[index+1],t.signal,async()=>{throw Error('unexpected clip')},
   async(rows,load,signal,direction,progress,read,pass)=>{
     stages.push(pass!.stage)
     if(pass?.stage==='voice'){
       for(const r of rows)await read!(r)
       assert.equal(pass.durations,undefined)
       pass.durations=[4,4,4]
       return Buffer.from('approved track')
     }
     assert.equal(read,undefined)
     assert.equal(pass?.track?.toString(),'approved track')
     assert.deepEqual(pass?.durations,[4,4,4])
     if(!index)throw Error('picture interrupted')
     return Buffer.from('movie')
   },async(_,row,sample)=>{
     heard.push(sample!.audio.toString())
     return {bytes:pcm(),rate:24000}
   })
 const get=async()=>await (await alice(path)).json()
 assert.equal((await submit(approved)).status,202)
 assert.equal(await run(0),false)
 const retry=await get(),charged=balanceOf(f)
 assert.ok(Number(charged)<100000)
 assert.equal(retry.pass.voiceId,queue[1])
 assert.equal(retry.pass.next,'picture')
 assert.equal(retry.pass.limit,0)
 assert.equal((await submit(retry)).status,202)
 assert.ok(await run(1))
 const reviewed=await get()
 assert.equal(reviewed.pass.castReview,'cast')
 assert.equal(reviewed.pass.pictureVoiced,1)
 assert.equal(reviewed.pass.voiceId,queue[1])
 assert.equal(reviewed.pass.next,'final')
 const current=f.rows.get(queue[2])!
 f.rows.set(queue[2],{...current,mixVersion:undefined})
 const legacy=await get()
 assert.equal(legacy.pass.castReview,'record')
 assert.equal(legacy.pass.limit,0)
 assert.equal(legacy.pass.voiceId,undefined)
 assert.equal((await submit(reviewed)).status,409)
 f.rows.set(queue[2],current)
 // The actual cast finished earlier than the temporary voices. A prior acceptance cannot authorize this export.
 assert.equal(approved.pass.runtime,undefined)
 assert.deepEqual(reviewed.pass.runtime,{seconds:12,target:15,measured:true})
 assert.equal((await submit(reviewed)).status,409)
 assert.equal((await submit(reviewed,{acceptedSeconds:13.5})).status,409)
 assert.equal(queue.length,3)
 assert.equal((await submit(reviewed,{acceptedSeconds:12})).status,202)
 assert.ok(await run(2))
 assert.deepEqual(stages,['voice','picture','picture','final'])
 assert.deepEqual(heard,['ID3Rae','ID3Adam','ID3Rae'])
 assert.equal(balanceOf(f),charged)
 // Missing reviewed audio must send the creator back to a free preview with saved takes.
 files.delete([...files.keys()].find(k=>k.endsWith('.m4a'))!)
 const repair=await get()
 assert.equal(repair.pass.next,'picture')
 assert.equal(repair.pass.limit,0)
 assert.equal(repair.narration.reused,3)
 assert.equal(repair.pass.voiceId,undefined)
})

test('seven-person roundtable keeps identities, recovers partial takes and records only changed dialogue',async t=>{
 studio(t)
 const ctx=setup(),{f,path,org,member,files,alice,queue}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const names=['Rae Lin','Adam Hill','Morgan Jay','Vic Stone','Mei Wu','Rae Clark','Eli Shaw']
 const participants=names.map(name=>{
   const id=randomUUID(),key='member-audio-'+id,fileId=randomUUID()
   f.rows.set(id,{...scope,id,entityName:'Member',entityType:'Agent',name})
   f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId})
   files.set(org+'/member-audio/'+id+'/'+fileId,Buffer.from('ID3'+name))
   return id
 })
 f.db.sourceFiles!.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const order=[4,1,6,0,3,5,2,4,0,6]
 const rows=order.map((n,i)=>({...shot,id:'s'+i,voice:'Line '+i+'.',speaker:names[n],...(i%2?{presenter:1}:{})}))
 const get=async()=>await (await alice(path)).json()
 let revision=0
 const save=async(shots:object[],voices?:object[])=>{
   assert.ok((await alice(path,'PUT',{...start,revision,shots,direction:{production:1,type:19,participants,voices}})).ok)
   revision++
   return get()
 }
 const submit=(v:any)=>alice(path+'/render','POST',{revision,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
   stage:v.pass.next,pictureId:v.pass.pictureId,voiceId:v.pass.voiceId,limit:v.pass.limit,castPreview:v.pass.castPreview,castReview:v.pass.castReview,approved:true})
 for(const speaker of [undefined,'Rae','Unknown guest']){
   const bad=await save([...rows.slice(0,-1),{...rows.at(-1),speaker,presenter:1}])
   assert.ok(bad.issue)
   assert.equal((await submit(bad)).status,422)
 }
 assert.equal(queue.length,0)
 assert.equal(balanceOf(f),100000)
 const collapsed=await save(rows.map((s,i)=>({...s,speaker:names[i%2]})))
 assert.match(collapsed.issue,/No assigned dialogue/)
 assert.equal((await submit(collapsed)).status,422)
 const initial=await save(rows)
 const choices=initial.cuts.at(-1).direction.voices
 assert.equal(choices.length,7)
 // A review reply swaps all speaker labels and edits one sentence. The saved panel owns the roles.
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const app={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...app,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...app,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...app,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Test direction',defaultModel:'@default:standard'})
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 const reply=rows.map((s,i)=>({...s,speaker:names[i%2],presenter:1,voice:i===1?'旁白：New line.':i===2?rows[0].voice:s.voice}))
 f.db.fetch=async(_,init)=>{
   const {messages}=JSON.parse(String(init?.body))
   assert.equal(messages[0].role,'system')
   assert.match(messages[0].content,/Preserve existing role bindings on edits/)
   return Response.json({choices:[{message:{content:JSON.stringify({summary:'Edit a line',shots:reply})}}],usage:{cost:0.001}})
 }
 const answer=await (await alice(path+'/chat','POST',{messages:[{role:'user',content:'Change line 2'}],agentId})).text()
 const proposal=await (await alice(path+'/'+answer.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.deepEqual(proposal.shots.map((s:any)=>s.speaker),rows.map(s=>s.speaker))
 assert.equal(proposal.shots[1].voice,'New line.')
 for(const [i,name] of names.entries())assert.equal(choices.find((v:any)=>v.key===name).id,participants[i])
 const heard:string[]=[],mixed:string[][]=[]
 let interrupt=true
 const run=async(v:any)=>{
   if(v.pass.castReview==='machine')v=await machineCheck(ctx,v,t.signal)
   assert.equal((await submit(v)).status,202)
   return runVideo(f.db.data,f.db.sourceFiles!,org,member,queue.at(-1)!,t.signal,async()=>{throw Error('unexpected clip')},
    async(rows,load,signal,direction,progress,read,pass)=>{
      if(pass?.stage==='voice'){
        const keys=[]
        for(const s of rows)keys.push((await read!(s)).bytes.toString().split('\0')[0])
        mixed.push(keys)
        pass.durations=rows.map(s=>s.seconds)
        return Buffer.from(keys.join(','))
      }
      assert.equal(pass?.track?.toString(),mixed.at(-1)!.join(','))
      return Buffer.from('movie')
    },async(_,s,sample)=>{
      if(interrupt&&heard.length===6){interrupt=false;throw Error('interrupted')}
      const name=sample!.audio.toString().slice(3)
      heard.push(name)
      return {bytes:pcm(name),rate:24000}
    })
 }
 const approved=await machineCheck(ctx,initial,t.signal)
 assert.equal(await run(approved),false)
 const retry=await get()
 assert.equal(retry.narration.reused,6)
 assert.equal(retry.narration.turns,4)
 assert.ok(retry.pass.limit>0&&retry.pass.limit<approved.pass.limit)
 assert.ok(await run(retry))
 assert.deepEqual(heard,order.map(i=>names[i]))
 assert.deepEqual(mixed[0],heard)
 assert.ok(await run(await get())) // final export
 const balance=balanceOf(f)
 const reordered=rows.toReversed().map(s=>({...s,visual:'A wide panel shot',seconds:4}))
 const visuals=await save(reordered,choices)
 assert.equal(visuals.pass.limit,0)
 assert.deepEqual(visuals.pass.recordedShots,reordered.map(s=>s.id))
 assert.equal(visuals.narration.reused,10)
 assert.ok(await run(visuals))
 assert.deepEqual(mixed[1],heard.toReversed())
 assert.equal(balanceOf(f),balance)
 const edited=reordered.map((s,i)=>i===3?{...s,voice:'New words.'}:s)
 const change=await save(edited,choices)
 assert.equal(change.narration.turns,1)
 assert.equal(change.narration.reused,9)
 assert.ok(await run(change))
 assert.deepEqual(heard.slice(10),[edited[3].speaker])
 const undo=await save(reordered,choices)
 assert.equal(undo.narration.reused,10)
 assert.equal(undo.pass.limit,0)
 const requested=edited.map((s,i)=>i===1?{...s,retake:randomUUID()}:s)
 const retake=await save(requested,choices)
 assert.equal(retake.narration.turns,1)
 assert.ok(await run(retake))
 assert.deepEqual(heard.slice(11),[edited[1].speaker])
 // A changed sample cannot be silently billed against an all-reused quote.
 const before=await save(requested,choices)
 assert.equal(before.pass.limit,0)
 const person=participants[4],fileId=randomUUID()
 Object.assign(f.rows.get('member-audio-'+person)!,{fileId})
 files.set(org+'/member-audio/'+person+'/'+fileId,Buffer.from('ID3New reference'))
 assert.equal((await submit(before)).status,409)
 const after=await get()
 assert.equal(after.narration.turns,2)
 assert.equal(after.narration.reused,8)
 assert.ok(await run(after))
 assert.deepEqual(heard.slice(12),['New reference','New reference'])
 // An incomplete queued roster must stop before any paid request, even for a missing last speaker.
 const broken=await save(requested.map(s=>({...s,voice:'Again '+s.voice})),choices)
 const credits=balanceOf(f)
 assert.equal((await submit(await machineCheck(ctx,broken,t.signal))).status,202)
 const id=queue.at(-1)!
 const bindings=f.rows.get(id)!.bindings
 assert.ok(Array.isArray(bindings))
 bindings.pop()
 let calls=0
 assert.equal(await runVideo(f.db.data,f.db.sourceFiles!,org,member,id,t.signal,
   async()=>{throw Error('no clips')},async()=>{calls++;return Buffer.from('unexpected')}),false)
 assert.equal(calls,0)
 assert.match((await get()).job.error,/Check the selected voice/)
 assert.equal(balanceOf(f),credits)
})

test('validate resolved cast IDs after aliases, retained panel assignments and deliberate overrides',async()=>{
 const {castFor,retainRoles}=await import('../packages/api/dist/video-cast.js')
 const model='heygen/heygen-voice-1'
 const people=['Adrian Vale','Rachel Stein','Sam Blue','Avery Rose','Rae Lin','Rae Clark','Max Cole'].map(name=>({name,id:randomUUID(),fileId:randomUUID(),kind:'Agent'}))
 const line=(speaker:string,i:number)=>({...shot,speaker,id:'s'+i,voice:'Line '+i+'.'})
 const cast=(n:number)=>people.slice(0,n).map(p=>p.id)
 const panel={...start,direction:{participants:cast(7)},shots:people.map((p,i)=>line(p.name,i))}
 const duo={...start,direction:{participants:cast(2)},shots:['Adrian Vale','Adrian'].map(line)}
 assert.match(castFor(duo,people,model).issue!,/Rachel Stein/)
 retainRoles(undefined,panel,people)
 const changed={...panel,direction:structuredClone(panel.direction),shots:['Adrian Vale','Rachel Stein','Adrian Vale'].map(line)}
 retainRoles(panel,changed,people)
 assert.match(castFor(changed,people,model).issue!,/Sam Blue/)
 const confirmed={...changed,direction:{...changed.direction,voices:people.slice(0,2).map(p=>({key:p.name,id:p.id,confirmed:1 as const}))}}
 retainRoles(changed,confirmed,people)
 assert.equal(castFor(confirmed,people,model).issue,undefined)
 const reduced={...confirmed,direction:structuredClone(confirmed.direction),shots:[line('Adrian Vale',0)]}
 retainRoles(confirmed,reduced,people)
 assert.match(castFor(reduced,people,model).issue!,/Rachel Stein/)
})

test('speech rejects silent, clipped, malformed and truncated PCM before caching',async t=>{
 const {speakLine}=await import('../packages/api/dist/video-voice.js')
 for(const bytes of [Buffer.alloc(88000),Buffer.alloc(9000,Buffer.from([255,127])),Buffer.alloc(301),Buffer.from('RIFF'.repeat(4000))]){
  await assert.rejects(speakLine('test','heygen/heygen-voice-1',{...shot,voice:'Hi.'},t.signal,undefined,
    async()=>new Response(new Uint8Array(bytes),{headers:{'content-type':'audio/pcm; rate=44100'}})),/Silent|Invalid/)
 }
})

test('poll has constant storage cost and a dead task reconciles a started render once',async()=>{
 const {alice,org,member,path,f,render,queue}=setup()
 const rows=Array.from({length:60},(_,i)=>({...shot,id:'r'+i,seconds:3,visual:'Scene '+i}))
 assert.ok((await alice(path,'PUT',{...start,shots:rows,direction:{shortForm:1}})).ok)
 assert.equal((await render()).status,202)
 const job=f.rows.get(queue[0])!
 let reads=0
 f.db.sourceFiles!.read=async()=>{reads++;return undefined}
 const poll=async()=>await (await alice(path+'/render','POST',{statusJobId:job.id})).json()
 assert.equal((await poll()).progress.status,0)
 assert.equal(reads,0)
 Object.assign(job,{status:2,updatedAt:new Date().toISOString()})
 assert.equal(typeof job.taskId,"string")
 f.rows.set(String(job.taskId),{id:job.taskId,entityName:'WorkerTask',organizationId:org,submittedBy:member,type:'http.video.render',
   input:{jobId:job.id},status:'failed',executionAttemptCount:2})
 assert.equal((await poll()).refresh,true)
 assert.equal((await (await alice(path)).json()).job.status,-2)
 const reconcile=()=>alice(path+'/render','POST',{failedJobId:job.id})
 assert.equal((await reconcile()).status,200)
 assert.equal((await reconcile()).status,409)
 assert.equal(balanceOf(f),100000)
 assert.equal((await render()).status,202)
 assert.equal(queue.length,2)
})

test('repair a missing establishing preview and settle delayed siblings before returning failure',async t=>{
 studio(t)
 const {alice,path,f,queue,org,member,files}=setup()
 const rows=[{...shot,id:'first',visual:'A tower'},{...shot,id:'second',visual:'A mountain'}]
 assert.ok((await alice(path,'PUT',{...start,shots:rows,direction:{production:1}})).ok)
 const put=f.db.sourceFiles!.put
 let fail=true,calls=0
 f.db.sourceFiles!.put=async(k,b)=>{
   if(fail&&k.endsWith('.jpg')){fail=false;throw Error('simulated lost derivative')}
   return put(k,b)
 }
 const run=async()=>{
   const v=await (await alice(path)).json()
   assert.equal((await alice(path+'/render','POST',{revision:1,model:v.model,stage:v.pass.next,limit:v.pass.limit,approved:true})).status,202)
   return runVideo(f.db.data,f.db.sourceFiles!,org,member,queue.at(-1)!,t.signal,async()=>{throw Error('unexpected footage')},
    undefined,undefined,async()=>{
      calls++
      if(calls===2)throw Error('failed draw')
      if(calls===3)await new Promise(resolve=>setTimeout(resolve,50))
      return {bytes:PNG,usd:.03}
    },async()=>({bible:{setting:'A lake.',wardrobe:{},seating:'A raft.',establishing:'Lake at dawn.'},usd:.01}))
 }
 assert.equal(await run(),false)
 assert.equal(calls,1)
 assert.equal(await run(),false)
 assert.equal(calls,3)
 assert.equal([...files.keys()].filter(k=>k.endsWith('.jpg')).length,2)
 const invoice=[...f.rows.values()].find(r=>r.entityName==='CreditUsage'&&r.ownerId===queue[1])!
 assert.ok(Array.isArray(invoice.breakdown))
 assert.equal(invoice.breakdown[0].images,1)
 assert.equal(await run(),true)
 assert.equal(calls,4)
})

test('new commercials open with a picture quote and never authorize an old text-only preview',async t=>{
 studio(t)
 const {f,path,alice,queue,files}=setup()
 const shots=['Ice city lights up','The can comes into view'].map((visual,i)=>({...shot,id:'s'+i,voice:'',caption:'',visual}))
 const direction={sound:4,type:12,production:0}
 assert.equal((await alice(path,'PUT',{...start,shots,direction})).status,200)
 const get=async()=>await (await alice(path)).json()
 const v=await get()
 assert.equal(v.pass.next,'keyframes')
 assert.equal(v.pass.keyframes.missing,2)
 assert.equal(v.pass.keyframes.reference,1)
 assert.ok(v.pass.limit>0)
 assert.ok(!('canRehearse' in v.pass)&&!('rehearsal' in v.pass))
 const before=balanceOf(f)
 const submit=(extra:object)=>alice(path+'/render','POST',{revision:1,model:v.model,castToken:v.castToken,
   stage:'keyframes',limit:v.pass.limit,approved:true,...extra})
 for(const extra of [{stage:'picture',rehearsal:1,limit:0},{rehearsal:1},{stage:'picture',limit:0},{approved:false}])
   assert.equal((await submit(extra)).status,409)
 assert.equal(queue.length,0)
 assert.equal(balanceOf(f),before)
 assert.equal((await submit({})).status,202)
 const id=queue[0],row=f.rows.get(id)!
 f.rows.set(id,{...row,status:4,stage:'picture',rehearsal:1,measured:[1,1]})
 f.db.sourceFiles!.read=async key=>files.get(key)??PNG
 const after=await get()
 assert.equal(after.pass.next,'picture')
 assert.equal(after.pass.shotDurations,undefined)
 assert.equal(after.pass.pictureId,undefined)
 assert.equal(after.pass.picture,undefined)
 assert.ok(!('rehearsal' in after.pass))
})

test('a variable-length quote, render and settlement count unique source footage, then reuse it',async()=>{
 const {alice,f,path,render,run,count,queue}=setup()
 const opening={...shot,visual:'Dark city',motion:'A bubble rises and lights the city',seconds:8}
 const close={...shot,id:'pack',visual:'Product on ice',seconds:4}
 const cut={...start,shots:[opening,close,{...opening,id:'same'}]}
 assert.equal((await alice(path,'PUT',cut)).status,200)
 const view=await (await alice(path)).json()
 assert.equal(view.shotLimits['tbc/mischief-2'],15)
 assert.equal(view.shotLimits['bytedance/seedance-2.6'],30)
 assert.equal(view.newSeconds,15)
 assert.equal(view.limit,300)
 assert.equal((await alice(path+'/render','POST',{revision:1,model:view.model,limit:200})).status,409)
 assert.equal((await render()).status,202)
 assert.deepEqual(f.rows.get(queue[0])!.sourceSeconds,[10,5,10])
 assert.equal(await run(0),true)
 assert.equal(count(),2)
 const bill=[...f.rows.values()].find(r=>r.entityName==='CreditUsage'&&r.ownerId===queue[0])!
 assert.deepEqual(bill.breakdown,[{service:9,model:view.model,gateway:2,calls:2,seconds:15,usd:0.3,credits:300}])
 await alice(path,'PUT',{...cut,revision:1,shots:[{...opening,caption:'A new day'},close]})
 assert.equal((await (await alice(path)).json()).newSeconds,0)
 await alice(path,'PUT',{...cut,revision:2,shots:[{...opening,motion:'Lights go out'}]})
 assert.equal((await (await alice(path)).json()).newSeconds,10)
})

test('a continuous 30s ad uses one request and reserves only its own duration',async()=>{
 const {alice,path,queue,render,run,count}=setup()
 const clip={...shot,seconds:30,motion:'Day turns to night, the lights come on.'}
 const model='bytedance/seedance-2.6'
 const direction={videoModel:model,sound:4,shortForm:1 as const}
 await alice(path,'PUT',{...start,direction,shots:[clip]})
 const view=await (await alice(path)).json()
 assert.equal(view.newSeconds,30)
 assert.equal(view.newClips,1)
 assert.equal(view.limit,7581.6)
 const calls: {duration:number;generate_audio:boolean;prompt:string}[]=[]
 await assert.rejects(makeClip('test',model,clip,new AbortController().signal,async(_,init)=>{
   calls.push(JSON.parse(String(init?.body)))
   return Response.json({}, {status:400})
 },direction),/refused/)
 assert.equal(calls.length,1)
 const [sent]=calls
 assert.equal(sent.duration,30)
 assert.ok(sent.generate_audio)
 assert.match(sent.prompt,/Day turns to night/)
 assert.equal((await render()).status,202)
 assert.equal(await run(0),true)
 assert.equal(count(),1)
 await alice(path,'PUT',{...start,revision:1,direction:{...direction,videoModel:'tbc/mischief-2'},shots:[clip]})
 assert.equal((await render()).status,422)
 assert.equal(queue.length,1)
})

test('director timing follows model capacity and does not fragment a single action or a dialogue turn',async()=>{
 const {shotPlan,timedShots}=await import('../packages/api/dist/video-planning.js')
 const {sourceLength,shotCapacity}=await import('../packages/api/dist/video-direction.js')
 const {supportsStudioMix}=await import('../packages/api/dist/videos.js')
 assert.ok(!supportsStudioMix('0.70.3',true))
 assert.ok(supportsStudioMix('0.71.0',true))
 for(const [model,seconds,source] of [['tbc/mischief-2',8,10],['bytedance/seedance-2.6-flash',30,30],['alibaba/happywan',45,45],['meta/muse-video-2',2,4]] as const){
   const cut={...start,direction:{videoModel:model},shots:[]}
   const plan=shotPlan(cut,{mode:'storyboard',seconds,draft:undefined})
   const one=timedShots(cut,[{...shot,seconds}],plan,seconds)!
   assert.equal(one.length,1)
   assert.equal(sourceLength(model,one[0]),source)
 }
 assert.equal(shotCapacity({production:3,videoModel:'tbc/mischief-2'}),30)
})

test('default commercial flow keeps the reveal out of the starter image, through approval and one long take',async t=>{
 studio(t)
 const {f,org,path,alice,member,queue}=setup()
 const agentId=randomUUID(),teamId=randomUUID()
 for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
   const previous=process.env[name];process.env[name]=value
   t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
 }
 const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
 f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
 f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
 f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Test direction',defaultModel:'@default:standard'})
 const direction={type:12,shortForm:1,sound:4,videoModel:'bytedance/seedance-2.6',duration:2}
 const brief='A continuous 30-second commercial about a city waking up.'
 assert.ok((await alice(path,'PUT',{...start,brief,direction,shots:[]})).ok)
 f.db.gateway={url:'https://router.example/v1',key:'router'}
 const planned={...shot,seconds:30,caption:'',visual:'Dark windows at night',motion:'A bubble pops. All windows light up.'}
 f.db.fetch=async(_,init)=>{
   assert.match(String(init?.body),/integer 1 to 30/)
   assert.match(String(init?.body),/prefer a single take/)
   return Response.json({choices:[{message:{content:JSON.stringify({summary:'One take',directorReview:{opening:'A single unlit window creates mystery.',payoff:'The whole skyline lights up.',design:'One continuous move ties the bubble to the city.'},shots:[planned]})}}],usage:{cost:0.001}})
 }
 const text=await (await alice(path+'/chat','POST',{messages:[{role:'user',content:'Draft storyboard'}],planning:{mode:'storyboard'},agentId})).text()
 const proposal=await (await alice(path+'/'+text.match(/Edit #([0-9a-f-]{36})/)![1])).json()
 assert.deepEqual(proposal.shots,[planned])
 assert.ok((await alice(path,'PUT',{...start,brief,direction,revision:1,shots:proposal.shots})).ok)
 const get=async()=>await (await alice(path)).json()
 const images:string[]=[],motion:string[]=[]
 for(const [i,stage] of ['keyframes','picture','final'].entries()){
   const v=await get()
   assert.equal(queue.length,i)
   assert.equal(v.pass.next,stage)
   assert.equal(v.newSeconds,30)
   if(i===1)assert.equal(v.pass.limit,0)
   assert.equal(motion.length,0)
   const body={revision:2,model:v.model,castToken:v.castToken,stage,pictureId:v.pass.pictureId,limit:v.pass.limit,approved:true}
   assert.equal((await alice(path+'/render','POST',{...body,approved:false})).status,409)
   assert.equal((await alice(path+'/render','POST',body)).status,202)
   const ok=await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[i],t.signal,
     async(model,s,signal,d,frame)=>{assert.ok(frame?.equals(PNG));motion.push(s.motion!);return Buffer.from('clip')},
     async()=>Buffer.from('cut'),undefined,
     async(model,prompt)=>{images.push(prompt);return {bytes:PNG,usd:.035}},
     async()=>({bible:{setting:'Night',wardrobe:{},seating:'',establishing:'A can'},usd:.01}))
   assert.equal(ok,true,String(f.rows.get(queue[i])?.error))
 }
 assert.equal(images.length,2)
 assert.match(images[1],/Dark windows/)
 assert.doesNotMatch(images[1],/windows light up/)
 assert.deepEqual(motion,[planned.motion])
 assert.equal((await get()).newSeconds,0)
})

test('animation export is scoped, idempotent, independent of paid revisions and gated by the worker lease',async()=>{
 const {alice,bob,f,path,files,org,member,id,balance,queue}=setup()
 const jobs:string[]=[]
 Object.assign(f.db.sourceFiles!,{guardDevRenders:true,animation:async(jobId:string)=>jobs.push(jobId)})
 assert.ok((await alice(path,'PUT',{...start,shots:[]})).ok)
 const animation={revision:1,look:"city",length:8,title:"New city"}
 const submit=(patch={})=>alice(path+'/render','POST',{animation:{...animation,...patch}})
 assert.equal((await submit({look:"bad"})).status,400)
 assert.equal((await submit({photo:"file:///tmp/photo.png"})).status,400)
 assert.equal((await submit({revision:2})).status,409)
 assert.equal((await submit()).status,503)
 const key="wrightery-worker-development"
 const item=f.db.data.item.bind(f.db.data)
 Object.assign(f.db.data,{item:(id:string,pk:string)=>id===key&&pk===key?{read:async()=>({resource:f.rows.get(key)})}:item(id,pk)})
 f.rows.set(key,{id:key,partitionKey:key,organizationId:key,entityName:"WorkerDevLease",session:"owner",
   handlers:{"http.video.animation":1},expiresAt:new Date(Date.now()+90000).toISOString()})
 const response=await submit()
 assert.equal(response.status,202)
 const {jobId}=await response.json()
 assert.equal((await (await submit()).json()).jobId,jobId)
 assert.equal((await submit({title:"Other"})).status,409)
 assert.equal((await bob(path+'/render','POST',{animationStatus:jobId})).status,404)
 const base=org+'/videos/'+id+'/animation/'+member+'/'+jobId
 assert.equal(JSON.parse(files.get(base+'.json')!.toString()).title,"New city")
 files.set(base+'.mp4',Buffer.from('video'))
 assert.equal((await (await submit()).json()).url,"preview:"+base+".mp4")
 assert.deepEqual(jobs,[jobId])
 assert.equal(queue.length,0)
 assert.equal(balance.creditBalance,100000)
})

test('picture commands hold one slide across tabs, reject stale approval and do not pay or advance',async t=>{
 studio(t)
 const {f,path,alice,bob,queue}=setup()
 const pics=[shot,{...shot,id:'two',visual:'A mountain',caption:'Ridge'}]
 const view=async()=>await (await alice(path)).json()
 const picture=(action:string,revision=1,shotId='two',visual?:string)=>alice(path,'PUT',{revision,pictureReview:{action,shotId,visual}})
 let ready=true
 f.db.sourceFiles!.read=async k=>ready&&k.includes('/keyframes/')?PNG:undefined
 assert.equal((await alice(path,'PUT',{...start,shots:pics,direction:{production:1}})).status,200)
 assert.equal((await bob(path,'PUT',{revision:1,pictureReview:{action:'open',shotId:'two'}})).status,404)
 assert.equal((await picture('open')).status,200)
 assert.equal((await view()).pictureReview.shotId,'two')
 assert.equal((await picture('open',1,'one')).status,409)
 assert.equal((await alice(path,'PUT',{...start,revision:1,direction:{slideSet:randomUUID()}})).status,409)
 const redirect=(from:string,shotId:string,revision=1)=>alice(path,'PUT',{revision,pictureReview:{action:'retarget',from,shotId}})
 assert.equal((await redirect('other','one')).status,409)
 assert.equal((await redirect('two','one')).status,200)
 assert.equal((await view()).pictureReview.shotId,'one')
 assert.equal((await redirect('one','two')).status,200)
 assert.equal((await picture('approve')).status,409)
 assert.equal((await alice(path,'PUT',{...start,revision:1})).status,409)
 assert.equal((await alice(path+'/render','POST',{revision:1,stage:'picture',approved:true})).status,409)
 assert.equal((await picture('replace',1,'two','A mountain')).status,409)
 assert.equal((await picture('replace',1,'two','Level horizon with mountain upright')).status,200)
 assert.equal((await redirect('two','one',2)).status,409)
 const changed=(await view()).cuts.at(-1)
 assert.deepEqual(changed.shots,[shot,{...pics[1],visual:'Level horizon with mountain upright'}])
 assert.equal((await picture('approve')).status,409)
 ready=false
 assert.equal((await picture('approve',2)).status,409)
 ready=true
 assert.equal((await alice(path+'/render','POST',{revision:2,stage:'picture',approved:true})).status,409)
 assert.equal((await picture('approve',2)).status,200)
 assert.equal((await view()).pictureReview,undefined)
 assert.deepEqual(queue,[])
})

test('scoped director conversation produces a proposal only for the held picture, without rendering or approving',async t=>{
  studio(t)
  const {f,org,path,alice}=setup()
  const agentId=randomUUID(),teamId=randomUUID()
  for(const [name,value] of Object.entries({VIDEO_TEAM_ID:teamId,VIDEO_TEAM_SITE:'example.org'})){
    const previous=process.env[name];process.env[name]=value
    t.after(()=>{if(previous)process.env[name]=previous;else delete process.env[name]})
  }
  const scope={organizationId:org,partitionKey:org,ownedBy:f.ownerId}
  f.rows.set(teamId,{...scope,id:teamId,entityName:'Team',members:[{entityName:'Agent',id:agentId}],webSites:['example.org'],visibility:1,publishAudience:1})
  f.rows.set('setting-web-sites',{...scope,id:'setting-web-sites',entityName:'Setting',entityType:'WebSites',value:{domains:['example.org']}})
  f.rows.set(agentId,{...scope,id:agentId,entityName:'Member',entityType:'Agent',agentVersion:1,status:1,name:'Director',instruction:'Test direction',defaultModel:'@default:standard'})
  const shots=[shot,{...shot,id:'two',visual:'Sideways house'}]
  f.db.sourceFiles!.read=async k=>k.includes('/keyframes/')?PNG:undefined
  assert.ok((await alice(path,'PUT',{...start,shots,direction:{shortForm:1,production:1}})).ok)
  const ask=(shotId='two')=>alice(path+'/chat','POST',{messages:[{role:'user',content:'第二页不是竖着的。'}],agentId,pictureTarget:{revision:1,shotId}})
  assert.equal((await ask()).status,409)
  assert.ok((await alice(path,'PUT',{revision:1,pictureReview:{action:'open',shotId:'two'}})).ok)
  assert.equal((await ask('one')).status,409)
  f.db.gateway={url:'https://router.example/v1',key:'router'}
  let content='Just change the template'
  f.db.fetch=async(_,init)=>{
    assert.match(String(init?.body),/Sideways house/)
    assert.doesNotMatch(String(init?.body),/Daylight on a quiet lake/)
    return Response.json({choices:[{message:{content}}],usage:{cost:0.001}})
  }
  assert.doesNotMatch(await (await ask()).text(),/Edit #/)
  content=JSON.stringify({visual:'An upright house',summary:'扶正房子',shots:[]})
  const answer=await (await ask()).text()
  assert.match(answer,/Edit #/)
  const proposal=await (await alice(path+'/'+answer.match(/Edit #([0-9a-f-]{36})/)![1])).json()
  assert.deepEqual(proposal.shots,[shot,{...shots[1],visual:'An upright house'}])
  const unchanged=await (await alice(path)).json()
  assert.equal(unchanged.pictureReview.shotId,'two')
  assert.deepEqual(unchanged.cuts.at(-1).shots,shots)
})

test('recreate all slides quotes a fresh set, waits for approval, and preserves prior pictures for undo',async t=>{
 studio(t)
 const {f,path,alice,org,member,queue,files}=setup()
 const initial={...start,shots:[shot,{...shot,id:'two',visual:'Tree near lake'}],direction:{production:1}}
 const get=async()=> (await alice(path)).json()
 const draw=(v:any,patch={})=>alice(path+'/render','POST',{revision:v.cuts.at(-1).revision,model:v.model,
   stage:'keyframes',limit:v.pass.limit,castToken:v.castToken,approved:true,...patch})
 const play=(i:number)=>runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[i],t.signal,async()=>{throw Error('no clips')},
   async()=>{throw Error('no preview')},undefined,async()=>({bytes:PNG,usd:.02}),async(_,input)=>{
     if(i===0)assert.equal(input.redraw,undefined)
     else{
       assert.equal(input.brief,'Sunset by the water')
       assert.deepEqual(input.redraw,{description:'Blue sky',instructions:'Use watercolors'})
     }
     return {bible:{setting:'River',wardrobe:{},seating:'One table',establishing:'Wide shot'},usd:.01}
   })
 assert.ok((await alice(path,'PUT',initial)).ok)
 const draft=await get()
 assert.equal((await draw(draft)).status,202)
 assert.ok(await play(0))
 const old=await get(), before=new Set(files.keys())
 assert.equal(old.pass.next,'picture')
 const redo={...initial,revision:1,brief:'Sunset by the water',description:'Blue sky',
   direction:{...initial.direction,slideSet:randomUUID(),instructions:'Use watercolors'}}
 assert.equal((await alice(path,'PUT',{...redo,direction:{slideSet:'bad'}})).status,400)
 assert.ok((await alice(path,'PUT',redo)).ok)
 assert.equal((await alice(path,'PUT',redo)).status,409)
 const next=await get()
 assert.equal(next.pass.next,'keyframes')
 assert.equal(next.pass.keyframes.missing,2)
 assert.equal(next.pass.keyframes.reference,1)
 assert.equal(next.pass.limit,old.pass.keyframes.recreateLimit)
 assert.equal(next.pass.limit,draft.pass.limit)
 assert.equal((await draw(old)).status,409)
 assert.equal((await draw(next,{stage:undefined})).status,409)
 assert.equal((await draw(next,{approved:false})).status,409)
 assert.equal(queue.length,1)
 assert.equal((await draw(next)).status,202)
 assert.equal((await alice(path,'PUT',{...redo,revision:2,direction:{slideSet:randomUUID()}})).status,409)
 assert.ok(await play(1))
 const refreshed=await get()
 assert.equal(refreshed.pass.next,'picture')
 assert.equal(refreshed.pass.pictureId,undefined)
 assert.equal(refreshed.pass.keyframes.missing,0)
 assert.equal(queue.length,2)
 assert.ok([...before].every(k=>files.has(k)))
 assert.equal([...files.keys()].filter(k=>!before.has(k)&&k.endsWith('.png')).length,3)
 assert.equal((await (await alice(path+'/render','POST',{frame:0})).json()).drawn,true)
 assert.ok((await alice(path,'PUT',{...initial,revision:2})).ok)
 assert.equal((await get()).pass.keyframes.missing,0)
})

test('adding an off-camera voice keeps the saved pictures, including each frame preview, without charging',async t=>{
 studio(t)
 const {f,path,alice,org,member,queue,files}=setup()
 const id=randomUUID(),sample='member-audio-'+id,scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 f.rows.set(id,{...scope,id,entityName:'Member',entityType:'Agent',name:'Robin',avatar:'portrait.jpeg'})
 f.rows.set(sample,{...scope,id:sample,entityName:'MemberAudioSample',memberId:id,fileId:randomUUID()})
 const get=async()=> (await alice(path)).json()
 const rows=Array.from({length:14},(_,i)=>({...shot,id:'s'+i,voice:'Line '+i,speaker:'Robin',visual:'Martian city '+i}))
 const direction={shortForm:1,production:3}
 const old={...start,shots:rows,direction}
 assert.ok((await alice(path,'PUT',old)).ok)
 const v=await get()
 assert.equal((await alice(path+'/render','POST',{revision:1,model:v.model,voiceModel:v.narration.model,stage:'keyframes',
   limit:v.pass.limit,castToken:v.castToken,approved:true})).status,202)
 assert.ok(await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[0],t.signal,async()=>{throw Error('no clips')},
   async()=>{throw Error('no preview')},undefined,async()=>({bytes:PNG,usd:.02}),
   async()=>({bible:{setting:'Mars',wardrobe:{},seating:'None',establishing:'Wide'},usd:.01})))
 const cost=balanceOf(f),size=files.size
 const add={...old,revision:1,direction:{...direction,participants:[id]}}
 assert.ok((await alice(path,'PUT',add)).ok)
 const saved=await get()
 assert.equal(saved.pass.next,'picture')
 assert.equal(saved.pass.keyframes.total,14)
 assert.equal(saved.pass.keyframes.missing,0)
 assert.equal(saved.pass.limit,0)
 assert.equal(saved.pass.castPreview,1)
 for(let frame=0;frame<14;frame++)assert.equal((await (await alice(path+'/render','POST',{frame})).json()).drawn,true)
 assert.equal(files.size,size)
 assert.equal(queue.length,1)
 assert.equal(balanceOf(f),cost)
 // A visible change on one slide must leave the other thirteen alone.
 assert.ok((await alice(path,'PUT',{...add,revision:2,shots:rows.map((s,i)=>i===3?{...s,visual:'Robin on Mars'}:s)})).ok)
 const next=await get()
 assert.equal(next.pass.keyframes.missing,1)
 assert.equal((await (await alice(path+'/render','POST',{frame:3})).json()).drawn,false)
 assert.equal((await (await alice(path+'/render','POST',{frame:4})).json()).drawn,true)
})

test('cast recording survives a lost acknowledgement and resumes an orphaned take at a lower quote',async t=>{
 studio(t)
 const ctx=setup(),{f,path,org,member,files,alice,queue}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const id=randomUUID(),key='member-audio-'+id,fileId=randomUUID()
 f.rows.set(id,{...scope,id,entityName:'Member',entityType:'Agent',name:'Lee'})
 f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:id,fileId})
 files.set(org+'/member-audio/'+id+'/'+fileId,Buffer.from('ID3sample'))
 const store=f.db.sourceFiles!
 store.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const info=new Map()
 store.put=async(k,b,metadata)=>{files.set(k,Buffer.from(b));if(metadata)info.set(k,{...metadata,size:b.length})}
 store.takeInfo=async k=>info.get(k)
 const shots=[1,2,3,4].map(i=>({...shot,id:'s'+i,voice:'Line '+i,visual:'View '+i}))
 assert.ok((await alice(path,'PUT',{...start,direction:{participants:[id]},shots})).ok)
 const get=async()=> (await alice(path)).json()
 const quote=await machineCheck(ctx,await get(),t.signal)
 const submit=(v:any)=>alice(path+'/render','POST',{revision:1,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
   stage:'picture',pictureId:v.pass.pictureId,limit:v.pass.limit,castPreview:1,castReview:'record',approved:true})
 assert.equal((await submit(quote)).status,202)
 const item=f.db.data.item.bind(f.db.data)
 let transient=true,lost=true,blocked=true
 Object.assign(f.db.data,{item:(k:string,pk:string)=>{
   const original=item(k,pk)
   if(k!==queue[1])return original
   const replace=original.replace.bind(original)
   return Object.assign(original,{replace:async (doc:any,opts:any)=>{
     if(doc.status===2&&doc.spoken===1&&transient){transient=false;throw Error('timeout')}
     if(doc.status===2&&doc.spoken===2&&lost){lost=false;await replace(doc,opts);throw Error('timeout after commit')}
     if(doc.status===2&&doc.spoken===3&&blocked)throw Object.assign(Error('write unavailable'),{code:400})
     return replace(doc,opts)
   }})
 }})
 const spoken:string[]=[]
 const run=()=>runVideo(f.db.data,store,org,member,queue.at(-1)!,t.signal,async()=>{throw Error('no clip')},
   async(rows,load,signal,d,progress,read,pass)=>{
     if(pass?.stage==='voice'){
       for(const s of rows)await read!(s)
       pass.durations=rows.map(()=>3)
     }
     return Buffer.from('media')
   },async(_,s)=>{spoken.push(s.id);return {bytes:pcm(),rate:44100}})
 assert.equal(await run(),false)
 assert.deepEqual(spoken,['s1','s2','s3'])
 const next=await get()
 assert.match(next.job.error,/One more take was found/)
 assert.equal(next.narration.reused,3)
 assert.equal(next.narration.turns,1)
 assert.ok(next.pass.limit>0 && next.pass.limit<quote.pass.limit)
 assert.equal((await submit(quote)).status,409)
 const failed=f.rows.get(queue[1])!
 failed.error='Could not finish shot 1 of 4. Saved shots can be reused.'
 store.takeInfo=async k=>({size:files.get(k)?.length})
 const legacy=await get()
 assert.equal(legacy.narration.reused,3)
 assert.equal(legacy.narration.turns,1)
 blocked=false
 assert.equal((await submit(legacy)).status,202)
 assert.ok(await run())
 assert.deepEqual(spoken,['s1','s2','s3','s4'])
 assert.equal((await get()).pass.castReview,'cast')
})

test('transient polling and download failures retry reads, never a paid video submission',async t=>{
 const url='https://openrouter.ai/api/v1/videos'
 let posts=0,polls=0,downloads=0
 const bytes=await makeClip('test','tbc/mischief-2',shot,t.signal,async(address,init)=>{
  if(init?.method==='POST'){
   posts++
   return Response.json({id:'abc',polling_url:url+'/abc'})
  }
  if(address===url+'/abc'){
   if(++polls===1)return new Response(null,{status:503})
   return Response.json({status:'completed',unsigned_urls:[url+'/abc/content']})
  }
  assert.equal(address,url+'/abc/content')
  if(++downloads===1)throw Error('network')
  return new Response('0000ftypvideo')
 })
 assert.equal(bytes.toString(),'0000ftypvideo')
 assert.deepEqual([posts,polls,downloads],[1,2,2])
})

test('a declined shot is identified without exposing provider messages or repeating paid calls',async t=>{
 const {f,org,member,alice,path,render,queue,files}=setup()
 assert.equal((await alice(path,'PUT',{...start,shots:[shot,{...shot,id:'two',visual:'A hillside'}]})).status,200)
 assert.equal((await render()).status,202)
 let posts=0
 const original=f.db.sourceFiles!.put
 f.db.sourceFiles!.put=async(...args)=>{await original(...args);throw Error('acknowledgement lost')}
 const ok=await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue[0],t.signal,
   async(model,row)=>row.id==='one'?Buffer.from('first'):makeClip('test',model,row,t.signal,async(_,init)=>{
    if(init?.method==='POST'){posts++; return Response.json({id:'abc',polling_url:'https://openrouter.ai/api/v1/videos/abc'})}
    return Response.json({status:'failed',error:'Generated video rejected by content moderation. secret'})
   }))
 assert.equal(ok,false)
 assert.equal(posts,1)
 const retry=await (await alice(path)).json()
 assert.equal(retry.newClips,1)
 assert.match(retry.job.error,/Shot 2 of 2.*content rules/)
 assert.doesNotMatch(retry.job.error,/secret/)
 assert.equal(files.size,1)
})

test('a new form draft cannot spend on slides before its mode and style are resolved',async t=>{
 const previous=process.env.VIDEO_STUDIO_ENABLED
 process.env.VIDEO_STUDIO_ENABLED='1'
 t.after(()=>{if(previous===undefined)delete process.env.VIDEO_STUDIO_ENABLED;else process.env.VIDEO_STUDIO_ENABLED=previous})
 const {alice,path,render,queue}=setup()
 assert.ok((await alice(path,'PUT',{...start,shots:[]})).ok)
 assert.ok((await alice(path,'PUT',{...start,revision:1,direction:{production:1}})).ok)
 const blocked=await render()
 assert.equal(blocked.status,422)
 assert.match((await blocked.json()).message,/production mode and style/)
 assert.deepEqual(queue,[])
 const direction={production:1,otherMode:1,customStyle:'Paper silhouettes change with each speaker.'}
 assert.ok((await alice(path,'PUT',{...start,revision:2,direction})).ok)
 const view=await (await alice(path)).json()
 assert.equal(view.requireStyle,1)
 assert.deepEqual(view.cuts.at(-1).direction,direction)
 assert.doesNotMatch(view.issue??'',/production mode and style/)
 assert.deepEqual(queue,[])
})

test('first storyboard timing notes respect the requested clock and never treat estimates as recordings',async()=>{
 const {proposalTimingNote}=await import('../packages/api/dist/video-runtime.js')
 const line={...shot,voice:'This lake is completely frozen.'}
 const cut={...start,direction:{shortForm:1,duration:2},shots:[line,shot]}
 assert.match(proposalTimingNote(cut,false),/Estimated running time 7s · Target 30s.*example/)
 assert.match(proposalTimingNote(cut,true,5),/预计时长 7 秒 · 目标 5 秒.*删减/)
 assert.equal(proposalTimingNote(cut,false,7),'')
 assert.match(proposalTimingNote({...cut,direction:{shortForm:1}},false),/Target 10s/)
 assert.equal(proposalTimingNote({...cut,shots:[shot]},false),'')
 for(const mode of [{type:12},{sound:4}])
   assert.equal(proposalTimingNote({...cut,direction:{...cut.direction,...mode}},false),'')
})

test('edit budgets follow the measured speaker and account for silent beats and locked timelines',async()=>{
 const {runtimeGap,pacingGuide}=await import('../packages/api/dist/video-runtime.js')
 const line={...shot,voice:'This lake is completely frozen.'}
 const cut={...start,direction:{duration:2},shots:[line,shot]}
 assert.match(pacingGuide(cut,30,false,[2,5]),/Current measured cut 7 seconds.*63 spoken English words/)
 assert.deepEqual(runtimeGap(cut,[29,5]),{target:30,seconds:34,measured:true})
 assert.deepEqual(runtimeGap({...cut,parts:[{start:0,end:3}]},[12,5]),{target:30,seconds:20,measured:true})
 for(const variant of [{duration:0},{duration:2,type:12},{duration:2,sound:4},{duration:5}])
   assert.equal(runtimeGap({...cut,direction:variant},[2,5]),undefined)
 assert.equal(runtimeGap({...cut,shots:[shot]}),undefined)
 assert.equal(runtimeGap(cut,[2]),undefined)
 assert.deepEqual(runtimeGap({...cut,direction:{duration:0,shortForm:1}},[2,5]),{seconds:7,target:10,measured:true})
})

test('a hybrid motion repair checks only visible footage and keeps the approved cast track',async t=>{
 studio(t)
 const ctx=setup(),{f,path,org,member,files,alice,queue}=ctx
 const scope={partitionKey:org,organizationId:org,ownedBy:member,createdBy:member}
 const actor=randomUUID(),key='member-audio-'+actor,fileId=randomUUID()
 f.rows.set(actor,{...scope,id:actor,entityName:'Member',entityType:'Agent',name:'Rae'})
 f.rows.set(key,{...scope,id:key,entityName:'MemberAudioSample',memberId:actor,fileId})
 files.set(org+'/member-audio/'+actor+'/'+fileId,Buffer.from('ID3Rae'))
 Object.assign(f.db.sourceFiles!,{motionChecks:true})
 f.db.sourceFiles!.read=async k=>files.get(k)??(k.includes('/keyframes/')?PNG:undefined)
 const shots=[1,-1].map((footage,i)=>({...shot,id:'s'+i,footage,speaker:'Rae',voice:'Line '+i+'.',presenter:1}))
 const get=async()=>await (await alice(path)).json()
 const save=async(revision:number,rows:object[])=>{
   assert.equal((await alice(path,'PUT',{...start,revision,shots:rows,direction:{production:2,participants:[actor]}})).status,200)
   return get()
 }
 const approved=await machineCheck(ctx,await save(0,shots),t.signal)
 let voices=0,clips=0
 const seconds:number[]=[]
 const run=async(v:any)=>{
   const req={revision:v.cuts.at(-1).revision,model:v.model,voiceModel:v.narration.model,castToken:v.castToken,
     stage:v.pass.next,pictureId:v.pass.pictureId,voiceId:v.pass.voiceId,limit:v.pass.limit,castPreview:1,castReview:v.pass.castReview,
     motionLimit:v.pass.clips.reviewLimit,approved:true,acceptedSeconds:v.pass.runtime?.seconds}
   assert.equal((await alice(path+'/render','POST',req)).status,202)
   assert.ok(await runVideo(f.db.data,f.db.sourceFiles!,org,member,queue.at(-1)!,t.signal,
     async()=>{clips++;return Buffer.from('clip')},
     async(rows,load,signal,direction,progress,read,pass)=>{
       if(pass?.stage==='voice'){
         for(const r of rows)await read!(r)
         pass.durations=[3.5,4]
         return Buffer.from('original track')
       }
       assert.equal(pass?.track?.toString(),'original track')
       return Buffer.from('movie')
     },async()=>{voices++;return {bytes:pcm(),rate:24000}},undefined,undefined,undefined,
     async(_model,_bytes,duration)=>{
       seconds.push(duration)
       if(seconds.length===1)throw Error('review offline')
       return {review:{issue:'none',sample:1},usd:.002}
     }))
   return get()
 }
 const heard=await run(approved)
 assert.equal(heard.pass.next,'final')
 const held=await run(heard)
 assert.equal(held.motionReview.issues[0].issue,'unavailable')
 assert.deepEqual(seconds,[3.5])
 const repair=await save(1,[{...shots[0],motion:'Keep the hands in view.'},shots[1]])
 assert.deepEqual([repair.pass.next,repair.pass.pictureId,repair.pass.voiceId,repair.newClips],['final',heard.pass.pictureId,heard.pass.voiceId,1])
 const done=await run(repair)
 assert.ok(done.preview)
 assert.equal(done.motionReview,undefined)
 assert.deepEqual([voices,clips,seconds],[2,2,[3.5,3.5]])
 const changed=await save(2,[{...shots[0],motion:'Track left.',voice:'Rewritten speech.'},shots[1]])
 assert.notEqual(changed.pass.next,'final')
})
