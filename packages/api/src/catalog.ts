// Pick lists shared by Capabilities (API 08) and Contexts (API 09). Records store the code; the labels here are the
// English defaults a client may show. A code keeps its meaning forever: add new codes, never reuse one.

export type Choice = { code: number; label: string }

export const AUTH_PLACEMENTS: Choice[] = [
  { code: 0, label: 'None' },
  { code: 1, label: 'Bearer token' },
  { code: 2, label: 'Header' },
  { code: 3, label: 'Query parameter' },
  { code: 4, label: 'Basic' },
  { code: 5, label: 'In the connection string' },
]
export const NO_AUTH = 0, BEARER = 1, HEADER = 2, QUERY = 3, BASIC = 4, CONNECTION_STRING = 5

export const PARAMETER_KINDS: Choice[] = [
  { code: 0, label: 'Text' },
  { code: 1, label: 'Number' },
  { code: 2, label: 'Yes or no' },
  { code: 3, label: 'Date' },
]

export const DATABASE_OPERATIONS: Choice[] = [
  { code: 0, label: 'Read' },
  { code: 1, label: 'Query' },
  { code: 2, label: 'Create' },
  { code: 3, label: 'Update' },
  { code: 4, label: 'Delete' },
]

// canSend, senderName and senderReplaceable are on/off: 1 or -1.
export const EMAIL_PROVIDERS = [
  { code: 0, label: 'Resend', canSend: 1, senderName: 1, senderReplaceable: 1 },
  { code: 1, label: 'SendGrid', canSend: 1, senderName: 1, senderReplaceable: 1 },
  { code: 2, label: 'Amazon SES', canSend: 1, senderName: 1, senderReplaceable: 1 },
  { code: 3, label: 'Azure Communication Services', canSend: 1, senderName: -1, senderReplaceable: -1 },
  { code: 4, label: 'Custom HTTP endpoint', canSend: 1, senderName: 1, senderReplaceable: 1 },
  { code: 5, label: 'Microsoft 365', canSend: -1, senderName: -1, senderReplaceable: -1 },
  { code: 6, label: 'Google Workspace', canSend: -1, senderName: -1, senderReplaceable: -1 },
]
export const SES = 2, AZURE_EMAIL = 3, CUSTOM_EMAIL = 4

type Engine = Choice & { group: string; uriPlaceholder: string; authPlacement: number; authParameterName?: string
  notes?: string }
