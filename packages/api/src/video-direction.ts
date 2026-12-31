import {uuidPattern} from './credentials.js'
import {findModel} from '@wrightery/models'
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
  production: ['AI Video','Motion Graphics','Graphics + AI Clips'],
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
export type Direction = Partial<Record<Pick,number>> & { shortForm?:1; videoModel?:string; voiceModel?:string; participants?:string[]; voices?:{key:string;id:string;confirmed?:1}[]; audience?:string; language?:string; continuity?:string }
const textLimits = { audience:160, language:60, continuity:360 }
const isOption = (v:unknown, key:keyof typeof labels):v is number =>
  typeof v==='number' && Number.isInteger(v) && v>=0 && v<labels[key].length

export const validParticipants=(ids:unknown):ids is string[]=>Array.isArray(ids)&&ids.length<=60&&
  ids.every(id=>typeof id==='string'&&uuidPattern.test(id))&&new Set(ids).size===ids.length

export function validDirection(v:unknown):v is Direction {
  if(!objectWith(v,['shortForm','videoModel','voiceModel','participants','voices','production','type','format','duration','mood','pace','sound','inspiration',...Object.keys(textLimits)]))return false
  if(v.shortForm!==undefined && (v.shortForm!==1 || (v.format??0)!==0 || Number(v.duration??0)>6))return false
  return Object.entries(v).every(([k,x])=>k==='participants'?validParticipants(x):k==='voices'?Array.isArray(x)&&x.length<=180&&new Set(x.map(b=>b?.key)).size===x.length&&x.every(b=>
    objectWith(b,['key','id','confirmed'])&&(b.confirmed===undefined||b.confirmed===1)&&typeof b.key==='string'&&b.key.length<=40&&typeof b.id==='string'&&(b.id==='preset'||uuidPattern.test(b.id))):k==='voiceModel'?typeof x==='string' && (x==='local/kokoro'||!!findModel(x)?.narrators):k==='videoModel'?typeof x==='string' && !!profileFor(x):k==='shortForm'||(Object.hasOwn(textLimits,k)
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
const soundGuide = ['Use speech and captions only when useful.', 'Give each shot a short spoken line and, where it helps, a keyword caption.',
  'Use concise captions and leave voice empty.', 'Tell the story visually. Leave voice and caption empty.']
export const targetSeconds=(d:Direction={})=>[0,15,30,45,60,120,180,300,600][d.duration??0]
export function directionText(d:Direction={},done=0,planning=""){
  const goal=targetSeconds(d), target=Math.min(d.shortForm?180:60,Math.max(0,goal-done))
  return [
    types[d.type??0][1], moods[d.mood??0][1], 'Frame for '+ratio[d.format??0]+'.',
    d.shortForm?'Plan a complete vertical short for YouTube Shorts, Instagram Reels and TikTok, with an opening hook, clear explanation and payoff. The entire video including any finished parts must fit 180 seconds. Use the latest requested runtime over a previous target.':
    goal>60?'Story target '+goal+' seconds. Finished parts cover '+done+' seconds. Only the editable section follows.':'',
    planning || (target?(d.shortForm?'Saved timing (unless the creator asks for a different length). ':'')+'Target exactly '+target+' seconds in total. Use at least '+Math.ceil(target/5)+' shots.':'Choose a concise runtime that fits the brief.'),
    d.production?'Graphic cards use a short headline in caption. Give every speaking person a distinct speaker label (up to 40 characters). Presenter 1 or 2 is only the position on screen and can be shared by different people. A monologue uses 1. Do not read names or production cues aloud.':'',
    d.production===2?'For Graphics + AI Clips set footage to 1 only on the few shots where seeing movement is essential, and -1 for the remaining studio cards. Preserve explicit choices on existing shots.':'',
    'Pace: '+labels.pace[d.pace??0]+'.', soundGuide[d.sound??0],
    // The creator's chosen language decides every word the video says or shows (Gary, 2026-12-29).
    d.language?.trim()?'Output language: '+d.language.trim()+'. Write every spoken line, caption, headline and the continuity note in '+d.language.trim()+
      ', even when the brief, template, reference or conversation use another language. Translate a supplied script faithfully into '+d.language.trim()+
      ' and keep its meaning, speakers and order. Write the summary in the language the creator writes to you.':'Use the language of the brief.',
    'Use the reference only for the selected qualities ('+labels.inspiration[d.inspiration??0]+'). Preserve supplied scripts, character details and directions. Invent only missing details.',
    'Plan one visible action per shot. Specify framing, motion, subject, environment and light. Motivate cuts with continuity of motion or eye line. Open with a concrete image and end with a payoff.',
    'Supply one short continuity note fixing recurring subject details, palette and materials. Preserve an existing note verbatim. Keep unchanged framing and camera codes.',
    'Allow time to read each caption (at most two lines, about 9 Chinese characters or 17 Latin characters per second) and to speak each line. Check total duration before replying.',
    // On-screen text (Gary, 2026-12-30): the spoken line is shown as captions anyway, so a caption is the key word.
    d.sound!==2?'Write caption as the key point in 1 to 4 words (a number, a name or a term, such as "$220M+" or "Breakage"), or leave it empty. Never repeat the spoken line in caption.':''
  ].filter(Boolean).join(' ')
}

// The same catalog supplies the selector, quote and worker request.
export function profileFor(id:string){
  const model=findModel(id)
  if(!model?.does.includes('video.generate') || model.unavailable || !model.video || !model.usdPerSecond)return
  return {...model.video,audio:model.video.audio===1}
}

// Use exactly the same shot selection when quoting, authorizing and rendering.
export function usesFootage(d:Direction|undefined,s:Shot,index:number){
  if(d?.production===1)return false
  if(d?.production!==2)return true
  return s.footage===1 || (s.footage===undefined && index%5===0)
}
export function renderIssue(model:string,cut:Cut){
  if(!cut.shots.length)return
  if(!cut.shots.some((s,i)=>usesFootage(cut.direction,s,i)))return
  const p=profileFor(model)
  if(!p)return findModel(model)?.unavailable ?? 'Choose an available video model in Form before rendering.'
  if(!p.formats.includes(cut.direction?.format??0))return 'This model supports '+p.formats.map(f=>ratio[f]).join(' or ')+'. Change the format or video model.'
  if(!p.audio && !cut.direction?.voiceModel && !cut.direction?.production && cut.shots.some(s=>s.voice))return 'This model cannot generate speech. Remove spoken lines or select a model with audio.'
}

export const dimensions = (d:Direction={})=>(d.production?[[1080,1920],[1920,1080],[1080,1080]]:[[720,1280],[1280,720],[720,720]])[d.format??0]
export function clipRequest(model:string,s:Shot,d:Direction={}){
  const format=d.format??0, p=profileFor(model)
  const spoken=d.voiceModel||d.production===2?'':s.voice
  const prompt=[
    shotStyle[d.type??0], moods[d.mood??0][1],
    d.continuity?.trim(), s.visual, s.framing?labels.framing[s.framing]:'', s.camera?labels.camera[s.camera]:'',
    ['Portrait','Landscape','Square'][format]+' composition. One continuous action. Keep the subject clear of the lower fifth. Clean image without lettering or music.',
    spoken?'Speak only this line'+(d.language?' in '+d.language:'')+' within the first '+s.seconds+' seconds: '+s.voice:'Silent scene.'
  ].filter(Boolean).join('\n')
  return {model,prompt,duration:p?.seconds,resolution:p?.resolution,aspect_ratio:ratio[format],generate_audio:!!spoken}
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
