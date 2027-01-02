import type { Shot } from './videos.js'

// A slide (Gary, 2026-12-29): the template gives the look, the video gives the content. A graphic slide is one frame:
// the speakers' names on top, the headline, this shot's keyframe (video-keyframes.ts), and the cast's own photos with
// the active speaker lit. A shot that will move fills the screen with its keyframe instead (filmFrame). Nothing here is
// content: no stock pictures, no stock faces. Text arrives escaped; pictures arrive as data URIs this server made.
export const ink='#09232a', paper='#fff7df', mint='#77edcf', gold='#ffbc64'
/** Where the frame puts things on its 1080 × 1920 canvas. The subtitle card (video-studio.ts) follows it. */
export const LAYOUT={label:125,title:264,art:{x:90,y:324,size:900},portrait:{y:1348,r:84,x:[300,780],single:540},
  name:1482,bars:1522,subtitles:1636,progress:1768}

/** Subtitle text as the video's subtitle card sets it: wrapped by width units, a CJK character counting twice. */
export const safe=(s:string)=>s.replace(/[{}\\\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim()
export const units=(s:string)=>Array.from(s).reduce((n,c)=>n+(/[^\x00-\x7F]/.test(c)?2:1),0)
/**
 * On-screen text on full-screen shots (Gary, 2026-12-30, from the short-video research): the dialogue captions sit
 * inside the TikTok/Reels/Shorts safe zone (above y ≈ 1260 of 1920, 120 px from the sides), two lines at most and about
 * 72 px tall on a vertical video; the shot's caption is a 1–4 word keyword, larger, near the top (above the heads of
 * people in a medium shot, below the apps' top bar).
 */
export const SAFE={side:120,captionY:.625,keywordY:.22}
// Keep numbers and currency intact. Only ignore spacing, case and sentence endings.
export function dialogueBelow(title:string,dialogue:string){
  const normalize=(s:string)=>safe(s).toLowerCase().replace(/[.!?。！？]+$/u,'').trim()
  return title&&normalize(title)===normalize(dialogue)?'':dialogue
}

// One source for both the review SVG and the timed overlays on the video.
export function filmText(shot:Shot){
  const caption=safe(shot.caption)
  const keyword=units(caption)<=16?caption:''
  return {keyword,words:dialogueBelow(keyword,shot.voice||caption)}
}

/** Line length for dialogue captions: about 14 Latin characters on a vertical video. */
export const captionChars=(format:number)=>format===1?32:format===2?18:14
// Budget for bold glyphs and fallback fonts. A run of W's must fit as safely as narrow digits.
const span=(line:string)=>Array.from(line).reduce((n,c)=>n+(
  /[MW@%]|[^\x00-\x7f]/.test(c)?1.16:/[A-Z]/.test(c)?.88:/[il.,'! ]/.test(c)?.4:.74),0)
const fit=(page:string[],width:number,cap:number)=>Math.floor(Math.min(cap,width/Math.max(1,...page.map(span))))
export const captionSize=(page:string[],w:number,h:number,compact=false)=>
  fit(page,w-2*SAFE.side-24,Math.min(h*.065,compact?56:72))
export const keywordSize=(text:string,w:number,h:number,compact=false)=>fit([text],w-2*SAFE.side-24,Math.min(h*.08,compact?64:84))
export function wrap(text:string,limit:number,maxSpan=Infinity){
  const result:string[]=[]
  let line=''
  for(const token of safe(text).match(new RegExp('[!-~]{1,'+limit+'}|.','gu'))??[]){
    if((units(line+token)>limit||span(line+token)>maxSpan)&&line.trim()){result.push(line.trim());line=''}
    if(maxSpan===Infinity){line+=token;continue}
    for(const c of token){
      if(span(line+c)>maxSpan&&line.trim()){result.push(line.trim());line=''}
      line+=c
    }
  }
  if(line.trim())result.push(line.trim())
  return result
}
// Graphic slides reserve a two-line band below the cast, above player controls.
export const subtitleLines=(text:string)=>wrap(text,20,16)
export const subtitleSize=(page:string[],compact=false)=>fit(page,1080-2*SAFE.side,compact?50:62)
const esc=(s:string)=>s.replace(/[\x00-\x1f&<>"']/g,c=>c==='&'?'&amp;':c==='<'?'&lt;':c==='>'?'&gt;':c==='"'?'&quot;':c==="'"?'&#39;':' ')
const width=span
function type(x:number,y:number,text:string,size:number,fill=paper,anchor='middle',max=850,weight='bold',opacity=1){
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="DejaVu Sans, Noto Sans CJK SC, sans-serif" font-size="${
    Math.floor(Math.min(size,max/Math.max(width(text),1)))}" font-weight="${weight}" fill="${fill}"${opacity<1?` opacity="${opacity}"`:''}>${esc(text)}</text>`
}
function lines(text:string,limit:number,count:number){
  const out:string[]=[]
  let line=''
  for(const token of text.replace(/\s+/g,' ').trim().match(/[!-~]+\s?|./gu)??[]){
    if(width(line+token)>limit && line.trim()){out.push(line.trim());line=''}
    line+=token
  }
  if(line.trim())out.push(line.trim())
  return out.length>count?[...out.slice(0,count-1),out[count-1]+'…']:out
}
const initials=(name:string)=>(name.match(/\p{Script=Han}/u)?[...name.trim()].slice(-2).join(''):
  name.trim().split(/\s+/).map(w=>[...w][0]??'').slice(0,2).join('').toUpperCase())||'?'

/** A slide whose keyframe isn't made yet: the frame still shows the real headline, cast and layout. */
export function pendingArt(shot:Shot){
  const text=lines(shot.visual||shot.caption||shot.voice,30,5)
  return `<rect x="40" y="40" width="920" height="920" rx="40" fill="none" stroke="${mint}" stroke-opacity=".5" stroke-width="4" stroke-dasharray="18 14"/>
  ${type(500,330,'Keyframe not made yet',54,mint,'middle',820)}
  ${text.map((t,i)=>type(500,450+i*72,t,40,paper,'middle',840,'normal',.78)).join('')}`
}

/** A keyframe in the slide's square panel, cropped to fill it. */
export const keyframeArt=(image:string)=>`<image href="${image}" x="0" y="0" width="1000" height="1000" preserveAspectRatio="xMidYMid slice"/>`

/**
 * A shot that fills the screen with its keyframe (it will move in the final video), with the first page of subtitles
 * where the video puts them. `image` is a data URI; without one the shot's description stands in.
 */
export function filmFrame({shot,image,format=0,hideText=false,compact=false}:{shot:Shot; compact?:boolean; hideText?:boolean; image?:string; format?:number}){
  const [w,h]=[[1080,1920],[1920,1080],[1080,1080]][format]!
  // The same text as the video (SAFE): the dialogue in the safe zone, the caption as a keyword above it.
  const text=hideText?{keyword:'',words:''}:filmText(shot)
  const page=wrap(text.words,captionChars(format)).slice(0,2)
  const size=captionSize(page,w,h,compact), gap=Math.round(size*1.22)
  const outlined=(x:number,y:number,text:string,px:number)=>`<text x="${x}" y="${y}" text-anchor="middle" font-family="DejaVu Sans, Noto Sans CJK SC, sans-serif" font-size="${px}" font-weight="bold" fill="#f9f8f7" stroke="#101218" stroke-width="${Math.max(4,Math.round(px*.1))}" paint-order="stroke">${esc(text)}</text>`
  const keyword=image&&text.keyword?outlined(w/2,Math.round(h*SAFE.keywordY),text.keyword,keywordSize(text.keyword,w,h,compact)):''
  const words=keyword+page.map((line,i)=>outlined(w/2,Math.round(h*SAFE.captionY-(page.length-1)*gap/2+i*gap+size*.36),line,size)).join('')
  const missing=lines(shot.visual||shot.caption||shot.voice,format===1?44:28,5)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
 <rect width="${w}" height="${h}" fill="#0b1d29"/>
 ${image?`<image href="${image}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>`:
   type(w/2,h*.36,'Keyframe not made yet',54,mint,'middle',w*.8)+missing.map((t,i)=>type(w/2,h*.36+90+i*64,t,38,paper,'middle',w*.84,'normal',.78)).join('')}
 ${words}
</svg>`
}

export type FrameInput={compact?:boolean;hideText?:boolean;shot:Shot; names:string[]; faces?:(string|undefined)[]; art?:string; heading:string; subtitle?:string}
/**
 * The slide for one shot: `names` are the speakers in layout order (presenter 1, presenter 2; '' when absent), `faces`
 * their photos as data URIs, `art` the panel's picture (keyframeArt) or nothing yet. Every animation only brings an element
 * in, so a renderer without CSS animation (the worker's SVG decoder) shows the finished slide.
 */
export function slideFrame({shot,names,faces=[],art,heading,subtitle,hideText,compact}:FrameInput){
  if(hideText && art)return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><rect width="1080" height="1920" fill="#0b1d29"/><svg y="420" width="1080" height="1080" viewBox="0 0 1000 1000">${art}</svg></svg>`
  const second=shot.presenter===2, accent=second?mint:gold
  // The headline is the shot's own caption. Without one the slide doesn't repeat the subtitles.
  const title=shot.caption.trim()
  const label=heading||names.filter(Boolean).join('   /   ')
  const {x,y,size}=LAYOUT.art, {r}=LAYOUT.portrait
  const seats=names.map((name,i)=>({name,face:faces[i],i})).filter(s=>s.name)
  const seat=(i:number)=>seats.length===1?LAYOUT.portrait.single:LAYOUT.portrait.x[i]!
  const people=seats.map(({name,face,i},n)=>{
    const active=(i===1)===second, color=i===1?mint:gold, cx=seat(n)
    return `<g transform="translate(${cx} ${LAYOUT.portrait.y})" opacity="${active?1:.55}"><g class="wf-up">
      <circle r="${r+10}" fill="#0a2230" stroke="${active?color:'#537070'}" stroke-width="${active?8:2}"/>
      ${face?`<image href="${face}" x="${-r}" y="${-r}" width="${r*2}" height="${r*2}" clip-path="url(#wf-face)" preserveAspectRatio="xMidYMid slice"/>`:
        `<circle r="${r}" fill="${i===1?'#175064':'#233650'}"/>${type(0,18,initials(name),52,color,'middle',120)}`}
      ${type(0,LAYOUT.name-LAYOUT.portrait.y,name,38,active?color:paper,'middle',420)}</g></g>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
 <defs><radialGradient id="wf-field" cy="38%" r="63%"><stop stop-color="${second?'#167866':'#1c6171'}"/><stop offset=".63" stop-color="${second?'#0a3a39':'#102f45'}"/><stop offset="1" stop-color="#061823"/></radialGradient>
 <clipPath id="wf-face"><circle r="${r}"/></clipPath></defs>
 <style>.wf-up{animation:wf-up .5s ease-out backwards}.wf-late{animation-delay:.15s}@keyframes wf-up{from{opacity:0;transform:translateY(26px)}}
 @media (prefers-reduced-motion: reduce){.wf-up{animation:none}}</style>
 <rect width="1080" height="1920" fill="url(#wf-field)"/>
 ${type(540,LAYOUT.label,label,31,paper,'middle',795).replace('<text ','<text xml:space="preserve" ')}
 <path d="M92 166H988" stroke="#a2d7c4" stroke-opacity=".55" stroke-width="2"/>
 ${title?`<g class="wf-up">${type(540,LAYOUT.title,title,compact?56:72,paper,'middle',900)}</g>`:''}
 <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="44" fill="#ffffff" fill-opacity=".06" stroke="${accent}" stroke-opacity=".35" stroke-width="2"/>
 <svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 1000 1000" overflow="hidden">${art??pendingArt(shot)}</svg>
 <g class="wf-up wf-late">${people}</g>
 ${subtitle?captions(dialogueBelow(title,subtitle),compact):''}
</svg>`
}

// A preview shows the first page of the subtitles where the video's subtitle card puts them, below the names.
function captions(text:string,compact=false){
  const page=subtitleLines(text).slice(0,2)
  if(!page.length)return ''
  const size=subtitleSize(page,compact), gap=Math.round(size*1.22)
  return page.map((line,i)=>`<text x="540" y="${Math.round(LAYOUT.subtitles-(page.length-1)*gap/2+i*gap+size*.36)}" text-anchor="middle" font-family="DejaVu Sans, Noto Sans CJK SC, sans-serif" font-size="${size}" font-weight="bold" fill="#f9f8f7">${esc(line)}</text>`).join('')
}
