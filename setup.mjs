import { bindInstallation, connect, parseOrganization } from '@wrightery/api'

const id = parseOrganization(JSON.parse(process.env.WRIGHTERY_ORGANIZATION ?? 'null'))
const db = connect()
const { resource } = await db.data.item(id, id).read()
if (resource?.entityName !== 'Organization' || resource.organizationId !== id || resource.partitionKey !== id)
  throw Error('An existing organization is required')
await bindInstallation(id, db, true)
console.log('Community installation bound')
