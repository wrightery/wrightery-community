import {commercialType,nativeSound,targetSeconds} from './video-direction.js'
import {secondsOf,totalSeconds} from './video-sections.js'
import type {Cut} from './videos.js'

// Mirror the studio's speech clock. Start with the reading rates in reviewCut.
// Never use a text estimate as an approval requirement.
function spokenSeconds(text:string){
  const wide=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
  const words=text.replace(wide,' ').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)
  return (text.match(wide)?.length??0)/4+(words?.length??0)/2.5
}
const tenth=(s:number)=>Math.round(s*10)/10
function speechLed(cut:Cut){
  return cut.direction?.type!==commercialType&&cut.direction?.sound!==nativeSound
}
export function runtimeGap(cut:Cut,times?:number[],requestedSeconds?:number){
  // A director-led short can have a natural length between the presets.
  const target=requestedSeconds||targetSeconds(cut.direction)||(cut.direction?.shortForm?tenth(totalSeconds(cut)):0)
  if(!target||(!cut.direction?.shortForm&&target>secondsOf(cut.parts)+60)||!speechLed(cut)||!cut.shots.some(s=>s.voice.trim()))return
  if(times&&(times.length!==cut.shots.length||times.some(t=>!Number.isFinite(t)||t<=0)))return
  const seconds=tenth(secondsOf(cut.parts)+cut.shots.reduce((sum,s,i)=>
    sum+(times?.[i]??(s.voice.trim()?spokenSeconds(s.voice):s.seconds)),0))
  if(Math.abs(seconds-target)<=target*.1)return
  return {seconds,target,measured:!!times}
}

// The proposed lines have no recording yet. Keep this advice in the review,
// separate from the speech, the storyboard clock and measured-time consent.
export function proposalTimingNote(cut:Cut,chinese:boolean,requestedSeconds?:number){
  const gap=runtimeGap(cut,undefined,requestedSeconds)
  if(!gap)return ''
  const {seconds,target}=gap
  if(chinese)return '预计时长 '+seconds+' 秒 · 目标 '+target+' 秒。'+
    (seconds<target?'建议在制图前补充一个具体例子或关键解释。':'建议在制图前删减重复内容。')
  return 'Estimated running time '+seconds+'s · Target '+target+'s. '+
    (seconds<target?'Consider adding a concrete example or explanation before creating images.':
      'Consider trimming repetition before creating images.')
}

export function pacingGuide(cut:Cut,goal:number,append:boolean,times?:number[]){
  const presets=Array.from({length:cut.direction?.shortForm?6:8},(_,i)=>targetSeconds({duration:i+1}))
  const options='Available duration presets in seconds: '+presets.join(', ')+'.'
  if(!goal||!speechLed(cut))return options
  const fixed=secondsOf(cut.parts)
  const speech=cut.shots.filter(s=>s.voice.trim())
  const quiet=cut.shots.reduce((n,s)=>n+(s.voice.trim()?0:s.seconds),0)
  const measured=times?.length===cut.shots.length&&times.every(t=>Number.isFinite(t)&&t>0)
    ?times.reduce((a,b)=>a+b,0):0
  // A longer project is planned one section at a time. Estimate only the current section.
  const available=(cut.direction?.shortForm?goal-fixed:Math.min(60,goal-fixed))-(append?cut.shots.reduce((n,s)=>n+s.seconds,0):quiet)
  if(available<=0)return options
  const scale=measured>quiet&&speech.length?speech.reduce((n,s)=>n+spokenSeconds(s.voice),0)/(measured-quiet):1
  return [
    options,
    'Target '+goal+' seconds.',
    measured?'Current measured cut '+tenth(fixed+measured)+' seconds.':'',
    'For continuous narration '+(append?'in new shots':'across the editable shots')+
    ', aim for about '+Math.round(available*2.5*scale)+' spoken English words or '+Math.round(available*4*scale)+
    ' Chinese characters. Adapt to the language and reserve time for intentional silence. Do not add narration to silent work.'
  ].filter(Boolean).join(' ')
}
