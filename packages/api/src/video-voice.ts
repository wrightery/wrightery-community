import {setTimeout as sleep} from 'node:timers/promises'
import {findModel} from '@wrightery/models'
import type {Cut,Shot} from './videos.js'
import {spokenTurns} from './video-studio.js'

export const offlineVoice='local/kokoro'
export const heygen='heygen/heygen-voice-1'
export type VoicePlan={model:string; rate:number; characters:number; turns:number; usd:number}
export type VoiceAudio={bytes:Buffer; rate?:number}
export type Reader=(shot:Shot)=>Promise<VoiceAudio>
export type Sample={audio:Buffer; transcript?:string}
export const units=(text:string)=>Array.from(text).length
export const speechCost=(characters:number,rate:number)=>Number((characters*rate/1000).toFixed(9))

// Quote the actual requests after merging adjacent lines. Keep the user's choice unpinned in the editable cut.
export function planVoice(cut:Cut,model:string):VoicePlan|undefined{
  const lines=spokenTurns(cut.shots,cut.direction??{}).filter(t=>t.shot.voice.trim())
  if(!lines.length)return
  const characters=lines.reduce((n,t)=>n+units(t.shot.voice),0)
  const rate=model===offlineVoice?0:findModel(model)?.usdPerThousandCharacters
  if(rate===undefined||model!==offlineVoice&&!findModel(model)?.narrators)return
  return {model,characters,turns:lines.length,rate,usd:speechCost(characters,rate)}
}

export class VoiceError extends Error {}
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
      const rate=Number(/rate=(\d+)/i.exec(type)?.[1])||44100
      return pcm?{bytes,rate}:{bytes}
    }
    await response.body?.cancel()
    if(response.status===409&&sample&&attempt<10)await sleep(3000,undefined,{signal})
    else if(response.status===429&&attempt<4)await sleep(2000*(2**attempt),undefined,{signal})
    else throw new VoiceError('Narration failed with '+model+' (HTTP '+response.status+'). Review the voice and spoken text before retrying.')
  }
}
