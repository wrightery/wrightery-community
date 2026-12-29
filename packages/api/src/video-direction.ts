import { objectWith } from './responses.js'
import {totalSeconds} from './video-sections.js'
import type { Cut, Shot } from './videos.js'

// Numeric codes are stable. The form gets its choices from the same definitions as the director.
const types = [
  ['Let the director choose', 'Choose a distinct visual medium that suits the idea and keep it across shots.'],
  ['2D animation', 'Hand-drawn animation. Use clean silhouettes, consistent line weight, anticipation, expressive key poses and layered parallax.'],
  ['3D animation', 'Stylized 3D animation. Stage readable silhouettes with tactile materials, contact shadows and believable weight.'],
  ['Game trailer', 'Original game world. Show a clear goal, a playable action and its consequence. Keep a consistent player viewpoint and movement rules. Present concept footage, never claim captured gameplay.'],
  ['Product demo', 'Keep product geometry, color and scale fixed. Show a use in context, a close detail, and a visible outcome.'],
  ['Explainer', 'Use one clear visual metaphor and reveal each step of the cause and effect.'],
  ['Tutorial', 'Show the starting state, one action at a time from a stable viewpoint, and the result.'],
  ['Mini documentary', 'Observational camera, motivated natural light and detailed cutaways. Distinguish illustration from actual evidence.'],
  ['Cinematic story', 'Establish geography, match eyelines and screen direction, cut on action, then hold the emotional payoff.'],
  ['Stop motion', 'Tactile miniature sets with practical textures, locked lighting and purposeful stepped motion.'],
  ['Social short', 'Begin on a surprising action, demonstrate one point and close on a payoff. Keep subjects away from interface edges.'],
  ['Motion graphics', 'Animate simple graphic shapes on a clear grid. Use visual hierarchy, easing and legible pauses.'],
]
// A generated clip illustrates just one beat. Whole-story instructions belong only in directionText.
const shotStyle = [
  '',types[1][1],types[2][1],'Original game concept footage with readable player motion and coherent physics.',
  'Product photography. Preserve exact proportions, finish and scale.',
  'One clearly staged visual metaphor.', 'Stable instructional viewpoint with readable hand movements.',
  'Observational documentary framing and natural light.', 'Cinematic staging with motivated lighting.',
  types[9][1], 'Immediate visual action with room for interface overlays.', types[11][1],
]
const moods = [
  ['Automatic', ''], ['Warm', 'Soft amber key light and gentle contrast.'], ['Bold', 'Strong graphic contrast and saturated accents.'],
  ['Calm', 'Diffused light, muted palette and gentle motion.'], ['Dramatic', 'Strong directional light with deep sculpted shadows.'],
  ['Playful', 'Bright colors, expressive motion and comic timing.'],
]
const ratio = ['9:16', '16:9', '1:1']
const labels = {
  type: types.map(x=>x[0]), format: ['Vertical · 9:16','Landscape · 16:9','Square · 1:1'],
  duration: ['Automatic','15 seconds','30 seconds','45 seconds','60 seconds','2 minutes','3 minutes','5 minutes','10 minutes'],
  mood: moods.map(x=>x[0]), pace: ['Automatic','Relaxed','Steady','Fast cuts'],
  sound: ['Automatic','Narration and captions','Captions only','Visuals only'],
  inspiration: ['Overall structure','Opening hook only','Pacing only','Look and camera only'],
  framing: ['Use shot description','Wide shot','Medium shot','Close-up','Extreme close-up','Overhead view','First-person view'],
  camera: ['Use shot description','Locked camera','Slow push in','Pull back','Side tracking shot','Pan left','Pan right','Follow the subject'],
}
export const videoOptions = Object.fromEntries(Object.entries(labels).map(([k,v])=>[k,v.map((label,value)=>({label,value}))]))
type Pick = Exclude<keyof typeof labels,'framing'|'camera'>
export type Direction = Partial<Record<Pick,number>> & { shortForm?:1; audience?:string; language?:string; continuity?:string }
const textLimits = { audience:160, language:60, continuity:360 }
const isOption = (v:unknown, key:keyof typeof labels):v is number =>
  typeof v==='number' && Number.isInteger(v) && v>=0 && v<labels[key].length

