import type { JSONValue } from '@azure/cosmos'
import { randomUUID } from 'node:crypto'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, invalid, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

/**
 * Sharing a conversation (Studio API 05, "Share a conversation"): invitations and friends, kept in the application's
 * social space, the one partition every member of the application reaches whichever organization they are in. In
 * Community that is the organization itself; in Premium it is the application's own organization. A chat stays in its
 * owner's organization (chats.ts): a friend reads it there through the application, after it checks they joined.
 */

// Invitation status (API 05 pick lists). The chat client reads the labels on the wire.
export const SENT = 1, OPENED = 2, JOINED = 3, FAILED = -1
const LABEL: Record<number, string> = { [SENT]: 'Sent', [OPENED]: 'Opened', [JOINED]: 'Joined', [FAILED]: 'Failed' }
const FRIENDS_ADD_MAX = 10
const EMAILS_MAX = 10

/** A member of the application as their user record says now. */
export type Member = { organizationId: string; userId: string; email: string; name: string; handle: string; photo: string }
type Person = { name?: string; handle?: string; photo?: string }
type Invite = {
  id: string; partitionKey: string; organizationId: string; entityName: string; solutionId: string; _etag: string
  chatId: string; chatTitle: string; status: number; email: string; subject: string
  inviterUserId: string; inviterOrganizationId: string; inviterName: string
  inviterEmail?: string; inviterHandle?: string; inviterPhoto?: string
  openCount?: number; sentAt?: string; error?: string; openedAt?: string; noticedAt?: string
  joinedAt?: string; joinedUserId?: string; joinedOrganizationId?: string
  joinedEmail?: string; joinedName?: string; joinedHandle?: string; joinedPhoto?: string
  added?: number; createdAt: string; updatedAt: string; createdBy?: string; updatedBy?: string
}
type FriendsRow = { id: string; partitionKey: string; organizationId: string; entityName: string; solutionId: string
  _etag: string; userId: string; friends: { userId: string; since: string }[]; createdAt: string; updatedAt: string }

const WIRE = ['id', 'chatId', 'chatTitle', 'email', 'subject', 'inviterUserId', 'inviterOrganizationId', 'inviterName',
  'inviterEmail', 'inviterHandle', 'inviterPhoto', 'sentAt', 'error', 'openedAt', 'joinedAt', 'joinedUserId',
  'joinedEmail', 'joinedName', 'joinedHandle', 'joinedPhoto', 'noticedAt', 'createdAt', 'updatedAt'] as const
/** An invitation as the API answers it: the labels the chat client reads, and none of the storage fields. */
function wire(row: Invite) {
  const out: Record<string, unknown> = { status: LABEL[row.status], openCount: row.openCount ?? 0 }
  for (const key of WIRE) if (row[key] !== undefined) out[key] = row[key]
  if (row.added === 1) out.added = true
  return out
}
const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length <= max
const plausible = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
const handleOf = (value?: string) => value?.trim().replace(/^@+/, '').slice(0, 40) || undefined

/** What an invitation shows about someone: their own words when given, else their user record's. */
function personOf(input: unknown, member: Member): Person | undefined {
  if (input === undefined) return { name: member.name, handle: member.handle, photo: member.photo }
  if (!objectWith(input, ['name', 'handle', 'photo']) || !['name', 'handle', 'photo'].every(k =>
    input[k] === undefined || text(input[k], k === 'name' ? 200 : k === 'handle' ? 40 : 2048))) return
  const { name, handle, photo } = input as Person
  return { name: name?.trim() || member.name, handle: handleOf(handle) ?? member.handle, photo: photo?.trim() || member.photo }
}

export type SocialStore = ReturnType<typeof socialStore>

