import type { Container } from '@azure/cosmos'
import { catalog } from '@wrightery/models'

// Credits (API 07). The organization record keeps the balance and the open holds; every change to them is one write
// conditional on its ETag, retried after a short random pause. A call holds the most it can cost, then settles at
// what it really cost. The action's ID names both its hold and its CreditUsage record, so a retry never charges twice.

export const ACTION_OTHER = 0
export const ACTION_DICTATION = 1
export const ACTION_CHAT = 2
export const HELD = 0
export const SETTLED = 1
export const RELEASED = -1
export const SUCCEEDED = 1
export const FAILED = -1
/** What a breakdown entry paid for (API 07 `service`); dictation is transcription. */
export const SERVICE_TRANSCRIPTION = 3
const HOLD_MS = 2 * 60 * 60_000
const ATTEMPTS = 20
const PAUSE_MS = [10, 250]

export type Hold = { credits: number; createdAt: string; expiresAt: string }
export type Organization = { id: string; partitionKey: string; entityName: string; creditBalance?: number
  creditReservations?: Record<string, Hold>; updatedAt?: string; _etag: string }
/** What one model used and cost: what it paid for (`service`), its units each named (`seconds`, `inputTokens`, …). */
export type Usage = { model: string; gateway?: 1 | 2 | 3 | 4 | 5; service: number; usd: number; seconds?: number; inputTokens?: number; cachedInputTokens?: number
  outputTokens?: number; images?: number; characters?: number; calls?: number }

/** Credits for a cost in USD, at the catalog's rate. Kept fractional. */
export const creditsFor = (usd: number) => usd * catalog.creditsPerUsd

const holdsOf = (org: Organization) => ({ ...(org.creditReservations ?? {}) })
const withHolds = (org: Organization, holds: Record<string, Hold>, now: Date, balance: number): Organization => {
  const { creditReservations: _, ...rest } = org
  return { ...rest, creditBalance: balance, ...(Object.keys(holds).length ? { creditReservations: holds } : {}),
    updatedAt: now.toISOString() }
}

/**
 * The organization after holding up to `desired` credits for `id`, at least `minimum`: expired holds refunded first.
 * `held` is what was taken; `short` is the balance when even the minimum doesn't fit. An existing hold for the same
 * ID is kept as it is (`org` undefined: nothing to write).
 */
export function reserve(org: Organization, id: string, minimum: number, desired: number, now = new Date()):
  { org?: Organization; held: number } | { org?: Organization; short: number } {
  const holds = holdsOf(org)
  if (holds[id]) return { held: holds[id].credits }
  let refund = 0
  for (const [key, hold] of Object.entries(holds)) {
    if (Date.parse(hold.expiresAt) <= now.getTime()) { refund += hold.credits; delete holds[key] }
  }
  // Debt stays debt: an expired refund adds to a negative balance, it never resets it.
  const balance = (org.creditBalance ?? 0) + refund
  if (balance < minimum) return { ...(refund ? { org: withHolds(org, holds, now, balance) } : {}), short: balance }
  const held = Math.min(balance, Math.max(minimum, desired))
  holds[id] = { credits: held, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + HOLD_MS).toISOString() }
  return { org: withHolds(org, holds, now, balance - held), held }
}

/**
 * The organization after settling `id` at `actual` credits: the rest of the hold back, or the difference charged even
 * into debt (`overshoot` is the part past zero). Undefined when there is no hold: it was already settled or released.
 */
export function reconcile(org: Organization, id: string, actual: number, now = new Date()):
  { org: Organization; overshoot: number } | undefined {
  const holds = holdsOf(org)
  const hold = holds[id]
  if (!hold) return
  delete holds[id]
  const balance = org.creditBalance ?? 0
  const extra = Math.max(0, actual - hold.credits)
  const overshoot = Math.max(0, extra - Math.max(0, balance))
  return { org: withHolds(org, holds, now, balance + hold.credits - Math.max(0, actual)), overshoot }
}

