import {prepareSpeech,speechFilters,speechRate} from './video-audio.js'
import {VoiceError,type Reader} from './video-voice.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { writeFile,readFile,stat } from 'node:fs/promises'
import { commercialType,nativeSound,sceneMode,dimensions,sourceLength,usesFootage,type Direction } from './video-direction.js'
import {filmText,dialogueBelow,slideFrame,pendingArt,keyframeArt,LAYOUT,safe,units,wrap,subtitleLines,subtitleSize,SAFE,captionChars,captionSize,keywordSize} from './video-art.js'
import type { Shot } from './videos.js'

const exec=promisify(execFile)
const clock=(s:number)=>'0:'+new Date(Math.round(s*1000)).toISOString().slice(14,22)

// Recordings set the edit points. Preserve intentional silence and action cuts.
export function studioTiming(shots:Shot[],speech:number[],d:Direction){
  if(speech.length!==shots.length)throw new VoiceError('Check the recording for each spoken line.')
  return shots.map((s,i)=>{
    if(d.type===commercialType||d.sound===nativeSound||!speech[i])return s.seconds
    const next=shots[i+1]
    const same=!!next&&(s.speaker??s.presenter??1)===(next.speaker??next.presenter??1)
    // prepareSpeech already keeps quiet consonants and breathing room on both sides.
    const complete=/[.?!。？！…]$/.test(s.voice.trim())
    const rest=!next ? .28 : !next.voice.trim() ? .03 : !same ? .18 : complete ? .1 : 0
    const seconds=Math.ceil((speech[i]+rest)*30)/30
    const available=sourceLength(d.videoModel??'',s,d)??s.seconds
    if(usesFootage(d,s,i)&&speech[i]>available)
      throw new VoiceError('Shot '+(i+1)+' exceeds the moving clip. Split at a pause or use a still scene.')
    return usesFootage(d,s,i)?Math.min(available,seconds):seconds
  })
}

export function shotTimes(shots:Shot[],d:Direction,times?:number[]){
  if(!times)return
  const turns=spokenTurns(shots,d)
  if(times.length!==turns.length)return
  return turns.flatMap(({from,to,shot},i)=>shots.slice(from,to+1).map(s=>times[i]*s.seconds/shot.seconds))
}

