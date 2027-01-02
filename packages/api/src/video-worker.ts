import {inspectMotion,motionFinding,motionReviewUsd,unchecked,type MotionReader} from './video-motion-review.js'
// The queue carries a job ID only. All identity, prices and media paths come from the authorized work.
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {CosmosClient, type Container} from '@azure/cosmos'
import {sourceStorage} from './source-storage.js'
import {active,isUser,uuidPattern,type RecordHeader} from './credentials.js'
import {settleRender,renderResult} from './video-settlement.js'
import {credits,HELD} from './credits.js'
import {condition} from './responses.js'
import {loadCast,speakerKey,missingRoles} from './video-cast.js'
import {speakLine,validatePcm,units,VoiceError,heygen,offlineVoice,planVoice,takeKey,takePath,type Reader,type Sample} from './video-voice.js'
import {checkMix,mixVersion,prepareSpeech,speechRate} from './video-audio.js'
import {inspectFrame,reviewPath,readReview,unavailable,REVIEW_USD,type FrameReader} from './video-frame-review.js'
import {filmFrame} from './video-art.js'
import {renderStudio,studioArt,shotTimes,spokenTurns,type ReviewPass,type Slides} from './video-studio.js'
import {biblePath,followsEstablishing,keyframeFor,keyframePath,keyframePreview,keyframePrompt,makeBible,makeKeyframe,readBible,type Bible,type BibleInput,type KeyframeModels,type Made} from './video-keyframes.js'
import {commercialType,nativeSound,clipRequest,dimensions,sourceLength,profileFor,renderIssue,type Direction} from './video-direction.js'
import {openParts,sections,shotSeconds,totalSeconds,validParts,type Part} from './video-sections.js'
import {clipKey,renderAssets,folder,shotsOf,type VideoJob,type Shot} from './videos.js'

const exec=promisify(execFile)
const origin='https://openrouter.ai/api/v1/videos'
// Only curated diagnostics reach the project. A provider response may contain private prompts or URLs.
class ClipError extends Error {}
function providerFailure(error:unknown,status?:number){
  const reason=typeof error==='string'?error:typeof error==='object'&&error&&'message' in error?String(error.message):''
  if(/moderation|safety filter|content policy|content filter|blocked by|unsafe content/i.test(reason))
    return new ClipError('The video provider declined this scene under its content rules. Review its picture and description before trying again.')
  if(status===429)return new ClipError('The video provider is busy. Wait a few minutes before trying again.')
  if(status===402)return new ClipError('The video provider has insufficient funds. Ask the administrator to check the provider account.')
  if(status===401||status===403)return new ClipError('The video provider denied access. Ask the administrator to check the connection.')
  if(status)return new ClipError('The video provider refused the request (HTTP '+status+').')
  return new ClipError('The video provider could not generate this clip. Review the scene before trying again.')
}

/** Submit once. Retry transient status and content reads against the same provider job. */
export async function makeClip(key:string,model:string,shot:Shot,signal:AbortSignal,send=fetch,direction?:Direction,frame?:Buffer){
  const request=async <T>(url:string,stage:'submit'|'status'|'download',read:(res:Response)=>Promise<T>,body?:object):Promise<T>=>{
    if(typeof url!=='string'||!url.startsWith(origin+'/')&&url!==origin)throw new ClipError('Unexpected provider link. Refresh the project before trying again.')
    for(let attempt=0;;attempt++){
      signal.throwIfAborted()
      try{
        const res=await send(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(stage==='download'?90000:45000)]),
          method:body?'POST':'GET',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
        if(res.ok)return await read(res)
        const detail=await res.json().catch(()=>null)
        if(body||![408,425,429,500,502,503,504].includes(res.status)||attempt>=2)
          throw providerFailure(detail?.error,res.status)
      }catch(e){
        if(e instanceof ClipError||signal.aborted)throw e
        if(body||attempt>=2)throw new ClipError(stage==='download'?'The clip was generated but its download failed.':
          stage==='submit'?'The provider did not confirm the video request.':'The provider stopped responding while the clip was processing.')
      }
      await sleep(1000*2**attempt,undefined,{signal})
    }
  }
  const base=clipRequest(model,shot,direction)
  if(!base.duration)throw Error('Unsupported video model')
  const spec=frame?{...base,prompt:base.prompt+'\nStart from the given first frame. Keep its people, clothes, setting and light.',
    frame_images:[{type:'image_url',image_url:{url:'data:image/png;base64,'+frame.toString('base64')},frame_type:'first_frame'}]}:base
  const task=await request(origin,'submit',res=>res.json(),spec)
  if(!task?.id||typeof task.polling_url!=='string')throw new ClipError('The provider did not return a video job.')
  for(let n=0;n<180;n++){
    const result=await request(task.polling_url,'status',res=>res.json())
    if(result?.status==='completed')return request(result.unsigned_urls?.[0],'download',async res=>{
      if(!res.body)throw Error('Empty video')
      const parts:Buffer[]=[]
      let bytes=0
      for await(const chunk of res.body as unknown as AsyncIterable<Uint8Array>){
        bytes+=chunk.byteLength
        if(bytes>64*1024*1024)throw new ClipError('The generated clip exceeded the 64 MB limit. Shorten this scene.')
        parts.push(Buffer.from(chunk))
      }
      const data=Buffer.concat(parts)
      if(data.toString('ascii',4,8)!=='ftyp')throw Error('Invalid clip')
      return data
    })
    if(!['pending','in_progress','queued'].includes(result?.status))throw providerFailure(result?.error)
    await sleep(4000,undefined,{signal})
  }
  throw new ClipError('The video provider did not finish the clip within 12 minutes.')
}