export function validDirection(v:unknown):v is Direction {
  if(!objectWith(v,['shortForm','type','format','duration','mood','pace','sound','inspiration',...Object.keys(textLimits)]))return false
  if(v.shortForm!==undefined && (v.shortForm!==1 || (v.format??0)!==0 || Number(v.duration??0)>6))return false
  return Object.entries(v).every(([k,x])=>k==='shortForm'||(Object.hasOwn(textLimits,k)
    ? typeof x==='string' && x.length<=textLimits[k as keyof typeof textLimits]
    : isOption(x,k as Pick)))
}
export function validCamera(s:Record<string,unknown>){
  return (s.camera===undefined || isOption(s.camera,'camera')) && (s.framing===undefined || isOption(s.framing,'framing'))
}

export function reference(dna:any, mode=0){
  if(!dna)return
  const look=dna.visualStyle
  if(mode===1)return {hook:dna.hook}
  if(mode===2)return {pacing:look?.pacing,editing:look?.editing,timing:dna.timeline?.slice(0,20).map((e:{at:string})=>e.at)}
  if(mode===3)return {visualStyle:look}
  return {summary:dna.summary,hook:dna.hook,storyBeats:dna.storyBeats,visualStyle:look,audio:dna.audio,
    timeline:dna.timeline?.slice(0,20),reusablePatterns:dna.reusablePatterns,limitations:dna.limitations,
    transcript:dna.transcript?.slice(0,4000)}
}
const soundGuide = ['Use speech and captions only when useful.', 'Give each shot a short spoken line and matching caption.',
  'Use concise captions and leave voice empty.', 'Tell the story visually. Leave voice and caption empty.']
export const targetSeconds=(d:Direction={})=>[0,15,30,45,60,120,180,300,600][d.duration??0]
export function directionText(d:Direction={},done=0){
  const goal=targetSeconds(d), target=Math.min(d.shortForm?180:60,Math.max(0,goal-done))
  return [
    types[d.type??0][1], moods[d.mood??0][1], 'Frame for '+ratio[d.format??0]+'.',
    d.shortForm?'Plan a complete vertical short for YouTube Shorts, Instagram Reels and TikTok, with an opening hook, clear explanation and payoff. The entire video including any finished parts must fit 180 seconds. Use the latest requested runtime over a previous target.':
    goal>60?'Story target '+goal+' seconds. Finished parts cover '+done+' seconds. Only the editable section follows.':'',
    target?(d.shortForm?'Saved timing (unless the creator asks for a different length). ':'')+'Target exactly '+target+' seconds in total. Use at least '+Math.ceil(target/5)+' shots.':'Choose a concise runtime that fits the brief.',
    'Pace: '+labels.pace[d.pace??0]+'.', soundGuide[d.sound??0],
    'Use the stated language, otherwise the language of the brief. Use the reference only for the selected qualities ('+labels.inspiration[d.inspiration??0]+'). Invent new characters, dialogue and imagery.',
    'Plan one visible action per shot. Specify framing, motion, subject, environment and light. Motivate cuts with continuity of motion or eye line. Open with a concrete image and end with a payoff.',
    'Supply one short continuity note fixing recurring subject details, palette and materials. Preserve an existing note verbatim. Keep unchanged framing and camera codes.',
    'Allow time to read each caption (at most two lines, about 9 Chinese characters or 17 Latin characters per second) and to speak each line. Check total duration before replying.'
  ].filter(Boolean).join(' ')
}