function card(shot:Shot,index:number,count:number,width:number,height:number,seconds:number,film:boolean,illustrated=false,seats=2,compact=false){
  const portrait=height>width, x=Math.round(width*.085), mid=Math.round(width/2)
  const voice=shot.presenter??1, accent=voice===2?'CFED77':'64BCFF'
  const speaker=safe(shot.speaker??'')
  const body=shot.caption.trim()||shot.voice
  const money=body.match(/(?:[$€£][\d,.]+|\b[\d,.]+%)(?:\s*(?:million|billion|trillion))?/i)?.[0]
  const rows=wrap(body,portrait?23:40)
  const headline=Math.max(18,Math.floor(Math.min(width*.092,height*.103,
    width*1.52/Math.max(...rows.map(units),1),height*.41/Math.max(1,rows.length))))
  const lines=[
    '[Script Info]','ScriptType: v4.00+','PlayResX: '+width,'PlayResY: '+height,'WrapStyle: 2',
    '[V4+ Styles]','Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    'Style: Main,DejaVu Sans,42,&H00F7F8F9,&H00FFFFFF,&H00101218,&H00101218,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    '[Events]','Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text'
  ]
  function show(style:string,text:string,start=0,end=seconds){
    lines.push('Dialogue: 0,'+clock(start)+','+clock(end)+',Main,,0,0,0,,{'+style+'}'+text)
  }
  const pos=(cx:number,cy:number)=>'\\pos('+Math.round(cx)+','+Math.round(cy)+')'
  const font=(size:number)=>'\\fs'+Math.round(size)
  const color='\\1c&H'+accent+'&'
  if(illustrated){
    // The frame (video-art.ts) puts presenter 1 left and presenter 2 right, or one speaker in the middle.
    const active=seats<2?LAYOUT.portrait.single:LAYOUT.portrait.x[voice===2?1:0]!
    for(let i=0;seats&&speaker&&i<8;i++){
      const h=[7,16,23,10,18,26,10,6][i]
      const animation=Array.from({length:Math.ceil(seconds*6)},(_,k)=>'\\t('+(k*164)+','+((k+1)*164)+',\\fscy'+(30+(i*31+k*43)%94)+')').join('')
      show(pos(active-39+i*11,LAYOUT.bars)+'\\an5\\p1'+color+animation,'m 0 0 l 6 0 6 '+h+' 0 '+h)
    }
    show(pos(102,LAYOUT.progress)+'\\an7\\p1\\1c&H524433&','m 0 0 l 876 0 876 6 0 6')
    show(pos(102,LAYOUT.progress)+'\\an7\\p1'+color+'\\fscx'+(index*100/count)+'\\t(0,'+Math.round(seconds*1000)+',\\fscx'+((index+1)*100/count)+')','m 0 0 l 876 0 876 6 0 6')
  }else if(!film){
    const top=Math.round(height*.14),y=Math.round(height*(money ? .53 : .46))
    if(speaker)show(pos(x,top)+'\\an4'+font(Math.min(width*.04,height*.046))+color+'\\fad(90,0)',speaker.slice(0,24))
    show(pos(width-x,top)+'\\an6'+font(height*.03),String(index+1).padStart(2,'0')+'  /  '+count)
    const w=width-2*x
    show(pos(x,top+height*.05)+'\\an7\\p1\\1c&H50453E&','m 0 0 l '+w+' 0 '+w+' 4 0 4')
    show(pos(x,top+height*.05)+'\\an7\\p1'+color+'\\fscx'+(index*100/count)+'\\t(0,'+Math.round(seconds*1000)+',\\fscx'+((index+1)*100/count)+')','m 0 0 l '+w+' 0 '+w+' 5 0 5')
    if(money)show(pos(mid,height*.31)+font(Math.min(height*.125,width*1.4/money.length))+color+'\\fad(120,0)',money)
    show('\\move('+mid+','+(y+22)+','+mid+','+y+',0,240)'+font(headline)+'\\fad(150,0)',rows.join('\\N'))
  }
  // A full-screen shot (film) shows the dialogue as captions in the safe zone and its caption as a keyword (SAFE).
  // A caption longer than a keyword (Captions only mode has no dialogue) reads as caption lines instead.
  const {keyword,words}=film?filmText(shot):{keyword:'',words:dialogueBelow(illustrated?shot.caption:body,shot.voice)}
  const phrases=illustrated?subtitleLines(words):wrap(words,film?captionChars(portrait?0:width===height?2:1):portrait?30:49)
  if(keyword){
    const word=keyword
    show(pos(mid,height*SAFE.keywordY)+font(keywordSize(word,width,height,compact))+'\\bord6\\shad2\\fscx82\\fscy82\\t(0,200,\\fscx100\\fscy100)\\fad(120,0)',word)
  }
  const pages=Math.ceil(phrases.length/2)
  let unitsDone=0, pageStart=0
  const all=phrases.reduce((n,v)=>n+units(v),0)
  for(let n=0;n<pages;n++){
    const page=phrases.slice(n*2,n*2+2)
    const size=illustrated?subtitleSize(page,compact):film?captionSize(page,width,height,compact):Math.min(width*1.46/Math.max(...page.map(units),1),height*.055,width*.054)
    const start=pageStart
    unitsDone+=page.reduce((n,v)=>n+units(v),0)
    // Reserve reading time for a short final line. Exclude the pause after speech.
    const floor=Math.min(.55,seconds/pages)
    pageStart=n===pages-1?seconds:Math.min(seconds-(pages-n-1)*floor,
      Math.max(start+floor,(seconds-Math.min(.18,seconds*.08))*unitsDone/all))
    show(pos(mid,illustrated?LAYOUT.subtitles:film?height*SAFE.captionY:height*.79)+font(size)+(film?'\\bord4\\shad2':illustrated?(n?'\\fad(46,0)':''):color),page.join('\\N'),start,pageStart)
  }
  return lines.join('\n')+'\n'
}

const gap=(s:Shot)=>s.voice.length<14?.09:/[?？]$/.test(s.voice)?.17:.13

// Old drafts sometimes put a script cue in the line itself. Match only an explicit
// leading role or the assigned speaker. Keep ordinary colons, quotes and timecodes.
const cue=/^\s*(?:\*\*)?(?:\[([^\]\n]{1,40})\]|【([^】\n]{1,40})】|([^:：\n]{1,40}?))(?:\*\*)?\s*[:：](?:\*\*)?\s*/u
const role=/^(?:narrator|voice[ -]?over|v\.?o\.?|(?:voice|speaker)\s*\d+|host|guest|presenter|旁白|解说(?:员)?|主持人|嘉宾|讲述者|說書人|解說(?:員)?|嘉賓|講述者)$/iu
export function cleanDialogue(shot:Shot):Shot {
  const strip=(text:string)=>text.replace(cue,(all,a,b,c)=>{
    const label=(a??b??c).trim()
    return role.test(label)||label.toLowerCase()===shot.speaker?.trim().toLowerCase()?'':all
  })
  const voice=strip(shot.voice),caption=strip(shot.caption)
  return voice===shot.voice&&caption===shot.caption?shot:{...shot,voice,caption}
}

