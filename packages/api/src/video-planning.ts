import {objectWith} from './responses.js'
import {targetSeconds,validParticipants} from './video-direction.js'
import {secondsOf,totalSeconds} from './video-sections.js'
import type {Cut,Shot} from './videos.js'

// A full three-minute sequence needs room for quick reactions and longer beats.
export const maxShortShots=60

// Chat may see a newer brief and length than the saved revision. All footage,
// shot IDs and timings still come from the authorized work.
export function readPlanning(input:unknown,cut:Cut){
  if(!objectWith(input,['revision','brief','duration','mode','seconds','participants']))return
  const {mode,revision,brief,duration,seconds}=input
  if(mode!=='fill' && mode!=='storyboard' && mode!=='chat')return
  if(seconds!==undefined && (typeof seconds!=='string'||!/^\d{1,3}$/.test(seconds)||Number(seconds)<1||Number(seconds)>180))return
  const participants=typeof input.participants==='string'?input.participants.split(',').filter(Boolean):undefined
  if(input.participants!==undefined&&!validParticipants(participants))return
  const base={mode,seconds:Number(seconds??0)}
  if(revision===undefined && brief===undefined && duration===undefined)return {...base,draft:undefined}
  if(revision!==String(cut.revision)||typeof brief!=='string'||brief.length>8000||typeof duration!=='string'||!/^([0-6])?$/.test(duration))return
  return {...base,draft:{brief,...(participants?{participants}:{}),duration:duration===''?undefined:Number(duration)}}
}

export function shotPlan(cut:Cut,request:NonNullable<ReturnType<typeof readPlanning>>){
  const current=totalSeconds(cut)
  const goal=request.seconds || targetSeconds(cut.direction) || current
  const append=request.mode==='fill'
  const remaining=goal-(append?current:secondsOf(cut.parts))
  const available=maxShortShots-(append?cut.shots.length:0)
  const minimum=Math.ceil(remaining/5)
  const maximum=Math.min(remaining,available)
  const active=request.mode!=='chat'
  const possible=remaining>0 && minimum<=maximum && (cut.parts?.length??0)<30
  const range=minimum===maximum ? String(minimum) : minimum+' to '+maximum
  let guide=''
  const automatic=!goal && !!cut.brief.trim()
  if(automatic)guide='Choose a natural runtime from the supplied content, actions, dialogue, pauses and template, up to 180 seconds. Return targetSeconds as the sum of shot durations. Do not pad or truncate the script. If it cannot fit, suggest a split before drafting.'
  else if(!goal)guide='No length selected. Before writing a script or planning shots, ask how long the video should be. Give examples in seconds. '+
    (active?'Ask only that question in plain text. Do not propose shots yet.':'If the creator already specified a length in chat, include that total as numeric targetSeconds in your JSON.')
  else if(active && !possible)guide='Do not propose footage. Explain that the requested length leaves no room for new shots. Ask for a longer target or permission to revise the existing shots.'
  else if(active){
    guide='The full video must last '+goal+' seconds. Preserve finished parts and omit parts from the JSON. '+
      (append?'Append only new shots ('+range+') after the existing '+current+' seconds. Never repeat existing shots. Give new shots unique IDs.':
        'Return the complete editable storyboard with '+range+' shots.')+
      ' The returned shots alone must total exactly '+remaining+' seconds. Choose the count and timing from the dialogue, action and caption reading time. Use extra beats when needed instead of padding a finished line.'
  }
  return {goal,remaining,append,active,possible,guide,automatic}
}

// The model supplies every visual and line. Only distribute timing drift
// within the generated shots. Never invent footage or stretch existing shots.
export function timedShots(cut:Cut,shots:Shot[],plan:ReturnType<typeof shotPlan>,reported:unknown){
  if(plan.automatic)return shots
  if(!plan.goal && (plan.active || !Number.isInteger(reported)||Number(reported)<1||Number(reported)>180))return
  if(!plan.active && plan.goal)return shots
  if(plan.goal && !plan.possible)return
  const prefix=plan.append ? cut.shots : []
  const remaining=plan.goal ? plan.remaining : Number(reported)-secondsOf(cut.parts)
  // Some directors echo the complete saved prefix despite the append instruction.
  // Remove that prefix only when we can identify every shot and still fill the gap.
  if(prefix.length && (shots.length-prefix.length)*5>=remaining &&
    prefix.every((s,i)=>s.id===shots[i]?.id && s.visual===shots[i].visual))shots=shots.slice(prefix.length)
  if(prefix.length+shots.length>maxShortShots || shots.length>remaining || shots.length*5<remaining)return
  const ids=new Set(prefix.map(s=>s.id))
  let nextId=1
  for(const shot of shots){
    if(ids.has(shot.id)){
      do { shot.id='s'+nextId++ } while(ids.has(shot.id))
    }
    ids.add(shot.id)
  }
  let drift=remaining-shots.reduce((n,s)=>n+s.seconds,0)
  while(drift){
    for(let i=shots.length-1;i>=0 && drift;i--){
      const adjustment=Math.sign(drift)
      const seconds=shots[i].seconds+adjustment
      if(seconds<1||seconds>5)continue
      shots[i].seconds=seconds
      drift-=adjustment
    }
  }
  return [...prefix,...shots]
}