// Budget 16 full-width glyphs per line. Wrap between words when possible and page long captions.
export function subtitles(text:string,seconds:number,limit=32){
  const lines:string[]=[]
  const clean=text.replace(/[<>\r\n{}\\]/g,' ').trim().replace(/\s+/g,' ')
  const units=(x:string)=>/^[\x20-\x7e]$/.test(x)?1:2
  let line='',size=0
  for(const word of clean.match(new RegExp('[!-~]{1,'+limit+'}|.','gu'))??[]){
    const width=Array.from(word).reduce((n,c)=>n+units(c),0)
    if(size+width>limit){
      lines.push(line.trim())
      line=''
      size=0
    }
    if(!line && word===' ')continue
    line+=word
    size+=width
  }
  if(line.trim())lines.push(line.trim())
  const pages=Math.ceil(lines.length/2)
  const at=(i:number)=>new Date(Math.round(seconds*1000*i/pages)).toISOString().slice(11,23).replace('.',',')
  return Array.from({length:pages},(_,i)=>[String(i+1),at(i)+' --> '+at(i+1),...lines.slice(i*2,i*2+2)].join('\n')).join('\n\n')
}

// All file names and filter parameters are generated here. User text is data in an SRT, never a command.
export async function assemble(shots:Shot[],load:(i:number)=>Promise<Buffer>,signal:AbortSignal,direction?:Direction,progress?:(done:number)=>Promise<void>,read?:Reader,pass?:ReviewPass,slides?:Slides,onTiming?:(seconds:number[])=>void){
  const [width,height]=dimensions(direction)
  const dir=await mkdtemp(join(tmpdir(),'video-cut-'))
  const options={cwd:dir,signal,timeout:120000,maxBuffer:500000}
  const run=(args:string[])=>exec('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file,pipe',...args],options)
  try{
    const separate=direction?.sound===nativeSound||direction?.production||direction?.voiceModel||pass?.stage==='picture'||
      direction?.type===commercialType&&!shots.some(s=>s.voice.trim())
    const durations=separate?await renderStudio(dir,shots,load,signal,direction??{},run,progress,read,pass,slides):shots.map(s=>s.seconds)
    if(pass)pass.durations=durations
    onTiming?.(durations)
    if(!separate)for(const [i,s] of shots.entries()){
      const input=i+'.mp4'
      await writeFile(join(dir,input),await load(i))
      const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-f','mov','-select_streams','a','-show_entries','stream=index','-of','csv=p=0',input],options)
      const sound=!!stdout.trim()
      if(s.voice&&!sound)throw Error('Narration missing')
      // Native sound must stay in sync with the original action. Measure only
      // the portion used in the cut and apply one fixed gain without trimming.
      let audioFilter='apad'
      if(s.voice){
        const sample='native'+i+'.pcm'
        await run(['-f','mov','-i',input,'-t',String(s.seconds),'-vn','-ar',String(speechRate),'-ac','1','-f','s16le',sample])
        const {gain}=prepareSpeech(await readFile(join(dir,sample)),i+1)
        audioFilter='volume='+gain.toFixed(3)+'dB,alimiter=limit=0.80:level=false:latency=1,apad'
      }
      const caption=direction?.onScreenText===1?'':subtitles(s.voice.trim()||s.caption,s.seconds,height>width?14:width===height?18:32)
      if(caption)await writeFile(join(dir,'caption.srt'),caption+'\n')
      const filters=[`scale=${width}:${height}:force_original_aspect_ratio=increase`,`crop=${width}:${height}`,'setsar=1','fps=30','tpad=stop_mode=clone:stop_duration=5']
      if(caption)filters.push(`subtitles=caption.srt:force_style='FontName=Noto Sans CJK SC,FontSize=${height>width?15:22},Outline=1,MarginV=50,Alignment=2'`)
      await run(['-f','mov','-i',input,'-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000',
        '-map','0:v:0','-map',s.voice?'0:a:0':'1:a:0','-vf',filters.join(','),'-t',String(s.seconds),'-af',audioFilter,
        '-threads','2','-c:v','libx264','-preset','veryfast','-maxrate','6M','-bufsize','12M','-pix_fmt','yuv420p','-c:a','pcm_s16le','-ac','2','-ar','48000','cut'+i+'.mkv'])
    }
    const audioOnly=pass?.stage==='voice'
    const ext=audioOnly?'.wav':'.mkv'
    await writeFile(join(dir,'files'),durations.map((seconds,i)=>'file cut'+i+ext+'\nduration '+seconds).join('\n'))
    const output=audioOnly?'track.m4a':'final.mp4'
    if(pass?.track)await writeFile(join(dir,'reviewed.m4a'),pass.track)
    await run(['-f','concat','-safe','1','-i','files',...(pass?.track?['-i','reviewed.m4a','-map','0:v:0','-map','1:a:0']:[]),
      ...(audioOnly?[]:['-c:v','copy']),'-c:a',pass?.track?'copy':'aac','-b:a','160k','-movflags','+faststart',output])
    if((separate?read:shots.some(s=>s.voice.trim()))&&!pass?.track){
      await run(['-i',output,'-vn','-ar',String(speechRate),'-ac','1','-f','s16le','check.pcm'])
      checkMix(await readFile(join(dir,'check.pcm')),durations,spokenTurns(shots,direction??{}))
    }
    return await readFile(join(dir,output))
  }finally{await rm(dir,{recursive:true,force:true})}
}

