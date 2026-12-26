import { editorArchives } from './editor-archives.js'
import { editorMcp } from './editor-mcp.js'
import { agents } from './agents.js'
import { socialGroups } from './social-groups.js'
import { sources } from './sources.js'
import { works, draft, ideaSearches } from './works.js'
import { library } from './library.js'
import { published } from './published.js'
import { active, connectionStatus, matches, providersOf, uuid, uuidPattern, isUser, type Credential, type Key, type RecordHeader } from './credentials.js'
import { access, providerMap, type Extension } from './members.js'
import { agentStore, type Database } from './store.js'
import { memberModelSettings, modelSettings } from './settings.js'
import { capabilities } from './capabilities.js'
import { commands } from './commands.js'
import { roles } from './roles.js'
import { teams } from './teams.js'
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
 * the organization's key `wo_…` or a session (today the API's own live dictation ticket), and answers either nothing
 * (fail: the route answers 401 and stops) or the caller: `organizationId`, `userId` and the `credential` kind, with
 * every module built for those two ids. No route parses or checks a credential itself; a new kind of credential (a
 * Clerk session, when a browser calls the API directly) is added here, never in a route.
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
    if ((ticket ?? user ?? org)?.[1] !== organizationId) return
    let userId: string | undefined
    let live: LiveTicket | undefined
    if (ticket) {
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
    const solutionId = user || ticket ? applicationOf(member, organizationId, origin) : origin?.(organizationId, undefined)
    const members = access(db, tenant, member, solutionId, extension, value => origin?.(organizationId, value))
    // The organization's owner and its Admins manage every member's records.
    const manager = async () => tenant.ownedBy === userId || await members.admin()
    // Only an application's own organization has common roles (API 10). Community's one organization is its own.
    const applicationOrganization = extension ? extension.applicationOrganization === true : true
    const credential: Credential = ticket ? 'live-ticket' : user ? 'user-key' : 'organization-key'
    const contextsApi = contexts(db, organizationId, userId, solutionId, manager, credential)
    const capabilitiesApi = capabilities(db, organizationId, userId, solutionId, manager, credential)
    const agentsApi = agents(db, organizationId, userId, solutionId, contextsApi, capabilitiesApi, manager, credential)
    return { organizationId, userId, credential,
      searches: ideaSearches(db, organizationId, userId),
      socialGroups: socialGroups(db, organizationId, userId, solutionId),
      sources: sources(db, organizationId, userId, solutionId),
      works: works(db, organizationId, userId, solutionId),
      draft: draft(db, organizationId, userId, solutionId),
      library: library(db, organizationId),
      published: published(db, organizationId),
      settings: modelSettings(db.settings, organizationId, userId),
      memberSettings: memberModelSettings(db.settings, organizationId, userId),
      dictation: dictation(db, organizationId, userId, solutionId),
      dictationLive: liveTickets(db, organizationId, userId),
      activity: activity(db, organizationId, userId, manager),
      usage: usage(db, organizationId),
      saveProfile: profileWrite(db, organizationId, userId),
      live: live && liveSession(db, organizationId, userId, live, solutionId),
      connectionStatus: connectionStatus(db, organizationId, userId),
      members,
      capabilities: capabilitiesApi,
      commands: commands(db, organizationId, userId, solutionId, capabilitiesApi, contextsApi, manager),
      roles: roles(db, organizationId, userId, solutionId, manager, applicationOrganization),
      teams: teams(db, organizationId, userId, solutionId, manager),
      contexts: contextsApi,
      mcp: editorMcp(db, contextsApi, capabilitiesApi),
      agents: agentsApi,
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
