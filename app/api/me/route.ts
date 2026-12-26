import { createNextHandlers } from '@wrightery/api/next'

// Who is calling, from the shared credential check (a member's or the organization's key, or a Clerk session).
export const runtime = 'nodejs'
export const { GET } = createNextHandlers()