const pause = () => new Promise(done => setTimeout(done, PAUSE_MS[0] + Math.random() * (PAUSE_MS[1] - PAUSE_MS[0])))

/** One conditional change of the organization record, retried on a lost race. `busy` after every race is lost. */
async function change<T>(data: Container, organizationId: string, userId: string, mutate: (org: Organization) => { org?: Organization; result: T }) {
  const item = data.item(organizationId, organizationId)
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const { resource: org } = await item.read<Organization>()
    if (!org || org.id !== organizationId || org.partitionKey !== organizationId || org.entityName !== 'Organization')
      throw Error('Organization record not found')
    const { org: next, result } = mutate(org)
    if (!next) return { result }
    try {
      await item.replace({ ...next, modifiedBy: userId }, { accessCondition: { type: 'IfMatch', condition: org._etag } })
      return { result }
    } catch (error) {
      if ((error as { code?: number }).code !== 412) throw error
      await pause()
    }
  }
  return { busy: true as const }
}

type UsageRecord = { id: string; partitionKey: string; organizationId: string; entityName: 'CreditUsage'; actionType: number
  actorUserId: string; status: number; outcome?: number; title?: string; credits?: number; usd?: number; overshootCredits?: number; creditsPerUsd?: number
  breakdown?: (Usage & { credits: number })[]; ownerEntityName?: string; ownerId?: string; solutionId?: string
  ownedBy: string; ownedAt: string; createdAt: string; createdBy: string; updatedAt: string; updatedBy: string; _etag?: string }

export type Refusal = { status: 402; balance: number; required: number } | { status: 503 } | { status: 409 }

/** `solutionId` is the application the member acts through, when the server knows it (API 01). */
export function credits(data: Container, organizationId: string, userId: string, solutionId?: string, runOrganizationId?: string) {
  const record = (id: string) => data.item(id, organizationId)
  function usageRecord(id: string, actionType: number, owner?: { entityName: string; id: string }) {
    const now = new Date().toISOString()
    return { id, partitionKey: organizationId, organizationId, entityName: 'CreditUsage', actionType,
      actorUserId: userId, ...(owner ? { ownerEntityName: owner.entityName, ownerId: owner.id } : {}),
      ...(solutionId ? { solutionId } : {}), ownedBy: userId, ownedAt: now,
      ...(runOrganizationId && runOrganizationId !== organizationId ? { runOrganizationId } : {}),
      createdAt: now, createdBy: userId, updatedAt: now, updatedBy: userId, modifiedBy: userId }
  }
  async function read(id: string) {
    const { resource: row } = await record(id).read<UsageRecord>()
    if (row && row.partitionKey === organizationId && row.entityName === 'CreditUsage') return row
  }
  async function finish(id: string, status: number, usage: Usage[], overshoot: number, outcome?: number) {
    const row = await read(id)
    if (!row) return
    const breakdown = usage.map(entry => ({ ...entry, credits: creditsFor(entry.usd) }))
    const usd = breakdown.reduce((sum, entry) => sum + entry.usd, 0)
    const now = new Date().toISOString()
    await record(id).replace({ ...row, status, ...(outcome !== undefined ? { outcome } : {}), usd, credits: creditsFor(usd),
      creditsPerUsd: catalog.creditsPerUsd, breakdown, ...(overshoot > 0 ? { overshootCredits: overshoot } : {}),
      updatedAt: now, updatedBy: userId, modifiedBy: userId })
  }
  return {
    /**
     * Hold up to `desired` credits (at least `minimum`) for the action `id`. A record of the same ID that is already
     * settled or released is 409: that action is done.
     */
    async hold(id: string, actionType: number, minimum: number, desired: number, owner?: { entityName: string; id: string }):
      Promise<{ held: number } | Refusal> {
      const existing = await read(id)
      if (existing && existing.status !== HELD) return { status: 409 }
      const outcome = await change(data, organizationId, userId, org => {
        const result = reserve(org, id, minimum, desired)
        return { org: result.org, result }
      })
      if ('busy' in outcome) return { status: 503 }
      const result = outcome.result
      if ('short' in result) return { status: 402, balance: result.short, required: minimum }
      if (!existing) {
        try {
          await data.items.create({ ...usageRecord(id, actionType, owner), status: HELD })
        } catch (error) {
          if ((error as { code?: number }).code !== 409) throw error
        }
      }
      return { held: result.held }
    },
    /**
     * Settle the action at what it used: the rest of the hold back, or the difference charged into debt. `result` is
     * the record's `outcome`, whether the action did its work: a failed call that reports a cost is settled as `FAILED`.
     */
    async settle(id: string, usage: Usage[], result = SUCCEEDED) {
      const actual = creditsFor(usage.reduce((sum, entry) => sum + entry.usd, 0))
      const outcome = await change(data, organizationId, userId, org => {
        const settled = reconcile(org, id, actual)
        return { org: settled?.org, result: settled ? settled.overshoot : undefined }
      })
      if ('busy' in outcome) return { status: 503 as const }
      if (outcome.result !== undefined) await finish(id, SETTLED, usage, outcome.result, result)
      return { credits: actual }
    },
    /** Give the whole hold back: the provider refused without cost (`FAILED`), or the action never started (none). */
    async release(id: string, result?: number) {
      const outcome = await change(data, organizationId, userId, org => {
        const released = reconcile(org, id, 0)
        return { org: released?.org, result: !!released }
      })
      if (!('busy' in outcome) && outcome.result) await finish(id, RELEASED, [], 0, result)
    },
    // The requester supplied their own key. Only that case bypasses the credit hold.
    async personalChat(id: string, entry: Omit<Usage, 'usd' | 'gateway'>, owner?: { entityName: string; id: string }, outcome = SUCCEEDED) {
      await data.items.create({ ...usageRecord(id, ACTION_CHAT, owner), status: SETTLED, outcome,
        usd: 0, credits: 0, creditsPerUsd: catalog.creditsPerUsd, breakdown: [{ ...entry, gateway: 1, usd: 0, credits: 0 }] })
    },
    read,
  }
}

