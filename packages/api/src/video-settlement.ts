import type {Container} from '@azure/cosmos'
import type {VideoJob} from './videos.js'
import {credits,FAILED,HELD,RELEASED,SETTLED,SUCCEEDED} from './credits.js'
import {speechCost} from './video-voice.js'

// One action per job. A terminal task can finish the same settlement after a worker exit.
export async function settleRender(data:Container,job:VideoJob){
  const pay=credits(data,job.organizationId,job.ownedBy,job.solutionId)
  const paid=job.fresh.length||job.narration?.usd||job.keyframes?.length
  if(!paid)return true
  const invoice=await pay.read(job.actionId)
  if(!invoice||invoice.actorUserId!==job.ownedBy||invoice.ownerId!==job.id||invoice.ownerEntityName!=='VideoRender')return false
  if(invoice&&invoice.status!==SETTLED&&invoice.status!==RELEASED){
    if(invoice.status!==HELD)return false
    const cost=Number((job.cost??0).toFixed(6))
    const speech=job.narration
    const usage:import('./credits.js').Usage[]=[]
    if(cost){
      const seconds=Math.round(cost/job.rate)
      usage.push({service:9,model:job.model,gateway:2,calls:job.generatedCalls??Math.round(seconds/job.clipSeconds),seconds,usd:cost})
    }
    if(speech&&job.characters)usage.push({service:10,model:speech.model,gateway:2,calls:job.spoken,characters:job.characters,usd:speechCost(job.characters,speech.rate)})
    if(job.motionUsage?.usd)usage.push({service:1,gateway:2,...job.motionUsage,usd:Number(job.motionUsage.usd.toFixed(6))})
    const pictures=job.keyframeUsage
    if(job.keyframeModel&&pictures?.usd){
      // One line per picture model, and one for the bible's words.
      const byModel=pictures.byModel&&Object.keys(pictures.byModel).length?pictures.byModel:{[job.keyframeModel]:{usd:pictures.usd-(pictures.text?.usd??0)-(pictures.vision?.usd??0),images:pictures.images}}
      for(const [model,m] of Object.entries(byModel))if(m.usd>0)usage.push({service:4,model,gateway:2,images:m.images,usd:Number(m.usd.toFixed(6))})
      if(pictures.vision?.usd)usage.push({service:1,gateway:2,...pictures.vision,usd:Number(pictures.vision.usd.toFixed(6))})
      if(pictures.text?.usd)usage.push({service:1,model:pictures.text.model,gateway:2,calls:1,usd:Number(pictures.text.usd.toFixed(6))})
    }
    if(usage.length){
      const charge=await pay.settle(job.actionId,usage,job.error?FAILED:SUCCEEDED)
      if('status' in charge)throw Error('Settlement pending')
    }else {
      await pay.release(job.actionId)
      if((await pay.read(job.actionId))?.status!==RELEASED)throw Error('Release pending')
    }
  }
  return true
}

export const renderResult=(job:VideoJob)=>job.error?-1:job.stage==='voice'||job.stage==='picture'||job.stage==='keyframes'||job.motionIssues?.length&&!job.motionAcceptedAt?4:1
