import { workTemplates } from './work-templates.js'
import { memberAudio } from './member-audio.js'
import { improve } from './improvements.js'
import { missing } from './responses.js'
import { editorArchives } from './editor-archives.js'
import { editorMcp } from './editor-mcp.js'
import { agents, publishedAgentChat } from './agents.js'
import { socialTopic } from './social-topic.js'
import { socialGroups } from './social-groups.js'
import { sourceMines } from './source-mines.js'
import { nativeSearch } from './native-search.js'
import { sources } from './sources.js'
import { works, draft, ideaSearches } from './works.js'
import { library } from './library.js'
import { published } from './published.js'
import { active, connectionStatus, matches, providersOf, signInsOf, uuid, uuidPattern, isUser, type Credential, type Key, type RecordHeader } from './credentials.js'
import { verifySession } from './session.js'
import { access, providerMap, type Extension } from './members.js'
import { agentStore, type Database } from './store.js'
import { videoStyle } from './video-style.js'
import { memberModelSettings, modelSettings } from './settings.js'
import { capabilities } from './capabilities.js'
import { commands } from './commands.js'
import { videos } from './videos.js'
import { videoCredits } from './credits.js'
import { streamVideoReply } from './video-chat.js'
import { roles } from './roles.js'
import { teamChat } from './team-chat.js'
import { publishedTeamOwner, teams } from './teams.js'
import { contexts } from './contexts.js'
import { dictation } from './dictation.js'
import { activity } from './activity.js'
import { usage } from './usage.js'
import { profileWrite } from './profile.js'
import { liveSession, liveTickets, redeemTicket, type LiveTicket } from './live.js'

const userKey = new RegExp(`^wu_(${uuid})_(${uuid})_(${uuid})_([a-f0-9]{48})$`)
const orgKey = new RegExp(`^wo_(${uuid})_(${uuid})_([a-f0-9]{48})$`)
// A live dictation ticket: single use, for one person, and good only for the live WebSocket (API 06).
const liveKey = new RegExp(`^wu_(${uuid})_live_(${uuid})_([a-f0-9]{48})$`)
export const isLiveTicket = (token: string) => liveKey.test(token)
const platform = '00000000-0000-0000-0000-000000000000'
const binding = 'community-installation'

export function parseOrganization(input: unknown) {
  if (typeof input !== 'string' || !uuidPattern.test(input) || input === platform)
    throw Error('Expected one organization UUID')
  return input
}

export type Origin = (organizationId: string, provider?: string) => string | undefined
/**
 * THE one place that decides who is calling (owner, 2026-12-26; the core workspace's AGENTS.md), for Community and
 * Premium alike (Premium opens one per organization in its directory). It takes a credential, a member's key `wu_…`,
 * the organization's key `wo_…` or a session (the API's own live dictation ticket, or a signed-in person's Clerk session,
 * credential `session`), and answers either nothing (fail: the route answers 401 and stops) or the caller:
 * `organizationId`, `userId` and the `credential` kind, with every module built for those two ids. No route parses or
 * checks a credential itself; a new kind of credential is added here, never in a route. A Clerk session names the User
 * whose sign-in it is (`authProvider` ending in the session's issuer, `externalId` = its subject, among the account's own
 * and linked sign-ins; never an email, session.ts); for now it opens only `GET /api/me` (index.ts).
 *
 * The user is always a real, active user member of the organization: a member's key or a session is that member; the
 * organization's key acts as the organization's owner (its `ownedBy`), never anonymously and never as whoever made
 * the key. Every write a module makes is stamped with that `userId` (`createdBy`, `updatedBy`, `ownedBy`).
 */
