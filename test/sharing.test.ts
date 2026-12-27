import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// Sharing a conversation (API 05): invitations and friends in the application's social space, here the one organization.
const provider = 'clerk:example:https://issuer.example.org'
function setup() {
  const f = fixture()
  // The application's organization key acts as the organization's owner, who runs the application.
  f.rows.get(f.ownerId)!.isRootAdmin = true
  const [a, b] = f.members
  Object.assign(f.rows.get(a.userId)!, { authProvider: provider, email: 'alice@example.org', displayName: 'Alice' })
  Object.assign(f.rows.get(b.userId)!, { authProvider: provider, email: 'bob@example.org', displayName: 'Bob', handle: '@bob' })
  const api = createApi(openOrganization(f.organizationId, f.db, (_, p) => p === undefined || p === provider ? 'example' : undefined))
  const app = client(api, f.orgKey.token)
  const org = f.organizationId
  return { f, a, b, app, alice: client(api, a.token), A: `/v1/organizations/${org}/members/${a.userId}`,
    B: `/v1/organizations/${org}/members/${b.userId}`, org }
}
type Call = ReturnType<typeof client>
async function chatOf(app: Call, A: string) {
  const chatId = randomUUID()
  assert.equal((await app(`${A}/chats/${chatId}`, 'PUT', { title: 'Plans', messages: [{ id: 1, text: 'Hi' }] })).status, 200)
  return chatId
}
async function joinedBy(app: Call, A: string, chatId: string, userId: string, org: string) {
  const { invitations } = await (await app(`${A}/chats/${chatId}/invitations`, 'POST', { subject: 'Join us', emails: ['bob@example.org'] })).json()
  const joined = await app(`/v1/members/invitations/${invitations[0].id}`, 'PATCH', { status: 'Joined', userId, organizationId: org })
  assert.equal(joined.status, 200)
  return invitations[0].id as string
}

