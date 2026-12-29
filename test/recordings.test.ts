import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApi,openOrganization} from '@wrightery/api'
import {fixture,client} from '@wrightery/api/testing'
import {runRecording} from '@wrightery/api/video-worker'
import {segment,plan,validEdit} from '../packages/api/dist/recording-plan.js'
import {videos} from '../packages/api/dist/videos.js'
import {streamVideoReply} from '../packages/api/dist/video-chat.js'

const words=[
  {start:0,end:950,text:'Hello everybody.'},
  {start:2400,end:3350,text:' Hello everybody.'},
  {start:3700,end:3900,text:' um,'},
  {start:4100,end:5100,text:' welcome.'}]
const cues=segment(words,[[1050,2300]],5400)
test('only remove quiet gaps, isolate fillers and suggest repeated takes in English and Mandarin',()=>{
  assert.deepEqual(cues.map(c=>c.kind),[3,1,0,2,0])
  assert.equal(cues[1].start,1230)
  assert.equal(cues[1].end,2120)
  assert.ok(!segment(words,[],5400).some(c=>c.kind===1))
  assert.equal(segment(words.map((w,i)=>({...w,text:['我们开始吧。','我们开始吧。','嗯','好。'][i]})),[],5400)[0].kind,3)
  const edit={revision:1,removed:[0,1,3],corrections:{2:'A correction'},captions:1 as const}
  assert.equal(validEdit(edit,cues),true)
  for(const removed of [[1,1],[1,8],[1,-1],[0,1,2,3,4],[1.5]])assert.equal(validEdit({...edit,removed},cues),false)
  assert.equal(validEdit({...edit,corrections:{1:'Invented speech'}},cues),false)
  const result=plan(cues,edit)
  assert.match(result.srt,/00:00:00,000 --> .*\nA correction/)
  assert.doesNotMatch(result.srt,/Hello|um,/)
  assert.equal(result.ms,5400-2120-310)
  assert.equal(result.ranges.length,2)
  assert.equal(cues[2].text,'Hello everybody.')
})

