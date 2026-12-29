import type { Database } from './store.js'
import { uuidPattern } from './credentials.js'
import { allowed, condition, invalid, json, missing, objectWith } from './responses.js'
import { pageByChange, parsePage } from './paging.js'

// These are reusable instructions, never credentials, speakers or a grant to another team's tools.
const presets = [
  ['conversation','Two-person conversation','Choose two peers with complementary perspectives. Start with a concrete question. Let the other answer with an example, then trade a follow-up and a payoff. Alternate natural short turns, one speaker per shot. Keep each voice and appearance distinct.'],
  ['interview','Interview','A curious host asks one guest for a concrete experience. Follow up on a surprising detail and close with what the guest learned.'],
  ['roundtable','Roundtable','A moderator invites at least three specialists with different perspectives. Ask one question at a time, encourage responses to each other, then summarize agreement and dissent.'],
  ['debate','Debate','A moderator frames a precise claim. Two opposing speakers each present evidence, challenge a point and explain what would change their minds.'],
  ['bookclub','Book club','One host and at least three readers discuss ideas in the supplied book, each grounding an observation in a passage.'],
  ['briefing','Briefing','One or two presenters cover what happened, who it affects and what to watch next.'],
  ['explainer','Explainer','A teacher walks through one idea with a concrete example. Optionally let a curious partner ask a beginner’s question.'],
  ['qa','Q&A','A host asks questions grounded in the material. One or two experts answer and state the limits of each answer.'],
  ['desk','Daily desk','An anchor links three to five brief stories. Hand each to a relevant specialist for a concise takeaway.'],
  ['checkup','Stock checkup','A host asks analysts to assess the supplied evidence from different angles. A lead summarizes uncertainties. Never invent figures.'],
  ['founders','Founder story','Two friends explore a founder’s consequential decision, the turning point and the outcome.'],
  ['event','Behind the news','A storyteller and a curious friend trace an event in order and ask what caused it and whom it affects.'],
  ['silent','Silent comedy animation','No speech, narration or captions. Establish where the characters are. Show anticipation, one clear action and a pause for a reaction. Keep movement and silhouettes consistent across cuts.'],
].map(([key,title,body])=>({id:'preset:'+key,title,body,version:'1'}))

type Casting = {teamId:string; teamName:string; cast:string}
type Snapshot = {id:string; title:string; body:string; version:string}
type Row = {id:string; organizationId:string; partitionKey:string; createdBy:string; entityName:string; entityType:string
  solutionId?:string; draftVersion?:number; name:string; markdown?:string; updatedAt:string; _etag:string
  templateRelease?:Snapshot; workTemplate?:Snapshot & {solutionId?:string; casting?:Casting} }
const snapshot = (row:Row):Snapshot => ({id:row.id,title:row.name,body:row.markdown??'',version:row.updatedAt})
const publicFields = ({id,title,body,version}:Snapshot) => ({id,title,body,version})
export function selectedTemplate(row:Pick<Row,'workTemplate'>,solutionId?:string) {
  return row.workTemplate && row.workTemplate.solutionId===solutionId ? {...publicFields(row.workTemplate),casting:row.workTemplate.casting} : null
}

