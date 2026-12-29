import { createHash, randomUUID } from 'node:crypto'
import { owns, uuidPattern } from './credentials.js'
import { capped } from './capped.js'
import { allowed, condition, empty, headers, json, missing } from './responses.js'
import type { Database } from './store.js'

const maxBytes = 4 * 1024 * 1024
type Member = { id: string; entityName: string; entityType?: string; ownedBy?: string; createdBy?: string
  partitionKey: string; organizationId: string; solutionId?: string; pending?: boolean; garbageBinAt?: string }
type Sample = { id: string; entityName: string; memberId: string; organizationId: string; partitionKey: string
  ownedBy: string; createdBy: string; createdAt: string; solutionId?: string; fileId: string; _etag: string }

// Accept audio containers only. Never trust a supplied filename or reflect an arbitrary content type.
function audioType(data: Buffer) {
  if (data.length < 16) return
  const head = data.toString('latin1', 0, 4096)
  if (head.startsWith('RIFF') && head.slice(8,12) === 'WAVE') return 'audio/wav'
  if (head.startsWith('OggS') && /OpusHead|vorbis/.test(head)) return 'audio/ogg'
  if (data.readUInt32BE(0) === 0x1a45dfa3 && head.includes('webm') && /A_OPUS|A_VORBIS/.test(head)) return 'audio/webm'
  if (head.slice(4,8) === 'ftyp' && /M4A |isom|mp4[12]|iso[56]/.test(head.slice(8,64))) return 'audio/mp4'
  if (head.startsWith('ID3') || data[0] === 255 && (data[1] & 0xe6) === 0xe2) return 'audio/mpeg'
}

export function memberAudio(db: Database, org: string, user: string, solutionId?: string) {
  return async (request: Request, memberId: string) => {
    if (!uuidPattern.test(memberId)) return missing()
    const { resource: member } = await db.data.item(memberId, org).read<Member>()
    if (!member || member.id !== memberId || member.partitionKey !== org || member.organizationId !== org ||
      'garbageBinAt' in member || member.pending || (member.solutionId && member.solutionId !== solutionId)) return missing()
    const kind = member.entityName === 'Member' ? member.entityType : member.entityName
    if (kind === 'User' ? user !== memberId : (kind !== 'Agent' && kind !== 'Human') || !owns(member, user)) return missing()
    const storage = db.sourceFiles
    const unavailable = () => json({ error: 'storage-unavailable' }, 503)
    if (!storage) return unavailable()
    const id = 'member-audio-' + memberId
    const item = db.data.item(id, org)
    const { resource: old } = await item.read<Sample>()
    if (old && (old.id !== id || old.partitionKey !== org || old.organizationId !== org ||
      old.entityName !== 'MemberAudioSample' || old.memberId !== memberId || old.solutionId !== solutionId ||
      old.ownedBy !== user || !uuidPattern.test(old.fileId))) return missing()

    const path = (fileId: string) => org + '/member-audio/' + memberId + '/' + fileId
    const remove = async (fileId: string) => {
      try { await storage.remove(path(fileId)) }
      catch { console.warn('Private member audio cleanup failed', fileId) }
    }
    const conflict = () => json({ error: 'changed' }, 409)
    if (request.method === 'GET') {
      if (!old) return empty()
      const bytes = await storage.read(path(old.fileId), maxBytes + 1)
      const type = bytes && audioType(bytes)
      if (!type || !bytes || bytes.length > maxBytes) return unavailable()
      return new Response(new Uint8Array(bytes), { headers: { ...headers,
        'Content-Type': type, 'X-Content-Type-Options': 'nosniff' } })
    }
    if (request.method === 'DELETE') {
      if (!old) return empty()
      try { await item.delete(condition(old)) }
      catch (e) { if ([404,412].includes((e as {code:number}).code)) return conflict(); throw e }
      await remove(old.fileId)
      return empty()
    }
    if (request.method !== 'PUT') return allowed('GET, PUT, DELETE')
    const tooLarge = () => json({ error: 'too-large' }, 413)
    if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge()
    const bytes = await capped(request, maxBytes)
    if (!bytes) return tooLarge()
    const buffer = Buffer.from(bytes)
    const type = audioType(buffer)
    const declared = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (!type || !declared || ({ 'audio/x-wav':'audio/wav', 'audio/x-m4a':'audio/mp4',
      'audio/mp3':'audio/mpeg' } as Record<string,string>)[declared] !== type && declared !== type)
      return json({ error: 'invalid-audio' }, 415)
    const fileId = randomUUID(), now = new Date().toISOString()
    const row = { id, organizationId: org, partitionKey: org, entityName: 'MemberAudioSample', memberId, fileId, digest: createHash('sha256').update(buffer).digest('hex'),
      ...(solutionId ? { solutionId } : {}), createdBy: old?.createdBy ?? user, ownedBy: user,
      createdAt: old?.createdAt ?? now, modifiedBy: user, updatedBy: user, updatedAt: now }
    // Immutable private blobs let concurrent saves race only on the small, conditional metadata write.
    await storage.put(path(fileId), buffer)
    try {
      if (old) await item.replace(row, condition(old))
      else await db.data.items.create(row)
    } catch (e) {
      if ([404,409,412].includes((e as {code:number}).code)) { await remove(fileId); return conflict() }
      // A timed-out write might have committed. Never delete a possibly live blob.
      throw e
    }
    if (old) await remove(old.fileId)
    return empty()
  }
}
