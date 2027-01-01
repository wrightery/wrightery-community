import { objectWith, headers, json, invalid, missing, allowed } from './responses.js'
import { uuidPattern } from './credentials.js'
import { parseFilters } from './roster.js'
import type { SignIn } from './members.js'
export { readCredits, readProfile, providerMap, issueForMember, findAccount, type Extension, type SignIn } from './members.js'
import { isLiveTicket, type Resolve } from './auth.js'
export { bindInstallation, parseOrganization, openOrganization, isLiveTicket, type Resolve } from './auth.js'
export { LIVE_PATH, LIVE_MAX_SECONDS, type LiveClient, type LiveLimits } from './live.js'
export { connect, type Database, type Agent } from './store.js'
export { credits, reserve, reconcile, creditsFor, ACTION_OTHER, ACTION_DICTATION, HELD, SETTLED, RELEASED, SUCCEEDED, FAILED, SERVICE_TRANSCRIPTION, type Organization, type Usage } from './credits.js'
export { gatewayFrom, transcribe, GatewayError, type Gateway, type ProviderOptions } from './gateway.js'
export { runQuery, hasRunner, bindQuery, classifyOperation, gateOperation, type Connection, type Rows } from './runners/index.js'
export type { Network, MongoConnect } from './network.js'

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
}