test('private upload, analysis, chat proposal, reversible edits, replay, export and deletion',async t=>{
  const f=fixture(),org=f.organizationId,member=f.members[0].userId
  const api=createApi(openOrganization(org,f.db))
  const [alice,bob]=f.members.map(m=>client(api,m.token))
  const id=randomUUID(),path='/v1/works/'+id+'/video',url=path+'/recording'
  const files=new Map<string,number>(),queue:string[]=[]
  const ops={createUrl:async(key:string)=>key,size:async(key:string)=>files.get(key),download:async()=>{},
    queue:async(key:string)=>queue.push(key)}
  f.db.sourceFiles={recordings:ops,readUrl:async(key:string)=>key,remove:async(key:string)=>files.delete(key),
    putVideo:async(key:string)=>files.set(key,100)} as unknown as typeof f.db.sourceFiles
  Object.assign(f.db.data.items,{batch:async ([op,replace]:any[])=>{
    assert.equal(f.rows.get(id)?._etag,replace.ifMatch)
    if(op.operationType==='Create')await f.db.data.items.create(op.resourceBody)
    else await f.db.data.item(op.id,org).delete()
    await f.db.data.item(id,org).replace(replace.resourceBody)
    return {result:[{statusCode:201},{statusCode:200}]}
  }})
  const draft={title:'Talk',revision:0,shots:[],brief:''}
  assert.equal((await alice(path,'PUT',draft)).status,200)
  const init={action:'upload',authorized:1,size:123}
  assert.equal((await bob(url,'POST',init)).status,404)
  assert.equal((await alice(url,'POST',{...init,size:999999999})).status,400)
  const upload=await (await alice(url,'POST',init)).json()
  assert.equal((await alice(path,'PUT',{...draft,revision:1})).status,409)
  assert.equal((await bob(url)).status,404)
  assert.equal((await client(api,f.orgKey.token)(url)).status,404)
  const command=(action:string,revision:number,edit?:unknown)=>alice(url,'POST',{action,id:upload.id,revision,...(edit?{edit}:{})})
  assert.equal((await command('run',0)).status,409)
  files.set(upload.url,123)
  assert.equal((await command('run',0)).status,202)
  assert.equal((await command('run',0)).status,202)
  assert.equal(queue.length,1)
  let analyses=0,exports=0
  const run=(o=org,u=member)=>runRecording(f.db.data,f.db.sourceFiles!,o,u,upload.id,t.signal,
    async()=>{analyses++;return {duration:5400,cues}},async()=>{exports++})
  assert.equal(await run(randomUUID()),false)
  assert.equal(await run(org,f.members[1].userId),false)
  assert.ok(await run())
  assert.ok(await run())
  assert.equal(analyses,1)
  const {edit,preview}=await (await alice(url)).json()
  assert.match(preview,/preview.mp4$/)
  assert.deepEqual(edit.removed,[1,3])
  const chat=videos(f.db,org,member,undefined,async (req,_agent,prepare)=>{
    const body=JSON.stringify(await req.json())
    assert.ok(!body.includes(upload.url))
    return streamVideoReply(Response.json({type:'reply',text:JSON.stringify({summary:'Keep the second take',remove:[0]})}),prepare)
  })
  const reply=await chat(new Request('https://example.org',{method:'POST',body:JSON.stringify({agentId:randomUUID(),messages:[{role:'user',content:'Remove retakes'}]})}),id,'chat')
  const proposal=(await reply.json()).text.split('#')[1]
  assert.deepEqual((await (await alice(path+'/'+proposal)).json()).removed,[0,1,3])
  assert.equal((await command('save',1,{...edit,removed:[999]})).status,400)
  assert.equal((await command('save',1,{...edit,removed:[0,1,3]})).status,200)
  assert.equal((await command('save',1,edit)).status,409)
  assert.deepEqual((await (await alice(url)).json()).previous,edit)
  assert.equal((await command('run',2)).status,202)
  assert.ok(await run())
  assert.equal(exports,1)
  assert.equal(analyses,1)
  assert.equal((await command('run',2)).status,200)
  assert.equal(queue.length,2)
  assert.match((await (await alice(url)).json()).output,/2.mp4$/)
  assert.equal((await command('remove',2)).status,200)
  assert.equal(files.size,0)
  assert.equal((await alice(url)).status,404)
})

test('offline recording smoke test with a supplied MP4', {skip:!process.env.RECORDING_TEST_MP4},async t=>{
  const {mkdtemp,copyFile,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {execFileSync}=await import('node:child_process')
  const {analyzeRecording,exportRecording}=await import('../packages/api/dist/recording-media.js')
  const dir=await mkdtemp(join(tmpdir(),'recording-test-'))
  try{
    await copyFile(process.env.RECORDING_TEST_MP4!,join(dir,'original'))
    const result=await analyzeRecording(dir,t.signal)
    const edit={revision:1,removed:result.cues.flatMap((c,i)=>c.kind?[i]:[]),captions:1 as const,corrections:{}}
    const {ms}=plan(result.cues,edit)
    assert.ok(ms<result.duration)
    await exportRecording(dir,result.cues,edit,t.signal,async()=>{})
    const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',join(dir,'output.mp4')],{encoding:'utf8'}))
    const [picture,sound,subtitles]=info.streams
    assert.equal(picture.codec_name,'h264')
    assert.equal(Math.min(picture.width,picture.height),1080)
    assert.equal(sound.codec_name,'aac')
    assert.equal(subtitles.codec_name,'mov_text')
    assert.ok(Math.abs(picture.duration-sound.duration)<0.05)
    assert.ok(Math.abs(picture.duration-ms/1000)<0.05)
  }finally{await rm(dir,{recursive:true,force:true})}
})