export function openOrganization(input: unknown, db: Database, origin?: Origin, extension?: Extension) {
  const organizationId = parseOrganization(input)
  return async (token: string) => {
    const ticket = liveKey.exec(token)
    const user = ticket ? null : userKey.exec(token)
    const org = ticket ? null : orgKey.exec(token)
    const session = !ticket && !user && !org ? await verifySession(token) : undefined
    if (!session && (ticket ?? user ?? org)?.[1] !== organizationId) return
    let userId: string | undefined
    let live: LiveTicket | undefined
    if (session) {
      // The User whose sign-in the session names, in this organization: exactly one, else no one.
      const { resources } = await db.data.items.query<RecordHeader>({
        query: `SELECT * FROM c WHERE c.organizationId = @org AND c.partitionKey = @org
          AND (c.entityName = 'User' OR (c.entityName = 'Member' AND c.entityType = 'User'))`,
        parameters: [{ name: '@org', value: organizationId }],
      }, { partitionKey: organizationId }).fetchAll()
      const named = resources.filter(row => signInsOf(row).some(one => one.externalId === session.subject &&
        one.authProvider.endsWith(':' + session.issuer)))
      if (named.length !== 1) return
      userId = named[0].id
    } else if (ticket) {
      live = await redeemTicket(db.settings, organizationId, ticket[2], ticket[3])
      if (!live) return
      userId = ticket[2]
    } else {
      const id = user ? 'user-api-key-' + user[2] : 'organization-api-key'
      const { resource: key } = await db.settings.item(id, organizationId).read<Key & RecordHeader>()
      if (!active(key, organizationId, id) || key.entityType !== 'Bearer' ||
          key.entityName !== (user ? 'UserApiKey' : 'OrganizationApiKey') ||
          (user && key.userId !== user[2])) return
      if (!matches(key, user ? user[3] : org![2], user ? user[4] : org![3], db.encryptionKey)) return
      if (user) userId = user[2]
    }
    const { resource: tenant } = await db.data.item(organizationId, organizationId).read<RecordHeader>()
    if (!active(tenant, organizationId, organizationId) || tenant.entityName !== 'Organization') return
    // The organization's key acts as the organization's owner (owner, 2026-12-26), not as whoever made the key.
    if (org) userId = tenant.ownedBy
    if (!userId || !uuidPattern.test(userId)) return
    const { resource: member } = await db.data.item(userId, organizationId).read<RecordHeader>()
    if (!active(member, organizationId, userId) || !isUser(member)) return
    // A member key acts as the application its member signs in through: its own sign-in's, else the one application
    // all its linked sign-ins (API 01) belong to here. An organization key acts as the organization's application.
    const solutionId = user || ticket || session ? applicationOf(member, organizationId, origin) : origin?.(organizationId, undefined)
    const members = access(db, tenant, member, solutionId, extension, value => origin?.(organizationId, value))
    // The organization's owner and its Admins run it: they see every member's records (reads and what a save may point
    // to), read anyone's activity and make roles common. They never change another member's records: only a record's
    // owner does (owner, 2026-12-26; `owns` in credentials.ts).
    const runsOrganization = async () => tenant.ownedBy === userId || await members.admin()
    // Only an application's own organization has common roles (API 10). Community's one organization is its own.
    const applicationOrganization = extension ? extension.applicationOrganization === true : true
    const credential: Credential = session ? 'session' : ticket ? 'live-ticket' : user ? 'user-key' : 'organization-key'
    const payer = { organizationId, userId }
    const call = { payer, executor: payer, solutionId, credential }
    const contextsApi = contexts(db, organizationId, userId, solutionId, runsOrganization, call)
    const capabilitiesApi = capabilities(db, organizationId, userId, solutionId, runsOrganization, call)
    const agentsApi = agents(db, organizationId, userId, solutionId, contextsApi, capabilitiesApi, call)
    return { organizationId, userId, credential,
      // Whether the caller is the organization's owner: the organization's own records (its settings) are theirs.
      ownsOrganization: () => tenant.ownedBy === userId,
      videoStyle: videoStyle(db.settings,organizationId,userId,solutionId).handle,
      videos: videos(db, organizationId, userId, solutionId, async (request, agentId, prepare, shortForm, referenceGuide) => {
        const crew = extension ? solutionId && extension.videoTeam?.(solutionId)
          : { id: process.env.VIDEO_TEAM_ID, site: process.env.VIDEO_TEAM_SITE }
        const org = extension ? solutionId && extension.teamSpace?.(solutionId) : organizationId
        if (!user || !org || !crew || !crew.site || !crew.id || !uuidPattern.test(crew.id) || !uuidPattern.test(agentId)) return missing()
        const owner = await publishedTeamOwner(db, org, solutionId, crew.id, agentId, crew.site)
        if (!owner) return missing()
        const turn = videoCredits(db.data, organizationId, userId, solutionId, org, agentId)
        try {
          const videoSources = new Set<string>()
          const result = await publishedAgentChat(db, request, { ...call, storyboard: turn.payment, shortForm, videoSources,
            executor: { organizationId: org, userId: owner } }, agentId, referenceGuide)
          if (!result.ok || !result.body) {
            await turn.finish(false)
            const reason = await result.clone().json().catch(()=>null)
            console.warn('[video-chat] turn failed', {status:result.status,code:typeof reason?.error==='string' && /^[a-z-]{1,48}$/.test(reason.error)?reason.error:'unavailable'})
            return result
          }
          return streamVideoReply(result, reply => prepare(reply, videoSources), turn.finish, request.signal)
        } catch (error) {
          await turn.finish(false)
          throw error
        }
      }),
      searches: ideaSearches(db, organizationId, userId),
      improve: (request: Request) => improve(db, request, call, solutionId && extension?.teamSpace?.(solutionId)),
      nativeSearch: (request: Request) => nativeSearch(db, request, payer, solutionId),
      socialTopic: socialTopic(db, organizationId, userId, solutionId, extension?.socialUnitUsd),
      socialGroups: socialGroups(db, organizationId, userId, solutionId),
      sourceMines: sourceMines(db, organizationId, userId, solutionId),
      sources: sources(db, organizationId, userId, solutionId),
      templates: workTemplates(db, organizationId, userId, solutionId,
        extension ? solutionId && extension.teamSpace?.(solutionId) : organizationId, runsOrganization),
      works: works(db, organizationId, userId, solutionId),
      draft: draft(db, organizationId, userId, solutionId),
      library: library(db, organizationId),
      published: published(db, organizationId),
      settings: modelSettings(db.settings, organizationId, userId),
      memberSettings: memberModelSettings(db.settings, organizationId, userId),
      dictation: dictation(db, organizationId, userId, solutionId),
      dictationLive: liveTickets(db, organizationId, userId),
      activity: activity(db, organizationId, userId, runsOrganization),
      usage: usage(db, organizationId),
      saveProfile: profileWrite(db, organizationId, userId),
      live: live && liveSession(db, organizationId, userId, live, solutionId),
      connectionStatus: connectionStatus(db, organizationId, userId),
      members,
      memberAudio: memberAudio(db, organizationId, userId, solutionId),
      capabilities: capabilitiesApi,
      commands: commands(db, organizationId, userId, solutionId, capabilitiesApi, contextsApi, runsOrganization),
      roles: roles(db, organizationId, userId, solutionId, runsOrganization, applicationOrganization),
      teams: teams(db, organizationId, userId, solutionId, runsOrganization),
      contexts: contextsApi,
      mcp: editorMcp(db, contextsApi, capabilitiesApi),
      agents: agentsApi,
      teamChat: (request:Request,id:string) => teamChat(db, request, call, id,
        extension ? solutionId && extension.teamSpace?.(solutionId) : organizationId, member),
      async teamAgentChat(request: Request, teamId: string, agentId: string) {
        if (!user || !uuidPattern.test(teamId) || !uuidPattern.test(agentId)) return missing()
        const org = extension ? solutionId && extension.teamSpace?.(solutionId) : organizationId
        if (!org) return missing()
        const owner = await publishedTeamOwner(db, org, solutionId, teamId, agentId)
        if (!owner) return missing()
        const delegated = { ...call, executor: { organizationId: org, userId: owner } }
        return publishedAgentChat(db, request, delegated, agentId)
      },
      archives: editorArchives(db, organizationId, userId, solutionId, { Agent: agentsApi, Context: contextsApi, Capability: capabilitiesApi }),
      store: agentStore(db.data, organizationId, userId, solutionId) }
  }
}
export type Resolve = ReturnType<typeof openOrganization>

function applicationOf(member: RecordHeader, organizationId: string, origin?: Origin) {
  const [own, ...linked] = providersOf(member).map(provider => origin?.(organizationId, provider))
  if (own) return own
  const agreed = new Set(linked.filter(Boolean))
  return agreed.size === 1 ? [...agreed][0] : undefined
}

// Competing replicas can only create the same singleton. Never overwrite it.
export async function bindInstallation(input: unknown, db: Database, setup = false, providers?: unknown) {
  const organizationId = parseOrganization(input)
  const item = db.settings.item(binding, platform)
  const read = async () => (await item.read<{ organizationId: string; entityName: string }>()).resource
  let row = await read()
  if (!row && setup) {
    try {
      await db.settings.items.create({ id: binding, partitionKey: platform, entityName: 'Installation', organizationId })
    } catch (error) {
      if ((error as { code?: number }).code !== 409) throw error
    }
    row = await read()
  }
  if (row?.entityName !== 'Installation' || row.organizationId !== organizationId)
    throw Error('Installation already bound')
  const trusted = providerMap(providers)
  return openOrganization(organizationId, db, (_, provider) => provider === undefined
    ? trusted.values().next().value : trusted.get(provider))
}
