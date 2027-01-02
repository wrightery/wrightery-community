import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApi, openOrganization} from '@wrightery/api'
import {client,fixture} from '@wrightery/api/testing'

const messages=[{role:'user',content:'Who can help?'}]
const commands=[{name:'write',label:'Write an article'}]
async function setup(){
  const f=fixture(), org=f.organizationId, [a,b]=f.members
  const api=createApi(openOrganization(org,f.db))
  const send=client(api,a.token)
  const ids=[randomUUID(),randomUUID()]
  ids.forEach((id,i)=>f.rows.set(id,{id,organizationId:org,partitionKey:org,entityName:'Member',entityType:'Agent',
    updatedAt:new Date().toISOString(),agentVersion:1,agentType:'Standard',ownedBy:a.userId,createdBy:a.userId,status:1,name:'Agent '+i,instruction:'Private '+i,_etag:'a'}))
  const created=await send('/v1/teams','POST',{name:'Authors',description:'',members:ids.map(id=>({id,entityName:'Agent'}))})
  assert.equal(created.status,201,await created.clone().text())
  const path='/v1/teams/'+(await created.json()).team.id+'/chat'
  const calls:any[]=[]
  const answers:Record<string,unknown>={agent0:{noul:0.52},agent1:{noul:0.92},command0:{noul:0.1}}
  f.rows.get(org)!.creditBalance=2000
  f.db.gateway={url:'https://router.example/v1',key:'gateway'}
  const run=(body:object={})=>send(path,'POST',{messages,...body})
  const events=async(body:object={})=>{
    const res=await run(body)
    const data=await res.text()
    assert.equal(res.status,200,data)
    return data.trim().split('\n').map(l=>JSON.parse(l))
  }
  const mock=(reply:(req:any)=>Response)=>{
    f.db.fetch=async(url,init)=>{
      const body=await new Request(url,init).json()
      calls.push(body)
      if(String(url).endsWith('/systemone'))return Response.json({answers,usage:{input_tokens:500,output_tokens:20}})
      return reply(body)
    }
  }
  mock(()=>Response.json({choices:[{message:{content:'Done'}}],usage:{cost:0.001}}))
  const usage=()=>[...f.rows.values()].filter(r=>r.entityName==='CreditUsage')
  return {f,org,api,b,path,send,run,events,ids,calls,answers,mock,usage}
}