/** The application's invitations and friends in its social space (`space`), stamped with its solution. */
export function socialStore(db: Database, space: string, solutionId: string, actor: string) {
  const now = () => new Date().toISOString()
  const ours = (row: { entityName?: string; partitionKey?: string; organizationId?: string; solutionId?: string } | undefined, name: string) =>
    !!row && row.entityName === name && row.partitionKey === space && row.organizationId === space &&
    row.solutionId === solutionId && !('garbageBinAt' in row)
  async function query(where: string, parameters: { name: string; value: JSONValue }[], order: 'ASC' | 'DESC') {
    const { resources } = await db.data.items.query<Invite>({
      query: `SELECT * FROM c WHERE c.entityName = 'MemberChatInvitation' AND c.partitionKey = @space
        AND c.organizationId = @space AND c.solutionId = @app AND NOT IS_DEFINED(c.garbageBinAt) AND ${where}
        ORDER BY c.createdAt ${order}`,
      parameters: [{ name: '@space', value: space }, { name: '@app', value: solutionId }, ...parameters],
    }, { partitionKey: space }).fetchAll()
    return resources.filter(row => ours(row, 'MemberChatInvitation'))
  }
  async function read(id: string) {
    if (!uuidPattern.test(id)) return
    const { resource } = await db.data.item(id.toLowerCase(), space).read<Invite>()
    return ours(resource, 'MemberChatInvitation') ? resource : undefined
  }
  /** Read, change and write only if nobody wrote it in between, five tries. `change` answers the next row or `undefined` to leave it. */
  async function update(id: string, change: (row: Invite) => Invite | undefined | string): Promise<Invite | string | undefined> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await read(id)
      if (!row) return
      const next = change(row)
      if (typeof next === 'string') return next
      if (!next) return row
      try {
        const { resource } = await db.data.item(row.id, space).replace({ ...next, updatedAt: now(), updatedBy: actor }, condition(row))
        return resource as unknown as Invite
      } catch (error) { if ((error as { code?: number }).code !== 412) throw error }
    }
    throw Error('Invitation kept changing')
  }
  async function create(fields: Omit<Invite, 'id' | 'partitionKey' | 'organizationId' | 'entityName' | 'solutionId' | '_etag' | 'createdAt' | 'updatedAt'>) {
    const at = now()
    const { resource } = await db.data.items.create({ ...fields, id: randomUUID(), partitionKey: space, organizationId: space,
      entityName: 'MemberChatInvitation', solutionId, createdAt: at, updatedAt: at, createdBy: actor, updatedBy: actor })
    return resource as unknown as Invite
  }

  /** The invitations an owner sent to one of their chats that didn't fail (oldest first), and who joined, in order. */
  async function chatInvitations(owner: { organizationId: string; userId: string }, chatId: string) {
    const rows = await query('c.chatId = @chat AND c.inviterUserId = @user AND c.inviterOrganizationId = @org AND c.status > 0',
      [{ name: '@chat', value: chatId }, { name: '@user', value: owner.userId }, { name: '@org', value: owner.organizationId }], 'ASC')
    const joined = rows.filter(row => row.status === JOINED).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    return { invitations: rows.map(wire), hasInvited: rows.length > 0,
      joinedPeople: [...new Set(joined.flatMap(row => row.joinedUserId ? [row.joinedUserId] : []))] }
  }
  /** The conversations someone joined, one per chat (its newest invitation), newest first. */
  async function sharedWith(userId: string) {
    const rows = await query('c.joinedUserId = @user AND c.inviterUserId != @user AND c.status = 3', [{ name: '@user', value: userId }], 'DESC')
    const latest = new Map<string, Invite>()
    for (const row of rows) if (!latest.has(row.chatId)) latest.set(row.chatId, row)
    return [...latest.values()]
  }
  /** Invitations for this person: to their address or joined by them, not theirs, not failed, nobody else's yet. Newest first. */
  async function invitationsFor(member: Member) {
    const rows = await query('c.status > 0 AND c.inviterUserId != @user AND (c.email = @email OR c.joinedUserId = @user)',
      [{ name: '@user', value: member.userId }, { name: '@email', value: member.email.toLowerCase() }], 'DESC')
    return rows.filter(row => !row.joinedUserId || row.joinedUserId === member.userId)
  }

  async function readFriends(userId: string) {
    const { resource } = await db.data.item(`${solutionId}-friends-${userId}`, space).read<FriendsRow>()
    return ours(resource, 'MemberFriends') && resource!.userId === userId ? resource : undefined
  }
  const friendsOf = async (userId: string) => (await readFriends(userId))?.friends ?? []
  /** `a` lists `b` as a friend (since `since`), once: a repeat keeps the first `since`. */
  async function befriend(a: string, b: string, since: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await readFriends(a)
      if (row?.friends.some(friend => friend.userId === b)) return
      const at = now()
      try {
        if (row) await db.data.item(row.id, space).replace({ ...row, friends: [...row.friends, { userId: b, since }],
          updatedAt: at, updatedBy: actor }, condition(row))
        else await db.data.items.create({ id: `${solutionId}-friends-${a}`, partitionKey: space, organizationId: space,
          entityName: 'MemberFriends', solutionId, userId: a, friends: [{ userId: b, since }], createdAt: at, updatedAt: at,
          createdBy: actor, updatedBy: actor })
        return
      } catch (error) { if (![409, 412].includes((error as { code?: number }).code ?? 0)) throw error }
    }
    throw Error('Friends kept changing')
  }
  /** Two people become each other's friends; never oneself. */
  async function connect(a: string, b: string, since: string) {
    if (a === b) return
    await Promise.all([befriend(a, b, since), befriend(b, a, since)])
  }

  /** The first account to join keeps the invitation; joining again only refreshes how the others see them. */
  async function join(id: string, member: Member, person: Person) {
    let first = false
    const result = await update(id, row => {
      if (row.status === FAILED) return 'not-active'
      const invited = row.joinedUserId === member.userId ||
        (!row.joinedUserId && row.inviterUserId !== member.userId && row.email === member.email.toLowerCase())
      if (!invited) return 'not-invited'
      first = !row.joinedUserId
      const email = member.email.toLowerCase()
      const next: Invite = { ...row, status: JOINED, joinedAt: row.joinedAt ?? now(), joinedUserId: member.userId,
        joinedOrganizationId: member.organizationId, joinedName: person.name ?? member.name,
        joinedHandle: handleOf(person.handle) ?? member.handle, joinedPhoto: person.photo ?? member.photo,
        ...(email && email !== row.email ? { joinedEmail: email } : {}) }
      const same = ['status', 'joinedUserId', 'joinedOrganizationId', 'joinedName', 'joinedHandle', 'joinedPhoto', 'joinedEmail']
        .every(key => next[key as keyof Invite] === row[key as keyof Invite])
      return same ? undefined : next
    })
    if (result && typeof result !== 'string' && first) {
      // Best effort: a join stands even when the friendship couldn't be written.
      await connect(result.inviterUserId, member.userId, result.joinedAt!).catch(error =>
        console.error('Friends not connected', { invitation: id, reason: error instanceof Error ? error.message : String(error) }))
    }
    return result
  }

  return { read, update, create, chatInvitations, sharedWith, invitationsFor, friendsOf, connect, join }
}

