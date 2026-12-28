// Source times never move. A saved edit is a set of decisions over a fixed, ordered list of cues.
import {objectWith} from './responses.js'
export type Word = {start:number; end:number; text:string}
export type Cue = Word & {kind:number} // 0 speech, 1 long quiet gap, 2 isolated filler, 3 possible earlier take
export type Edit = {revision:number; removed:number[]; captions:1|-1; corrections:Record<string,string>}
export const maxDuration=900000, maxBytes=512*1024*1024
const clean=(s:string)=>s.toLowerCase().replace(/[^\p{Letter}\p{Number}]/gu,'')
const join=(words:Word[])=>words.map(w=>w.text).join('').trim()
const filler=/^(?:u+m+|u+h+|erm+|嗯+|呃+|额+)$/u
export function segment(words:Word[],quiet:number[][],duration:number){
  if(!Number.isInteger(duration)||duration<500||duration>maxDuration||words.length>6000)throw Error('Unsupported length')
  const cues:Cue[]=[]
  let group:Word[]=[], at=0, last=0
  const push=(end:number,kind:number,text='')=>{
    if(end<=at)return
    cues.push({start:at,end,text,kind})
    at=end
  }
  function flush(end:number){
    if(group.length)push(end,0,join(group))
    group=[]
  }
  // Shorten only a quiet interior. Leave breathing room on both sides of spoken words.
  function gap(start:number,end:number){
    for(const [a,b] of quiet){
      const left=Math.max(start,a), right=Math.min(end,b)
      if(right-left<950)continue
      const from=left+(start?180:0),to=right-(end===duration?0:180)
      flush(from)
      if(at<from)push(from,0)
      push(to,1)
    }
  }
  for(const [i,w] of words.entries()){
    if(!Number.isInteger(w.start)||!Number.isInteger(w.end)||w.start<last||w.end<=w.start||w.end>duration||w.text.length>100)throw Error('Bad word timing')
    gap(last,w.start)
    const next=words[i+1]?.start??duration
    const split=Math.max(at,Math.round((last+w.start)/2))
    if(filler.test(clean(w.text))&&w.start-last>=110&&next-w.end>=110){
      flush(Math.max(at,w.start-55))
      push(w.end+55,2,w.text.trim())
    }else{
      if(group.length&&(w.start-last>=380||w.end-group[0].start>3400||join(group).length+w.text.length>54||
        /[.!?。！？]$/u.test(group.at(-1)!.text.trim())))flush(split)
      group.push(w)
    }
    last=w.end
  }
  gap(last,duration)
  flush(duration)
  if(at<duration)push(duration,0)
  // Repetition can be intentional. Propose only nearby, substantial matches and never auto-accept them.
  let previous:Cue|undefined
  for(const c of cues){
    if(c.kind!==0||!c.text)continue
    const a=clean(previous?.text??''),b=clean(c.text)
    if(previous&&c.start-previous.end<=6000&&a.length>=(/\p{Script=Han}/u.test(a)?5:10)&&b.startsWith(a))previous.kind=3
    previous=c
  }
  if(!words.length||cues.length>1200||!cues.some(c=>c.kind===0&&c.text))throw Error('No usable speech')
  return cues
}
export function validEdit(value:unknown,cues:Cue[]):value is Edit{
  if(!objectWith(value,['revision','removed','captions','corrections'])||!Number.isInteger(value.revision)||
    ![1,-1].includes(Number(value.captions))||typeof value.captions!=='number'||!Array.isArray(value.removed))return false
  const {removed,corrections}=value
  if(removed.length>cues.length||removed.some((id,i)=>!Number.isInteger(id)||!cues[id]||(i&&id<=removed[i-1])))return false
  if(!corrections||typeof corrections!=='object'||Array.isArray(corrections)||JSON.stringify(corrections).length>12000)return false
  for(const [key,text] of Object.entries(corrections)){
    if(!/^(0|[1-9]\d*)$/.test(key)||!cues[+key]?.text||typeof text!=='string'||text.length>100||/[\u0000-\u001f]/.test(text))return false
  }
  const {ranges,ms}=plan(cues,value as Edit)
  return ranges.length<=240&&ms>=500&&ranges.every(r=>r.end-r.start>=100)
}
const stamp=(ms:number)=>new Date(ms).toISOString().slice(11,23).replace('.',',')
export function plan(cues:Cue[],edit:Edit){
  const skip=new Set(edit.removed),ranges:{start:number;end:number}[]=[],lines:string[]=[]
  let ms=0
  cues.forEach((c,i)=>{
    if(skip.has(i))return
    const prev=ranges.at(-1)
    if(prev?.end===c.start)prev.end=c.end
    else ranges.push({start:c.start,end:c.end})
    const from=ms
    ms+=c.end-c.start
    const text=(edit.corrections[i]??c.text).replace(/[<>{}\\\r\n]/g,' ').trim()
    if(text&&edit.captions===1)lines.push([lines.length+1,stamp(from)+' --> '+stamp(ms),text].join('\n'))
  })
  return {ranges,ms,srt:lines.join('\n\n')+'\n'}
}
