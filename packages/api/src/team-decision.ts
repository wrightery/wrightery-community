import { randomUUID } from 'node:crypto'
import { findModel } from '@wrightery/models'
import { ACTION_CHAT, credits, creditsFor, FAILED, SUCCEEDED } from './credits.js'
import type { ModelCall, ChatCharge } from './editor-chat.js'
import type { Database } from './store.js'
import { modelFor, readChoices } from './settings.js'
import type { Roster, Seat } from './team-roster.js'
import { json } from './responses.js'

export type Command = {name:string; label:string; description?:string}
export type Target = {key:string; kind:'message'|'offer'|'card'; who:string; text:string; memberId?:string
  command?:string; takesYes?:boolean; takesNo?:boolean}
export type History = {role:'user'|'assistant'; memberId?:string; content:string}[]
type Decision = { answers?:Record<string,{noul?:number; choice?:string; confidence?:number}>
  usage?:{input_tokens?:number; output_tokens?:number; cost?:number} }

const failed=()=>json({error:'selection-unavailable',message:'The team could not select a responder.'},503)
const count=(n?:number)=>Number.isSafeInteger(n) && n!>0?n!:0
const percent=(n?:number)=>typeof n==='number'&&n>=0&&n<=1?Math.round(100*n):undefined
export function cost(lines:ChatCharge[]) {
  return {credits:lines.reduce((n,l)=>n+l.credits,0),usd:lines.reduce((n,l)=>n+l.usd,0),breakdown:lines}
}

// Scores are indexed by server-created keys. A model can never supply a member id or a command name.
export async function decide(db:Database, call:ModelCall, team:Roster, history:History, candidates:Seat[],
  commands:Command[], targets:Target[], signal:AbortSignal) {
  const gateway=db.gateway
  if(!gateway)return failed()
  const model=modelFor('decision',await readChoices(db.settings,team.executor.organizationId))
  const spec=findModel(model)
  if(!spec?.does.includes('decision.choose') || spec.usdPerMillionInput===undefined)return failed()
  const state:Record<string,string>={message:history.at(-1)!.content,
    history:history.slice(0,-1).map(m=>m.role+' '+m.content).join('\n').slice(-6000)}
  const questions:Record<string,object>={}
  candidates.forEach((m,i)=>{
    state['agent'+i]=[m.name,m.role,m.description?.slice(0,400),m.instruction?.slice(0,800)].filter(Boolean).join('\n')
    questions['agent'+i]={type:'noul',instructions:'Would agent'+i+' be a good specialist to answer the latest message?'}
  })
  commands.forEach((c,i)=>{
    state['command'+i]='/'+c.name+' '+c.label+' '+(c.description??'')
    questions['command'+i]={type:'noul',instructions:'Does the latest message explicitly request command'+i+' now?'}
  })
  if(targets.length){
    questions.target={type:'choice',instructions:'Which previous message is being answered directly?',
      criteria:{none:'A new question',...Object.fromEntries(targets.map((t,i)=>['t'+i,t.who+': '+t.text]))}}
    questions.answer={type:'choice',instructions:'Classify the latest reply.',
      criteria:{yes:'Simple acceptance',no:'Simple refusal',more:'A question, instructions or a detailed reply'}}
    questions.also={type:'choice',instructions:'Is there another distinct message being answered too?',
      criteria:{none:'No second message',...Object.fromEntries(targets.map((t,i)=>['t'+i,t.who+': '+t.text]))}}
  }
  const body=JSON.stringify({model,state,questions})
  const id=randomUUID()
  const pay=credits(db.data,call.payer.organizationId,call.payer.userId,call.solutionId,team.executor.organizationId)
  const reserve=creditsFor((Buffer.byteLength(body)*spec.usdPerMillionInput+2048*(spec.usdPerMillionOutput??0))/1e6)
  const held=await pay.hold(id,ACTION_CHAT,reserve,reserve,{entityName:'Team',id:team.id})
  if('status' in held)return held.status===402?json({error:'insufficient-credits',message:'Not enough credits to select responders.'},402):failed()
  let result:Decision|undefined, ok=false
  try{
    const response=await (gateway.fetch??db.fetch??fetch)(gateway.url+'/systemone',{method:'POST',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),headers:{authorization:'Bearer '+gateway.key,'content-type':'application/json'},body})
    ok=response.ok
    result=await response.json()
  }catch{ /* A decision failure is never a reason to guess a participant. */ }
  const answers=ok?result?.answers:undefined
  const ranked=candidates.map((member,i)=>({member,match:percent(answers?.['agent'+i]?.noul)}))
    .filter((r):r is {member:Seat;match:number}=>r.match!==undefined).sort((a,b)=>b.match-a.match)
  const scores=commands.map(({name},i)=>({name,match:percent(answers?.['command'+i]?.noul)}))
  const valid=candidates.length?ranked.length>0:scores.some(s=>s.match!==undefined)
  const u=result?.usage, inputTokens=count(u?.input_tokens), outputTokens=count(u?.output_tokens)
  const usd=typeof u?.cost==='number' && Number.isFinite(u.cost) && u.cost>0 ? u.cost :
    (inputTokens*spec.usdPerMillionInput+outputTokens*(spec.usdPerMillionOutput??0))/1e6
  if(!usd){await pay.release(id,FAILED);return failed()}
  const bill=await pay.settle(id,[{model,gateway:2,service:1,usd,inputTokens,outputTokens,calls:1}],valid?SUCCEEDED:FAILED)
  if(!valid||'status' in bill)return failed()
  const charge=cost([{model,provider:'openrouter',service:'llm',usd,credits:bill.credits,callCount:1}])
  const targetAt=(key:string)=> (percent(answers?.[key]?.confidence)??0)>=70
    ?targets.find((_,i)=>answers?.[key]?.choice==='t'+i):undefined
  const target=targetAt('target'), other=targetAt('also')
  const answer=(percent(answers?.answer?.confidence)??0)>=70 && ['yes','no'].includes(answers?.answer?.choice??'')
    ? answers!.answer.choice!:'more'
  const also=target && other!==target?other:undefined
  const matches=ranked.filter(r=>r.match>=team.min)
  return {charge,scores,selected:(matches.length?matches:ranked.slice(0,1)).slice(0,team.max),
    target,also,answer,confidence:percent(answers?.target?.confidence)}
}
