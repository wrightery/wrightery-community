import type { SocialStore } from './chat-invitations.js'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, empty, invalid, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

type About = { ownerEntityName?: string; ownerId?: string }
type Key = { id: string; partitionKey: string; organizationId: string; userId: string; solutionId: string
  entityName: string; _etag: string }
type Chat = Key & About & {
  chatId: string; title: string; titleSource: number; updatedAt: string; createdAt: string
  messages: Record<string, unknown>[]; participants?: string[]; inviteHintClosed?: number
}
// Appearance (API 05 pick lists): mode 0 system, 1 light, -1 dark; background 0 Gray (the default) to 22.
type Appearance = { mode: number; background: number }
type Choices = { defaultTeam?: string[]; defaultFriends?: string[]; navMode?: number; chatSide?: number; appearance?: Appearance }
const BACKGROUNDS = 23
// `opened`: the conversation shared with them that they opened last (a friend's, so it has no `openedAt` of theirs).
type Preferences = Key & { settings: Choices; opened?: { chatId: string; at: string } }
const validMember = (s: unknown): s is string => typeof s === 'string' && /^[\w-]{1,80}$/.test(s)

function about(name: unknown, id: unknown): About | undefined {
  if (name == null && id == null) return {}
  if (typeof name === 'string' && /^[A-Z][A-Za-z0-9]{1,39}$/.test(name) && validMember(id))
    return { ownerEntityName: name, ownerId: id }
}

function summary(row: Chat) {
  const { chatId: id, title, updatedAt, ownerEntityName, ownerId } = row
  return { id, title, updatedAt, ownerEntityName, ownerId }
}
function project(row: Chat) {
  return { ...summary(row), titleSource: row.titleSource === 1 ? 'manual' : row.titleSource === 2 ? 'auto' : 'default', messages: row.messages,
    participants: row.participants, inviteHintClosed: row.inviteHintClosed === 1 || undefined }
}

function appearanceOf(value: unknown): Appearance | undefined {
  if (!objectWith(value,['mode','background'])) return
  const { mode, background } = value
  if (typeof mode !== 'number' || ![0,1,-1].includes(mode)) return
  if (typeof background !== 'number' || !Number.isInteger(background) || background < 0 || background >= BACKGROUNDS) return
  return { mode, background }
}

function settingsChange(current: Choices, input: unknown) {
  if (!objectWith(input,['defaultTeam','defaultFriends','navMode','chatSide','appearance'])) return
  const result = { ...current }
  for (const key of ['defaultTeam','defaultFriends','navMode','chatSide','appearance'] as const) {
    if (!(key in input)) continue
    const value = input[key]
    if (value === null) delete result[key]
    else if (key === 'appearance') {
      const appearance = appearanceOf(value)
      if (!appearance) return
      result.appearance = appearance
    } else if (key === 'defaultTeam' || key === 'defaultFriends') {
      if (!Array.isArray(value) || value.length > 20 || !value.every(validMember)) return
      result[key] = [...new Set(value)]
    } else {
      if (typeof value !== 'number' || ![-1,1].includes(value)) return
      result[key] = value
    }
  }
  return result
}