test('an invitation by email is sent, opened and joined by its address only; both become friends', async () => {
  const { f, b, app, alice, A, B, org } = setup()
  const missingChat = randomUUID()
  assert.equal((await app(`${A}/chats/${missingChat}/invitations`, 'POST', { subject: 'Join', emails: ['bob@example.org'] })).status, 404,
    'only to a chat of theirs')
  const chatId = await chatOf(app, A)
  const path = `${A}/chats/${chatId}/invitations`
  for (const body of [{ subject: '', emails: ['x@y.zz'] }, { subject: 'Hi' }, { subject: 'Hi', emails: ['x@y.zz'], friends: [b.userId] },
    { subject: 'Hi', emails: Array(11).fill('x@y.zz') }, { subject: 'Hi', emails: ['x@y.zz'], inviter: { name: 'x'.repeat(201) } }])
    assert.equal((await app(path, 'POST', body)).status, 400)
  assert.equal((await (await app(path, 'POST', { subject: 'Hi', emails: ['not an address'] })).json()).error, 'invalid-email')
  assert.equal((await (await app(path, 'POST', { subject: 'Hi', emails: ['ALICE@example.org'] })).json()).error, 'own-address')
  assert.equal((await alice(path, 'POST', { subject: 'Hi', emails: ['bob@example.org'] })).status, 404, 'only the application invites')

  const sent = await app(path, 'POST', { subject: 'Join us', chatTitle: 'Plans', emails: [' Bob@Example.org ', 'bob@example.org'] })
  assert.equal(sent.status, 201)
  const { invitations } = await sent.json()
  assert.equal(invitations.length, 1)
  const [invitation] = invitations
  assert.deepEqual([invitation.status, invitation.email, invitation.inviterName, invitation.openCount], ['Sent', 'bob@example.org', 'Alice', 0])
  const row = f.rows.get(invitation.id)!
  assert.deepEqual([row.entityName, row.status, row.solutionId, row.partitionKey, row.createdBy], ['MemberChatInvitation', 1, 'example', org, f.ownerId])
  assert.ok(!('environment' in row) && !('entityType' in row))

  const listed = await (await app(path)).json()
  assert.deepEqual([listed.hasInvited, listed.joinedPeople, listed.invitations.length], [true, [], 1])
  const waiting = (await (await app(`${B}/invitations/waiting`)).json()).waiting
  assert.deepEqual(waiting.map((w: { chatId: string; inviterName: string }) => [w.chatId, w.inviterName]), [[chatId, 'Alice']])

  const link = `/v1/members/invitations/${invitation.id}`
  assert.equal((await alice(link)).status, 404, "a member's key never reads the application's invitations")
  const outcome = await (await app('/v1/members/invitations', 'PATCH', { ids: [invitation.id, randomUUID()], status: 'Sent' })).json()
  assert.ok(outcome.invitations[0].sentAt)
  assert.equal(outcome.skipped[0].reason, 'not-found')
  const opened = await (await app(link, 'PATCH', { status: 'Opened' })).json()
  assert.deepEqual([opened.invitation.status, opened.invitation.openCount], ['Opened', 1])
  assert.equal(f.rows.get(invitation.id)!.status, 2)

  assert.equal((await app(link, 'PATCH', { status: 'Joined', userId: f.members[0].userId, organizationId: org })).status, 403, 'not their address')
  assert.equal((await app(link, 'PATCH', { status: 'Joined', userId: f.ownerId, organizationId: org })).status, 404, 'not a member of the application')
  const joined = await (await app(link, 'PATCH', { status: 'Joined', userId: b.userId, organizationId: org })).json()
  assert.deepEqual([joined.invitation.status, joined.invitation.joinedUserId, joined.invitation.joinedName, joined.invitation.joinedHandle],
    ['Joined', b.userId, 'Bob', 'bob'])
  assert.equal(f.rows.get(invitation.id)!.status, 3)
  assert.equal((await app(link, 'PATCH', { status: 'Failed', error: 'bounced' })).status, 409, 'a join is never undone')

  const friendIds = async (who: string) => (await (await app(`${who}/friends`)).json()).friends.map((x: { userId: string }) => x.userId)
  assert.deepEqual(await friendIds(A), [b.userId])
  assert.deepEqual(await friendIds(B), [f.members[0].userId])
  const shared = (await (await app(`${B}/shared-chats`)).json()).invitations
  assert.deepEqual(shared.map((s: { chatId: string }) => s.chatId), [chatId])
  assert.deepEqual((await (await app(path)).json()).joinedPeople, [b.userId])

  assert.equal((await app(`${B}/invitations/notice`, 'POST', { chatId })).status, 200)
  assert.deepEqual((await (await app(`${B}/invitations/waiting`)).json()).waiting, [])
  assert.equal((await app(`${B}/invitations/notice`, 'POST', { chatId: randomUUID() })).status, 404)
})