export type SocialPeople = {
  /** The application's members among these ids, as their records say now (any of its organizations). */
  people: (ids: string[]) => Promise<Map<string, Member>>
  /** A member of the application in that organization (signed in through one of its sign-ins, active), else undefined. */
  member: (organizationId: string, userId: string) => Promise<Member | undefined>
}

/**
 * `…/organizations/{org}/members/{user}/{route}` for one member (`self`), the caller already checked: a chat's
 * invitations (`invitations`, its `chatId`), the chats shared with them, their friends, the conversations waiting for
 * them and noticing one. `application`: the application's organization key (it alone invites and adds friends).
 */
export function memberSocial(store: SocialStore, self: Member, lookup: SocialPeople, application: boolean, ownsChat: (chatId: string) => Promise<boolean>) {
  return async (req: Request, route: string, chatId?: string): Promise<Response> => {
    const params = new URL(req.url).searchParams
    const { method } = req
    if (route === 'shared-chats') {
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ invitations: (await store.sharedWith(self.userId)).map(wire) })
    }
    if (route === 'invitations' && chatId) {
      if (params.size) return invalid()
      if (method === 'GET') return json(await store.chatInvitations(self, chatId))
      if (method !== 'POST') return allowed('GET, POST')
      if (!application) return missing()
      if (!await ownsChat(chatId)) return missing()
      return invite(chatId, await req.json().catch(() => null))
    }
    if (route === 'friends') {
      if (params.size) return invalid()
      if (method === 'GET') return json({ friends: await store.friendsOf(self.userId) })
      if (method !== 'POST') return allowed('GET, POST')
      if (!application) return missing()
      const body = await req.json().catch(() => null)
      if (!objectWith(body, ['friendId']) || typeof body.friendId !== 'string' || !uuidPattern.test(body.friendId.toLowerCase()) ||
          body.friendId.toLowerCase() === self.userId) return badBody()
      if (!(await lookup.people([body.friendId.toLowerCase()])).size) return missing()
      await store.connect(self.userId, body.friendId.toLowerCase(), new Date().toISOString())
      return json({ friends: await store.friendsOf(self.userId) })
    }
    if (route === 'waiting') {
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ waiting: await waiting() })
    }
    if (route === 'notice') {
      if (method !== 'POST') return allowed('POST')
      const body = await req.json().catch(() => null)
      if (!objectWith(body, ['chatId', 'name', 'handle', 'photo']) || typeof body.chatId !== 'string' || !uuidPattern.test(body.chatId)) return badBody()
      const { chatId: id, ...rest } = body
      const person = personOf(Object.keys(rest).length ? rest : undefined, self)
      if (!person) return badBody()
      const mine = (await store.invitationsFor(self)).filter(row => row.chatId === id)
      if (!mine.length) return missing()
      const at = new Date().toISOString()
      const noticed = []
      for (const row of mine) {
        const joined = await store.join(row.id, self, person)
        if (typeof joined === 'string') return json({ error: joined }, 409)
        const done = await store.update(row.id, current => current.noticedAt ? undefined : { ...current, noticedAt: at })
        if (done && typeof done !== 'string') noticed.push(wire(done))
      }
      return json({ invitations: noticed })
    }
    return missing()
  }

  /** Waiting: one per chat (its newest invitation) until any of them is noticed, with who invited them as they are now. */
  async function waiting() {
    const groups = new Map<string, Invite[]>()
    for (const row of await store.invitationsFor(self)) groups.set(row.chatId, [...(groups.get(row.chatId) ?? []), row])
    const open = [...groups.values()].filter(rows => !rows.some(row => row.noticedAt)).map(rows => rows[0])
    const inviters = await lookup.people([...new Set(open.map(row => row.inviterUserId))])
    return open.map(row => ({ chatId: row.chatId, chatTitle: row.chatTitle, inviterUserId: row.inviterUserId,
      inviterOrganizationId: row.inviterOrganizationId, invitedAt: row.createdAt, ...(row.added === 1 ? { added: true } : {}),
      inviterName: inviters.get(row.inviterUserId)?.name ?? 'A member', inviterPhoto: inviters.get(row.inviterUserId)?.photo ?? '' }))
  }

  /** New invitations to the owner's chat: by email (Sent, before the application emails them) or of friends (Joined at once). */
  async function invite(chatId: string, body: unknown) {
    if (!objectWith(body, ['subject', 'chatTitle', 'emails', 'friends', 'inviter']) || !text(body.subject, 200) ||
        !(body.subject as string).trim() || (body.chatTitle !== undefined && !text(body.chatTitle, 200)) ||
        (body.emails === undefined) === (body.friends === undefined)) return badBody()
    const inviter = personOf(body.inviter, self)
    if (!inviter) return badBody()
    const base = { chatId, chatTitle: ((body.chatTitle as string | undefined) ?? '').trim(), subject: (body.subject as string).trim(),
      inviterUserId: self.userId, inviterOrganizationId: self.organizationId, inviterName: inviter.name!,
      ...(self.email ? { inviterEmail: self.email } : {}), ...(inviter.handle ? { inviterHandle: inviter.handle } : {}),
      ...(inviter.photo ? { inviterPhoto: inviter.photo } : {}), openCount: 0 }
    if (body.emails !== undefined) {
      const list = body.emails
      if (!Array.isArray(list) || !list.length || list.length > EMAILS_MAX || !list.every(e => typeof e === 'string')) return badBody()
      const emails = [...new Set(list.map(e => e.trim().toLowerCase()))].filter(Boolean)
      if (!emails.length || !emails.every(plausible)) return json({ error: 'invalid-email' }, 400)
      if (self.email && emails.includes(self.email.toLowerCase())) return json({ error: 'own-address' }, 400)
      const created = await Promise.all(emails.map(email => store.create({ ...base, status: SENT, email })))
      return json({ invitations: created.map(wire) }, 201)
    }
    const list = body.friends
    if (!Array.isArray(list) || !list.length || list.length > FRIENDS_ADD_MAX ||
        !list.every(id => typeof id === 'string' && uuidPattern.test(id.toLowerCase()))) return badBody()
    const ids = [...new Set(list.map(id => id.toLowerCase()))].filter(id => id !== self.userId)
    const found = await lookup.people(ids)
    if (ids.some(id => !found.get(id)?.email)) return json({ error: 'unavailable-member' }, 409)
    const friends = new Set((await store.friendsOf(self.userId)).map(friend => friend.userId))
    if (ids.some(id => !friends.has(id))) return json({ error: 'not-friend' }, 400)
    const { joinedPeople } = await store.chatInvitations(self, chatId)
    const at = new Date().toISOString()
    const created = await Promise.all(ids.filter(id => !joinedPeople.includes(id)).map(id => {
      const friend = found.get(id)!
      return store.create({ ...base, status: JOINED, email: friend.email.toLowerCase(), added: 1, joinedAt: at, joinedUserId: id,
        joinedOrganizationId: friend.organizationId, joinedName: friend.name, joinedHandle: friend.handle, joinedPhoto: friend.photo })
    }))
    return json({ invitations: created.map(wire) }, 201)
  }
}