test('team chat enforces user, team and member scopes before model access',async()=>{
  const {f,api,b,path,send,run,calls}=await setup()
  assert.ok(!(await (await send(path)).text()).includes('Private'))
  assert.equal((await client(api,b.token)(path)).status,404)
  assert.equal((await client(api,f.orgKey.token)(path,'POST',{messages})).status,404)
  for(const body of [{memberIds:[randomUUID()]},{messages:[{role:'system',content:'hi'},...messages]},
    {model:'guess'},{payer:{userId:b.userId}},{cache:true},{sources:{link:'//other'}}])assert.equal((await run(body)).status,400)
  assert.equal(calls.length,0)
})
test('one selection call scores commands and members and attributes costs to separate invoices',async()=>{
  const {events,calls,ids,answers,usage}=await setup()
  const turn=await events({commands,costs:true})
  assert.deepEqual(turn.map(e=>e.type),['commands','responders','delta','reply','done'])
  assert.equal(turn[1].responders[0].id,ids[1])
  assert.ok(turn[1].cost.credits>0 && turn[3].cost.credits>0)
  assert.match(calls[1].messages[0].content,/Private 1/)
  assert.equal(usage().length,2)
  answers.command0={noul:0.99}
  const cmd=await events({commands})
  assert.deepEqual(cmd.map(e=>e.type),['commands','done'])
  assert.deepEqual(cmd[0].matched,['write'])
  assert.equal(cmd[0].cost,undefined)
  assert.equal(calls.length,3)
})
test('a confident reply to a card can finish a turn without any member execution',async()=>{
  const {events,answers,calls}=await setup()
  answers.target={choice:'t0',confidence:0.98}
  answers.answer={choice:'yes',confidence:0.99}
  const turn=await events({replyTargets:[{kind:'card',key:'42',who:'Editor',text:'Continue?',takesYes:true}]})
  assert.deepEqual(turn.map(e=>e.type),['target','done'])
  assert.equal(turn[0].answer,'yes')
  assert.equal(calls.length,1)
})
test('named members skip selection and one failure does not hide another answer',async()=>{
  const {events,ids,calls,mock,f}=await setup()
  f.rows.get(ids[1])!.webSearch=2
  mock(req=>req.messages[0].content.includes('Private 0')?new Response(null,{status:503}):
    Response.json({choices:[{message:{content:'Works'}}],usage:{cost:0.001}}))
  const turn=await events({memberIds:ids,answerAll:true,webSearch:'off'})
  assert.equal(calls.length,2)
  assert.ok(calls.every(c=>!c.tools && !c.questions))
  assert.equal(turn.find(e=>e.type==='reply')?.memberId,ids[1])
  assert.equal(turn.find(e=>e.type==='memberError')?.memberId,ids[0])
  assert.equal(turn.at(-1).type,'done')
})
test('insufficient credits block the decision before a paid request',async()=>{
  const {run,f,org,calls}=await setup()
  f.rows.get(org)!.creditBalance=0
  assert.equal((await run()).status,402)
  assert.equal(calls.length,0)
})
test('only the selected model asks for web evidence and answers from it',async()=>{
  const {events,ids,calls,mock,f,usage}=await setup()
  f.rows.get(ids[1])!.webSearch=1
  mock(req=>{
    if(req.tools?.[0]?.function?.name==='web_search')return Response.json({choices:[{message:{tool_calls:[
      {id:'q',function:{name:'web_search',arguments:'{"query":"public fact"}'}}]}}],usage:{cost:0.001}})
    if(req.messages.at(-1).role==='tool')return Response.json({choices:[{message:{content:'Verified fact'}}],usage:{cost:0.002}})
    return Response.json({choices:[{finish_reason:'stop',message:{content:'Evidence',annotations:[{type:'url_citation',
      url_citation:{url:'https://example.org/source'}}]}}],usage:{server_tool_use:{web_search_requests:1},prompt_tokens:23,completion_tokens:4,cost:0.018}})
  })
  const turn=await events({costs:true,activity:true})
  assert.equal(calls.length,4)
  assert.ok(calls[0].questions.agent1)
  assert.equal(calls[1].model,calls[3].model)
  assert.match(calls[3].messages.at(-1).content,/Evidence/)
  assert.equal(turn.find(e=>e.type==='reply').cost.breakdown.length,4)
  assert.equal(usage().length,4)
})
test('visible text streams once, usage arrives after stop, and a digest has its own charge',async()=>{
  const {events,ids,mock,usage}=await setup()
  const parts=['Hello ','界'.repeat(610)]
  mock(req=>{
    if(!req.stream)return Response.json({choices:[{message:{content:'Summary'}}],usage:{cost:0.001}})
    const output:any[]=parts.map(content=>({choices:[{delta:{content}}]}))
    output.push({choices:[{finish_reason:'stop'}]},{usage:{cost:0.002}})
    return new Response(output.map(v=>'data: '+JSON.stringify(v)+'\r\n\r\n').join('')+'data: [DONE]\n',
      {headers:{'content-type':'text/event-stream'}})
  })
  const turn=await events({memberIds:[ids[0]],replyDigest:true,costs:true})
  assert.deepEqual(turn.map(e=>e.type),['responders','delta','delta','reply','digest','done'])
  assert.equal(turn[3].text,parts.join(''))
  assert.equal(turn[4].text,'Summary')
  assert.equal(usage().length,2)
})
test('a low balance limits the responder list and a profile time zone wins over the browser clock',async()=>{
  const {events,ids,f,org,calls}=await setup()
  f.rows.get(org)!.creditBalance=0
  const low=await events({memberIds:ids,answerAll:true})
  assert.equal(low[0].creditsLow,true)
  assert.equal(low[0].responders.length,1)
  assert.equal(calls.length,0)
  f.rows.get(org)!.creditBalance=2000
  f.rows.get(f.members[0].userId)!.timeZone='Asia/Tokyo'
  await events({memberIds:[ids[0]],timeZone:'America/Vancouver'})
  assert.match(calls[0].messages[0].content,/Asia\/Tokyo/)
})