/**
 * A video edit can involve a planning call, a web lookup and a final answer. Keep one reservation
 * until the whole turn succeeds. Each subsequent call needs its own maximum plus the cost so far.
 * The existing settlement writes one invoice with the individual model and search lines.
 * A member's own provider usage is still recorded immediately at zero Wrightery credits.
 */
export function videoCredits(data: Container, org: string, user: string, solution: string | undefined,
  publisher: string, agent: string) {
  const pay = credits(data, org, user, solution, publisher)
  let reservation: string | undefined
  const entries: Usage[] = []
  let spent = 0
  const payment: typeof pay = {
    ...pay,
    async hold(id, action, minimum, desired) {
      if (!reservation) {
        const result = await pay.hold(id, action, minimum, desired, {entityName:'Agent', id:agent})
        if ('held' in result) reservation = id
        return result
      }
      const key = reservation
      // Resize the original reservation in one conditional write, never release it between calls.
      const outcome = await change(data, org, user, current => {
        const start = reconcile(current, key, 0)
        if (!start) throw Error('Video reservation expired')
        const next = reserve(start.org, key, spent + minimum, spent + desired)
        return {org:next.org, result:next}
      })
      if ('busy' in outcome) return {status:503}
      const result = outcome.result
      if ('short' in result) return {status:402, balance:result.short, required:spent + minimum}
      return {held:result.held - spent}
    },
    async settle(_id, usage) {
      const amount = creditsFor(usage.reduce((sum, line) => sum + line.usd, 0))
      entries.push(...usage)
      spent += amount
      return {credits:amount}
    },
    // A refused lookup may still try another engine. The turn owns the reservation until finish.
    async release() {},
  }
  return { payment, async finish(success: boolean) {
    if (!reservation) return
    const id = reservation
    reservation = undefined
    if (!success || !entries.length) return pay.release(id, FAILED)
    const result = await pay.settle(id, entries)
    if ('status' in result) {
      await pay.release(id, FAILED)
      throw Error('Could not settle video reply')
    }
  } }
}
