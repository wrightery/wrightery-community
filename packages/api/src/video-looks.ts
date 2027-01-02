// These are reusable instructions, never credentials, speakers or a grant to another team's tools.
export const presets = [
  ['conversation','Two-person conversation','Choose two peers with complementary perspectives. Start with a concrete question. Let the other answer with an example, then trade a follow-up and a payoff. Alternate natural short turns, one speaker per shot. Keep each voice and appearance distinct.'],
  ['interview','Interview','A curious host asks one guest for a concrete experience. Follow up on a surprising detail and close with what the guest learned.'],
  ['roundtable','Roundtable','A moderator invites at least three specialists with different perspectives. Ask one question at a time, encourage responses to each other, then summarize agreement and dissent.'],
  ['debate','Debate','A moderator frames a precise claim. Two opposing speakers each present evidence, challenge a point and explain what would change their minds.'],
  ['bookclub','Book club','One host and at least three readers discuss ideas in the supplied book, each grounding an observation in a passage.'],
  ['briefing','Briefing','One or two presenters cover what happened, who it affects and what to watch next.'],
  ['explainer','Explainer','A teacher walks through one idea with a concrete example. Optionally let a curious partner ask a beginner’s question.'],
  ['qa','Q&A','A host asks questions grounded in the material. One or two experts answer and state the limits of each answer.'],
  ['desk','Daily desk','An anchor links three to five brief stories. Hand each to a relevant specialist for a concise takeaway.'],
  // Keep the stored preset ID and type 26 so existing projects still resolve.
  ['checkup','Case study','Start with a specific problem. Show what someone tried, compare the before and after, and explain what others can learn. Flag gaps in the evidence instead of inventing results.','2'],
  ['founders','Founder story','Two friends explore a founder’s consequential decision, the turning point and the outcome.'],
  ['event','Behind the news','A storyteller and a curious friend trace an event in order and ask what caused it and whom it affects.'],
  ['scenes','Conversation in still scenes','Tell the story through full-frame still scenes. Keep the same speakers across locations. Cut between expressive reactions, wide views and details at natural pauses.'],
  ['commercial','Product commercial','Turn the brief into a short product film. Open on a distinctive detail, demonstrate one supported benefit in context and finish on the product. Keep its shape, materials and color consistent. Leave room for approved copy.'],
  ['silent','Silent comedy animation','No speech, narration or captions. Establish where the characters are. Show anticipation, one clear action and a pause for a reaction. Keep movement and silhouettes consistent across cuts.'],
].map(([key,title,body,version='1'])=>({id:'preset:'+key,title,body,version}))

// Existing type codes 0–12 are in saved cuts and templates. Append only.
// Keep the conversation rules identical in Start from template and Settings.
const preset = (key:string) => presets.find(p => p.id==='preset:'+key)!.body
export const extraTypes = [
  ['Paper cutout','Layer cut paper with visible edges and soft contact shadows. Move the layers at different depths.'],
  ['Watercolor','Use translucent washes on textured paper. Let pigment bloom at transitions while preserving silhouettes.'],
  ['Ink comic','Stage a high-contrast black ink panel with bold outlines. Use speed lines and decisive pose changes.'],
  ['Aerial landscape','Follow a natural leading line from a high wide angle. Reveal scale with one smooth aerial pass.'],
  ['Two-person conversation',preset('conversation')],
  ['Interview',preset('interview')],
  ['Roundtable',preset('roundtable')],
  ['Debate',preset('debate')],
  ['Book club',preset('bookclub')],
  ['Briefing',preset('briefing')],
  ['Explainer with a host',preset('explainer')],
  ['Q&A',preset('qa')],
  ['Daily desk',preset('desk')],
  ['Case study',preset('checkup')],
  ['Storytelling',preset('founders')+' For a different topic, follow its central character and turning point instead.'],
  ['Behind the news',preset('event')],
  ['Animated cutaway','Start with a still overview. Animate only the cutaway that reveals how the system works. Return to the assembled view.'],
  ['Product detail','Establish the product in a still. Animate only the mechanism in use. End on the visible result.'],
  ['Field report','Set up the location with still photographs. Save motion for the decisive event. Label reconstructions honestly.'],
  ['Step-by-step demo','Show ingredients and completed steps as stills. Use movement where a learner needs to see the technique.'],
  ['On-location dialogue',preset('scenes')],
  ['Visual essay','Pair one narrator with full-frame photographs. Let the viewpoint change as the argument develops.'],
  ['Illustrated story','Use a consistent illustrated world. Show one emotional beat per picture and let the narration lead each cut.'],
  ['Photo documentary','Use still photographs and specific observed details to reconstruct a sequence. Distinguish illustrative scenes from evidence.'],
]
const names = [
  'drawn','threeD','game','demo','explain','tutorial','documentary','cinematic',
  'stopMotion','social','abstract','commercial','paper','watercolor','comic','aerial',
  'conversation','interview','roundtable','debate','bookclub','briefing','explainer','qa','desk','checkup','founders','event',
  'cutaway','detail','field','howTo','scenes','essay','illustrated','photos',
]
const aiDescriptions = [
  'Hand-drawn characters and expressive poses.','Stylized characters with depth and tactile materials.',
  'Follow a player through an original game world.','Show a product in use and the result.',
  'Animate a process or a cause and effect.','Show a technique from a clear, steady angle.',
  'Observe real-world details with natural light.','Build a character arc through light, framing and movement.',
  'Miniature sets and deliberate frame-by-frame movement.','A fast opening action and a single satisfying payoff.',
  'Abstract shapes, color and rhythmic movement.','Show one product benefit and finish on a hero shot.',
]
export function styleCatalog(types:string[][]) {
  return names.map((id,index)=>{
    const type=index+1
    const production=type<=16?0:type<=28?1:type<=32?2:3
    const label=type===11?'Abstract animation':types[type][0]
    return {type,production,id,label,description:aiDescriptions[index]??types[type][1]}
  })
}
export type FilmStyle = ReturnType<typeof styleCatalog>[number]
export function styleMenu(styles:FilmStyle[], mode?:number) {
  const choices=styles.filter(s=>mode===undefined || mode===s.production)
  return 'For a new video choose one numeric "styleId" in the proposal JSON using the latest intent, source evidence, content, speaker roles and format. Follow that choice when planning. Include a short reason in summary. Never assume a commercial merely because a high-quality result is requested. '+
    ['AI footage throughout','Speaker cards, dialogue first','Stills with selected AI motion (set footage 1 for motion, -1 for still)','Full-frame stills, narration first'].map((group,i)=>{
      const list=choices.filter(s=>s.production===i)
      return list.length?group+' ['+list.map(s=>s.type+' '+s.label).join(', ')+']':''
    }).filter(Boolean).join('. ')
}
// Accept only a catalog entry. Never take renderer, model, cast or prices from a reply.
export function suggestedStyle(styles:FilmStyle[], id:unknown, mode?:number) {
  return styles.find(s=>s.type===id&&(mode===undefined||s.production===mode))
}