// Text-to-video capabilities reviewed against OpenRouter /api/v1/videos/models on 2026-12-27.
// A reusable source clip must cover any trim up to five seconds. Do not guess for unlisted models.
const profiles = new Map<string,{seconds:number;resolution:string;formats:number[];audio:boolean}>()
function register(ids:string[],seconds=5,resolution='720p',formats=[0,1,2],audio=true){
  for(const id of ids)profiles.set(id,{seconds,resolution,formats,audio})
}
register(['bytedance/seedance-2.0','bytedance/seedance-2.0-fast','bytedance/seedance-2.0-mini',
  'bytedance/seedance-2.5','bytedance/seedance-2.5-flash','bytedance/seedance-2.6','bytedance/seedance-2.6-flash',
  'meta/muse-video-2','black-forest-labs/flux-3-1-video','black-forest-labs/flux-3-video',
  'alibaba/happywan-prime','alibaba/happywan','alibaba/wan-3.0-prime','alibaba/wan-3.0',
  'alibaba/happyhorse-1.1','alibaba/happyhorse-1.0','x-ai/grok-imagine-video-1.5-lite',
  'x-ai/grok-imagine-video-1.5','x-ai/grok-imagine-video'])
register(['google/veo-3.1','google/veo-3.1-lite','google/veo-3.1-fast'],6,'720p',[0,1])
register(['google/gemini-omni-1.1-flash','google/gemini-omni-1.2-flash'],5,'720p',[0,1])
register(['tbc/mischief-2'],5,'768p',[0,1])
register(['heygen/heygen-video-1'],5,'768p')
register(['minimax/hailuo-3-max'],5,'768p',[0,1,2],false)
register(['minimax/hailuo-3'],5,'2K')
register(['minimax/hailuo-2.3'],6,'1080p',[1],false)
register(['runway/gen-4.5'],5,'720p',[0,1],false)
export function profileFor(model:string){ return profiles.get(model) }

export function renderIssue(model:string,cut:Cut){
  if(!cut.shots.length)return
  const p=profileFor(model)
  if(!p)return 'Choose a supported video model in Settings before rendering.'
  if(!p.formats.includes(cut.direction?.format??0))return 'This model supports '+p.formats.map(f=>ratio[f]).join(' or ')+'. Change the format or video model.'
  if(!p.audio && cut.shots.some(s=>s.voice))return 'This model cannot generate speech. Remove spoken lines or select a model with audio.'
}

export const dimensions = (d:Direction={})=>[[720,1280],[1280,720],[720,720]][d.format??0]
export function clipRequest(model:string,s:Shot,d:Direction={}){
  const format=d.format??0, p=profileFor(model)
  const prompt=[
    shotStyle[d.type??0], moods[d.mood??0][1],
    d.continuity?.trim(), s.visual, s.framing?labels.framing[s.framing]:'', s.camera?labels.camera[s.camera]:'',
    ['Portrait','Landscape','Square'][format]+' composition. One continuous action. Keep the subject clear of the lower fifth. Clean image without lettering or music.',
    s.voice?'Speak only this line'+(d.language?' in '+d.language:'')+' within the first '+s.seconds+' seconds: '+s.voice:'Silent scene.'
  ].filter(Boolean).join('\n')
  return {model,prompt,duration:p?.seconds,resolution:p?.resolution,aspect_ratio:ratio[format],generate_audio:!!s.voice}
}

export function reviewCut(cut:Cut){
  const warnings:string[]=[]
  const seconds=totalSeconds(cut), target=targetSeconds(cut.direction)
  if(target && seconds && seconds!==target && (cut.direction?.shortForm || target<=60 || seconds>target))warnings.push('The cut runs '+seconds+'s. Your target is '+target+'s.')
  for(const [i,s] of cut.shots.entries()){
    const name='Shot '+(i+1)+' · '
    const wide=(text:string)=>Array.from(text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)??[]).length
    const chars=Array.from(s.caption).length+wide(s.caption)
    if(chars>Math.min(64,s.seconds*18))warnings.push(name+'Shorten the caption or allow more reading time.')
    const words=s.voice.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,' ').match(/[\p{L}\p{N}]+/gu)?.length??0
    if(wide(s.voice)/4+words/2.5>s.seconds)warnings.push(name+'The spoken line may run past the cut.')
    if(cut.direction?.sound===1 && (!s.voice || !s.caption))warnings.push(name+'Check the missing voice or caption.')
    if((cut.direction?.sound===2 && s.voice) || (cut.direction?.sound===3 && (s.voice || s.caption)))warnings.push(name+'The shot overrides your sound or caption preference.')
  }
  return warnings
}