test("a friend saves into the owner's chat only once they joined, and opens it as their latest", async () => {
  const { b, app, A, B, org } = setup()
  const chatId = await chatOf(app, A)
  const chat = `${A}/chats/${chatId}`
  assert.equal((await app(`${B}/chats/latest`, 'PUT', { chatId })).status, 404, 'not shared with them yet')
  const read = (await (await app(chat)).json()).chat
  const save = { title: 'Plans', titleSource: 'auto', friendId: b.userId, ifUpdatedAt: read.updatedAt,
    messages: [{ id: 1, text: 'Hi' }, { id: 2, text: 'From Bob', authorId: b.userId }, { system: true }] }
  assert.equal((await app(`${chat}?shared=true`, 'PUT', save)).status, 404, 'Bob has not joined')
  await joinedBy(app, A, chatId, b.userId, org)
  assert.equal((await app(`${chat}?shared=true`, 'PUT', { ...save, friendId: randomUUID() })).status, 404, 'someone not in it')
  assert.equal((await app(`${chat}?shared=true`, 'PUT', { ...save, friendId: undefined })).status, 400)
  const saved = await app(`${chat}?shared=true`, 'PUT', save)
  assert.equal(saved.status, 200)
  assert.deepEqual((await saved.json()).chat.messages.map((m: { id: number }) => m.id), [1, 2])
  assert.equal((await app(`${chat}?shared=true`, 'PUT', save)).status, 409, 'someone saved it since')
  assert.equal((await app(`${A}/chats/${randomUUID()}?shared=true`, 'PUT', save)).status, 404, 'never creates one')

  assert.equal((await app(`${B}/chats/latest`, 'PUT', { chatId })).status, 204)
  const list = await (await app(`${B}/chats?latest=true`)).json()
  assert.deepEqual([list.latestChatId, list.latest], [chatId, null], 'the application reads it from its owner')
  const own = randomUUID()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal((await app(`${B}/chats/${own}`, 'PUT', { title: 'Mine', messages: [] })).status, 200)
  assert.equal((await (await app(`${B}/chats?latest=true`)).json()).latestChatId, own, 'their own chat opened after it wins')
  assert.deepEqual((await (await app(`${B}/chat-settings`)).json()).settings, {}, 'what they opened is not a preference')
})

test("friends are added once and invited at once; the directory answers only for the application's members", async () => {
  const { f, a, b, app, alice, A } = setup()
  const chatId = await chatOf(app, A)
  assert.equal((await alice(`${A}/friends`, 'POST', { friendId: b.userId })).status, 404, 'the application adds friends')
  assert.equal((await app(`${A}/friends`, 'POST', { friendId: a.userId })).status, 400, 'never oneself')
  assert.equal((await app(`${A}/friends`, 'POST', { friendId: randomUUID() })).status, 404)
  assert.equal((await (await app(`${A}/chats/${chatId}/invitations`, 'POST', { subject: 'Join', friends: [b.userId] })).json()).error, 'not-friend')
  const added = await (await app(`${A}/friends`, 'POST', { friendId: b.userId })).json()
  assert.deepEqual(added.friends.map((x: { userId: string }) => x.userId), [b.userId])
  await app(`${A}/friends`, 'POST', { friendId: b.userId })
  assert.equal((f.rows.get(`example-friends-${a.userId}`)!.friends as unknown[]).length, 1, 'once')

  const made = await (await app(`${A}/chats/${chatId}/invitations`, 'POST', { subject: 'Join', friends: [b.userId.toUpperCase(), a.userId] })).json()
  assert.deepEqual(made.invitations.map((i: { status: string; added: boolean }) => [i.status, i.added]), [['Joined', true]])
  assert.equal(f.rows.get(made.invitations[0].id)!.added, 1)
  assert.deepEqual((await (await app(`${A}/chats/${chatId}/invitations`, 'POST', { subject: 'Join', friends: [b.userId] })).json()).invitations, [],
    'already in it')
  assert.equal((await (await app(`${A}/chats/${chatId}/invitations`, 'POST', { subject: 'Join', friends: [f.ownerId] })).json()).error,
    'unavailable-member')

  assert.equal((await alice('/v1/members?email=bob@example.org')).status, 404)
  assert.deepEqual(await (await app('/v1/members?email=BOB@example.org')).json(), { exists: true })
  assert.deepEqual(await (await app('/v1/members?email=nobody@example.org')).json(), { exists: false })
  assert.deepEqual((await (await app(`/v1/members?ids=${b.userId},${f.ownerId}`)).json()).people,
    [{ id: b.userId, email: 'bob@example.org', name: 'Bob', handle: 'bob', photo: '' }])
  for (const query of ['ids=x', `email=a@b.cc&ids=${b.userId}`, 'email=nope'])
    assert.equal((await app(`/v1/members?${query}`)).status, 400)
})