export function createApi(resolve: Resolve) {
  return async (request: Request) => {
    // A key or ticket, or a Clerk session (a JWT): which one, and who it is, only the shared check decides (auth.ts).
    const token = /^Bearer ([A-Za-z0-9_-]{32,180}|[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i
      .exec((request.headers.get('authorization') ?? '').slice(0, 4200))
    const { pathname, searchParams: params } = new URL(request.url)
    const path = pathname.replace(/\/$/, '')
    const identity = path === '/api/v1/me'
    // A live dictation ticket opens only the live WebSocket: never resolved here, so it is not used up either.
    const principal = token && !isLiveTicket(token[1]) && (!identity || token[1].startsWith('wu_')) && await resolve(token[1])
    if (!principal || principal.credential === 'live-ticket')
      return json({ error: 'unauthorized', message: 'A valid API key is required.' }, 401)
    const { organizationId, userId, store } = principal
    const method = request.method
    // GET /api/me: who the shared check says is calling. A Clerk session opens only this for now: an app's server calls
    // everything else with the member's key, and opening routes to sessions (cookies, browsers) is its own decision.
    if (path === '/api/me') {
      if (method !== 'GET') return allowed('GET')
      return json({ organizationId, userId })
    }
    if (principal.credential === 'session') return json({ error: 'unauthorized', message: 'A valid API key is required.' }, 401)
    if (path === '/api/published') {
      if (principal.credential !== 'organization-key') return json({ error: 'unauthorized' }, 401)
      if (method !== 'GET') return allowed('GET')
      if (params.has('organization') || params.has('member')) return missing()
      if (!params.has('q') && !params.has('page') && params.get('count') !== '1')
        return json({ error: 'not-implemented' }, 501)
      const offset = (Number(params.get('page') ?? 1) - 1) * Number(params.get('pageSize') ?? 25)
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) return invalid()
      return json(await principal.library(params))
    }
    // One published work for a site's reading page, and a picture in it (API 03). Same key and site rules as the list.
    const publishedRoute = /^\/api\/published\/([^/]+)(?:\/images\/([^/]+))?$/.exec(path)
    if (publishedRoute) {
      if (principal.credential !== 'organization-key') return json({ error: 'unauthorized' }, 401)
      if (method !== 'GET') return allowed('GET')
      if (params.has('organization') || params.has('member')) return missing()
      const decode = (part: string) => { try { return decodeURIComponent(part) } catch { return '' } }
      const key = decode(publishedRoute[1])
      if (!key) return missing()
      if (publishedRoute[2]) {
        const image = await principal.published.image(key, decode(publishedRoute[2]), params)
        if (image === 'not-found') return missing()
        if (image === 'unavailable') return json({ error: 'storage-unavailable' }, 503)
        // Published pictures may be reused for half an hour; the signed address lives an hour.
        return new Response(null, { status: 302, headers: { location: image, 'cache-control': 'public, max-age=1800' } })
      }
      const piece = await principal.published.piece(key, params)
      return piece ? json(piece) : missing()
    }
    if (identity) {
      if (params.size) return invalid()
      return method === 'GET' ? json({ organizationId, userId }) : allowed('GET')
    }
    const template = /^\/api\/v1\/works\/([^/]+)\/template$/.exec(path)
    if (template) return principal.credential === 'user-key' && uuidPattern.test(template[1])
      ? principal.templates(request,template[1]) : missing()
    if (path === '/api/v1/me/video-style') return principal.credential === 'user-key' && !params.size
      ? principal.videoStyle(request) : missing()
    const video = /^\/api\/v1\/works\/([^/]+)\/video(?:\/([^/]+))?$/.exec(path)
    if (video) return principal.credential === 'user-key' && !params.size
      ? principal.videos(request, video[1], video[2]) : missing()
    const secretRoute = /^\/api\/v1\/me\/secrets\/([a-z0-9-]+)$/.exec(path)
    if (secretRoute) {
      if (principal.credential !== 'user-key') return missing()
      if (params.size) return invalid()
      const reveal = secretRoute[1] === 'capability' ? principal.capabilities.reveal
        : secretRoute[1] === 'context' ? principal.contexts.reveal : undefined
      if (reveal) {
        if (method !== 'POST') return allowed('POST')
        const body: unknown = await request.json().catch(() => null)
        if (!objectWith(body, ['recordId'])) return invalid()
        const apiKey = await reveal(body.recordId)
        return apiKey ? json({ apiKey }) : missing()
      }
      if (method !== 'GET') return allowed('GET')
      const status = await principal.connectionStatus(secretRoute[1])
      return status ? json(status) : missing()
    }
    const socialGroup = /^\/api\/v1\/me\/social-groups(?:\/([^/]+))?$/.exec(path)
    if (socialGroup) {
      if (principal.credential !== 'user-key') return missing()
      return principal.socialGroups(request,socialGroup[1])
    }
    const mine = /^\/api\/v1\/me\/source-mines\/([^/]+)$/.exec(path)
    if (mine) return principal.credential === 'user-key' && uuidPattern.test(mine[1]) && !params.size
      ? principal.sourceMines(request, mine[1]) : missing()
    const source = /^\/api\/v1\/me\/sources(?:\/([^/]+)(?:\/(file|process|dna|retry-transcript))?)?$/.exec(path)
    if (source) {
      if (principal.credential !== 'user-key' || source[1] && !uuidPattern.test(source[1])) return missing()
      return principal.sources(request,source[1],source[2])
    }
    const documents = /^\/api\/v1\/works\/([^/]+)\/documents(?:\/([^/]+))?$/.exec(path)
    if (documents) {
      if (principal.credential !== 'user-key' || !uuidPattern.test(documents[1])) return missing()
      if (params.size) return invalid()
      return principal.draft(request,documents[1],false,undefined,false,documents[2],true)
    }
    if (path.startsWith('/api/v1/portability/') && principal.credential === 'user-key')
      return principal.archives(request, path.slice('/api/v1/portability/'.length))
    const mcp = /^\/api\/mcp\/(capabilities|contexts)\/([^/]+)$/.exec(path)
    if (mcp && uuidPattern.test(mcp[2])) return principal.mcp(request, mcp[1], mcp[2])
    const editor = /^\/api\/v1\/agents(?:\/([^/]+)(?:\/(avatar\/upload-url|[^/]+))?)?$/.exec(path)
    // A member's agents, or with the organization's key the agents its owner made (owner, 2026-12-26): the app's own.
    if (editor) return principal.agents(request, editor[1], editor[2])
    const capability = /^\/api\/v1\/capabilities(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(path)
    if (capability) return principal.capabilities(request, capability[1], capability[2])
    // Commands and the Roles that hold them (API 10): the organization's, read by every member.
    const command = /^\/api\/v1\/commands(?:\/([^/]+))?$/.exec(path)
    if (command) return principal.commands(request, command[1])
    const role = /^\/api\/v1\/roles(?:\/([^/]+))?$/.exec(path)
    if (role) return principal.roles(request, role[1])
    const teamChat = /^\/api\/v1\/teams\/([^/]+)\/chat$/.exec(path)
    if (teamChat) return params.size ? invalid() : principal.teamChat(request, teamChat[1])
    const teamAgent = /^\/api\/v1\/teams\/([^/]+)\/agents\/([^/]+)\/chat$/.exec(path)
    if (teamAgent) return principal.teamAgentChat(request, teamAgent[1], teamAgent[2])
    // Teams (API 11): a member's own groups of agents; the organization's owner and Admins reach every one.
    const team = /^\/api\/v1\/teams(?:\/([^/]+)(?:\/(members|publish))?)?$/.exec(path)
    if (team) return principal.teams(request, team[1], team[2])
    const context = /^\/api\/v1\/contexts(?:\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?)?$/.exec(path)
    if (context) return principal.contexts(request, context[1], context[2], context[3])
    const { members } = principal
    const topic = /^\/api\/v1\/social\/topic(?:\/([^/]+))?$/.exec(path)
    if (topic) {
      if (principal.credential !== 'user-key') return json({ error: 'unauthorized' }, 401)
      if (params.size || topic[1] && !uuidPattern.test(topic[1])) return invalid()
      return principal.socialTopic(request, topic[1])
    }
    if (path === '/api/v1/dictation') {
      // The member pays (API 07), so only a member key can dictate.
      if (principal.credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
      return principal.dictation(request)
    }
    if (path === '/api/v1/dictation/live') {
      // A ticket for one live session (API 06), paid like dictation, so only a member key.
      if (principal.credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
      return principal.dictationLive(request)
    }
    if (path === '/api/v1/settings') {
      if (params.size) return invalid()
      return principal.settings(request, principal.ownsOrganization)
    }
    if (path === '/api/v1/me/settings') {
      // A person's own choices: only a member key has a person behind it.
      if (principal.credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
      if (params.size) return invalid()
      return principal.memberSettings(request)
    }
    if (path === '/api/v1/improvements') {
      if (principal.credential !== 'user-key') return json({ error: 'insufficient-scope' }, 403)
      if (params.size) return invalid()
      return method === 'POST' ? principal.improve(request) : allowed('POST')
    }
    if (path === '/api/v1/me/native-search') {
      if (principal.credential !== 'user-key' || params.size) return missing()
      return method === 'POST' ? principal.nativeSearch(request) : allowed('POST')
    }
    if (path === '/api/v1/me/idea-searches') {
      if (method !== 'GET') return allowed('GET')
      return json(await principal.searches(params))
    }
    if (path === '/api/v1/works') {
      if (method !== 'GET') return allowed('GET')
      const page = await principal.works(params)
      return typeof page === 'string' ? json({ error: page }, 400) : json(page)
    }
    const work = /^\/api\/v1\/works\/([^/]+)(?:\/(?:article|(chapters)(?:\/([^/]+))?|(memory)(?:\/brief\/([^/]+))?))?$/.exec(path)
    if (work) {
      if (params.size || !uuidPattern.test(work[1])) return invalid()
      return principal.draft(request, work[1], !!work[4], work[5], !!work[2], work[3])
    }
    const chat = /^\/api\/v1\/organizations\/([^/]+)\/members\/([^/]+)\/(chats|chat-settings|shared-chats|friends|invitations)(?:\/([^/]+))?(\/invitations)?$/.exec(path)
    if (chat) {
      const [, org, user, area, sub, nested] = chat
      if (!uuidPattern.test(org) || !uuidPattern.test(user)) return missing()
      const application = principal.credential === 'organization-key'
      // Sharing (chat-invitations.ts): a chat's invitations, the chats shared with them, friends, waiting and notice.
      const sharing = nested ? (area === 'chats' && uuidPattern.test(sub) ? 'invitations' : undefined)
        : area === 'shared-chats' || area === 'friends' ? (sub ? undefined : area)
        : area === 'invitations' ? (sub === 'waiting' || sub === 'notice' ? sub : undefined) : 'chats'
      if (!sharing) return missing()
      if (sharing !== 'chats') {
        const handle = await members.social(org.toLowerCase(),user.toLowerCase(),application)
        return handle ? handle(request,sharing,nested ? sub.toLowerCase() : undefined) : missing()
      }
      const handle = await members.chats(org,user,application)
      return handle ? handle(request,area,sub) : missing()
    }
    const invitationRoute = /^\/api\/v1\/members\/invitations(?:\/([^/]+))?$/.exec(path)
    if (invitationRoute) {
      if (invitationRoute[1] && !uuidPattern.test(invitationRoute[1])) return missing()
      const handle = await members.invitations(principal.credential === 'organization-key')
      return handle ? handle(request,invitationRoute[1]?.toLowerCase()) : missing()
    }
    if (path === '/api/v1/members' && method === 'GET') {
      // The application's members: `?email=` whether a current member has that address, `?ids=` up to 100 by id.
      const directory = await members.directory(principal.credential === 'organization-key')
      if (!directory) return missing()
      const email = params.get('email'), ids = params.get('ids')
      if (params.size !== 1 || (email === null) === (ids === null)) return json({ error: 'invalid-query' }, 400)
      if (email !== null) {
        if (email.length > 320 || !email.includes('@')) return json({ error: 'invalid-query' }, 400)
        return json({ exists: await directory.exists(email) })
      }
      const list = ids!.split(',').filter(Boolean)
      if (!list.length || list.length > 100 || !list.every(id => uuidPattern.test(id))) return json({ error: 'invalid-query' }, 400)
      const found = await directory.people(list)
      return json({ people: [...found.values()].map(({ userId, email: address, name, handle, photo }) => ({ id: userId, email: address, name, handle, photo })) })
    }
    const account = /^\/api\/v1\/organizations\/([^/]+)\/(?:credits|members\/([^/]+)\/profile)$/.exec(path)
    if (account) {
      const [, org, id] = account
      if (id && method === 'PUT') {
        // A person saves only their own profile, with their own key.
        if (principal.credential !== 'user-key' || org !== organizationId || id !== userId) return missing()
        if (params.size) return invalid()
        return principal.saveProfile(request)
      }
      if (method !== 'GET') return allowed(id ? 'GET, PUT' : 'GET')
      if (!uuidPattern.test(org) || id && !uuidPattern.test(id)) return missing()
      const application = principal.credential === 'organization-key'
      const result = id ? await members.profile(org, id, application) : await members.credits(org, application)
      return result ? json(result) : missing()
    }
    const audio = /^\/api\/v1\/me\/members\/([^/]+)\/audio-sample$/.exec(path)
    if (audio) {
      if (params.size) return invalid()
      return principal.memberAudio(request, audio[1])
    }
    if (path === '/api/v1/me/members') {
      if (method !== 'GET') return allowed('GET')
      const filters = parseFilters(params)
      if (typeof filters === 'string') return json({ error: filters }, 400)
      return json(await members.list(filters))
    }
    const usageRoute = /^\/api\/v1\/organizations\/([^/]+)\/usage(\/summary)?$/.exec(path)
    if (usageRoute) {
      // Only the organization the key acts in: another organization's usage is nothing this key may see.
      if (usageRoute[1] !== organizationId) return missing()
      return principal.usage(request, usageRoute[2] ? 'summary' : 'history')
    }
    const activityRoute = /^\/api\/v1\/users\/([^/]+)\/activity$/.exec(path)
    if (activityRoute) {
      if (!uuidPattern.test(activityRoute[1])) return missing()
      return principal.activity(request, activityRoute[1])
    }
    const keyRoute = /^\/api\/v1\/users\/([^/]+)\/api-key$/.exec(path)
    if (keyRoute || path === '/api/v1/members') {
      if (params.size) return invalid()
      if (keyRoute && method === 'GET') {
        if (keyRoute[1] !== userId) return missing()
        return json({ userId, key: await members.status() })
      }
      if (method !== 'POST') return allowed(keyRoute ? 'GET, POST' : 'POST')
      if (principal.credential !== 'organization-key') return json({ error: 'insufficient-scope' }, 403)
      if (!await members.admin()) return json({ error: 'forbidden' }, 403)
      const badBody = () => json({ error: 'invalid-body' }, 400)
      if (keyRoute) {
        const target = keyRoute[1]
        if (!uuidPattern.test(target)) return missing()
        const raw = await request.text()
        let body: unknown = {}
        try { if (raw) body = JSON.parse(raw) } catch { return badBody() }
        if (!objectWith(body, ['organizationId'])) return badBody()
        const org = body.organizationId === undefined ? organizationId : body.organizationId
        if (typeof org !== 'string' || !uuidPattern.test(org)) return badBody()
        const issued = await members.issue(org, target)
        return issued ? json(issued, issued.created ? 201 : 200) : missing()
      }
      const body: unknown = await request.json().catch(() => null)
      const fields = ['externalId', 'authProvider', 'email', 'firstName', 'lastName', 'displayName']
      if (!objectWith(body, fields)) return badBody()
      const input: Record<string, string> = {}
      for (const [name, value] of Object.entries(body)) {
        const max = name === 'email' ? 320 : name === 'authProvider' ? 300 : 200
        if (typeof value !== 'string' || value.trim().length > max) return badBody()
        if (value.trim()) input[name] = value.trim()
      }
      if (!input.externalId || !input.authProvider || !input.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email))
        return badBody()
      const lookup = members.find(input as SignIn)
      if (!lookup) return missing()
      const candidate = await lookup
      if (!candidate) return json({ error: 'invitation-required' }, 403)
      const account = await candidate.accept()
      return account ? json(account, account.isNew ? 201 : 200) : json({ error: 'account-unavailable' }, 403)
    }
    const route = /^\/api\/v1\/me\/agents(?:\/([a-z0-9-]+))?$/.exec(path)
    if (!route) return missing()
    const id = route[1]
    if (!id && method === 'GET') {
      for (const key of params.keys()) {
        if (!['q', 'after', 'limit'].includes(key) || params.getAll(key).length !== 1) return invalid()
      }
      const limit = Number(params.get('limit') ?? 50)
      const after = params.get('after') ?? ''
      const query = params.get('q')?.trim() ?? ''
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || query.length > 200 ||
          (after && !validId(after))) return invalid()
      return json(await store.list(after, limit, query))
    }
    if (params.size) return invalid()
    if (id && method === 'GET') {
      const agent = await store.get(id)
      return agent ? json({ agent }) : missing()
    }
    if (id && method === 'DELETE')
      return await store.remove(id) ? new Response(null, { status: 204, headers }) : missing()
    if (id ? method !== 'PUT' : method !== 'POST')
      return allowed(id ? 'GET, PUT, DELETE' : 'GET, POST')

    const body: unknown = await request.json().catch(() => null)
    if (!objectWith(body, ['name', 'instructions']) || !Object.keys(body).length) return invalid()
    const { name, instructions } = body
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 160)) return invalid()
    if (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 32000))
      return invalid()
    if (!id) {
      if (!name) return invalid()
      return json({ agent: await store.add({ name: name.trim(), instructions: instructions ?? '' }) }, 201)
    }
    const agent = await store.update(id, { name: name?.trim(), instructions })
    return agent ? json({ agent }) : missing()
  }
}

// Load credentials only on the server, never at build time.
export function host(start: () => Resolve | Promise<Resolve>) {
  let ready: Promise<ReturnType<typeof createApi>> | undefined
  return async (request: Request) => {
    try {
      ready ??= Promise.resolve(start()).then(createApi).catch(error => {
        ready = undefined
        throw error
      })
      const api = await ready
      return await api(request)
    } catch (error) {
      if ((error as { code?: number })?.code === 412) return json({ error: 'conflict' }, 409)
      return json({ error: 'service-unavailable' }, 503)
    }
  }
}
