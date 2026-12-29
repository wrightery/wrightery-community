import { uuidPattern } from './credentials.js'
import { BlobSASPermissions, BlobServiceClient, SASProtocol, StorageSharedKeyCredential,
  generateBlobSASQueryParameters } from '@azure/storage-blob'

// The installation's public file storage (`STORAGE_PUBLIC_CONTAINER`, read by anyone with a file's address): photos of
// people and agents, moved from the platform (its lib/server/avatar.ts and util-server's upload URLs, 2026-12-26).
// The browser uploads a file straight here with a short-lived address that may only create or write that one file;
// the storage key never leaves the server.
const UPLOAD_SECONDS = 5 * 60
const SKEW_SECONDS = 60
const RETIRED = 'retired/'

export function publicStorage(env: Partial<NodeJS.ProcessEnv>) {
  const { STORAGE_URI: uri, STORAGE_KEY: key, STORAGE_PUBLIC_CONTAINER: container, WRIGHTERY_PROFILE: profile } = env
  if (!uri || !key || !container) return
  const account = /^https:\/\/([a-z0-9]+)\.blob\.core\.windows\.net\/?$/.exec(uri)?.[1]
  if (!account || !(profile === 'development' && account.endsWith('dev') ||
    profile === 'production' && env.NODE_ENV === 'production' && account.endsWith('prod')))
    throw Error('Invalid public storage settings')
  const credential = new StorageSharedKeyCredential(account, key)
  const blobs = new BlobServiceClient(uri, credential).getContainerClient(container)
  const base = uri.replace(/\/$/, '')
  const address = (path: string) => `${base}/${container}/${path}`
  return {
    address,
    async readPortrait(path:string) {
      try {
        const response = await blobs.getBlobClient(path).download(0, 2097153, { abortSignal: AbortSignal.timeout(8000) })
        const chunks: Buffer[] = []
        for await (const chunk of response.readableStreamBody!) chunks.push(Buffer.from(chunk))
        return Buffer.concat(chunks)
      } catch (error) {
        if ((error as {statusCode?:number}).statusCode !== 404) throw error
      }
    },
    /** A short-lived HTTPS address that may create or write the one file at `path`, of `contentType`, and nothing else. */
    uploadUrl(path: string, contentType: string) {
      const now = Date.now()
      const expiresOn = new Date(now + UPLOAD_SECONDS * 1000)
      const sas = generateBlobSASQueryParameters({ containerName: container, blobName: path,
        permissions: BlobSASPermissions.parse('cw'), startsOn: new Date(now - SKEW_SECONDS * 1000), expiresOn,
        protocol: SASProtocol.Https, contentType }, credential).toString()
      return { uploadUrl: `${address(path)}?${sas}`, publicUrl: address(path), expiresOn: expiresOn.toISOString() }
    },
    /** Keeps a copy of the file at `path`, if there is one, as `retired/{path}.{time}` before it is replaced. */
    async retire(path: string) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      try {
        const poller = await blobs.getBlockBlobClient(`${RETIRED}${path}.${stamp}`).beginCopyFromURL(blobs.getBlockBlobClient(path).url)
        await poller.pollUntilDone()
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 404) throw error
      }
    },
  }
}

/** Where a record's photo lives: `{org}/avatar/{id}.jpeg`, its 128px thumb beside it (the platform's layout). */
export const avatarPath = (organizationId: string, id: string) => `${organizationId}/avatar/${id}.jpeg`
export const avatarThumbPath = (organizationId: string, id: string) => `${organizationId}/avatar/${id}.thumb.jpeg`

/** Human profile photos continue to use the original fixed key. */
export function ownAvatar(url: string, organizationId: string, id: string) {
  return ownAvatarPath(url, organizationId, id) === avatarPath(organizationId, id)
}

/** Resolve only this agent's original or versioned portrait key. Never fetch a caller-supplied URL. */
export function ownAvatarPath(url: string, organizationId: string, id: string) {
  try {
    const parsed = new URL(url)
    const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname)
    if (parsed.protocol !== 'https:' && !local) return
    const original = avatarPath(organizationId, id)
    if (parsed.pathname.endsWith('/' + original)) return original
    const revision = parsed.pathname.split('/').at(-3)
    if (!revision || !uuidPattern.test(revision)) return
    const key = avatarPath(`${organizationId}/portraits/${revision}`, id)
    if (parsed.pathname.endsWith('/' + key)) return key
  } catch {
    return
  }
}
