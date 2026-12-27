import type { JSONValue } from '@azure/cosmos'
import { applicationInvitations, memberSocial, socialStore, type Member } from './chat-invitations.js'
import { conversations } from './chats.js'
import { ACTIVE, active, isUser, memberKeys, providersOf, signInsOf, usable, uuidPattern, type RecordHeader } from './credentials.js'
import type { Database } from './store.js'
import { roster, type Filters } from './roster.js'

type Profile = { email: string; firstName?: string; lastName?: string; displayName?: string }
export type SignIn = Profile & { authProvider: string; externalId: string }
type User = RecordHeader & Profile & { externalId?: string; solutionIds?: string[]; createdAt?: string; updatedAt?: string; updatedBy?: string
  avatar?: string; handle?: string; timeZone?: string; _etag: string }
type Tenant = RecordHeader & { name?: string; plan?: string; creditBalance?: number }

export function providerMap(input: unknown = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected provider mapping')
  const map = new Map<string, string>()
  for (const [provider, solution] of Object.entries(input)) {
    const app = /^clerk:([a-z0-9-]+):https:\/\/[a-z0-9.-]+$/.exec(provider)?.[1]
    if (!app || app !== solution || map.size && ![...map.values()].includes(app))
      throw Error('Invalid application provider')
    map.set(provider, app)
  }
  return map
}

async function tenantOf(db: Database, id: string) {
  const { resource } = await db.data.item(id, id).read<Tenant>()
  if (active(resource, id, id) && resource.entityName === 'Organization') return resource
}

// One partition per lookup. Defer mutation until the host has selected one unambiguous account.
// A sign-in answers to the account whose own identity (`authProvider` + `externalId`) it is, or one that lists it in
// `signIns` (an identity an operator linked to it, matched exactly the same way): never to an email address. Of the
// accounts that answer, a usable one wins; a disabled one (a retired duplicate) answers only when no usable one does,
// and then refuses. Two usable ones are ambiguous.
export async function findAccount(db: Database, org: string, input: SignIn, solution: string) {
  const { authProvider, externalId, email } = input
  const query = (filter: string, parameters: { name: string; value: string | Record<string, string> }[]) =>
    db.data.items.query<User>({
      // Enough rows to see a usable account behind retired duplicates, and a second usable one.
      query: `SELECT TOP 10 * FROM c WHERE c.organizationId = @org AND NOT IS_DEFINED(c.garbageBinAt)
        AND (c.entityName = 'User' OR (c.entityName = 'Member' AND c.entityType = 'User'))
        AND ${filter}`,
      parameters: [{ name: '@org', value: org }, ...parameters],
    }, { partitionKey: org }).fetchAll()
  const { resources: accounts } = await query(
    '((c.authProvider = @provider AND c.externalId = @subject) OR ARRAY_CONTAINS(c.signIns, @identity, true))',
    [{ name: '@provider', value: authProvider }, { name: '@subject', value: externalId },
      { name: '@identity', value: { authProvider, externalId } }])
  const current = accounts.filter(row => usable(row.status))
  if (current.length > 1) throw Error('Ambiguous account')
  const row = current[0] ?? accounts[0] ?? (await query(
    'c.pending = true AND LOWER(c.email) = @email AND ARRAY_CONTAINS(c.solutionIds, @solution) ORDER BY c.createdAt DESC',
    [{ name: '@email', value: email.toLowerCase() }, { name: '@solution', value: solution }])).resources[0]
  if (!row) return
  const invite = accounts.length === 0
  return { invite, usable: usable(row.status), createdAt: row.createdAt ?? '', async accept() {
    if (!uuidPattern.test(row.id) || !isUser(row) || !active({ ...row, pending: invite ? false : row.pending }, org, row.id))
      return
    if (!invite && !signInsOf(row).some(one => one.authProvider === authProvider && one.externalId === externalId))
      return
    if (invite && (!row.pending || row.externalId || row.email.toLowerCase() !== email.toLowerCase() ||
        !Array.isArray(row.solutionIds) || !row.solutionIds.includes(solution) ||
        row.authProvider && row.authProvider !== 'clerk' && row.authProvider !== authProvider)) return
    const tenant = await tenantOf(db, org)
    if (!tenant) return
    let user = row
    if (invite || !row.solutionIds?.includes(solution)) {
      if (!row._etag) throw Error('Missing version')
      user = { ...row, solutionIds: [...new Set([...(row.solutionIds ?? []), solution])],
        updatedAt: new Date().toISOString(), updatedBy: row.id }
      if (invite) Object.assign(user, { pending: false, externalId, authProvider,
        displayName: row.displayName ?? input.displayName, firstName: row.firstName ?? input.firstName,
        lastName: row.lastName ?? input.lastName })
      await db.data.item(row.id, org).replace(user, { accessCondition: { type: 'IfMatch', condition: row._etag } })
    }
    const { id, name, plan = 'free', creditBalance = 0 } = tenant
    return { isNew: invite, organization: { id, name, plan, creditBalance },
      user: { id: user.id, organizationId: org, entityType: user.entityType, authProvider, email: user.email,
        displayName: user.displayName, firstName: user.firstName, lastName: user.lastName, avatar: user.avatar,
        handle: user.handle, timeZone: user.timeZone, solutionIds: user.solutionIds, status: ACTIVE } }
  } }
}