// A line can cross several edits. Narrate the complete thought and preserve explicit visual changes.
export function spokenTurns(shots:Shot[],d:Direction){
  const groups:{shot:Shot;from:number;to:number;film:boolean}[]=[]
  for(const [i,raw] of shots.entries()){
    const s=cleanDialogue(raw)
    const previous=groups.at(-1),last=previous?.shot
    const film=usesFootage(d,s,i)
    if(d.type!==commercialType&&previous&&last&&!film&&!previous.film&&s.voice&&last.voice&&s.speaker&&last.speaker===s.speaker&&last.presenter===s.presenter&&
      last.voice.length+s.voice.length<350&&last.seconds+s.seconds<=21&&
      !s.caption&&last.visual===s.visual&&last.framing===s.framing&&last.camera===s.camera){
      last.voice+=((/\p{Script=Han}$/u.test(last.voice)&&/^\p{Script=Han}/u.test(s.voice))?'':' ')+s.voice
      if(s.retake)last.retake=(last.retake??'')+'+'+s.retake
      last.seconds+=s.seconds
      previous.to=i
    }else groups.push({shot:{...s},from:i,to:i,film})
  }
  return groups
}

export type ReviewPass = {
  stage:'picture'|'voice'|'final'
  track?:Buffer
  durations?:number[]
}

/**
 * What a video's pictures are made of besides its words: each shot's keyframe (video-keyframes.ts) and the speakers'
 * photos by speaker label. `animatic` is the rough cut: shots that will move show their keyframe still instead.
 */
export type Slides={displayNames?:Map<string,string>;compact?:(shot:Shot)=>boolean; keyframe:(shot:Shot)=>{bytes:Buffer;type:'png'|'jpeg'}|undefined; faces:Map<string,string>; animatic?:boolean}
const dataUri=(k:{bytes:Buffer;type:string})=>'data:image/'+k.type+';base64,'+k.bytes.toString('base64')
/** The speakers of a video in layout order: presenter 1, then presenter 2 ('' when absent). */
export function studioCast(shots:Shot[],shot:Shot){
  const cast=[1,2].map(v=>{
    const seated=shots.find(s=>(s.presenter??1)===v&&s.voice.trim())
    return seated?(seated.speaker||'Voice '+v):''
  })
  cast[(shot.presenter??1)-1]=shot.speaker||'Voice '+(shot.presenter??1)
  return cast
}
// Preserve the role key for audio, image lookup and cache identity. Only artwork uses the public name.
function displayName(key:string,slides?:Slides){
  const name=slides?.displayNames?.get(key)??key
  return /^(?:voice\s*\d+|speaker\s*\d+|narrator|旁白)$/iu.test(name)?'':name
}
/** The slide for a shot. `subtitle` only for previews: the video draws its timed subtitles over the slide (card). */
export function studioArt(shots:Shot[],shot:Shot,index:number,slides?:Slides,drawn=true,subtitle?:string,hideText=false){
  const cast=studioCast(shots,shot)
  const names=cast.map(key=>displayName(key,slides))
  const heading=/\p{Script=Han}/u.test(shot.voice)?'对   话   现   场':names.filter(Boolean).length===2?'I N   C O N V E R S A T I O N':'I N   F O C U S'
  const key=drawn?slides?.keyframe(shot):undefined
  return slideFrame({shot,hideText,compact:slides?.compact?.(shot),names,faces:cast.map(name=>name?slides?.faces.get(name):undefined),
    art:key?keyframeArt(dataUri(key)):pendingArt(shot),heading,subtitle})
}

/**
 * How a shot appears: a slide (the frame with its keyframe, graphic slides in a vertical video), a still (its keyframe
 * filling the screen with a slow push in: the rough cut, mixed shots that stay still, slides in other shapes), or a
 * clip (generated footage, in the final video only).
 */
