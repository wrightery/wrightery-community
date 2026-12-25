import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { credits, reserve, reconcile, creditsFor, ACTION_OTHER, HELD, SETTLED, RELEASED, type Organization } from '@wrightery/api'
import { fixture } from '@wrightery/api/testing'

const org = (balance: number, holds?: Organization['creditReservations']): Organization =>
  ({ id: 'o', partitionKey: 'o', entityName: 'Organization', creditBalance: balance, ...(holds ? { creditReservations: holds } : {}), _etag: 'e' })
const now = new Date('2026-12-22T12:00:00Z')

test('a hold takes what fits, refunds expired holds in the same write and keeps debt as debt', () => {
  const taken = reserve(org(100), 'a', 10, 30, now)
  assert.ok('held' in taken && taken.held === 30 && taken.org!.creditBalance === 70)
  assert.equal(taken.org!.creditReservations!.a.expiresAt, '2026-12-22T14:00:00.000Z')
  const partly = reserve(org(20), 'b', 10, 30, now)
  assert.ok('held' in partly && partly.held === 20 && partly.org!.creditBalance === 0)
  const short = reserve(org(5), 'c', 10, 30, now)
  assert.deepEqual(short, { short: 5 })
  const expired = { old: { credits: 40, createdAt: '2026-12-22T09:00:00Z', expiresAt: '2026-12-22T11:00:00Z' } }
  const refunded = reserve(org(-15, expired), 'd', 10, 10, now)
  assert.ok('held' in refunded && refunded.org!.creditBalance === 15 && !refunded.org!.creditReservations!.old)
  const stillShort = reserve(org(-50, expired), 'e', 10, 10, now)
  assert.ok('short' in stillShort && stillShort.short === -10 && stillShort.org!.creditBalance === -10, 'the refund is written even when refused')
  const again = reserve(taken.org!, 'a', 10, 30, now)
  assert.deepEqual(again, { held: 30 }, 'the same action ID holds nothing more')
})

test('settling gives back the rest or charges the difference into debt, and a second settle changes nothing', () => {
  const held = reserve(org(25), 'a', 20, 20, now) as { org: Organization }
  const less = reconcile(held.org, 'a', 12, now)!
  assert.equal(less.org.creditBalance, 13)
  assert.equal(less.org.creditReservations, undefined, 'no holds: the field is absent')
  const more = reconcile(held.org, 'a', 30, now)!
  assert.deepEqual([more.org.creditBalance, more.overshoot], [-5, 5])
  assert.equal(reconcile(less.org, 'a', 12, now), undefined)
  assert.ok(Math.abs(creditsFor(0.0033) - 3.3) < 1e-9)
})

function account(balance: number) {
  const f = fixture()
  const row = f.rows.get(f.organizationId)!
  Object.assign(row, { creditBalance: balance, _etag: 'v0' })
  const pay = credits(f.db.data, f.organizationId, f.members[0].userId)
  const balanceNow = () => f.rows.get(f.organizationId)!.creditBalance as number
  return { f, pay, balanceNow }
}

test('50 holds of 10 at once against 100: exactly 10 succeed and the balance never goes negative', async () => {
  const { pay, balanceNow } = account(100)
  const results = await Promise.all(Array.from({ length: 50 }, () => pay.hold(randomUUID(), ACTION_OTHER, 10, 10)))
  assert.equal(results.filter(r => 'held' in r).length, 10)
  assert.ok(results.every(r => 'held' in r || ('status' in r && r.status === 402)))
  assert.equal(balanceNow(), 0)
})

test('the same action ID holds once; settle and release write the record once; a finished action is 409', async () => {
  const { f, pay, balanceNow } = account(50)
  const id = randomUUID()
  assert.deepEqual(await pay.hold(id, ACTION_OTHER, 10, 10), { held: 10 })
  assert.deepEqual(await pay.hold(id, ACTION_OTHER, 10, 10), { held: 10 })
  assert.equal(balanceNow(), 40)
  assert.equal((await pay.read(id))!.status, HELD)
  await pay.settle(id, [{ model: 'elevenlabs/scribe-v3', service: 3, usd: 0.004, seconds: 70 }])
  assert.equal(balanceNow(), 46)
  const record = (await pay.read(id))!
  assert.equal(record.status, SETTLED)
  assert.equal(record.credits, 4)
  assert.deepEqual(record.breakdown, [{ model: 'elevenlabs/scribe-v3', service: 3, usd: 0.004, seconds: 70, credits: 4 }])
  assert.equal(record.creditsPerUsd, 1000)
  assert.equal(record.actorUserId, f.members[0].userId)
  await pay.settle(id, [{ model: 'elevenlabs/scribe-v3', service: 3, usd: 0.004 }])
  assert.equal(balanceNow(), 46, 'settling twice changes nothing')
  assert.deepEqual(await pay.hold(id, ACTION_OTHER, 10, 10), { status: 409 })
  const other = randomUUID()
  await pay.hold(other, ACTION_OTHER, 10, 10)
  await pay.release(other)
  assert.equal(balanceNow(), 46)
  assert.equal((await pay.read(other))!.status, RELEASED)
})

test('losing every write race is busy, never short of credits', async () => {
  const { f, pay } = account(100)
  const real = f.db.data.item
  ;(f.db.data as unknown as { item: unknown }).item = (id: string, partition: string) =>
    ({ ...real(id, partition), replace: async () => { throw { code: 412 } } })
  assert.deepEqual(await pay.hold(randomUUID(), ACTION_OTHER, 10, 10), { status: 503 })
})
