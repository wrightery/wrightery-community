import {createHash} from 'node:crypto'
import {findModel} from '@wrightery/models'
import {spokenTurns} from './video-studio.js'
import type {Direction} from './video-direction.js'
import type {Shot} from './videos.js'

// Keyframes (Gary, 2026-12-29): every picture of a video starts as one image from the organization's photo model,
// made from that shot's own visual in this video. The slides show them, the rough cut pans across them, and the final
// video either keeps them (slides) or has the video model start each animated shot from its keyframe, so the video
// looks like what was approved. The template and creative direction give the look, never the content. Consistency:
// the cast's own character sheets (or photos) for people, one shared description of recurring props and places, and
// the video's first keyframe as the reference for the setting, light and style of the others.
export const KEYFRAME_VERSION=1
const ratios=['9:16','16:9','1:1']
/** The style every keyframe of one video shares. */
export type Look={type?:string; mood?:string; continuity?:string; template?:string; language?:string}
/** A cast member's reference picture: their speaker label, and a stamp that changes when the picture does. */
export type CastRef={key:string; stamp:string; file?:string}
export type Keyframe={key:string; visual:string; people:string[]; aspect:number}
export type Made={bytes:Buffer; usd:number}

export const keyframePath=(folder:string,key:string)=>folder+'keyframes/'+key+'.png'
/** A 720 px JPEG beside each keyframe, for previews and as a reference for the others. */
export const keyframePreview=(folder:string,key:string)=>folder+'keyframes/'+key+'.jpg'

/** Slides hold a square picture in their frame; every other mode fills the video's own shape. */
export const keyframeAspect=(d:Direction|undefined)=>d?.production===1?2:d?.format??0

/** The look of a video's keyframes: its type, mood, shared details and the selected template's guidance. */
export function lookOf(d:Direction|undefined,options:Record<string,{label:string}[]|undefined>,template?:string):Look{
  return {type:d?.type?options.type?.[d.type]?.label:undefined,mood:d?.mood?options.mood?.[d.mood]?.label:undefined,
    continuity:d?.continuity?.trim()||undefined,template:template?.trim().slice(0,900)||undefined,language:d?.language?.trim()||undefined}
}

const normal=(s:string)=>s.toLowerCase().normalize('NFKC')
// A whole word in Latin text; Chinese and Japanese names sit between other characters without spaces.
const names=(text:string,name:string)=>/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)?text.includes(name):
  new RegExp('(^|[^\\p{L}\\p{N}])'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'($|[^\\p{L}\\p{N}])','u').test(text)
/** The cast members a visual names, by speaker label or first name, in cast order. */
export function peopleIn(visual:string,cast:CastRef[]){
  const text=normal(visual)
  return cast.filter(c=>{
    const name=normal(c.key).trim(), first=name.split(/\s+/)[0]!
    return names(text,name)||first!==name&&[...first].length>1&&names(text,first)
  }).map(c=>c.key)
}

export function keyframeKey(model:string,visual:string,look:Look,people:CastRef[],aspect:number){
  return createHash('sha256').update(JSON.stringify([KEYFRAME_VERSION,model,visual.trim(),look,people.map(p=>[p.key,p.stamp]),aspect])).digest('hex')
}

/**
 * The keyframes a cut shows, in story order, one per distinct picture: a shot's own visual, or the first shot of a
 * spoken turn that graphic slides merge. The first is the anchor the others follow.
 */
export function keyframesOf(shots:Shot[],d:Direction|undefined,model:string,look:Look,cast:CastRef[]):Keyframe[]{
  const aspect=keyframeAspect(d), found=new Map<string,Keyframe>()
  for(const {shot} of spokenTurns(shots,d??{})){
    const visual=shot.visual.trim()
    if(!visual)continue
    const people=peopleIn(visual,cast)
    const key=keyframeKey(model,visual,look,cast.filter(c=>people.includes(c.key)),aspect)
    if(!found.has(key))found.set(key,{key,visual,people,aspect})
  }
  return [...found.values()]
}

/** The keyframe a shot shows, by the same rule as keyframesOf. */
export function keyframeFor(shot:Pick<Shot,'visual'>,d:Direction|undefined,model:string,look:Look,cast:CastRef[]){
  const visual=shot.visual.trim()
  if(!visual)return
  const people=peopleIn(visual,cast)
  return keyframeKey(model,visual,look,cast.filter(c=>people.includes(c.key)),keyframeAspect(d))
}

/** What a keyframe costs with this model, in USD (the catalog's price per image). */
export const keyframeUsd=(model:string)=>findModel(model)?.usdPerImage

export function keyframePrompt(frame:Keyframe,look:Look,anchored:boolean){
  return [
    'One film still that opens a shot of a short video. '+['Vertical 9:16','Landscape 16:9','Square 1:1'][frame.aspect]+' frame.',
    look.type&&'Video type: '+look.type+'.', look.mood&&'Mood: '+look.mood+'.',
    look.continuity&&'Keep the same in every shot: '+look.continuity,
    look.template&&'Style guidance from the template (style and structure only; the content comes from the shot): '+look.template,
    frame.people.length&&'People, in reference order: '+frame.people.map((p,i)=>p+' (reference '+(i+1)+')').join(', ')+
      '. Keep each face, hair, build and outfit exactly like their reference.',
    anchored&&'The last reference is this video\'s first shot: match its style, light, colour grade, recurring props and setting unless this shot moves somewhere else.',
    'Shot: '+frame.visual,
    'No captions, subtitles, watermarks or logos. Text only where it belongs in the scene, such as a sign or a screen'+(look.language?', written in '+look.language:'')+'.',
  ].filter((s):s is string=>typeof s==='string'&&!!s).join('\n')
}

const png=Buffer.from('89504e470d0a1a0a','hex')
/** One keyframe from the photo model, with the people's references and the anchor as small JPEGs. */
export async function makeKeyframe(key:string,model:string,frame:Keyframe,look:Look,refs:Buffer[],anchored:boolean,signal:AbortSignal,send=fetch):Promise<Made>{
  const res=await send('https://openrouter.ai/api/v1/images',{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(300000)]),
    headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify({model,prompt:keyframePrompt(frame,look,anchored),aspect_ratio:ratios[frame.aspect],output_format:'png',
      ...(refs.length?{input_references:refs.map(bytes=>({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+bytes.toString('base64')}}))}:{})})})
  if(!res.ok)throw Error('The photo model could not make this keyframe.')
  const data=await res.json() as {data?:{b64_json?:string}[];usage?:{cost?:number}}
  const bytes=Buffer.from(data.data?.[0]?.b64_json??'','base64')
  if(bytes.length<33||bytes.length>16*1024*1024||!bytes.subarray(0,8).equals(png))throw Error('The photo model returned no usable keyframe.')
  const cost=data.usage?.cost
  return {bytes,usd:typeof cost==='number'&&Number.isFinite(cost)&&cost>0?cost:keyframeUsd(model)??0}
}
