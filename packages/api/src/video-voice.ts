import {createHash} from 'node:crypto'
import type {Binding} from './video-cast.js'
import {setTimeout as sleep} from 'node:timers/promises'
import {findModel} from '@wrightery/models'
import type {Cut,Shot} from './videos.js'
import {spokenTurns} from './video-studio.js'

export const speakerKey=(s:Shot)=>s.speaker?.trim()||'Voice '+(s.presenter??1)
export const offlineVoice='local/kokoro'
export const heygenPcmRate=44100
export const heygen='heygen/heygen-voice-1'
export type VoicePlan={model:string; rate:number; characters:number; turns:number; reused?:number; usd:number}
export type VoiceAudio={bytes:Buffer; rate?:number}
export type Reader=(shot:Shot)=>Promise<VoiceAudio>
export type Sample={audio:Buffer; transcript?:string}
export const units=(text:string)=>Array.from(text).length
export const speechCost=(characters:number,rate:number)=>Number((characters*rate/1000).toFixed(9))

// The index lives on this work's render jobs only. A take is private raw audio, before timing
// and mixing. Reordering a panel, changing the picture or adjusting duration can reuse it.
export type Takes=Record<string,{job:string;rate:number;size:number;digest?:string}>
export function takeKey(model:string,shot:Shot,bindings:Binding[]){
  const b=bindings.find(v=>v.key===speakerKey(shot))
  if(!b||model!==heygen)return
  return createHash('sha256').update(JSON.stringify([model,b.id,b.fileId,b.transcript,shot.id,shot.voice,shot.retake])).digest('hex')
}
export const takePath=(folder:string,job:string,key:string)=>folder+'takes/'+job+'/'+key+'.pcm'

export function retainedTakes(cut:Cut,model:string,bindings:Binding[],existing?:Takes){
  const kept:Takes={}
  if(existing)for(const {shot} of spokenTurns(cut.shots,cut.direction??{})){
    const key=takeKey(model,shot,bindings)
    if(key&&existing[key])kept[key]=existing[key]
  }
  return kept
}

// Quote just the turns that need a new provider request, after merging adjacent lines.
export function planVoice(cut:Cut,model:string,bindings:Binding[]=[],takes:Takes={}):VoicePlan|undefined{
  const all=spokenTurns(cut.shots,cut.direction??{}).filter(t=>t.shot.voice.trim())
  if(!all.length)return
  const lines=all.filter(t=>!takes[takeKey(model,t.shot,bindings)??''])
  const reused=all.length-lines.length
  const characters=lines.reduce((n,t)=>n+units(t.shot.voice),0)
  const rate=model===offlineVoice?0:findModel(model)?.usdPerThousandCharacters
  if(rate===undefined||model!==offlineVoice&&!findModel(model)?.narrators)return
  return {model,characters,turns:lines.length,...(reused?{reused}:{}),rate,usd:speechCost(characters,rate)}
}

export class VoiceError extends Error {}
// Mono signed 16-bit PCM. Reject dead air, DC, truncated samples and fully clipped noise.
export function validatePcm(bytes:Buffer,rate:number){
  if(!Number.isInteger(rate)||rate<8000||rate>96000||bytes.length%2||bytes.length<rate*.12||
    ['RIFF','OggS','fLaC'].includes(bytes.toString('ascii',0,4)))
    throw new VoiceError('Invalid speech format. Record this turn again.')
  let active=0,clipped=0,sum=0,energy=0
  const count=bytes.length/2
  for(let i=0;i<bytes.length;i+=2){
    const n=bytes.readInt16LE(i)
    sum+=n; energy+=n*n
    if(Math.abs(n)>128)active++
    if(Math.abs(n)>=32760)clipped++
  }
  if(active<rate*.01||energy/count-(sum/count)**2<32**2||clipped>count*.1)
    throw new VoiceError('Silent or distorted recording. Record this turn again.')
}

export async function speakLine(key:string,model:string,shot:Shot,signal:AbortSignal,sample?:Sample,send=fetch):Promise<VoiceAudio>{
  const voice=findModel(model)?.narrators?.[(shot.presenter??1)-1]
  const pcm=model===heygen
  if(!voice||sample&&!pcm)throw new VoiceError('Choose a supported narration model.')
  const body=JSON.stringify({model,input:shot.voice,response_format:pcm?'pcm':'mp3',
    ...(sample?{input_references:[
      {type:'input_audio',input_audio:{data:'data:audio/mpeg;base64,'+sample.audio.toString('base64'),format:'mp3'}},
      ...(sample.transcript?[{type:'text',text:sample.transcript}]:[])]}:{voice}),
    ...(pcm&&/\p{Script=Han}/u.test(shot.voice)?{provider:{options:{heygen:{language:'zh'}}}}:{})})
  for(let attempt=0;;attempt++){
    const response=await send('https://openrouter.ai/api/v1/audio/speech',{method:'POST',
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body,
      signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])})
    if(response.ok){
      const bytes=Buffer.from(await response.arrayBuffer())
      const type=response.headers.get('content-type')??''
      if(bytes.length<256||bytes.length>16*1024*1024||/json|text\//.test(type))throw new VoiceError('The speech provider returned invalid audio.')
      const rate=Number(/rate=(\d+)/i.exec(type)?.[1])||heygenPcmRate
      if(pcm)validatePcm(bytes,rate)
      return pcm?{bytes,rate}:{bytes}
    }
    await response.body?.cancel()
    if(response.status===409&&sample&&attempt<10)await sleep(3000,undefined,{signal})
    else if(response.status===429&&attempt<4)await sleep(2000*(2**attempt),undefined,{signal})
    else throw new VoiceError('Narration failed with '+model+' (HTTP '+response.status+'). Review the voice and spoken text before retrying.')
  }
}