// Engine 0 reads the organization's own records. It needs no connection, and a Capability never uses it.
export const DATABASE_ENGINES: Engine[] = [
  { code: 0, label: 'The organization’s records', group: 'Wrightery', uriPlaceholder: '', authPlacement: NO_AUTH,
    notes: 'Reads records already in this organization. Nothing to connect: choose the record type, how the model’s values are matched and which fields come back.' },
  { code: 1, label: 'PostgreSQL (Supabase)', group: 'Relational', uriPlaceholder: 'https://<project-ref>.supabase.co', authPlacement: BEARER,
    notes: 'Queried over Supabase’s PostgREST HTTP API. Paste the project URL and the project API key. Set the table below; the query is a JSON filter, not SQL.' },
  { code: 2, label: 'MongoDB', group: 'NoSQL', uriPlaceholder: 'mongodb+srv://user:pass@cluster.mongodb.net/db', authPlacement: CONNECTION_STRING,
    notes: 'MongoDB Atlas, AWS DocumentDB.' },
  { code: 3, label: 'Azure Cosmos DB (NoSQL)', group: 'NoSQL', uriPlaceholder: 'AccountEndpoint=https://acct.documents.azure.com:443/;AccountKey=...;', authPlacement: CONNECTION_STRING,
    notes: 'Cosmos DB for NoSQL over its REST API. Paste the account connection string and set the database and container below. Queries are SQL with @parameters.' },
  { code: 4, label: 'Redis (Upstash)', group: 'NoSQL', uriPlaceholder: 'https://<name>.upstash.io', authPlacement: BEARER,
    notes: 'Queried over the Upstash REST API. Paste the REST endpoint and the REST token. Commands are JSON arrays, such as ["GET", "mykey"].' },
  { code: 5, label: 'Cassandra (Astra DB)', group: 'NoSQL', uriPlaceholder: 'https://<db-id>-<region>.apps.astra.datastax.com', authPlacement: HEADER, authParameterName: 'X-Cassandra-Token',
    notes: 'Queried over Astra DB’s Stargate REST API. Paste the endpoint and an application token. Set the keyspace as the database name, and the table.' },
  { code: 6, label: 'Elasticsearch / OpenSearch', group: 'Search', uriPlaceholder: 'https://host:9243', authPlacement: BEARER,
    notes: 'Queried over the HTTP _search API with the ApiKey scheme. Set the index as the table; the query is a Query DSL body.' },
  { code: 7, label: 'ClickHouse', group: 'Search', uriPlaceholder: 'https://host:8443', authPlacement: BASIC,
    notes: 'Queried over the HTTP interface. The key field carries user:password for Basic authentication. The query is SQL; a { sql, params } envelope binds parameters.' },
  { code: 8, label: 'Pinecone', group: 'Vector', uriPlaceholder: 'https://index-name-projectid.svc.region.pinecone.io', authPlacement: HEADER, authParameterName: 'Api-Key' },
  { code: 9, label: 'Weaviate', group: 'Vector', uriPlaceholder: 'https://host.weaviate.network', authPlacement: BEARER },
  { code: 10, label: 'Qdrant', group: 'Vector', uriPlaceholder: 'https://host.qdrant.tech:6333', authPlacement: HEADER, authParameterName: 'api-key' },
  { code: 11, label: 'Chroma', group: 'Vector', uriPlaceholder: 'http://host:8000', authPlacement: NO_AUTH },
  { code: 12, label: 'Milvus / Zilliz Cloud', group: 'Vector', uriPlaceholder: 'https://in03-xxx.api.cloud.zilliz.com:443', authPlacement: BEARER },
  { code: 13, label: 'Neo4j (Aura)', group: 'Graph', uriPlaceholder: 'neo4j+s://xxxxx.databases.neo4j.io', authPlacement: BASIC, notes: 'Credential format: user:pass.' },
  { code: 14, label: 'InfluxDB Cloud', group: 'Time series', uriPlaceholder: 'https://us-east-1-1.aws.cloud2.influxdata.com', authPlacement: BEARER },
]

// A FileStorage's engine. Engine 0 reads one of the organization's own files and needs no connection. canRead is
// on/off: Google Cloud Storage and FTP can be chosen but cannot be read yet.
export const STORAGE_ENGINES = [
  { code: 0, label: 'The organization’s files', canRead: 1, uriPlaceholder: '' },
  { code: 1, label: 'Amazon S3', canRead: 1, uriPlaceholder: 'https://my-bucket.s3.us-east-1.amazonaws.com' },
  { code: 2, label: 'Google Cloud Storage', canRead: -1, uriPlaceholder: 'https://storage.googleapis.com/my-bucket' },
  { code: 3, label: 'Azure Blob Storage', canRead: 1, uriPlaceholder: 'https://account.blob.core.windows.net/container' },
  { code: 4, label: 'FTP / SFTP', canRead: -1, uriPlaceholder: 'sftp://host:22/path' },
]

// The record types a Database on engine 0 may read. ownOrganizationOnly is on/off; fixedField is the field a fixed
// filter must pin to pick one table.
export const PLATFORM_RECORD_TYPES = [
  { entityName: 'Stock', ownOrganizationOnly: -1 },
  { entityName: 'Data', ownOrganizationOnly: 1, fixedField: 'entityType' },
]

export const NORMALIZE_STEPS: Choice[] = [
  { code: 0, label: 'Trim spaces' },
  { code: 1, label: 'Drop a leading $' },
  { code: 2, label: 'Uppercase' },
  { code: 3, label: 'Lowercase' },
  { code: 4, label: 'Dashes to dots' },
]

// What an agent's turn keeps of an MCP or API result by default.
export const OUTPUTS: Choice[] = [
  { code: 0, label: 'The answer' },
  { code: 1, label: 'The records the tool returned' },
  { code: 2, label: 'Both' },
]