test('photos are validated before routing and reach only the answering model',async()=>{
  const {run,events,calls,usage}=await setup()
  const photo='data:image/jpeg;base64,'+Buffer.from([255,216,255,224,0,0,255,217]).toString('base64')
  for(const value of ['https://example.org/private',null,photo.repeat(5000),photo.slice(0,-4)])
    assert.equal((await run({photo:value})).status,400)
  assert.equal(calls.length,0)
  const frames=await events({photo})
  assert.ok(frames.some(e=>e.type==='reply'))
  assert.equal(JSON.stringify(calls[0]).includes(photo),false)
  assert.deepEqual(calls[1].messages.at(-1).content,[{type:'text',text:messages[0].content},{type:'image_url',image_url:{url:photo}}])
  assert.equal(JSON.stringify([frames,usage()]).includes(photo),false)
})

test('a model offered search streams visible text before the provider finishes', {timeout:3000}, async()=>{
  const {run,ids,mock,f,usage}=await setup()
  f.rows.get(ids[1])!.webSearch=1
  let finish!:()=>void
  mock(req=>{
    assert.equal(req.stream,true)
    assert.equal(req.tools[0].function.name,'web_search')
    return new Response(new ReadableStream({start(out){
      const send=(data:object)=>out.enqueue(new TextEncoder().encode('data: '+JSON.stringify(data)+'\n\n'))
      send({choices:[{delta:{content:'First paragraph'}}]})
      finish=()=>{
        send({choices:[{delta:{content:' and last.'},finish_reason:'stop'}]})
        send({usage:{cost:0.001}})
        out.close()
      }
    }}),{headers:{'content-type':'text/event-stream'}})
  })
  const reader=(await run({memberIds:[ids[1]]})).body!.pipeThrough(new TextDecoderStream()).getReader()
  let raw=''
  while(!raw.includes('First paragraph')){
    const chunk=await reader.read()
    assert.ok(!chunk.done)
    raw+=chunk.value
  }
  assert.doesNotMatch(raw,/"type":"reply"/)
  finish()
  for(;;){const chunk=await reader.read();if(chunk.done)break;raw+=chunk.value}
  const events=raw.trim().split('\n').map(v=>JSON.parse(v))
  assert.equal(events.filter(e=>e.type==='reply').length,1)
  assert.equal(events.find(e=>e.type==='reply').text,'First paragraph and last.')
  assert.equal(usage().length,1)
})

test('fragmented tool calls stay private, remove tentative prose and run once before the streamed answer',async()=>{
  const {events,ids,mock,f,usage}=await setup()
  f.rows.get(ids[1])!.webSearch=1
  let lookups=0
  mock(req=>{
    const sse=(chunks:object[])=>new Response([...chunks,{usage:{cost:0.001}}].map(v=>'data: '+JSON.stringify(v)+'\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}})
    if(req.tools?.[0]?.function?.name==='web_search')return sse([
      {choices:[{delta:{content:'Wait'}}]},
      {choices:[{delta:{tool_calls:[{index:0,id:'lookup',function:{name:'web_search',arguments:'{"query":"pub'}}]}}]},
      {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'lic fact"}'}}]},finish_reason:'tool_calls'}]},
    ])
    if(req.messages.at(-1).role==='tool')return sse([
      {choices:[{delta:{content:'Verified '}}]},
      {choices:[{delta:{content:'fact'},finish_reason:'stop'}]},
    ])
    lookups++
    return Response.json({choices:[{finish_reason:'stop',message:{content:'Evidence',annotations:[{type:'url_citation',
      url_citation:{url:'https://example.org/source'}}]}}],usage:{server_tool_use:{web_search_requests:1},prompt_tokens:23,completion_tokens:4,cost:0.018}})
  })
  const turn=await events({memberIds:[ids[1]],costs:true})
  assert.equal(lookups,1)
  assert.deepEqual(turn.filter(e=>e.type==='delta').map(e=>e.reset?'reset':e.delta),['Wait','reset','Verified ','fact'])
  assert.equal(turn.find(e=>e.type==='reply').text,'Verified fact')
  assert.equal(usage().length,3)
})