export function workTemplates(db:Database,org:string,user:string,app:string|undefined,publisher:string|undefined,admin:()=>Promise<boolean>) {
  const read = async (id:string,space:string) => {
    const {resource:r}=await db.data.item(id,space).read<Row>()
    if (!r || r.id!==id || r.organizationId!==space || r.partitionKey!==space || 'garbageBinAt' in r ||
      (r.draftVersion!==undefined && (r.draftVersion!==1 || r.solutionId!==app))) return
    if(r.entityName==='Context' && ['Article','Audio','Book','Post','Video','Template'].includes(r.entityType) ||
      r.entityName==='Artifact' && r.entityType==='Document') return r
  }
  async function resolve(key:string) {
    if(key.startsWith('preset:'))return presets.find(p=>p.id===key)
    const shared=key.startsWith('shared:')
    const id=shared?key.slice(7):key
    const space=shared?publisher:org
    if(!space || !uuidPattern.test(id))return
    const row=await read(id,space)
    if(row?.entityType!=='Template' || row.draftVersion!==1)return
    if(!shared)return row.createdBy===user?snapshot(row):undefined
    return row.templateRelease && {...publicFields(row.templateRelease),id:key}
  }
  return async (req:Request,id:string) => {
    let row:Row|undefined=await read(id,org)
    if(!row || row.createdBy!==user)return missing()
    // The Works list authorizes legacy records by creator and organization.
    // Keep per-app choices separate from the original chapter-based record.
    const legacy=row.draftVersion===undefined
    let create=false
    if(legacy){
      if(row.entityType==='Template' || row.entityType==='Video')return missing()
      const binding='work-template-'+(app??'')+'-'+id
      const {resource:choice}=await db.data.item(binding,org).read<Row & {workId:string}>()
      if(choice && (choice.entityName!=='WorkTemplateSelection' || choice.workId!==id || choice.createdBy!==user ||
        choice.solutionId!==app || choice.partitionKey!==org || choice.organizationId!==org))return missing()
      create=!choice
      row=choice??{id:binding,entityName:'WorkTemplateSelection',entityType:row.entityType,organizationId:org,
        partitionKey:org,createdBy:user,solutionId:app,updatedAt:row.updatedAt,name:'',_etag:''}
    }
    const query=new URL(req.url).searchParams
    const publishing=row.entityType==='Template'
    const canShare=publishing && row.draftVersion===1 && publisher===org && await admin()
    if(req.method==='GET'){
      const list=query.get('list')
      if(!list)return json({version:row.updatedAt,...(canShare?{saved:snapshot(row)}:{}),selected:selectedTemplate(row,app),canShare,shared:publishing && !!row.templateRelease})
      if(list!=='mine' && list!=='shared')return invalid()
      const shared=list==='shared', space=shared?publisher:org
      const page=parsePage(query,50)
      if(typeof page==='string')return invalid()
      const q=query.get('q')?.trim().slice(0,200)??''
      const defaults=shared && !page.time ? presets.filter(p=>p.title.toLowerCase().includes(q.toLowerCase())).map(({id,title})=>({id,title})):[]
      if(!space)return json({items:defaults,next:null})
      const where=["c.entityName='Context'","c.entityType='Template'",'c.draftVersion=1','c.organizationId=@org',
        'NOT IS_DEFINED(c.garbageBinAt)',app?'c.solutionId=@app':'NOT IS_DEFINED(c.solutionId)',
        shared?'IS_DEFINED(c.templateRelease)':'c.createdBy=@user']
      const args=[{name:'@org',value:space}]
      if(!shared)args.push({name:'@user',value:user})
      if(app)args.push({name:'@app',value:app})
      const title=shared?'c.templateRelease.title':'c.name'
      if(q){where.push('CONTAINS('+title+',@q,true)');args.push({name:'@q',value:q})}
      const result=await pageByChange<{id:string;updatedAt:string;title:string}>(db,space,page,where,args,'c.id,c.updatedAt,'+title+' AS title')
      return json({items:[...defaults,...result.rows.map(r=>({id:(shared?'shared:':'')+r.id,title:r.title}))],next:result.next})
    }
    if(req.method!=='PUT')return allowed('GET, PUT')
    const input=await req.json().catch(()=>null)
    const changed={...row}
    if(publishing){
      if(!canShare || !objectWith(input,['share','version']) || typeof input.share!=='boolean')return missing()
      if(input.share){
        if(!row.markdown?.trim() || row.markdown.length>12000)return json({message:'Share a template with 1 to 12,000 characters.'},400)
        if(row.updatedAt!==input.version)return json({message:'Reload this template before sharing.'},409)
        changed.templateRelease=snapshot(row)
      }else delete changed.templateRelease
    }else if(objectWith(input,['casting']) && 'casting' in input){
      const casting=input.casting
      if(!changed.workTemplate || !selectedTemplate(row,app))return invalid()
      if(casting!==null && (!objectWith(casting,['teamId','teamName','cast']) ||
        typeof casting.teamId!=='string' || !uuidPattern.test(casting.teamId) ||
        typeof casting.teamName!=='string' || casting.teamName.length>200 ||
        typeof casting.cast!=='string' || !casting.cast.trim() || casting.cast.length>3000))return invalid()
      changed.workTemplate={...changed.workTemplate,casting:(casting as Casting|null)??undefined}
    }else{
      if(!objectWith(input,['templateId']))return invalid()
      if(input.templateId===null)delete changed.workTemplate
      else{
        if(typeof input.templateId!=='string')return invalid()
        const selection=await resolve(input.templateId)
        if(!selection)return missing()
        if(!selection.body.trim())return json({message:'Write and save this template before using it.'},400)
        if(selection.body.length>12000)return json({message:'Shorten the template to 12,000 characters before using it.'},413)
        changed.workTemplate={...selection,solutionId:app}
      }
    }
    if(Buffer.byteLength(JSON.stringify(changed))>1900000)return json({message:'This work is too large.'},413)
    if(create){
      const {_etag,...selection}=changed
      await db.data.items.create({...selection,workId:id,ownedBy:user,createdAt:new Date().toISOString()})
    }else await db.data.item(row.id,org).replace(changed,condition(row))
    return json({selected:selectedTemplate(changed,app),canShare,shared:!!changed.templateRelease})
  }
}