// `allowed` names the sign-ins that may act here; any of the member's own (its primary or a linked one) will do.
export async function issueForMember(db: Database, org: string, userId: string, actor: string,
  solution?: string, allowed?: (provider: string) => boolean) {
  const { resource } = await db.data.item(userId, org).read<RecordHeader>()
  if (!active(resource, org, userId) || !isUser(resource) ||
      allowed && !providersOf(resource).some(allowed) || !await tenantOf(db, org)) return
  return memberKeys(db, org, userId).issue(actor, solution)
}

function credits(row: Tenant) {
  return { organizationId: row.id, plan: row.plan ?? 'free', balance: row.creditBalance ?? 0 }
}

export async function readCredits(db: Database, org: string) {
  const row = await tenantOf(db, org)
  return row && credits(row)
}

export async function readProfile(db: Database, org: string, id: string, allowed: (provider: string) => boolean) {
  const { resource: row } = await db.data.item(id, org).read<RecordHeader & Record<string, unknown>>()
  if (!active(row, org, id) || !isUser(row) || !providersOf(row).some(allowed) ||
      !await tenantOf(db, org)) return
  const fields = ['id', 'email', 'firstName', 'lastName', 'displayName', 'handle', 'avatar', 'specialty',
    'tagline', 'description', 'timeZone']
  return { profile: Object.fromEntries(fields.map(k => [k, typeof row[k] === 'string' ? row[k] : ''])) }
}

export type Extension = {
  /**
   * Whether this organization is an application's own organization (its App Organization), whose owner and Admins run
   * what the application gives every member: only there may a role be common (API 10). A host that passes an extension
   * says so explicitly; without an extension (Community, one organization) the organization is the application's own.
   */
  applicationOrganization?: boolean
  /** The organization publishing this member’s application team, from a trusted directory grant. */
  teamSpace?: (solution: string) => string | undefined
  videoTeam?: (solution: string) => { id: string; site: string } | undefined
  socialUnitUsd?: number
  credits?: (target: string) => ReturnType<typeof readCredits>
  profile?: (target: string, id: string) => ReturnType<typeof readProfile>
  find?: (input: SignIn, solution: string) => ReturnType<typeof findAccount>
  issue?: (target: string, userId: string) => ReturnType<typeof issueForMember>
  /** The other organizations whose members the application reaches (Premium's grants): people are found there too. */
  organizations?: () => string[]
  /**
   * Where the application keeps its invitations and friends when a member's own key calls (its App Organization).
   * The application's organization key always uses its own organization. None: sharing isn't reachable with a member key.
   */
  socialSpace?: (solution: string) => string | undefined
}

