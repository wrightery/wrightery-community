import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { resolve } from 'node:path'
import { execve } from 'node:process'

export function developmentPort(fallback, configured, args) {
  let port = configured ?? fallback
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') continue
    if (arg === '-p' || arg === '--port') port = args[++i]
    else if (arg.startsWith('--port=')) port = arg.slice(7)
    else throw Error('Expected -p PORT or --port PORT')
  }
  if (!/^[1-9]\d{0,4}$/.test(port ?? '') || Number(port) > 65535) throw Error('Invalid development port')
  return port
}

export function developmentEnv(env, local, read = path => parseEnv(readFileSync(path, 'utf8'))) {
  const settings = { ...local, ...env }
  if (settings.NODE_ENV && settings.NODE_ENV !== 'development' ||
      settings.WRIGHTERY_PROFILE && settings.WRIGHTERY_PROFILE !== 'development')
    throw Error('Development profile required')
  const source = settings.WRIGHTERY_DEV_SETTINGS
  if (source) {
    // Only import remote adapter settings. Never inherit another service's ports or application identities.
    const remote = read(source)
    for (const name of ['DATABASE_URI', 'DATABASE_KEY', 'DATABASE_ID', 'DATABASE_CONTAINER_ID_FOR_DATA',
      'DATABASE_CONTAINER_ID_FOR_SETTINGS', 'ENCRYPTION_KEY', 'STORAGE_URI', 'STORAGE_KEY',
      'STORAGE_PRIVATE_CONTAINER', 'STORAGE_PUBLIC_CONTAINER', 'RAG_ENABLED', 'TASK_REQUEST_QUEUE_NAME']) {
      if (remote[name] && !settings[name]) settings[name] = remote[name]
    }
    // The model gateway key, under the serving Platform's name for it.
    if (remote.LLM_OPENROUTER_KEY && !settings.MODEL_GATEWAY_KEY) settings.MODEL_GATEWAY_KEY = remote.LLM_OPENROUTER_KEY
  }
  if (settings.DATABASE_URI && !/^https:\/\/[a-z0-9-]+-dev\.documents\.azure\.com(?::443)?\/?$/.test(settings.DATABASE_URI))
    throw Error('Expected a remote development database')
  return { ...settings, NODE_ENV: 'development', WRIGHTERY_PROFILE: 'development' }
}

// Runs the host's server entry (server.ts or server.mjs, which calls `startServer` from `@wrightery/api/server`) in
// development mode: the Next.js app with hot reload and the live dictation WebSocket on one port.
if (import.meta.main) {
  const file = '.env.development.local'
  const env = developmentEnv(process.env, existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {})
  const port = developmentPort(process.argv[2], env.PORT, process.argv.slice(4))
  const entry = ['server.ts', 'server.mjs'].find(name => existsSync(resolve(name)))
  if (!entry) throw Error('Expected server.ts or server.mjs')
  if (!env.DATABASE_URI || !env[process.argv[3]])
    console.warn('Missing database or organization configuration. Protected requests will be refused.')
  execve(process.execPath, [process.execPath, resolve(entry)], { ...env, PORT: port })
}
