// Dialogue mastering is independent of the picture source. Never apply single-pass
// loudnorm to short takes: FFmpeg 5.1 can attenuate adjacent sentences by >30 dB.
import {VoiceError} from './video-voice.js'

export const speechRate=24000
export const mixVersion=2
const frame=speechRate/50 // 20 ms, mono signed 16-bit PCM
const db=(power:number)=>10*Math.log10(power/(32768**2))

/** Measure speech without counting the silence used to fill a shot. Keep quiet
 * consonants outside the measurement window when trimming provider padding. */
export function measureSpeech(bytes:Buffer){
  const power:number[]=[]
  let peak=0
  for(let i=0;i<bytes.length;i+=frame*2){
    let energy=0
    const end=Math.min(bytes.length,i+frame*2)
    for(let n=i;n+1<end;n+=2){
      const v=bytes.readInt16LE(n)
      energy+=v*v
      peak=Math.max(peak,Math.abs(v))
    }
    power.push(energy/frame)
  }
  const maximum=power.reduce((a,b)=>Math.max(a,b),0)
  const active=power.filter(p=>p>maximum*.001)
  const edge=(p:number)=>p>maximum*.00001
  return {level:db(active.reduce((a,b)=>a+b,0)/Math.max(1,active.length)),peak,
    start:Math.max(0,power.findIndex(edge)-4)*frame*2,
    end:Math.min(bytes.length,(power.findLastIndex(edge)+6)*frame*2)}
}

export function prepareSpeech(bytes:Buffer,shot:number){
  const {start,end,level}=measureSpeech(bytes)
  if(bytes.length%2||level < -50||end<=start)
    throw new VoiceError('Shot '+shot+' has no usable speech. Check the voice or record this line again.')
  // Fixed gain per take preserves emphasis. Leave headroom for AAC and handle
  // transient peaks with a look-ahead limiter, without automatic make-up gain.
  const gain=Math.min(24,-16-level)
  const pcm=bytes.subarray(start,end)
  return {pcm,seconds:pcm.length/(2*speechRate),gain}
}

export function speechFilters(length:number,seconds:number,gap:number,gain:number,shot:number,continues=false){
  const available=seconds-Math.min(gap,seconds*.1)
  const speed=Math.max(1,length/available)
  if(speed>1.12)throw new VoiceError('Shot '+shot+' needs more time for clear speech. Allow '+(length+gap).toFixed(1)+' seconds or shorten the line.')
  // For a sentence split across locked cuts, leave room before the first
  // fragment instead of inserting dead air between its subject and verb.
  const lead=continues?Math.max(0,Math.round((available-length)*1000)):0
  return [...(speed>1?['atempo='+speed]:[]),'volume='+gain.toFixed(3)+'dB',
    'alimiter=limit=0.80:level=false:latency=1','afade=t=in:d=0.015','areverse','afade=t=in:d=0.04','areverse',
    ...(lead?['adelay='+lead+':all=1']:[]),'aresample=48000','apad'].join(',')
}

/** Check the encoded track, including timing, before publishing a review copy.
 * One measurement per spoken turn catches drops hidden by whole-track averages. */
export function checkMix(bytes:Buffer,durations:number[],turns:{shot:{voice:string};from:number}[]){
  let at=0,low=Infinity,high=-Infinity
  for(const [i,turn] of turns.entries()){
    const start=at
    at+=Math.round(durations[i]*speechRate)*2
    if(!turn.shot.voice.trim())continue
    const {level,peak}=measureSpeech(bytes.subarray(start,at))
    if(level < -23||level > -10||peak>=32767)
      throw new VoiceError('Check the audio level on shot '+(turn.from+1)+'. The mix is too quiet or distorted.')
    low=Math.min(low,level)
    high=Math.max(high,level)
  }
  if(high-low>6)throw new VoiceError('Dialogue levels vary too much. Check the quieter lines before exporting.')
  if(Math.abs(bytes.length-at)>speechRate*.2)throw new VoiceError('Audio and picture durations differ. Check the cut before exporting.')
}