export const CACHE_LEVELS: Choice[] = [
  { code: 0, label: 'No cache' },
  { code: 1, label: 'Every caller' },
  { code: 2, label: 'The organization' },
  { code: 3, label: 'Each member' },
]
export const NO_CACHE = 0, CACHE_EVERY_CALLER = 1, CACHE_ORGANIZATION = 2, CACHE_MEMBER = 3

export const WEB_SEARCH_MODES: Choice[] = [
  { code: 0, label: 'Off' },
  { code: 1, label: 'When the model decides' },
  { code: 2, label: 'Before every answer' },
]

export const SEARCH_DEPTHS: Choice[] = [
  { code: 0, label: 'Low' },
  { code: 1, label: 'Medium' },
  { code: 2, label: 'High' },
]

export const SEARCH_CATEGORIES: Choice[] = [
  { code: 0, label: 'News' },
  { code: 1, label: 'Financial report' },
  { code: 2, label: 'Company' },
  { code: 3, label: 'Publication' },
  { code: 4, label: 'Personal site' },
  { code: 5, label: 'People' },
]

export const PAGE_CONTENTS: Choice[] = [
  { code: 0, label: 'The page’s text' },
  { code: 1, label: 'Only the passages that match' },
]

export const OUTPUT_FORMATS: Choice[] = [
  { code: 0, label: 'Text' },
  { code: 1, label: 'JSON' },
]

// Whose memory a Memory keeps.
export const SUBJECT_SCOPES: Choice[] = [
  { code: 0, label: 'Each agent and person' },
  { code: 1, label: 'Each person' },
  { code: 2, label: 'Each agent' },
  { code: 3, label: 'Everyone in the organization' },
]
export const AGENT_AND_PERSON = 0, EACH_PERSON = 1, EACH_AGENT = 2, EVERYONE = 3

export const MEMORY_CATEGORIES: Choice[] = [
  { code: 0, label: 'Fact' },
  { code: 1, label: 'Preference' },
  { code: 2, label: 'Instruction' },
  { code: 3, label: 'Episode' },
]

export const MEMORY_STATUSES: Choice[] = [
  { code: 1, label: 'Active' },
  { code: -1, label: 'Deleted' },
  { code: -2, label: 'Superseded' },
]
export const MEMORY_ACTIVE = 1, MEMORY_DELETED = -1, MEMORY_SUPERSEDED = -2

export const MEMORY_AUTHORS: Choice[] = [
  { code: 0, label: 'Memory extraction' },
  { code: 1, label: 'Agent' },
  { code: 2, label: 'Person' },
]
export const BY_PERSON = 2

export const RUN_STATUSES: Choice[] = [
  { code: 0, label: 'Queued' },
  { code: 1, label: 'Running' },
  { code: 2, label: 'Finished' },
  { code: -1, label: 'Failed' },
]

// How an agent or a Prompt uses a context, in the agents read.
export const CONTEXT_USES: Choice[] = [
  { code: 0, label: 'Tool' },
  { code: 1, label: 'Instruction text' },
  { code: 2, label: 'Memory' },
]
export const AS_TOOL = 0, AS_TEXT = 1, AS_MEMORY = 2

// What a Prompt command's answer does (API 10): the shared library's Apply actions, by number.
export const COMMAND_APPLY: Choice[] = [
  { code: 0, label: 'Reply in the conversation' },
  { code: 1, label: 'Title' },
  { code: 2, label: 'Body' },
  { code: 3, label: 'Opening' },
  { code: 4, label: 'Ending' },
  { code: 5, label: 'Selected text' },
  { code: 6, label: 'Added at the end' },
  { code: 7, label: 'Citation' },
  { code: 8, label: 'One fix at a time' },
  { code: 9, label: 'Kept in the piece\'s memory' },
  { code: 10, label: 'Notes' },
  { code: 11, label: 'Chapters' },
  { code: 12, label: 'Subtitle' },
  { code: 13, label: 'Store description' },
  { code: 14, label: 'Cover idea' },
]

export const codes = (list: Choice[]) => new Set(list.map(c => c.code))
