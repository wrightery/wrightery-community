import { randomUUID } from 'node:crypto'
import { BlobSASPermissions, BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob'
import { QueueClient, StorageSharedKeyCredential as QueueCredential } from '@azure/storage-queue'

// Both environments require a worker that validates the cast and reuses reviewed audio.
export function videoTaskContract(jobId:string) {
  return {typeVersion:3,input:{jobId,renderContract:3}}
}

export function sourceStorage(env: Partial<NodeJS.ProcessEnv>) {
  const { STORAGE_URI: uri, STORAGE_KEY: key, STORAGE_PRIVATE_CONTAINER: container, WRIGHTERY_PROFILE: profile } = env
  if (!uri && !key && !container) return
  const account = /^https:\/\/([a-z0-9]+)\.blob\.core\.windows\.net\/?$/.exec(uri ?? '')?.[1]
  if (!uri || !key || !container || !account || !(profile === 'development' && account.endsWith('dev') ||
    profile === 'production' && env.NODE_ENV === 'production' && account.endsWith('prod')))
    throw Error('Invalid private source storage settings')
  const blobs = new BlobServiceClient(uri, new StorageSharedKeyCredential(account,key)).getContainerClient(container)
  const queueName = env.TASK_REQUEST_QUEUE_NAME || 'worker-task-requests'
  if (!/^[a-z0-9-]{3,63}$/.test(queueName)) throw Error('Invalid worker queue name')
  const queue = /^(1|true)$/i.test(env.RAG_ENABLED ?? '') ? new QueueClient(
    `https://${account}.queue.core.windows.net/${queueName}`,new QueueCredential(account,key)) : undefined
  const socialQueue = env.SOCIAL_SEARCH_ENABLED === '1' ? queue ?? new QueueClient(
    `https://${account}.queue.core.windows.net/${queueName}`,new QueueCredential(account,key)) : undefined
  const renders = env.AGENT_VISUALS_ENABLED === '1' || env.VIDEO_RENDER_ENABLED === '1' || env.VIDEO_RECORDING_ENABLED === '1' ? queue ?? new QueueClient(
    `https://${account}.queue.core.windows.net/${queueName}`,new QueueCredential(account,key)) : undefined
  return {
    ...(renders && env.VIDEO_RECORDING_ENABLED === '1' ? {recordings:{
      async queue(jobId:string,organizationId:string,createdBy:string){
        const task={schemaVersion:1,id:randomUUID(),entityName:'TaskRequest',organizationId,createdBy,
          createdAt:new Date().toISOString(),type:'http.video.recording',typeVersion:1,input:{jobId}}
        await renders.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'),{abortSignal:AbortSignal.timeout(8000)})
      },
      async createUrl(path:string){
        return blobs.getBlockBlobClient(path).generateSasUrl({permissions:BlobSASPermissions.parse('c'),
          expiresOn:new Date(Date.now()+900000)})
      },
      async size(path:string){
        try{return (await blobs.getBlobClient(path).getProperties()).contentLength}
        catch(e){if((e as {statusCode:number}).statusCode!==404)throw e}
      },
      async download(path:string,file:string,length:number,signal:AbortSignal){
        await blobs.getBlobClient(path).downloadToFile(file,0,length,{abortSignal:signal})
      }
    }}:{}),
    ...(renders && env.AGENT_VISUALS_ENABLED === '1' ? {visual: async (jobId:string, organizationId:string, createdBy:string) => {
      const task = {schemaVersion:1,id:randomUUID(),entityName:'TaskRequest',organizationId,createdBy,
        createdAt:new Date().toISOString(),type:'http.agent.visual',typeVersion:1,input:{jobId}}
      await renders.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'),{abortSignal:AbortSignal.timeout(8000)})
    }} : {}),
    ...(renders && env.VIDEO_RENDER_ENABLED === '1' && (profile==='development'||env.VIDEO_ANIMATION_ENABLED==='1') ? {
      async animation(jobId:string,workId:string,organizationId:string,createdBy:string){
        const task={schemaVersion:1,id:jobId,entityName:'TaskRequest',organizationId,createdBy,
          createdAt:new Date().toISOString(),type:'http.video.animation',typeVersion:1,input:{jobId,workId}}
        await renders.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'),{abortSignal:AbortSignal.timeout(8000)})
      }
    }:{}),
    ...(renders && env.VIDEO_RENDER_ENABLED === '1' ? {motionChecks:profile==='development'||env.VIDEO_MOTION_REVIEW_ENABLED==='1',guardDevRenders:profile==='development',render: async (jobId:string, organizationId:string, createdBy:string, id:string=randomUUID()) => {
      const task = {schemaVersion:1,id,entityName:'TaskRequest',organizationId,createdBy,
        createdAt:new Date().toISOString(),type:'http.video.render',...videoTaskContract(jobId)}
      await renders.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'),{abortSignal:AbortSignal.timeout(8000)})
    }} : {}),
    ...(socialQueue ? { social: (async (id: string, organizationId: string, createdBy: string) => {
      const task = { schemaVersion: 1, id: randomUUID(), entityName: 'TaskRequest', organizationId, createdBy,
        createdAt: new Date().toISOString(), type: 'http.social.topic', typeVersion: 1, input: { jobId: id } }
      await socialQueue.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'), { abortSignal: AbortSignal.timeout(8000) })
    }) } : {}),
    indexing: !!queue,
    // Enable only after the worker has the URL resolver and its own provider credentials.
    video: queue && env.VIDEO_DNA_ENABLED === '1' ? async (id:string, organizationId:string, userId:string, sourceId:string, documentId:string, indexTaskId:string) => {
      const task = { schemaVersion:1, id, entityName:'TaskRequest', organizationId, createdAt:new Date().toISOString(),
        createdBy:userId, type:'rag.video.dna', typeVersion:1, input:{ sourceId,userId,documentId,indexTaskId } }
      await queue.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'), { abortSignal:AbortSignal.timeout(8000) })
    } : undefined,
    // A reference video's pictures for the Video that asked (Gary, 2026-12-30). Same worker and switch as its DNA.
    frames: queue && env.VIDEO_DNA_ENABLED === '1' ? async (id:string, organizationId:string, userId:string, sourceId:string, ownerId:string) => {
      const task = { schemaVersion:1, id, entityName:'TaskRequest', organizationId, createdAt:new Date().toISOString(),
        createdBy:userId, type:'rag.video.frames', typeVersion:1, input:{ sourceId,userId,ownerEntityName:'Video',ownerId } }
      await queue.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'), { abortSignal:AbortSignal.timeout(8000) })
    } : undefined,
    /** Deletes every file under a folder: a record's own files when the record goes. */
    async removePrefix(prefix: string) {
      if (!prefix.endsWith('/') || prefix.split('/').length < 4) throw Error('Refusing to delete a broad folder')
      for await (const blob of blobs.listBlobsFlat({ prefix })) await blobs.getBlobClient(blob.name).deleteIfExists()
    },
    async putVideo(path:string, file:string, signal:AbortSignal) {
      await blobs.getBlockBlobClient(path).uploadFile(file,{abortSignal:signal,conditions:{ifNoneMatch:'*'},
        blobHTTPHeaders:{blobContentType:'video/mp4'}})
    },
    async takeInfo(path:string){
      try{
        const p=await blobs.getBlobClient(path).getProperties({abortSignal:AbortSignal.timeout(5000)})
        return {size:p.contentLength,rate:p.metadata?.rate,digest:p.metadata?.digest}
      }catch(e){if((e as {statusCode?:number}).statusCode!==404)throw e}
    },
    async put(path: string, bytes: Buffer, metadata?:Record<string,string>) {
      await blobs.getBlockBlobClient(path).uploadData(bytes, { metadata, conditions: { ifNoneMatch: '*' }, ...(path.endsWith('.m4a')?{blobHTTPHeaders:{blobContentType:'audio/mp4'}}:path.endsWith('.mp4')?{blobHTTPHeaders:{blobContentType:'video/mp4'}}:{}) })
    },
    async read(path: string, limit?: number, offset = 0) {
      try {
        const response = await blobs.getBlobClient(path).download(offset,limit)
        const chunks = []
        for await (const part of response.readableStreamBody!) chunks.push(Buffer.from(part))
        return Buffer.concat(chunks)
      } catch (e) {
        if (![404,416].includes((e as { statusCode: number }).statusCode)) throw e
      }
    },
    async remove(path: string) {
      await blobs.getBlobClient(path).deleteIfExists()
    },
    /** A read-only address for one private file, valid for `seconds`. */
    async readUrl(path: string, seconds: number) {
      return blobs.getBlobClient(path).generateSasUrl({ permissions: BlobSASPermissions.parse('r'),
        expiresOn: new Date(Date.now() + seconds * 1000) })
    },
    async index(id: string, organizationId: string, userId: string, ownerId: string, documentId: string) {
      if (!queue) throw Error('Indexing unavailable')
      const task = { schemaVersion: 1, id, entityName: 'TaskRequest', organizationId,
        createdAt: new Date().toISOString(), createdBy: userId, type: 'rag.document.index', typeVersion: 1,
        input: { organizationId, userId, ownerEntityName: 'Source', ownerId, documentId } }
      await queue.sendMessage(Buffer.from(JSON.stringify(task)).toString('base64'), { abortSignal: AbortSignal.timeout(8000) })
    },
  }
}