export function access(db: Database, tenant: RecordHeader, member: RecordHeader, solution: string | undefined,
  extension?: Extension, provider?: (value: string) => string | undefined) {
  const org = tenant.id
  async function admin() {
    if (member.isRootAdmin === true || member.entityName === 'User' && member.entityType === 'Admin') return true
    if (!Array.isArray(member.roleIds) || !member.roleIds.length) return false
    const { resources } = await db.data.items.query<string>({
      query: `SELECT TOP 2 VALUE c.id FROM c WHERE c.organizationId = @org AND c.entityName = 'Role'
        AND NOT IS_DEFINED(c.garbageBinAt) AND LOWER(TRIM(c.name)) = 'admin'`,
      parameters: [{ name: '@org', value: org }],
    }, { partitionKey: org }).fetchAll()
    return resources.length === 1 && member.roleIds.includes(resources[0])
  }
  async function profile(target: string, id: string, application: boolean) {
    if (!solution) return
    if (application ? !await admin() : (target !== org || id !== member.id)) return
    if (target === org) return readProfile(db, org, id, value => provider?.(value) === solution)
    return extension?.profile?.(target, id)
  }
  // Sharing (chat-invitations.ts): the application's social space, and its members wherever they are.
  const spaceOf = (application: boolean) => application ? org : extension ? extension.socialSpace?.(solution ?? '') : org
  const reach = () => [org, ...(extension?.organizations?.() ?? [])]
  const ofApplication = (row: RecordHeader) => !!solution && providersOf(row).some(value => provider?.(value) === solution)
  const asMember = (row: User): Member => {
    const email = (row.email ?? '').toLowerCase()
    const handle = (row.handle ?? '').trim().replace(/^@+/, '')
    return { organizationId: row.organizationId, userId: row.id, email,
      name: row.displayName?.trim() || [row.firstName, row.lastName].filter(Boolean).join(' ').trim() || email.split('@')[0] || 'A member',
      handle: handle === row.id ? '' : handle, photo: row.avatar ?? '' }
  }
  const usersWhere = (filter: string, parameters: { name: string; value: JSONValue }[], target: string) =>
    db.data.items.query<User>({
      query: `SELECT * FROM c WHERE c.organizationId = @org AND NOT IS_DEFINED(c.garbageBinAt)
        AND (c.entityName = 'User' OR (c.entityName = 'Member' AND c.entityType = 'User')) AND ${filter}`,
      parameters: [{ name: '@org', value: target }, ...parameters],
    }, { partitionKey: target }).fetchAll().then(({ resources }) => resources.filter(row => row.partitionKey === target && ofApplication(row)))
  /** The application's members among these ids (at most 100), as their records say now, in any organization it reaches. */
  async function people(ids: string[]) {
    const wanted = [...new Set(ids.filter(id => uuidPattern.test(id)).map(id => id.toLowerCase()))].slice(0, 100)
    const found = new Map<string, Member>()
    if (!wanted.length) return found
    for (const target of reach())
      for (const row of await usersWhere('ARRAY_CONTAINS(@ids, c.id)', [{ name: '@ids', value: wanted }], target))
        if (!found.has(row.id)) found.set(row.id, asMember(row))
    return new Map(wanted.flatMap(id => found.has(id) ? [[id, found.get(id)!] as const] : []))
  }
  /** A current member of the application in that organization, else undefined. */
  async function memberOf(target: string, id: string) {
    if (!reach().includes(target)) return
    const { resource: row } = await db.data.item(id, target).read<User>()
    return active(row, target, id) && isUser(row) && ofApplication(row) ? asMember(row as User) : undefined
  }
  const lookup = { people, member: memberOf }
  return {
    admin,
    /** For the application's organization key: whether an address belongs to a current member, and members by id. */
    async directory(application: boolean) {
      if (!application || !solution || !await admin()) return
      return {
        people,
        async exists(email: string) {
          for (const target of reach()) {
            const rows = await usersWhere('LOWER(c.email) = @email', [{ name: '@email', value: email.trim().toLowerCase() }], target)
            if (rows.some(row => active(row, target, row.id))) return true
          }
          return false
        },
      }
    },
    /** A member's invitations, shared chats, friends, waiting conversations and notices. */
    async social(target: string, id: string, application: boolean) {
      const space = spaceOf(application)
      if (!solution || !space || !await profile(target, id, application)) return
      const self = await memberOf(target, id)
      if (!self) return
      const app = solution
      const ownsChat = async (chatId: string) => {
        const { resource } = await db.data.item(`${app}-chat-${chatId}`, target).read<RecordHeader & { userId?: string; solutionId?: string }>()
        return !!resource && resource.entityName === 'MemberChat' && resource.organizationId === target && resource.userId === id &&
          resource.solutionId === app && !('garbageBinAt' in resource)
      }
      return memberSocial(socialStore(db, space, app, member.id), self, lookup, application, ownsChat)
    },
    /** The application's own invitation routes (a join link's invitation, a send's outcome), for its organization key. */
    async invitations(application: boolean) {
      const space = spaceOf(application)
      if (!application || !solution || !space || !await admin()) return
      return applicationInvitations(socialStore(db, space, solution, member.id), lookup)
    },
    async credits(target: string, application: boolean) {
      if (target === org) return credits(tenant)
      if (application && solution && await admin()) return extension?.credits?.(target)
    },
    profile,
    async chats(target: string, id: string, application: boolean) {
      if (!solution || !await profile(target, id, application)) return
      const space = spaceOf(application)
      return conversations(db,target,id,solution,space ? socialStore(db,space,solution,member.id) : undefined)
    },
    status: memberKeys(db, org, member.id).status,
    issue: (target: string, id: string) => target === org
      ? issueForMember(db, org, id, member.id, solution) : extension?.issue?.(target, id),
    find(input: SignIn) {
      if (!solution || provider?.(input.authProvider) !== solution) return
      return extension?.find ? extension.find(input, solution) : findAccount(db, org, input, solution)
    },
    list: async (filters: Filters) => roster(db, org, filters,
      tenant.ownedBy === member.id || await admin() ? undefined : member.id, solution),
  }
}
