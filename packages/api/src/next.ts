import { verifyToken } from '@clerk/backend'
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

// Session identity is a Clerk subject. It grants no access to member data.
export async function sessionResponse(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  const { CLERK_JWT_KEY: jwtKey, CLERK_ISSUER: issuer, CLERK_AUTHORIZED_PARTIES: parties } = process.env
  if (!jwtKey || !issuer || !parties)
    return Response.json({ error: 'service-unavailable' }, { status: 503, headers })
  const authorizedParties = parties.split(',').map(value => value.trim()).filter(Boolean)
  const auth = request.headers.get('authorization')
  const token = auth === null ? /(?:^|;\s*)__session=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
    : /^Bearer (\S+)$/i.exec(auth)?.[1]
  if (token) {
    const session = await verifyToken(token, { jwtKey, authorizedParties }).catch(() => null)
    if (session && session.iss === issuer && session.azp && authorizedParties.includes(session.azp) &&
        session.sid && session.sub && session.sts !== 'pending')
      return Response.json({ userId: session.sub }, { headers })
  }
  return Response.json({ error: 'unauthorized' }, { status: 401, headers })
}

export function versionResponse() {
  const version = process.env.API_BUILD_VERSION ?? 'unknown'
  const sha = process.env.API_BUILD_SHA ?? 'unknown'
  const builtAt = process.env.API_BUILT_AT ?? 'unknown'
  return Response.json({ version, sha, buildId: version + '+' + sha, builtAt },
    { headers: { 'Cache-Control': 'no-store' } })
}