/**
 * The application's own invitation routes, for its organization key: `/api/v1/members/invitations/{id}` (a join
 * link's invitation, opened, joined, sent or failed) and `/api/v1/members/invitations` (one send's outcome for up to 10).
 */
export function applicationInvitations(store: SocialStore, lookup: SocialPeople) {
  return async (req: Request, id?: string): Promise<Response> => {
    const { method } = req
    if (new URL(req.url).searchParams.size) return invalid()
    if (!id) {
      if (method !== 'PATCH') return allowed('PATCH')
      const body = await req.json().catch(() => null)
      const outcome = outcomeOf(body, ['ids', 'status', 'error'])
      const ids = (body as { ids?: unknown } | null)?.ids
      if (!outcome || !Array.isArray(ids) || !ids.length || ids.length > 10 || !ids.every(v => typeof v === 'string' && uuidPattern.test(v))) return badBody()
      const invitations = [], skipped = []
      for (const one of new Set(ids.map(v => v.toLowerCase()))) {
        const result = await store.update(one, outcome)
        if (!result) skipped.push({ id: one, reason: 'not-found' })
        else if (typeof result === 'string') skipped.push({ id: one, reason: result })
        else invitations.push(wire(result))
      }
      return json({ invitations, skipped })
    }
    if (method === 'GET') {
      const row = await store.read(id)
      return row ? json({ invitation: wire(row) }) : missing()
    }
    if (method !== 'PATCH') return allowed('GET, PATCH')
    const body = await req.json().catch(() => null)
    const status = (body as { status?: unknown } | null)?.status
    let result: Invite | string | undefined
    if (status === 'Opened') {
      if (!objectWith(body, ['status'])) return badBody()
      const at = new Date().toISOString()
      result = await store.update(id, row => ({ ...row, openCount: (row.openCount ?? 0) + 1, openedAt: row.openedAt ?? at,
        status: row.status === SENT ? OPENED : row.status }))
    } else if (status === 'Joined') {
      if (!objectWith(body, ['status', 'userId', 'organizationId', 'name', 'handle', 'photo']) ||
          typeof body.userId !== 'string' || !uuidPattern.test(body.userId) ||
          typeof body.organizationId !== 'string' || !uuidPattern.test(body.organizationId)) return badBody()
      const { status: _status, userId, organizationId, ...rest } = body
      const member = await lookup.member(organizationId.toLowerCase(), userId.toLowerCase())
      if (!member) return missing()
      const person = personOf(Object.keys(rest).length ? rest : undefined, member)
      if (!person) return badBody()
      result = await store.join(id, member, person)
    } else {
      const outcome = outcomeOf(body, ['status', 'error'])
      if (!outcome) return badBody()
      result = await store.update(id, outcome)
    }
    if (!result) return missing()
    if (result === 'not-invited') return json({ error: result }, 403)
    if (typeof result === 'string') return json({ error: result }, 409)
    return json({ invitation: wire(result) })
  }
}

/** A send's outcome: Sent stamps when it went out (a failed one stays failed); Failed frees the place, never a joined one. */
function outcomeOf(body: unknown, keys: string[]): ((row: Invite) => Invite | string) | undefined {
  if (!objectWith(body, keys)) return
  const at = new Date().toISOString()
  if (body.status === 'Sent' && body.error === undefined) return row => ({ ...row, sentAt: at })
  if (body.status !== 'Failed' || typeof body.error !== 'string' || !body.error.trim() || body.error.length > 500) return
  const error = body.error.trim()
  return row => row.status === JOINED ? 'joined' : { ...row, status: FAILED, error }
}
