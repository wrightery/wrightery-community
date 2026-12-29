import type { Shot } from './videos.js'

// Render locally from fixed drawing primitives. No file references, external fonts or markup from the brief.
const ink='#09232a',paper='#fff7df',mint='#77edcf',gold='#ffbc64'
const esc=(s:string)=>s.replace(/[\x00-\x1f&<>"']/g,c=>c==='&'?'&amp;':c==='<'?'&lt;':c==='>'?'&gt;':' ')
function type(x:number,y:number,text:string,size:number,fill=paper,anchor='middle',font='DejaVu Sans',max=850){
  const weight=[...text].reduce((a,c)=>a+(/[^\x00-\x7F]/.test(c)?1.12:.70),0)
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${font}" font-size="${Math.min(size,max/Math.max(weight,1))}" font-weight="bold" fill="${fill}">${esc(text)}</text>`
}
const repeat=(n:number,f:(i:number)=>string)=>Array.from({length:n},(_,i)=>f(i)).join('')
const coin=(x:number,y:number,r:number)=>`<g transform="translate(${x},${y}) rotate(-12) scale(${r/60})"><circle cy="8" r="60" fill="#ac5d20"/><circle r="60" fill="url(#brass)"/><circle r="48" stroke="#c38136" stroke-width="3" fill="none"/>${type(0,26,'$',77,'#935026')}</g>`
const cup=`<g transform="translate(252,-30) rotate(8)">
  <path d="M-109 -113 L-77 170 Q0 194 77 170 L109 -113" fill="url(#ceramic)"/>
  <path d="M-105 -45 L-92 86 Q0 108 92 86 L105 -45Z" fill="#166253"/>
  <path d="M-120 -115H120L97 -149H-97Z" fill="#d9c7a0"/>
  <rect x="-123" y="-126" width="246" height="24" rx="8" fill="#fff8e1"/>
  <path d="M0 -23 Q4 19 46 23 Q4 26 0 68 Q-4 26 -46 23 Q-4 19 0 -23" fill="#fff8e1"/>
  <path d="M-30 -164 C-70 -211 4 -223 -29 -272 M23 -165 C-3 -203 43 -211 24 -250" fill="none" stroke="#fff9dc" stroke-width="7" stroke-linecap="round" opacity=".65"/></g>`
function gift(amount:string){
 return `<g transform="translate(-92,3) rotate(-10)">
 <rect x="-295" y="-162" width="590" height="345" rx="32" fill="#042a28"/>
 <rect x="-295" y="-174" width="590" height="345" rx="32" stroke="#c0fdd8" stroke-width="3" fill="url(#jade)"/>
 ${repeat(14,i=>`<path d="M${-275+i*24} 154 Q-14 ${-62+i*13} 281 ${-108+i*13}" fill="none" stroke="#b8f2ae" stroke-opacity=".26" stroke-width="2"/>`)}
 <rect x="-240" y="-118" width="76" height="56" rx="11" fill="url(#brass)"/><path d="M-240 -90H-164M-214 -118V-62M-190 -118V-62" stroke="#92612b" stroke-width="2"/>
 ${type(-235,66,amount||'GIFT',112,paper,'start','DejaVu Sans',390)}
 ${type(-235,132,'● ● ● ●     ● ● ● ●',24,mint,'start')}
 </g>${cup}${coin(96,145,61)}`
}
function receipt(amount:string){
 return `<g transform="rotate(-6)"><path d="M-229 -228H229V214${repeat(18,()=> 'l-13 -12 -12 12')}Z" fill="${paper}"/>
 ${repeat(5,i=>`<path d="M-175 ${-114+i*29}h${[204,133,180,150,182][i]} M92 ${-114+i*29}h78" stroke="#85938c" stroke-width="12"/>`)}
 <path d="M-177 -175H178" stroke="${ink}" stroke-width="22"/><path d="M-176 44H176" stroke="${ink}" stroke-width="4" stroke-dasharray="9 6"/>
 ${amount?type(0,150,amount,92,ink,'middle','DejaVu Sans',355):repeat(24,i=>`<path d="M${-145+i*12} 90v65" stroke="${ink}" stroke-width="${i%3?5:9}"/>`)}
 </g>${coin(260,130,100)}${coin(-270,-76,55)}`
}
function drawer(){
 return `<g transform="rotate(-5)"><rect x="-351" y="-194" width="702" height="390" rx="16" fill="#bd7851"/><rect x="-329" y="-171" width="658" height="310" rx="12" fill="#402e24"/>
 <g transform="translate(-40,-10) rotate(12) scale(.66)"><rect x="-311" y="-160" width="552" height="308" rx="30" fill="url(#jade)" stroke="${mint}" stroke-width="4"/>${type(-45,26,'GIFT CARD',60)}</g>
 <path d="M-254 64L-114 -54m-42 36 34 34m-65 -9 28 27" stroke="${gold}" stroke-width="23"/><circle cx="-260" cy="72" r="43" fill="none" stroke="${gold}" stroke-width="21"/>
 <rect x="-360" y="110" width="720" height="111" rx="13" fill="#dc9860"/><rect x="-95" y="143" width="190" height="28" rx="14" fill="#694834"/></g>`
}
function ledger(amount:string){
 return `<g transform="rotate(6)"><rect x="-300" y="-198" width="604" height="416" rx="18" fill="#d9ac5c"/><rect x="-300" y="-216" width="604" height="414" rx="18" fill="${paper}"/>
 <path d="M-212 -213V198" stroke="#dd8065" stroke-width="4"/>${repeat(8,i=>`<path d="M-271 ${i*44-140}H279" stroke="#99a9a0" stroke-width="2"/><ellipse cx="-276" cy="${i*44-160}" rx="11" ry="11" fill="${ink}"/>`)}
 ${type(18,-26,amount||'∑',100,ink,'middle','DejaVu Serif',409)}<path d="M-158 34H201M-158 46H201" stroke="#007863" stroke-width="7"/>
 <path d="M-102 136q34 -116 22 -5t55 -30t25 30l144 -26" stroke="#2c6299" stroke-width="6" fill="none"/></g>${coin(-270,156,76)}`
}
function chat(){
 return `<g transform="rotate(-6)"><rect x="-332" y="-170" width="451" height="236" rx="95" fill="${mint}"/><path d="M-244 40l-49 104 159 -108" fill="${mint}"/>${repeat(3,i=>`<circle cx="${i*88-191}" cy="-50" r="23" fill="${ink}"/>`)}</g>
 <g transform="rotate(5)"><rect x="-46" y="-48" width="386" height="212" rx="85" fill="url(#brass)"/><path d="M178 140l131 86 -34 -99" fill="#ffbe61"/>${type(145,110,'?',152,ink,'middle','DejaVu Serif')}</g>`
}
function host(second:boolean,x:number,active:boolean,name:string){
 const color=second?mint:gold
 return `<g transform="translate(${x} 0)" opacity="${active?1:.58}">
 <circle r="83" fill="#132636" stroke="${active?color:'#537070'}" stroke-width="${active?7:2}"/>
 <g clip-path="url(#face)"><circle r="74" fill="${second?'#7cbed1':'#f4a76b'}"/>
 ${second?'<ellipse cy="1" rx="53" ry="72" fill="#392424"/>':''}
 <path d="M-79 92Q-69 30 0 38Q69 30 79 92" fill="${second?'#175064':'#233650'}"/>
 <path d="M-20 39L0 76 20 39" fill="#fffbde"/><path d="M-13 21v21l13 12 13 -12V21" fill="#ca845e"/>
 <ellipse cy="-9" rx="36" ry="45" fill="#ffca98"/>
 <path d="${second?'M-38 9 Q-58 -65 0 -66 Q54 -63 38 14 L21 -44 Q-1 -17 -38 -14':'M-33 -1 Q-55 -54 -16 -55 Q13 -83 44 -51 L34 -3 L22 -36 Q-8 -19 -30 -31Z'}" fill="#382727"/>
 <path d="M-24 -13 l12 -2M10 -15l12 2" stroke="#623f38" stroke-width="3" stroke-linecap="round"/><circle cx="-16" cy="-6" r="3"/><circle cx="16" cy="-6" r="3"/>
 <path d="M2 -6l-5 12 6 1" stroke="#d58b68" fill="none" stroke-width="2"/>
 <path d="M-12 14Q0 ${active?32:22} 12 14Q1 19 -12 14" fill="#8c3931" stroke="#8c3931" stroke-width="2"/>
 ${second?'':'<path d="M-31 -11h26v10q-9 14 -26 1ZM5 -11h26v10q-9 14 -26 1ZM-5 -6H5" fill="none" stroke="#362d2a" stroke-width="3"/>'}</g>
 ${type(108,9,name,41,active?color:paper,'start','DejaVu Sans',223)}
 </g>`
}
// Compact spoken dollar amounts for the figure. Match only explicit units, never infer a financial result.
function figure(text:string){
 const direct=text.match(/(?:[$€£][\d,]+(?:\.\d+)?|\b[\d.]+%)(?:\s*(?:million|billion|trillion))?/i)
 if(direct)return direct[0]
 const numbers='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
 const tens='zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
 const words=text.toLowerCase().replace(/-/g,' ').split(/[^a-z]+/)
 for(const [i,word] of words.entries()){
  if(!['dollars','dollar','bucks','percent','million','billion'].includes(word))continue
  let j=i-1
  while(j>=0 && ['a','and','point','hundred',...numbers,...tens].includes(words[j]))j--
  const seq=words.slice(j+1,i)
  if(!seq.length)continue
  let total=0
  for(const [k,v] of seq.entries()){
   if(v==='hundred')total=(total||1)*100
   else if(numbers.includes(v))total+=numbers.indexOf(v)*(seq[k-1]==='point'?.1:1)
   else if(tens.includes(v))total+=tens.indexOf(v)*10
  }
  total=Number(total.toFixed(2))
  if(total)return word==='percent'?total+'%':'$'+total+(word==='million'?'M':word==='billion'?'B':'')
 }
 return ''
}
export function illustration(s:Shot,index:number,names:string[],heading:string){
 const second=s.presenter===2, accent=second?mint:gold
 const story=s.caption+' '+s.voice, amount=figure(story)
 const zh=/\p{Script=Han}/u.test(story)
 const scenes:[RegExp,string,string,()=>string][]=[
  [/order|pay the other|结账/i,'At checkout','结账时',()=>receipt(amount)],
  [/drawer|battery|抽屉/i,'In the drawer','抽屉里的卡',drawer],
  [/half|percent|\bratio\b|fraction|calculation|一半|比例/i,'Do the math','算一算',()=>calculator(amount||(/half/i.test(story)?'½':''))],
  [/years|\btime\b|expir|when |suddenly|到期|时间/i,'The timing','时间',clockFace],
  [/cash|present|loads? |account\?|wallet|现金|钱包/i,'Cash in hand','手里的钱',()=>wallet(amount)],
  [/report|filing|profit|books|liability|fiscal|annual|财报|负债/i,'On the books','看账本',()=>ledger(amount)],
  [/breakage|estimate|prediction|pool of|预计|预测/i,'The estimate','估算',()=>ledger(amount)],
  [/card|gift|卡上/i,'The gift card','礼品卡',()=>gift(amount)],
  [/order|purchase|pay |cash|spend|spent|付钱|消费/i,'At checkout','结账时',()=>receipt(amount)],
  [/card|coffee|gift|espresso|礼品卡|咖啡/i,'The gift card','礼品卡',()=>gift(amount)],
  [/\$|dollars|bucks|revenue|money|balance|million|收入|美元/i,'Follow the money','钱去哪了',()=>index%2?ledger(amount):receipt(amount)]
 ]
 const scene=scenes.find(([pattern])=>pattern.test(story))
 const title=s.caption || (scene?scene[zh?2:1]:s.voice.split(/[.!?。？！]/)[0].split(' ').slice(0,6).join(' '))
 const art=scene?scene[3]():chat()
 const question=/[?？]/.test(s.voice)
 const label=heading||names.filter(Boolean).join('   /   ')
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
 <defs><radialGradient id="field" cy="38%" r="63%"><stop stop-color="${second?'#167866':'#1c6171'}"/><stop offset=".63" stop-color="${second?'#0a3a39':'#102f45'}"/><stop offset="1" stop-color="#061823"/></radialGradient>
 <linearGradient id="brass" x2="1" y2="1"><stop stop-color="#fff29a"/><stop offset=".58" stop-color="#ffc25d"/><stop offset="1" stop-color="#e08a36"/></linearGradient>
 <linearGradient id="jade" x2=".95" y2=".8"><stop stop-color="#1a9b78"/><stop offset="1" stop-color="#003e39"/></linearGradient>
 <linearGradient id="ceramic"><stop stop-color="#cabd9c"/><stop offset=".38" stop-color="#fffbed"/><stop offset=".85" stop-color="#f1e5c7"/><stop offset="1" stop-color="#b0a78b"/></linearGradient>
 <clipPath id="face"><circle r="74"/></clipPath></defs>
 <rect width="1080" height="1920" fill="url(#field)"/>
 <g opacity=".125" stroke="#9ff7d4" fill="none">${repeat(10,i=>`<circle cx="510" cy="757" r="${242+i*35}" stroke-dasharray="${i%3?'5 11':'2 0'}" stroke-width="2"/>`)}</g>
 <path d="M92 224H932" stroke="#a2d7c4" stroke-opacity=".55" stroke-width="2"/>
 ${type(511,192,label,31,paper,'middle','DejaVu Sans',795)}
 ${type(510,380,title+(question&&!scene&&!s.caption&&!title.endsWith('?')?'?':''),89,paper,'middle',zh?'Noto Sans CJK SC':'DejaVu Serif',849)}
 <g transform="translate(505,745)"><ellipse cy="238" rx="336" ry="26" fill="#051a22" opacity=".51"/>
 ${art}
 ${repeat(5,i=>`<path transform="translate(${[-354,338,-285,380,82][i]} ${[-132,-163,207,55,-264][i]}) scale(${[1.1,.65,.49,.75,.55][i]})" d="M0 -24 Q1 -2 17 0Q1 1 0 24Q-1 1 -17 0Q-1 -1 0 -24" fill="${accent}"/>`)}
 </g>
 <path d="M0 1117 Q505 979 1080 1117 V1920H0Z" fill="#071a28" stroke="#43807d" stroke-width="3"/>
 <path d="M0 1135 Q505 996 1080 1135" stroke="#34525d" stroke-width="1" fill="none"/>
 <g transform="translate(0 1204)">${names[0]?host(false,173,!second,names[0]):''}${names[1]?host(true,617,second,names[1]):''}</g>
 </svg>`
}


function clockFace(){
 return `<g transform="rotate(-8)"><circle cy="12" r="209" fill="#704324"/><circle r="207" fill="url(#brass)"/><circle r="181" fill="${paper}"/>
 ${repeat(60,i=>`<path d="M0 -167v${i%5?10:26}" transform="rotate(${i*6})" stroke="${ink}" stroke-width="${i%5?3:9}"/>`)}
 <path d="M-89 -62 L0 0 104 -86" stroke-linecap="round" stroke="${ink}" stroke-width="17" fill="none"/><path d="M0 0l-50 124" stroke="#cf522d" stroke-width="6"/>
 <circle r="15" fill="#cf522d"/></g>${coin(197,115,80)}`
}
function calculator(amount:string){
 return `<g transform="rotate(-9)"><rect x="-185" y="-212" width="370" height="455" rx="38" fill="#071e2a"/>
 <rect x="-185" y="-228" width="370" height="452" rx="38" fill="${paper}"/><rect x="-155" y="-187" width="310" height="105" fill="#163a40" rx="14"/>
 ${type(0,-113,amount||'÷',68,mint,'middle','DejaVu Sans',277)}
 ${repeat(12,i=>`<g transform="translate(${-111+i%4*74} ${-12+Math.floor(i/4)*79})"><rect x="-32" y="-32" width="64" height="64" rx="12" fill="${i%4===3?gold:'#c1d8ce'}"/>${type(0,12,'789÷456×123='[i],36,ink)}</g>`)}
 </g>${coin(203,97,72)}${coin(264,169,47)}`
}
function wallet(amount:string){
 return `<g transform="rotate(-7)"><rect x="-304" y="-146" width="610" height="349" rx="43" fill="#773c2c"/>
 <g transform="translate(0,-77) rotate(-6)"><rect x="-221" y="-116" width="445" height="232" rx="12" fill="#7ce1b6" stroke="#106464" stroke-width="15"/>
 <rect x="-199" y="-95" width="401" height="190" stroke="#188379" stroke-width="6" fill="none"/>${type(0,-16,amount||'$',80,ink,'middle','DejaVu Serif',330)}</g>
 <rect x="-305" y="-80" width="611" height="294" rx="39" fill="#c1693a"/><rect x="-284" y="-59" width="569" height="252" rx="28" stroke="#ffd88c" stroke-width="4" stroke-dasharray="13 9" fill="none"/>
 <rect x="138" y="14" width="197" height="103" rx="44" fill="#853e22"/><circle cx="197" cy="65" r="30" fill="url(#brass)"/></g>${coin(-230,154,70)}`
}
