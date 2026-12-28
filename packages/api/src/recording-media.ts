import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {writeFile} from 'node:fs/promises'
import {maxDuration,plan,segment,type Cue,type Edit,type Word} from './recording-plan.js'

const exec=promisify(execFile)
const input=['-protocol_whitelist','file,pipe','-f','mov','-enable_drefs','0','-i','original']
const video=['-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast','-threads','2']
const audio=['-c:a','aac','-b:a','160k','-movflags','+faststart']
const fit=(size:number)=>"scale='if(gt(iw,ih),"+size*16/9+","+size+")':'if(gt(iw,ih),"+size+","+size*16/9+")':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30"
function media(cwd:string,signal:AbortSignal){
  const options={cwd,signal,timeout:900000,maxBuffer:2*1024*1024}
  const ff=(args:string[])=>exec('ffmpeg',['-nostdin','-hide_banner','-y','-loglevel','error','-filter_threads','2','-threads','2',...args],options)
  return {ff,options}
}
export async function analyzeRecording(dir:string,signal:AbortSignal){
  const {ff,options}=media(dir,signal)
  const {stdout}=await exec('ffprobe',['-v','error',...input,'-show_entries','format=duration:stream=codec_type,width,height','-of','json'],options)
  const meta=JSON.parse(stdout)
  const duration=Math.floor(Number(meta.format.duration)*1000)
  const picture=meta.streams.find((s:{codec_type:string})=>s.codec_type==='video')
  if(!Number.isSafeInteger(duration)||duration<500||duration>maxDuration||!(picture?.width*picture.height<=4096*2160)||
    !meta.streams.some((s:{codec_type:string})=>s.codec_type==='audio'))throw Error('Invalid input')
  const seconds=String(duration/1000)
  const {stderr}=await ff(['-loglevel','info',...input,'-map','0:a:0','-t',seconds,'-ar','16000','-ac','1',
    '-af','aresample=16000:async=1:first_pts=0,silencedetect=noise=-38dB:d=0.8','voice.wav'])
  const quiet:number[][]=[]
  let start=0
  for(const match of stderr.matchAll(/silence_(start|end):\s*(-?[.\d]+)/g)){
    const ms=Math.round(Number(match[2])*1000)
    if(match[1]==='start')start=Math.max(0,ms)
    else quiet.push([start,ms])
  }
  const script=fileURLToPath(new URL('../recognize.py',import.meta.url))
  const decoded=await exec('python3',[script,'voice.wav',String(duration)],{...options,env:{
    NODE_ENV:process.env.NODE_ENV,PATH:process.env.PATH,HOME:process.env.HOME,VIDEO_SPEECH_MODEL:process.env.VIDEO_SPEECH_MODEL,HF_HUB_OFFLINE:'1',OMP_NUM_THREADS:'2'}})
  const cues=segment(JSON.parse(decoded.stdout) as Word[],quiet,duration)
  // Never serve the untrusted upload. The review proxy has the same source time base.
  await ff([...input,'-map','0:v:0','-map','0:a:0','-map_metadata','-1','-vf',fit(540),'-af','aresample=48000:async=1:first_pts=0,apad',
    '-t',seconds,...video,'-crf','24','-maxrate','3M','-bufsize','6M',...audio,'preview.mp4'])
  return {duration,cues}
}

export async function exportRecording(dir:string,cues:Cue[],edit:Edit,signal:AbortSignal,progress:(n:number,total:number)=>Promise<void>){
  const {ff}=media(dir,signal)
  const {ranges,srt}=plan(cues,edit)
  const list:string[]=[]
  let ms=0,frames=0
  // Round the cumulative boundary, not each clip, so hundreds of edits stay in sync.
  for(const [i,r] of ranges.entries()){
    ms+=r.end-r.start
    const count=Math.round(ms*30/1000)-frames
    frames+=count
    const file='part'+i+'.mkv'
    const len=count/30
    await ff(['-ss',String(r.start/1000),...input,'-map','0:v:0','-map','0:a:0','-map_metadata','-1',
      '-vf',fit(1080)+',tpad=stop_mode=clone:stop_duration=0.1,trim=end_frame='+count,
      '-af','aresample=48000:async=1:first_pts=0,apad,atrim=end_sample='+count*1600+
        ',afade=in:d=0.008,afade=out:st='+(len-0.008)+':d=0.008',
      '-t',String(len),...video,'-crf','18','-maxrate','12M','-bufsize','24M','-c:a','pcm_s16le','-ac','2',file])
    list.push('file '+file+'\nduration '+len)
    if(i%5===0||i===ranges.length-1)await progress(i+1,ranges.length)
  }
  await writeFile(dir+'/list',list.join('\n')+'\n')
  // A timed text track remains selectable, and a correction never changes the original speech.
  const captioned=!!srt.trim()
  if(captioned)await writeFile(dir+'/captions.srt',srt)
  await ff(['-protocol_whitelist','file,pipe','-f','concat','-safe','1','-i','list',
    ...(captioned?['-f','srt','-i','captions.srt']:[]),'-map','0:v:0','-map','0:a:0',
    ...(captioned?['-map','1:0','-c:s','mov_text','-disposition:s:0','default']:[]),'-c:v','copy',...audio,'output.mp4'])
}