// The caller supplies a verified application and current membership, never a namespace from the URL. `social`: the
// application's invitations (chat-invitations.ts), for a friend's save and a shared chat they open; none, neither.
export function conversations(db: Database, org: string, userId: string, solutionId: string, social?: SocialStore) {
  const base = { partitionKey: org, organizationId: org, userId, solutionId }
  const matches = (row: Key, id: string, type: string) => row.id === id && row.entityName === type &&
    row.partitionKey === org && row.organizationId === org && row.userId === userId &&
    row.solutionId === solutionId && !('garbageBinAt' in row)
  const identity = (id: string) => solutionId + '-chat-' + id
  const owned = (row: Chat, chatId: string) =>
    matches(row,identity(chatId),'MemberChat') && row.chatId === chatId
  async function read(chatId: string) {
    const { resource } = await db.data.item(identity(chatId),org).read<Chat>()
    return resource && owned(resource,chatId) ? resource : undefined
  }
  async function remember(row: Chat) {
    if (!row.ownerId) await db.data.item(row.id,org).patch([
      { op: 'set', path: '/openedAt', value: new Date().toISOString() },
    ],condition(row))
  }
  async function list(params: URLSearchParams) {
    const scope = about(params.get('ownerEntityName'),params.get('ownerId'))
    if (!scope) return json({ error: 'invalid-owner' },400)
    const { resources } = await db.data.items.query<Chat & { openedAt?: string }>({
      query: `SELECT TOP 300 c.id,c.partitionKey,c.organizationId,c.solutionId,c.entityName,c.userId,
        c.chatId,c.title,c.updatedAt,c.ownerEntityName,c.ownerId,c.openedAt FROM c
        WHERE c.entityName = 'MemberChat' AND c.organizationId = @org AND c.solutionId = @app
        AND c.userId = @user AND NOT IS_DEFINED(c.garbageBinAt) ORDER BY c.updatedAt DESC`,
      parameters: [{ name: '@org', value: org }, { name: '@app', value: solutionId }, { name: '@user', value: userId }],
    }, { partitionKey: org }).fetchAll()
    const generic = !scope.ownerId && params.get('owned') !== 'true'
    const rows = resources.filter(row => owned(row,row.chatId) && (scope.ownerId
      ? row.ownerId === scope.ownerId && row.ownerEntityName === scope.ownerEntityName
      : generic ? !row.ownerId : !!row.ownerId))
    let latest = rows[0]
    if (generic) for (const row of rows) {
      if ((row.openedAt ?? row.updatedAt) > (latest.openedAt ?? latest.updatedAt)) latest = row
    }
    // A shared conversation opened after their own latest is the one to open; the application reads it from its owner.
    const opened = generic ? (await preferencesRow())?.opened : undefined
    const shared = opened && (!latest || opened.at > (latest.openedAt ?? latest.updatedAt)) ? opened.chatId : undefined
    const detail = params.get('latest') === 'true'
    const full = detail && latest && !shared ? await read(latest.chatId) : undefined
    return json({ chats: rows.map(summary), latestChatId: shared ?? latest?.chatId ?? null,
      ...(detail ? { latest: full ? project(full) : null } : {}) })
  }
  async function preferencesRow() {
    const id = identity('settings-' + userId)
    const { resource: row } = await db.data.item(id,org).read<Preferences>()
    return row && matches(row,id,'MemberChatSettings') ? row : undefined
  }
  /** Remembers a conversation shared with them as the one they opened last, in their settings record. */
  async function rememberShared(chatId: string) {
    const id = identity('settings-' + userId)
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await preferencesRow()
      const opened = { chatId, at: new Date().toISOString() }
      try {
        if (row) await db.data.item(id,org).replace({ ...row, opened },condition(row))
        else await db.data.items.create({ ...base, id, entityName: 'MemberChatSettings', settings: {}, opened })
        return
      } catch (error) { if (![409,412].includes((error as { code?: number }).code ?? 0)) throw error }
    }
    throw Error('Chat settings kept changing')
  }
  async function preferences(request: Request) {
    const id = identity('settings-' + userId)
    const item = db.data.item(id,org)
    const { resource: row } = await item.read<Preferences>()
    if (row && !matches(row,id,'MemberChatSettings')) return missing()
    if (request.method === 'GET') return json({ settings: row?.settings ?? {} })
    if (request.method !== 'PATCH') return allowed('GET, PATCH')
    const settings = settingsChange(row?.settings ?? {},await request.json().catch(() => null))
    if (!settings) return badBody()
    const doc = { ...base, id, entityName: 'MemberChatSettings', settings }
    if (row) await item.replace(doc,condition(row))
    else await db.data.items.create(doc)
    return json({ settings })
  }
  /**
   * A friend's save of the owner's conversation (this member's): `friendId` must have joined it through one of its
   * invitations. Never creates one; `ifUpdatedAt` (the chat's `updatedAt` as the application read it) answers 409
   * `changed` when someone saved it since. Their title, messages and team are written; it stays where it was in the
   * owner's list.
   */
  async function saveShared(req: Request, chatId: string) {
    if (!uuidPattern.test(chatId) || !social) return missing()
    const body = await req.json().catch(() => null)
    if (!objectWith(body,['title','titleSource','messages','participants','ifUpdatedAt','friendId','ownerEntityName','ownerId']) ||
        typeof body.title !== 'string' || !body.title.trim() || typeof body.friendId !== 'string' ||
        !uuidPattern.test(body.friendId) || !Array.isArray(body.messages) || body.messages.length > 1000 ||
        body.messages.some((m: unknown) => !m || typeof m !== 'object' || Array.isArray(m)) ||
        (body.ifUpdatedAt !== undefined && typeof body.ifUpdatedAt !== 'string')) return badBody()
    const friendId = body.friendId.toLowerCase()
    const invited = (await social.sharedWith(friendId)).some(invite => invite.chatId === chatId && invite.inviterUserId === userId)
    if (!invited) return missing()
    const id = identity(chatId)
    const item = db.data.item(id,org)
    const { resource: row } = await item.read<Chat>()
    if (!row || !owned(row,chatId)) return missing()
    if (body.ifUpdatedAt !== undefined && body.ifUpdatedAt !== row.updatedAt) return json({ error: 'changed' },409)
    const messages = body.messages.filter((m: Record<string, unknown>) => !m.system).slice(-400)
    if (Buffer.byteLength(JSON.stringify(messages)) > 1500000) return json({ error: 'too-big' },413)
    const participants = Array.isArray(body.participants) ? [...new Set(body.participants.filter(validMember))].slice(0,20) : row.participants
    const next = { ...row, title: body.title.trim().slice(0,120), messages, participants, updatedAt: new Date().toISOString(),
      titleSource: body.titleSource === 'manual' ? 1 : body.titleSource === 'auto' ? 2 : 0 }
    try {
      const { resource } = await item.replace(next,condition(row))
      return json({ chat: project(resource as unknown as Chat) })
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' },409)
      throw error
    }
  }
  return async (req: Request, route: string, chatId?: string) => {
    const params = new URL(req.url).searchParams
    const { method } = req
    if (params.has('shared')) return params.get('shared') === 'true' && params.size === 1 && method === 'PUT' && chatId
      ? saveShared(req,chatId) : missing()
    if (route === 'chat-settings') return chatId ? missing() : preferences(req)
    if (!chatId) return method === 'GET' ? list(params) : allowed('GET')
    if (chatId === 'latest') {
      if (method !== 'PUT') return allowed('PUT')
      const body = await req.json().catch(() => null)
      if (typeof body?.chatId !== 'string' || !uuidPattern.test(body.chatId)) return badBody()
      const row = await read(body.chatId)
      if (row) {
        await remember(row)
        return empty()
      }
      // A conversation shared with them: remembered on their side, never on its owner's record.
      if (!social || !(await social.sharedWith(userId)).some(invite => invite.chatId === body.chatId)) return missing()
      await rememberShared(body.chatId)
      return empty()
    }
    if (!uuidPattern.test(chatId)) return missing()
    const id = identity(chatId)
    const item = db.data.item(id,org)
    const { resource: row } = await item.read<Chat>()
    if (row && !owned(row,chatId)) return method === 'PUT' ? json({ error: 'forbidden' },403) : missing()
    if (!row && method !== 'PUT') return missing()
    if (method === 'GET' && row) {
      if (params.get('remember') === 'true') await remember(row)
      return json({ chat: project(row) })
    }
    if (method === 'DELETE' && row) {
      await item.delete(condition(row))
      return empty()
    }
    if (method !== 'PUT' && method !== 'PATCH') return allowed('GET, PUT, PATCH, DELETE')
    const body = await req.json().catch(() => null)
    if (typeof body?.title !== 'string' || !body.title.trim()) return badBody()
    const title = body.title.trim().slice(0,120)
    const now = new Date().toISOString()
    if (method === 'PATCH' && row) {
      if (!objectWith(body,['title'])) return invalid()
      const next = { ...row, title, titleSource: 1, updatedAt: now }
      await item.replace(next,condition(row))
      return json({ chat: project(next) })
    }
    const owner = about(body.ownerEntityName,body.ownerId)
    if (!owner || !Array.isArray(body.messages) || body.messages.length > 1000 ||
        body.messages.some((m: unknown) => !m || typeof m !== 'object' || Array.isArray(m))) return badBody()
    const messages = body.messages.filter((m: Record<string, unknown>) => !m.system).slice(-400)
    if (Buffer.byteLength(JSON.stringify(messages)) > 1500000) return json({ error: 'too-big' },413)
    const participants = Array.isArray(body.participants)
      ? [...new Set(body.participants.filter(validMember))].slice(0,20) : row?.participants
    const link = row?.ownerId ? { ownerId: row.ownerId, ownerEntityName: row.ownerEntityName } : owner
    const doc = { ...base, id, chatId, entityName: 'MemberChat', ...link, messages, participants,
      createdAt: row?.createdAt ?? now, updatedAt: now, openedAt: now, title,
      titleSource: body.titleSource === 'manual' ? 1 : body.titleSource === 'auto' ? 2 : 0,
      inviteHintClosed: body.inviteHintClosed === true ? 1 : row?.inviteHintClosed }
    const result = row ? await item.replace(doc,condition(row)) : await db.data.items.create(doc)
    if (!result.resource) throw Error('Missing saved chat')
    return json({ chat: project(result.resource as Chat) })
  }
}
