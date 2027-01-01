import type {Container} from '@azure/cosmos'
import {allowed,badBody,condition,json,objectWith} from './responses.js'

export const defaultVideoInstructions = [
  'Make the first second count. Open on a revealing action, a striking detail or a line that raises a specific question. Skip greetings and static title cards. Compose a frame that also works as a cover.',
  'Build toward one payoff. Choose what viewers should understand or feel. Each scene should reveal a clue, change the situation or show a consequence. End on the answer, result or reaction.',
  'Follow the brief and selected settings. By default, adapt a reference video’s visual technique, pacing and sound design for an original story about the requested subject.',
  'For conversations, write the dialogue first. Give speakers distinct viewpoints. Let them question or build on each other’s ideas. Time supporting images to the words. Keep natural breaths and reactions.',
  'For explainers, show how it works. Use movement and close-ups to connect a problem to its cause and show what changes when the solution is applied. Flag speculation.',
  'For ads, show the product in use early. Demonstrate one supported benefit. Finish with a clear product shot and add a call to action when it serves the brief.',
  'Let speech and action set shot length. Stay in one shot when it works. Cut on movement or a change of idea. Avoid split phrases, accidental flashes and empty holds. Keep subjects and spaces consistent.',
  'When sound is on, open with a meaningful line or sound cue. Sync effects to visible events. Keep voices at a consistent level above background sound. Use silence deliberately.',
  'Frame for a phone. Keep key details clear of app controls. When captions are on, use large, high-contrast text in one or two lines. Break at natural pauses. Leave time to read and keep faces visible.',
  'Before proposing a draft, check that the opening earns attention, each cut has a purpose and the ending delivers what the opening promised.',
].join('\n\n')

export const instructionLimit=2000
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
