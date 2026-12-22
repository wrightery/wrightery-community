import { host, openOrganization, parseOrganization, type Resolve } from './index.js'

export type HostOptions = {
  configKey: string
  open: (input: unknown, directory: string) => { resolve: Resolve }
}

const defaults: HostOptions = {
  configKey: 'WRIGHTERY_ORGANIZATION',
  open: (input, directory) => openOrganization(parseOrganization(input), directory),
}

// Read server settings on first request. All verbs share one initialized handler.
export function createNextHandlers(options: HostOptions = defaults) {
  const handle = host(() => {
    const settings = process.env[options.configKey]
    if (!settings) throw Error('Missing API configuration')
    const directory = process.env.WRIGHTERY_DATA_DIR || '.data'
    return options.open(JSON.parse(settings), directory).resolve
  })
  return { GET: handle, POST: handle, PUT: handle, DELETE: handle }
}
