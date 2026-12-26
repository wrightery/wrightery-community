import { verifyToken } from '@clerk/backend'

// A signed-in person's Clerk session, the third credential kind the shared check (`openOrganization`, auth.ts) takes
// (owner, 2026-12-26). It was checked by `/api/me` on its own (`sessionResponse` in next.ts); now only the shared check
// reads it. It names a sign-in, never an email: the account is the User whose sign-in (`authProvider` ending in the
// session's issuer, and `externalId`) is the session's subject.
export const SESSION_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export type SessionIdentity = { issuer: string; subject: string }

/** The session's issuer and subject when `token` is a valid, active Clerk session of this installation; else nothing. */
export async function verifySession(token: string, env: Partial<NodeJS.ProcessEnv> = process.env): Promise<SessionIdentity | undefined> {
  const { CLERK_JWT_KEY: jwtKey, CLERK_ISSUER: issuer, CLERK_AUTHORIZED_PARTIES: parties } = env
  if (!jwtKey || !issuer || !parties || token.length > 4096 || !SESSION_TOKEN.test(token)) return
  const authorizedParties = parties.split(',').map(value => value.trim()).filter(Boolean)
  const session = await verifyToken(token, { jwtKey, authorizedParties }).catch(() => null)
  if (session && session.iss === issuer && session.azp && authorizedParties.includes(session.azp) &&
      session.sid && session.sub && session.sts !== 'pending') return { issuer, subject: session.sub }
}
