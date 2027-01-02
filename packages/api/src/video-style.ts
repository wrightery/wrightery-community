import type {Container} from '@azure/cosmos'
import {allowed,badBody,condition,json,objectWith} from './responses.js'
import {defaultVideoInstructions,instructionLimit} from './video-instructions.generated.js'
export {defaultVideoInstructions,instructionLimit}

type StyleRow={_etag:string; instructions:string|null}
export function videoStyle(settings:Container,org:string,member:string,solution?:string){
  const id='video-style-'+(solution??'default')+'-'+member
  const item=settings.item(id,org)
  const read=async()=> (await item.read<StyleRow>()).resource
  const view=(instructions:string|null)=>json({instructions,defaultInstructions:defaultVideoInstructions})
  return {
    shared:async()=> (await read())?.instructions??undefined,
    handle:async(req:Request)=>{
      if(req.method==='GET')return view((await read())?.instructions??null)
      if(req.method!=='PUT')return allowed('GET, PUT')
      const body=await req.json().catch(()=>null)
      if(!objectWith(body,['instructions']))return badBody()
      const {instructions}=body
      if(instructions!==null && (typeof instructions!=='string'||instructions.length>instructionLimit))return badBody()
      const row=await read()
      const now=new Date().toISOString()
      const change={instructions,updatedAt:now,updatedBy:member,modifiedBy:member}
      try{
        if(row)await item.replace({...row,...change},condition(row))
        else if(instructions!==null)await settings.items.create({id,partitionKey:org,entityName:'Setting',entityType:'VideoStyle',
          organizationId:org,userId:member,solutionId:solution,ownedBy:member,createdBy:member,createdAt:now,...change})
      }catch(error){
        if([409,412].includes((error as {code:number}).code))return json({error:'conflict'},409)
        throw error
      }
      return view(instructions)
    }
  }
}
