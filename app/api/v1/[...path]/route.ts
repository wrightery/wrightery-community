import { host, openOrganization, parseOrganization } from '@wrightery/api'

export const runtime = 'nodejs'

const handle = host(() => {
  const config = parseOrganization(JSON.parse(process.env.WRIGHTERY_ORGANIZATION ?? 'null'))
  return openOrganization(config, process.env.WRIGHTERY_DATA_DIR || '.data').resolve
})

export { handle as GET, handle as POST, handle as PUT, handle as DELETE }
