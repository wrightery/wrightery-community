import { createNextHandlers } from '@wrightery/api/next'

export const runtime = 'nodejs'
export const { GET, POST, PUT, DELETE } = createNextHandlers()
