import { host, bindInstallation, connect, type Database, type Resolve } from './index.js'

export type HostOptions = {
  configKey: string
  open: (input: unknown, db: Database) => Resolve | Promise<Resolve>
}

/** Community's host: one organization, bound once at setup (`WRIGHTERY_ORGANIZATION`). */
export const defaults: HostOptions = { configKey: 'WRIGHTERY_ORGANIZATION', open: (input, db) =>
  bindInstallation(input, db, false, JSON.parse(process.env.WRIGHTERY_AUTH_PROVIDERS ?? '{}')) }

export function createNextHandlers(options: HostOptions = defaults) {
  const handle = host(() => {
    const settings = process.env[options.configKey]
    if (!settings) throw Error('Missing API configuration')
    return options.open(JSON.parse(settings), connect())
  })
  return { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle }
}

// GET /api/me answers through the shared credential check like every route (auth.ts, index.ts): a Clerk session is
// one of its credential kinds, and no route checks a credential itself (owner, 2026-12-26). The app's route file
// re-exports the host's GET, as its other API routes do.

export function versionResponse() {
  const version = process.env.API_BUILD_VERSION ?? 'unknown'
  const sha = process.env.API_BUILD_SHA ?? 'unknown'
  const builtAt = process.env.API_BUILT_AT ?? 'unknown'
  return Response.json({ version, sha, buildId: version + '+' + sha, builtAt },
    { headers: { 'Cache-Control': 'no-store' } })
}