export function shotLook(d:Direction,film:boolean,portrait:boolean,slides?:Slides,shot?:Shot):'slide'|'still'|'clip'|'card'{
  if(film&&!slides?.animatic)return 'clip'
  if(!film&&d.production===1&&portrait)return 'slide'
  return shot&&slides?.keyframe(shot)?'still':portrait&&!film?'slide':'card'
}

export async function renderStudio(dir:string,shots:Shot[],load:(i:number)=>Promise<Buffer>,signal:AbortSignal,d:Direction,
  run:(args:string[])=>Promise<unknown>,progress?:(done:number)=>Promise<void>,read?:Reader,pass?:ReviewPass,slides?:Slides){
  const [w,h]=dimensions(d)
  const turns=spokenTurns(shots,d)
  // Only a preview without a recorded track needs temporary local speech.
  const native=d.sound===nativeSound
  const local=pass?.stage==='picture'&&!pass.track&&!native
  const mute=pass && pass.stage!=='voice' && !local
  const defaults=new Map<string,number>()
  for(const {shot} of turns)if(shot.speaker&&shot.presenter&&!defaults.has(shot.speaker))defaults.set(shot.speaker,shot.presenter)
  const speech=turns.map(({shot:s})=>{
    if(mute||!s.voice.trim())return null
    if(s.speaker&&!defaults.has(s.speaker))defaults.set(s.speaker,defaults.size%2+1)
    return {text:s.voice,voice:s.presenter??(s.speaker&&defaults.get(s.speaker)||1)}
  })
  const mastered=new Map<number,{seconds:number;gain:number}>()
  if(read&&!local){
    for(const [i,{shot}] of turns.entries()){
      if(!speech[i])continue
      const {bytes,rate}=await read(shot)
      const input='line'+i+(rate?'.pcm':'.mp3')
      await writeFile(join(dir,input),bytes)
      await run([...(rate?['-f','s16le','-ar',String(rate),'-ac','1']:['-f','mp3']),'-i',input,
        '-af','highpass=f=70,afftdn=nf=-30','-ar',String(speechRate),'-ac','1','-f','s16le','clean'+i+'.pcm'])
      const {pcm,seconds,gain}=prepareSpeech(await readFile(join(dir,'clean'+i+'.pcm')),turns[i].from+1)
      await writeFile(join(dir,'voice'+i+'.pcm'),pcm)
      mastered.set(i,{seconds,gain})
    }
  }else if(speech.some(Boolean)){
    if(!local&&d.voiceModel&&d.voiceModel!=='local/kokoro')throw Error('Missing narration provider')
    const script=process.env.VIDEO_STUDIO_VOICE
    if(!script)throw Error('Studio voice engine unavailable')
    await writeFile(join(dir,'speech.json'),JSON.stringify(speech))
    await exec(process.execPath,[script],{cwd:dir,timeout:480000,signal,maxBuffer:512000})
  }
  // Both paths write mono 24 kHz 16-bit PCM.
  const lengths=await Promise.all(speech.map(async (v,i)=>{
    if(!v)return 0
    return mastered.get(i)?.seconds??((await stat(join(dir,'voice'+i+'.wav'))).size-44)/48000
  }))
  const spoken=turns.map(({shot,film})=>({...shot,footage:film?1 as const:-1 as const}))
  const durations=pass?.durations??studioTiming(spoken,lengths,d)
  if(pass)pass.durations=durations
  if(durations.length!==turns.length)throw Error('Narration timing changed')
  for(const [i,{shot:s,film,from,to}] of turns.entries()){
    const duration=durations[i]
    const take=mastered.get(i)
    const audio=take?['-f','s16le','-ar',String(speechRate),'-ac','1','-i','voice'+i+'.pcm']:
      speech[i]?['-i','voice'+i+'.wav']:['-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000']
    const locked=d.type===commercialType
    const tempo=locked?Math.max(1,lengths[i]/Math.max(.1,duration-gap(s))):1
    const next=turns[i+1]?.shot
    const continues=!!next?.voice.trim()&&!!s.speaker&&next.speaker===s.speaker&&!/[.?!。？！…]$/.test(s.voice.trim())
    const af=take?speechFilters(take.seconds,duration,locked?gap(s):0,take.gain,from+1,locked&&continues):
      speech[i]?((tempo>1.005?'atempo='+tempo+',':'')+'aresample=48000,apad'):'anull'
    if(pass?.stage==='voice'){
      await run([...audio,'-t',String(duration),'-af',af,'-ac','1','-ar','48000','-c:a','pcm_s16le','cut'+i+'.wav'])
      await progress?.(to+1)
      continue
    }
    const look=shotLook(d,film,h>w,slides,s)
    const slide=look==='slide'
    if(d.onScreenText===1 && (look==='card'||slide&&!slides?.keyframe(s)))
      throw new VoiceError('No added text needs a picture for each scene. Add a picture or choose large captions.')
    if(look==='clip'){
      await writeFile(join(dir,'source.mp4'),await load(from))
      if(d.type===commercialType||native){
        const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-f','mov',
          '-select_streams','v:0','-show_entries','stream=duration','-of','csv=p=0','source.mp4'],{cwd:dir,signal,timeout:30000})
        if(!(Number(stdout)>=duration-1/30))throw new VoiceError('Shot '+(from+1)+' is shorter than the planned action. Shorten the shot or replace the clip.')
      }
    }
    if(slide)await writeFile(join(dir,'art.svg'),studioArt(shots,s,from,slides,true,undefined,d.onScreenText===1))
    const still=look==='still'?slides?.keyframe(s):undefined
    if((d.production===sceneMode||d.type===commercialType)&&look!=='clip'&&!slides?.keyframe(s))
      throw new VoiceError('Missing approved keyframe for shot '+(from+1)+'. Review the pictures before rendering.')
    if(still)await writeFile(join(dir,'still.'+still.type),still.bytes)
    const labels=studioCast(shots,s).map(key=>displayName(key,slides))
    await writeFile(join(dir,'card.ass'),card({...s,speaker:labels[(s.presenter??1)-1]},i,turns.length,w,h,duration,look==='clip'||look==='still',slide,labels.filter(Boolean).length,slides?.compact?.(s)))
    const bg=s.presenter===2?'0x24182C':'0x0B1D29'
    const image=look==='clip'?['-f','mov','-i','source.mp4']:slide?['-framerate','30','-i','art.svg']:
      still?['-loop','1','-framerate','30','-i','still.'+still.type]:['-f','lavfi','-i','color=c='+bg+':s='+w+'x'+h+':r=30']
    // A still pushes in slowly from a doubled frame, which keeps the motion smooth.
    const vf=look==='clip'?'scale='+w+':'+h+':force_original_aspect_ratio=increase,crop='+w+':'+h+',setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=5,':
      slide?'format=yuv420p,loop=loop=-1:size=1:start=0,setpts=N/(30*TB),':
      still&&(s.camera===1||d.production===sceneMode&&s.camera!==2)?'scale='+w+':'+h+':force_original_aspect_ratio=increase,crop='+w+':'+h+',setsar=1,format=yuv420p,':
      still?'scale='+w*2+':'+h*2+':force_original_aspect_ratio=increase,crop='+w*2+':'+h*2+",zoompan=z='min(1+0.0007*on,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s="+w+'x'+h+':fps=30,setsar=1,format=yuv420p,':''
    const sync=native&&look==='clip'
    if(sync){
      const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-f','mov','-select_streams','a:0','-show_entries','stream=duration','-of','csv=p=0','source.mp4'],{cwd:dir,signal,timeout:30000})
      if(!(Number(stdout)>=duration-.1))throw new VoiceError('Shot '+(from+1)+' is missing synchronized sound. Check the source clip.')
    }
    // Catch fast transients between samples before AAC encoding. Preserve the
    // original level below the ceiling and compensate the limiter delay.
    const effects='aresample=192000:first_pts=0,alimiter=limit=0.65:level=false:latency=1,'+
      'aresample=48000,afade=t=in:d=0.005,afade=t=out:st='+(duration-.01)+':d=0.01,apad'
    const cut=[...image,...(sync?[]:audio),'-map','0:v:0','-map',sync?'0:a:0':'1:a:0','-t',String(duration),'-vf',vf+(d.onScreenText===1||look==='clip'&&!s.voice.trim()&&!s.caption.trim()?'null':'ass=card.ass'),
      '-af',sync?effects:af,'-threads','2','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p',
      '-c:a','pcm_s16le','-ac','2','-ar','48000','cut'+i+'.mkv']
    try{await run(cut)}
    catch(e){
      // A keyframe the decoder can't read must not sink the video: the slide keeps its words, cast and layout.
      if(d.onScreenText===1||!slide||!slides?.keyframe(s)||d.type===commercialType)throw e
      await writeFile(join(dir,'art.svg'),studioArt(shots,s,from,slides,false))
      await run(['-y',...cut])
    }
    await progress?.(to+1)
  }
  return durations
}
