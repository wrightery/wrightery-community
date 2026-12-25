import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { connect, isLiveTicket, type Resolve } from './index.js'
import { LIVE_PATH, type LiveClient, type LiveLimits } from './live.js'
import { defaults, type HostOptions } from './next.js'

// The API's server: one HTTP server on one port for the Next.js app that answers every request and for the live
// dictation WebSocket (API 06), which Next.js cannot accept. Community and Premium start it from their `server` entry
// with the same options their routes give `createNextHandlers`. Every other upgrade, such as development hot reload, is
// Next.js's own.

export type ServerOptions = Partial<HostOptions> & {
  /** Development mode with hot reload. By default when NODE_ENV is not `production`. */
  dev?: boolean
  /** The Next.js app's folder, by default the current one. */
  dir?: string
  /** By default 127.0.0.1 and PORT. */
  hostname?: string
  port?: number
  live?: LiveLimits
}

type NextApp = { prepare(): Promise<void>; close(): Promise<void>
  getRequestHandler(): (req: IncomingMessage, res: import('node:http').ServerResponse) => Promise<void> }
type NextFactory = (options: { dev: boolean; dir: string; hostname: string; port: number; httpServer: unknown }) => NextApp

const sendLimit = 64 * 1024

// The browser's socket for a session: what arrives before the session listens is kept and handed over in order.
function clientOf(socket: WebSocket): LiveClient {
  const early: [Buffer, boolean][] = []
  let message: ((data: Buffer, binary: boolean) => void) | undefined
  let closed = false
  let close: (() => void) | undefined
  socket.on('message', (data, binary) => {
    const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
    if (message) message(buffer, binary)
    else early.push([buffer, binary])
  })
  socket.on('close', () => { closed = true; close?.() })
  socket.on('error', () => undefined)
  return {
    send: text => { if (socket.readyState === socket.OPEN) socket.send(text) },
    close: (code, reason) => { if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(code, reason) },
    onMessage: listener => { message = listener; for (const [data, binary] of early.splice(0)) listener(data, binary) },
    onClose: listener => { close = listener; if (closed) listener() },
  }
}

/**
 * The upgrade handler for `GET /api/v1/dictation/live?ticket=…`: true when it took the request. The ticket is the only
 * credential, since a browser cannot send headers on a WebSocket. It is checked after the upgrade, so a refusal reaches
 * the browser as an `error` message it can read.
 */
export function liveUpgrade(resolver: () => Promise<Resolve>, limits?: LiveLimits) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: sendLimit, perMessageDeflate: false })
  return (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname.replace(/\/$/, '') !== LIVE_PATH) return false
    sockets.handleUpgrade(request, socket, head, connection => {
      const client = clientOf(connection)
      const ticket = url.searchParams.get('ticket') ?? ''
      const refuse = (code: string, status: number) => {
        client.send(JSON.stringify({ type: 'error', code }))
        client.close(status)
      }
      void (async () => {
        try {
          const valid = [...url.searchParams.keys()].join() === 'ticket' && isLiveTicket(ticket)
          const principal = valid ? await (await resolver())(ticket) : undefined
          if (!principal?.live) return refuse('ticket-invalid', 1008)
          await principal.live(client, limits)
        } catch {
          refuse('unavailable', 1011)
        }
      })()
    })
    return true
  }
}

/** Start the server and listen. Resolves once it listens, with the server and a `close` that stops it and Next.js. */
export async function startServer(options: ServerOptions = {}): Promise<{ server: Server; close: () => Promise<void> }> {
  const { configKey, open } = { ...defaults, ...options }
  const dev = options.dev ?? process.env.NODE_ENV !== 'production'
  const dir = options.dir ?? process.cwd()
  const hostname = options.hostname ?? '127.0.0.1'
  const port = options.port ?? Number(process.env.PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Expected PORT')
  let ready: Promise<Resolve> | undefined
  const resolver = () => ready ??= Promise.resolve().then(() => {
    const settings = process.env[configKey]
    if (!settings) throw Error('Missing API configuration')
    return open(JSON.parse(settings), connect())
  }).catch(error => {
    ready = undefined
    throw error
  })
  const next = createRequire(join(dir, 'package.json'))('next') as NextFactory
  // Next.js adds its own upgrade listener (hot reload) to the server it is given, at its first request. It gets a
  // stand-in, so the live path is never also handed to Next.js, which would close it.
  const nextUpgrades = new EventEmitter()
  const app = next({ dev, dir, hostname, port, httpServer: nextUpgrades })
  await app.prepare()
  const handle = app.getRequestHandler()
  const live = liveUpgrade(resolver, options.live)
  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.statusCode = 500
      response.end()
    })
  })
  server.on('upgrade', (request, socket, head) => {
    if (live(request, socket, head)) return
    if (nextUpgrades.listenerCount('upgrade')) nextUpgrades.emit('upgrade', request, socket, head)
    else socket.destroy()
  })
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(port, hostname, () => {
      server.off('error', fail)
      done()
    })
  })
  console.log(`> Wrightery API at http://${hostname}:${port}${dev ? ' (development)' : ''}`)
  const close = async () => {
    await new Promise(done => { server.close(done); server.closeAllConnections() })
    await app.close()
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void close().finally(() => process.exit(0)))
  return { server, close }
}