// Decode each source section once per use, then concatenate identical streams.
// PCM between cuts avoids adding an AAC encoder delay at every boundary.
export async function joinSections(parts:Part[],load:(index:number)=>Promise<Buffer>,direction:Direction|undefined,
  signal:AbortSignal,upload:(path:string)=>Promise<void>,progress:(n:number)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),'video-join-'))
  const [width,height]=dimensions(direction)
  const run=(args:string[])=>exec('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-protocol_whitelist','file,pipe',...args],
    {cwd:dir,signal,timeout:240000,maxBuffer:500000})
  try{
    for(const [i,part] of parts.entries()){
      signal.throwIfAborted()
      await writeFile(join(dir,'source.mp4'),await load(i))
      const duration=part.end-part.start
      const picture=[`scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,'setsar=1','fps=30','setpts=PTS-STARTPTS']
      if(part.fade===1)picture.push('fade=in:d=0.25','fade=out:st='+(duration-0.25)+':d=0.25')
      const edge=part.fade===1?0.25:0.015
      const audio=['aresample=48000','asetpts=PTS-STARTPTS',part.sound===-1?'volume=0':'anull',
        'apad','atrim=duration='+duration,'afade=in:d='+edge,'afade=out:st='+(duration-edge)+':d='+edge]
      await run(['-ss',String(part.start),'-f','mov','-i','source.mp4','-t',String(duration),
        '-map','0:v:0','-map','0:a:0','-vf',picture.join(','),'-af',audio.join(','),
        '-threads','2','-c:v','libx264','-preset','veryfast','-crf','17','-maxrate','6M','-bufsize','12M',
        '-pix_fmt','yuv420p','-c:a','pcm_s16le','-ac','2','-ar','48000','part'+i+'.mkv'])
      await progress(i+1)
    }
    await writeFile(join(dir,'parts'),parts.map((p,i)=>'file part'+i+'.mkv\nduration '+(p.end-p.start)).join('\n'))
    await run(['-f','concat','-safe','1','-i','parts','-c:v','copy','-c:a','aac','-b:a','160k','-movflags','+faststart','movie.mp4'])
    await upload(join(dir,'movie.mp4'))
  }finally{await rm(dir,{recursive:true,force:true})}
}

// Use an original MP3 unchanged. Browser recordings can also be WebM, Ogg, WAV or M4A.
async function mp3(bytes:Buffer,signal:AbortSignal){
  if(bytes.subarray(0,3).toString()==='ID3'||bytes[0]===255&&(bytes[1]&0xe6)===0xe2)return bytes
  const dir=await mkdtemp(join(tmpdir(),'voice-ref-'))
  try{
    await writeFile(join(dir,'sample'),bytes)
    await exec('ffmpeg',['-nostdin','-loglevel','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,ogg,wav,mp3',
      '-i','sample','-vn','-t','60','-ac','1','-b:a','128k','sample.mp3'],{cwd:dir,signal,timeout:20000})
    return await readFile(join(dir,'sample.mp3'))
  }finally{await rm(dir,{recursive:true,force:true})}
}

type Files=Pick<NonNullable<ReturnType<typeof sourceStorage>>,'put'|'read'|'putVideo'>

/** The keyframes and the cast's photos a render shows, read from the draft's private files. */
async function slidesOf(files:Files,path:string,job:VideoJob):Promise<Slides|undefined>{
  if(!job.keyframeModel||!job.look)return
  const look=job.look, model=modelsOf(job), cast=job.castRefs??[], d=job.cut.direction
  const compact=new Set<string>()
  const faces=new Map<string,string>(), pictures=new Map<string,Buffer|undefined>()
  for(const p of job.portraits??[]){
    const bytes=await files.read(p.file,2*1024*1024)
    if(bytes?.length)faces.set(p.key,'data:image/jpeg;base64,'+bytes.toString('base64'))
  }
  for(const shot of job.cut.shots){
    const key=keyframeFor(shot,d,model,look,cast)
    if(key&&!pictures.has(key)){
      const [image,review]=await Promise.all([files.read(keyframePath(path,key),16*1024*1024),files.read(reviewPath(path,key),512)])
      pictures.set(key,image)
      if(review&&readReview(review.toString()).compact)compact.add(key)
    }
  }
  return {faces,displayNames:new Map(job.displayNames),compact:shot=>compact.has(keyframeFor(shot,d,model,look,cast)??''),animatic:job.stage==='picture',keyframe:shot=>{
    const key=keyframeFor(shot,d,model,look,cast), bytes=key?pictures.get(key):undefined
    return bytes?{bytes,type:'png'}:undefined
  }}
}

/** The job's two picture models; older jobs used one for both. */
const modelsOf=(job:Pick<VideoJob,'keyframeModel'|'placeModel'>):KeyframeModels=>({people:job.keyframeModel!,place:job.placeModel??job.keyframeModel!})

const shrink=async(bytes:Buffer,width:number,signal:AbortSignal,input="in")=>{
  const dir=await mkdtemp(join(tmpdir(),'keyframe-'))
  try{
    await writeFile(join(dir,input),bytes)
    await exec('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file','-i',input,'-vf',"scale='min("+width+",iw)':-2",'-q:v','4','out.jpg'],{cwd:dir,signal,timeout:30000})
    return await readFile(join(dir,'out.jpg'))
  }finally{await rm(dir,{recursive:true,force:true})}
}

export async function runVideo(data:Container,files:Files,org:string,member:string,id:string,signal:AbortSignal,
 generate:(model:string,shot:Shot,signal:AbortSignal,direction?:Direction,frame?:Buffer)=>Promise<Buffer>,compose=assemble,voice?:(model:string,shot:Shot,sample?:Sample)=>ReturnType<Reader>,
 picture?:(model:string,prompt:string,aspect:number,refs:Buffer[],signal:AbortSignal)=>Promise<Made>,
 plan?:(model:string,input:BibleInput,signal:AbortSignal)=>Promise<{bible:Bible;usd:number}>,
 reviewFrame?:FrameReader,reviewMotion?:MotionReader){
  if(![org,member,id].every(v=>uuidPattern.test(v)))return false
  const item=data.item(id,org)
  const first=(await item.read<VideoJob>()).resource
  if(!first||first.id!==id||first.organizationId!==org||first.partitionKey!==org||first.ownedBy!==member||first.createdBy!==member||
    first.entityName!=='VideoRender'||!uuidPattern.test(first.workId)||!shotsOf(first.cut.shots,first.cut.direction?.shortForm===1)||
    (first.cut.direction?.shortForm===1 && totalSeconds(first.cut)>180)||
    !validParts(first.cut.parts??[],shotSeconds(first.cut))||!totalSeconds(first.cut))return false
  if(first.status===4)return true
  if(first.status===1||first.status===-1)return first.status===1
  let job=first
  const save=async(patch:Partial<VideoJob>)=>{
    const {resource}=await item.replace<VideoJob>({...job,...patch,modifiedBy:member,updatedBy:member,updatedAt:new Date().toISOString()},condition(job))
    if(!resource)throw Error('Video update failed')
    job=resource
  }
  // A timeout can mean the write succeeded but its acknowledgement was lost.
  // Retry only this conditional checkpoint, never the paid voice request.
  const saveTake=async(key:string,patch:Partial<VideoJob>)=>{
    const version=job._etag
    for(let n=0;;n++){
      try{await save(patch);return}
      catch(e){
        const code=Number((e as {code?:number})?.code)
        if(n>=2||signal.aborted||code>=400&&code<500&&![408,412,429].includes(code))throw e
        await sleep(200*(n+1),undefined,{signal})
        const latest=(await item.read<VideoJob>()).resource
        if(!latest||latest.status!==2||latest.taskId!==job.taskId||latest.ownedBy!==member||latest.workId!==job.workId)throw e
        const found=latest.takes?.[key]
        if(found?.job===id&&found.digest===patch.takes?.[key]?.digest&&latest.spoken===patch.spoken&&latest.characters===patch.characters){
          job=latest
          return
        }
        if(latest._etag!==version)throw e
      }
    }
  }
  const pay=credits(data,org,member,job.solutionId)
  const paid=job.fresh.length||job.narration?.usd||job.keyframes?.length
  const invoice=paid?await pay.read(job.actionId):undefined
  if(paid&&(!invoice||invoice.actorUserId!==member||invoice.ownerId!==id||invoice.ownerEntityName!=='VideoRender'))return false
  if(job.status===2){
    if(Date.now()-Date.parse(job.updatedAt)<45*60_000)return false
    await save({status:3,error:'Render interrupted. Review the completed clips before retrying.'})
  }
  if(job.status===0){
    if(invoice&&invoice.status!==HELD)return false
    const [user,tenant]=await Promise.all([member,org].map(key=>data.item(key,org).read<RecordHeader>().then(r=>r.resource)))
    const work=(await data.item(job.workId,org).read()).resource
    const parts=await openParts(data,org,member,job.solutionId,job.cut.parts??[])
    const durationMismatch=job.assets.some((key,i)=>key&&(!job.cut.shots[i]||
      (job.sourceSeconds?.[i]??job.clipSeconds)!==sourceLength(job.model,job.cut.shots[i],job.cut.direction)))
    if(durationMismatch || !parts || renderIssue(job.model,job.cut) || (job.assets.some(Boolean) && profileFor(job.model)?.seconds!==job.clipSeconds) ||
      !active(user,org,member)||!isUser(user)||!active(tenant,org,org)||tenant.entityName!=='Organization'||
      !work||work.ownedBy!==member||work.organizationId!==org||work.solutionId!==job.solutionId||work.entityType!=='Video'||
      work.renderId!==id||work.garbageBinAt||Date.now()-Date.parse(job.createdAt)>30*60_000){
      if(invoice)await pay.release(job.actionId)
      await save({status:-1,error:'Authorization expired.'})
      return false
    }
    await save({status:2,completed:0})
    const path=folder(org,job.workId)
    // The clip names the quote used (they name each shot's keyframe once it exists).
    const assets=job.assets.length===job.cut.shots.length?job.assets:renderAssets(job.model,job.cut)
    let cost=0,generatedCalls=0
    let shotIndex:number|undefined
    let operation='Checking the saved clips failed.'
    try{
      if(job.stage==='keyframes'){
        // The bible (written once per look and cast, then kept), the establishing shot, then the shots a few at a time,
        // each following the establishing shot. Made ones are kept; a retry only makes what is missing.
        if(!picture||!plan||!invoice||!job.keyframeModel||!job.look||!job.bible||!job.bibleModel||!job.establishing)throw Error('Keyframes unavailable')
        const look=job.look, establishing=job.establishing
        const todo=[] as NonNullable<VideoJob['keyframes']>
        for(const frame of job.keyframes??[])if(!await files.read(keyframePath(path,frame.key),1))todo.push(frame)
        let made=(job.keyframes?.length??0)-todo.length
        const used:NonNullable<VideoJob['keyframeUsage']>={usd:0,images:0,byModel:{},...job.keyframeUsage}
        const count=(model:string,usd:number)=>{
          used.usd+=usd; used.images+=1
          const m=used.byModel![model]??{usd:0,images:0}
          used.byModel![model]={usd:m.usd+usd,images:m.images+1}
        }
        await save({made})
        const refs=new Map<string,Buffer>()
        for(const ref of job.castRefs??[]){
          const bytes=ref.file?await files.read(ref.file,12*1024*1024):undefined
          if(bytes?.length)refs.set(ref.key,await shrink(bytes,768,signal))
        }
        const needEstablishing=!await files.read(keyframePath(path,establishing.key),1)
        const needed=needEstablishing?[...todo,establishing]:todo
        if(needed.some(frame=>frame.people.some(key=>!refs.has(key))))
          throw new VoiceError('A cast picture is missing. Check the selected pictures before retrying.')
        const cast=(job.castRefs??[]).map(c=>c.key)
        let bible:Bible|undefined
        const kept=await files.read(biblePath(path,job.bible),256*1024)
        try{bible=kept?readBible(JSON.parse(kept.toString('utf8')),cast)??undefined:undefined}catch{bible=undefined}
        if(!bible){
          const written=await plan(job.bibleModel,{brief:job.cut.brief,...(job.redraw?{redraw:job.redraw}:{}),look,cast,
            shots:job.cut.shots.map(s=>({visual:s.visual,...(s.voice?{line:(s.speaker?s.speaker+': ':'')+s.voice}:{})}))},signal)
          bible=written.bible
          used.usd+=written.usd
          used.text={model:job.bibleModel,usd:(used.text?.usd??0)+written.usd}
          await files.put(biblePath(path,job.bible),Buffer.from(JSON.stringify(bible)))
          await save({keyframeUsage:structuredClone(used)})
        }
        const flagged=new Set(job.flaggedSlides)
        let checkpoint=Promise.resolve()
        const draw=async(frame:typeof establishing,reference?:Buffer)=>{
          const people=frame.people.filter(key=>refs.has(key))
          const model=frame.model??job.keyframeModel!
          const follows=reference&&followsEstablishing({...frame,people})
          const result=await picture(model,keyframePrompt({...frame,people},look,bible),frame.aspect,
            [...people.map(key=>refs.get(key)!),...(follows?[reference]:[])],signal)
          count(model,result.usd)
          // Keep the paid master even if the independent quality check cannot run.
          // Serialize concurrent invoice updates and keep each saved snapshot immutable.
          const snapshot=structuredClone(used)
          checkpoint=checkpoint.then(()=>save({keyframeUsage:snapshot}))
          await checkpoint
          await files.put(keyframePath(path,frame.key),result.bytes)
          const preview=await shrink(result.bytes,720,signal)
          const vision=job.visionModel
          if(vision&&!frame.establishing){
            const {shots,direction:d}=job.cut
            const turn=spokenTurns(shots,d??{}).find(t=>keyframeFor(t.shot,d,modelsOf(job),look,job.castRefs??[])===frame.key)
            let review=unavailable
            if(turn&&reviewFrame){
              const hideText=d?.onScreenText===1
              // Use initials in the speaker slots to avoid sending separate portrait files.
              const svg=!turn.film&&d?.production===1&&!d.format
                ?studioArt(shots,turn.shot,turn.from,{faces:new Map(),keyframe:()=>({bytes:preview,type:'jpeg'})},true,turn.shot.voice,hideText)
                :filmFrame({shot:turn.shot,format:d?.format,hideText,image:'data:image/jpeg;base64,'+preview.toString('base64')})
              try{
                const checked=await reviewFrame(vision,svg,frame.visual,signal)
                review=checked.review
                const usd=Math.min(checked.usd,REVIEW_USD)
                used.usd+=usd
                used.vision={model:vision,calls:(used.vision?.calls??0)+1,usd:(used.vision?.usd??0)+usd}
              }catch{ signal.throwIfAborted() }
            }
            if(turn&&review.issue!=='none')flagged.add(turn.from)
            await files.put(reviewPath(path,frame.key),Buffer.from(JSON.stringify(review)))
          }
          await files.put(keyframePreview(path,frame.key),preview)
        }
        if(needEstablishing){
          await draw(establishing)
        }
        const preview=keyframePreview(path,establishing.key)
        let reference=await files.read(preview,4*1024*1024)
        if(!reference){
          const master=await files.read(keyframePath(path,establishing.key),32*1024*1024)
          if(!master)throw Error('Missing establishing shot')
          reference=await shrink(master,720,signal)
          await files.put(preview,reference)
        }
        while(todo.length){
          const batch=todo.splice(0,3)
          const results=await Promise.allSettled(batch.map(frame=>draw(frame,reference)))
          made+=results.filter(r=>r.status==='fulfilled').length
          await save({made,flaggedSlides:[...flagged].sort((a,b)=>a-b),keyframeUsage:structuredClone(used)})
          const failed=results.find(r=>r.status==='rejected')
          if(failed)throw failed.reason
        }
        await save({status:3,cost:0})
      }else{
      const pass:ReviewPass|undefined=job.stage?{stage:job.stage}:undefined
      const plan=job.narration
      const machine=job.machinePreview===1
      if(job.rehearsal)throw new VoiceError('This preview is retired. Review the storyboard pictures instead.')
      if(machine&&(job.stage!=='picture'||plan||job.voiceId||paid))throw new VoiceError('Invalid free preview request.')
      if((pass?.stage==='final'||pass?.stage==='picture') && job.voiceId){
        const bytes=await files.read(path+job.voiceId+'.m4a',32*1024*1024)
        if(!bytes||!job.timings||job.trackDigest&&createHash('sha256').update(bytes).digest('hex')!==job.trackDigest){
          await save({voiceId:undefined,trackDigest:undefined,timings:undefined})
          throw new VoiceError('The reviewed recording is missing or changed. Rebuild and check the preview before export.')
        }
        pass.track=bytes
        pass.durations=job.timings
      }
      const needsSample=(key:string)=>{
        const choice=job.cut.direction?.voices?.find(v=>v.key===key)
        return choice?choice.id!=='preset':!!job.cut.direction?.participants?.length
      }
      // Validate the entire roster before the first provider call, including late speakers.
      if(!pass?.track){
        if(missingRoles(job.cut,job.bindings??[]).length)
          throw new VoiceError('Check the selected voices before rendering. A cast member has no dialogue.')
        const required=job.cut.shots.filter(s=>s.voice.trim()&&needsSample(speakerKey(s)))
        for(const shot of required){
          const key=speakerKey(shot),choices=job.cut.direction?.voices,ids=job.cut.direction?.participants
          const choice=choices?.find(v=>v.key===key)
          const assigned=job.bindings?.filter(b=>b.key===key)??[]
          if((!machine&&plan?.model!==heygen)||assigned.length!==1||ids?.length&&!ids.includes(assigned[0].id)||
            choice&&choice.id!==assigned[0].id||ids&&ids.length>2&&!shot.speaker?.trim())
            throw new VoiceError('Check the selected voice for '+key+' before rendering.')
        }
      }
      let read:Reader|undefined
      if(plan&&plan.model!==offlineVoice){
        const bindings=job.bindings??[]
        const expected=planVoice(job.cut,plan.model,bindings,job.takes)
        if((plan.usd>0&&!invoice)||!voice||!expected||job.cut.direction?.voiceModel!==plan.model||expected.usd!==plan.usd||
          expected.turns!==plan.turns||expected.reused!==plan.reused||expected.characters!==plan.characters||expected.rate!==plan.rate)throw new VoiceError('The narration quote changed. Refresh before rendering.')
        const cast=await loadCast(data,org,member,job.solutionId,job.bindings??[],files.read,bytes=>mp3(bytes,signal))
        const prior=job.takes
        read=async shot=>{
          const hash=prior&&takeKey(plan.model,shot,bindings)
          const take=hash&&prior?.[hash]
          if(hash&&take){
            const bytes=await files.read(takePath(path,take.job,hash),take.size+1)
            let valid=!!bytes&&bytes.length===take.size&&(!take.digest||take.digest===createHash('sha256').update(bytes).digest('hex'))
            if(valid&&bytes)try{validatePcm(bytes,take.rate)}catch{valid=false}
            if(!bytes||!valid){
              const takes={...job.takes}
              delete takes[hash]
              await save({takes})
              throw new VoiceError('A saved recording is unavailable. Review the updated narration price before retrying.')
            }
            return {bytes,rate:take.rate}
          }
          const characters=(job.characters??0)+units(shot.voice)
          if(characters>plan.characters)throw new VoiceError('Narration exceeded the approved quote.')
          let audio
          const key=speakerKey(shot),sample=cast.get(key)
          if(!sample&&needsSample(key))
            throw new VoiceError('No selected voice for '+key+'. Check Cast before retrying.')
          try{audio=await voice(plan.model,shot,sample)}
          catch(e){throw e instanceof VoiceError?e:new VoiceError('The speech provider could not complete narration. Check your connection and try again.')}
          if(plan.model===heygen)validatePcm(audio.bytes,audio.rate??0)
          const usage={characters,spoken:(job.spoken??0)+1}
          if(hash&&audio.rate){
            const digest=createHash('sha256').update(audio.bytes).digest('hex')
            const file=takePath(path,id,hash)
            try{await files.put(file,audio.bytes,{rate:String(audio.rate),digest})}
            catch{
              const stored=await files.read(file,audio.bytes.length+1).catch(()=>undefined)
              if(!stored?.equals(audio.bytes)){
                await save(usage)
                throw new VoiceError('Could not save this recording. Check the remaining narration before retrying.')
              }
            }
            try{await saveTake(hash,{...usage,takes:{...job.takes,[hash]:{job:id,rate:audio.rate,size:audio.bytes.length,digest}}})}
            catch{throw new VoiceError('The recording was stored but progress could not be confirmed. Refresh to check saved takes before continuing.')}
          }else await save(usage)
          return audio
        }
      }
      // A cast preview records the editable section once. Both MP4s mux this same private track,
      // including its measured turn timings. A failed picture can retry without buying speech twice.
      if(pass?.stage==='picture'&&plan){
        if(!read||!job.bindings?.length||pass.track)throw new VoiceError('Check the selected voices before rendering.')
        // Only the actual cast recording can set the final dialogue timeline.
        const audio:ReviewPass={stage:'voice'}
        const track=await compose(job.cut.shots,async()=>{throw Error('Unexpected footage in narration')},
          signal,job.cut.direction,undefined,read,audio)
        if(!track.length||!audio.durations||(job.spoken??0)!==plan.turns)throw new VoiceError('The cast recording was incomplete. Check the speakers.')
        await files.put(path+id+'.m4a',track)
        await save({mixVersion,voiceId:id,timings:audio.durations,trackDigest:createHash('sha256').update(track).digest('hex')})
        pass.track=track
        pass.durations=audio.durations
        read=undefined
      }
      const slides=await slidesOf(files,path,job)
      const visible=job.motionModel?shotTimes(job.cut.shots,job.cut.direction??{},pass?.durations):undefined
      // The rough cut shows keyframes; only the final video (or a single full render) makes the clips that move.
      if(!pass||pass.stage==='final')for(const [i,asset] of assets.entries()){
        if(!asset)continue
        shotIndex=i
        operation='Could not check this saved clip.'
        const file=path+asset+'.mp4'
        let generated:Buffer|undefined
        if(!await files.read(file,1)){
          if(!job.fresh.includes(asset)||!invoice)throw Error('Missing cached clip')
          // Start from the keyframe only when the quote named it, so the file always matches what made it.
          const shot=job.cut.shots[i]!, frame=job.keyframeModel&&job.look?keyframeFor(shot,job.cut.direction,modelsOf(job),job.look,job.castRefs??[]):undefined
          const start=frame&&asset===clipKey(job.model,shot,job.cut.direction,frame)?slides?.keyframe(shot)?.bytes:undefined
          if(job.cut.direction?.type===commercialType&&!start?.length)
            throw new VoiceError('The approved product frame for shot '+(i+1)+' is missing. Review the pictures before rendering.')
          operation='The video generator did not return a clip.'
          const bytes=await generate(job.model,job.cut.shots[i],signal,job.cut.direction,start)
          generated=bytes
          cost+=job.rate*(job.sourceSeconds?.[i]??job.clipSeconds)
          generatedCalls++
          operation='The generated clip could not be saved.'
          // An upload can succeed even when the acknowledgement is lost. Reuse the same bytes.
          for(let attempt=0;;attempt++){
            try{await files.put(file,bytes);break}
            catch(e){
              if((await files.read(file,bytes.length+1).catch(()=>undefined))?.equals(bytes))break
              if(attempt>=2||signal.aborted)throw e
              await sleep(300*(attempt+1),undefined,{signal})
            }
          }
        }
        operation='The clip is saved, but progress could not be confirmed. Refresh before retrying.'
        const patch:Partial<VideoJob>={completed:(job.completed??0)+1,cost,generatedCalls}
        if(job.stage==='final'&&job.motionModel){
          // The compositor trims footage to the spoken line. A report for another
          // trim does not establish that the same moment appears in this cut.
          const seconds=visible?.[i]??job.cut.shots[i].seconds
          const report=path+asset+'.motion-v1.json'
          let finding=unchecked
          try{
            if(generated&&reviewMotion){
              const shot=job.cut.shots[i]
              const checked=await reviewMotion(job.motionModel,generated,seconds,
                [shot.visual,shot.motion].filter(Boolean).join(' '),signal)
              const usd=Number.isFinite(checked.usd)?Math.max(0,Math.min(motionReviewUsd,checked.usd)):0
              patch.motionUsage={model:job.motionModel,calls:(job.motionUsage?.calls??0)+1,usd:(job.motionUsage?.usd??0)+usd}
              finding=motionFinding(JSON.stringify(checked.review))
              await files.put(report,Buffer.from(JSON.stringify({seconds,...finding})))
            }else if(!generated){
              const cached=(await files.read(report,1024))?.toString()
              if(cached&&JSON.parse(cached)?.seconds===seconds)finding=motionFinding(cached)
            }
          }catch{
            // Preserve the paid clip even if the check fails. Never buy another check on retry.
            signal.throwIfAborted()
          }
          if(finding.issue!=='none')patch.motionIssues=[...job.motionIssues??[],{index:i,...finding}]
        }
        await save(patch)
        shotIndex=undefined
      }
      const result=path+id+(pass?.stage==='voice'?'.m4a':'.mp4')
      const section=path+id+'-section.mp4'
      if(assets.length){
        if(job.cut.direction?.production||plan)await save({studioDone:0,...(read?{spoken:0}:{})})
        let actual:number[]|undefined
        const video=await compose(job.cut.shots,async i=>{
          const bytes=await files.read(path+assets[i]+'.mp4',64*1024*1024)
          if(!bytes)throw Error('Missing clip')
          return bytes
        },signal,job.cut.direction,studioDone=>save({studioDone}),read,pass,slides,times=>{actual=times})
        const measured=shotTimes(job.cut.shots,job.cut.direction??{},actual??pass?.durations)
        if(measured){
          const length=measured.reduce((a,b)=>a+b,0)
          if(length>180.00001||length+totalSeconds(job.cut)-shotSeconds(job.cut)>(job.cut.direction?.shortForm?180:600)+.00001)
            throw new VoiceError('The recorded dialogue exceeds the time limit. Shorten the transcript or split the video.')
          await save({measured})
        }
        if(pass?.stage==='voice')await save({mixVersion,timings:pass.durations,trackDigest:createHash('sha256').update(video).digest('hex')})
        if(pass?.stage==='picture'&&!pass.track&&job.cut.direction?.sound!==nativeSound&&job.cut.shots.some(s=>s.voice.trim()))await save({localVoice:1,previewTimings:pass.durations})
        await files.put(parts.length&&pass?.stage!=='voice'?section:result,video)
      }
      if(parts.length && pass?.stage!=='voice'){
        await save({joined:0})
        await joinSections(sections(job),async i=>{
          const bytes=await files.read(parts[i]?.path??section,192*1024*1024)
          if(!bytes)throw Error('Missing section')
          return bytes
        },job.cut.direction,signal,file=>files.putVideo(result,file,signal),joined=>save({joined}))
      }
      await save({status:3,cost})
      }
    }catch(e){
      await save({status:3,cost,generatedCalls,error:e instanceof VoiceError?e.message:
        shotIndex!==undefined?'Shot '+(shotIndex+1)+' of '+assets.length+'. '+(e instanceof ClipError?e.message:operation)+' Saved clips will be reused.':
        job.stage==='picture'&&job.narration&&!job.voiceId?
          'Cast recording interrupted. '+(job.spoken??0)+' of '+job.narration.turns+' new takes confirmed. Refresh to check saved recordings before retrying.':
        job.stage==='picture'&&job.voiceId?'The recording is saved. The video preview could not be assembled. Reuse the recording to retry.':
        job.stage==='keyframes'?'Could not make every keyframe. Finished ones are kept; try again to make the rest.':'Could not assemble the MP4 from the saved media. Refresh before retrying.'})
    }
  }
  if(job.status!==3)return false
  if(!await settleRender(data,job))return false
  // Review media is private to the draft. Only status 1 can enter the video library.
  await save({status:renderResult(job)})
  return !job.error
}

export function videoRunner(env:Record<string,string|undefined>){
  const {DATABASE_URI:endpoint,DATABASE_KEY:key,DATABASE_ID:db,DATABASE_CONTAINER_ID_FOR_DATA:container,LLM_OPENROUTER_KEY:token}=env
  const files=sourceStorage(env)
  if(!endpoint||!key||!db||!container||!token||!files||
    !/^https:\/\/[a-z0-9-]+-(dev|prod)\.documents\.azure\.com(?::443)?\/?$/.test(endpoint)||
    !endpoint.includes(env.WRIGHTERY_PROFILE==='production'?'-prod.':'-dev.'))throw Error('Invalid video worker configuration')
  const data=new CosmosClient({endpoint,key}).database(db).container(container)
  return (org:string,member:string,id:string,signal:AbortSignal)=>runVideo(data,files,org,member,id,signal,
    (model,shot,signal,direction,frame)=>makeClip(token,model,shot,signal,fetch,direction,frame),assemble,
    (model,shot,sample)=>speakLine(token,model,shot,signal,sample),
    (model,prompt,aspect,refs,signal)=>makeKeyframe(token,model,prompt,aspect,refs,signal),
    (model,input,signal)=>makeBible(token,model,input,signal),
    async(model,svg,visual,signal)=>inspectFrame(token,model,await shrink(Buffer.from(svg),576,signal,'frame.svg'),visual,signal),
    (model,bytes,seconds,brief,signal)=>inspectMotion(token,model,bytes,seconds,brief,signal))
}
export {recordingRunner,runRecording} from './recording-worker.js'
export { visualRunner, runVisual, generateVisual } from './agent-visual-worker.js'
