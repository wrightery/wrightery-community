// Pick lists shared by Capabilities and Contexts (API 08). Records store the code; the labels here are the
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
  { code: 0, label: 'Wrightery records', group: 'Wrightery', uriPlaceholder: '', authPlacement: NO_AUTH,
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

export const codes = (list: Choice[]) => new Set(list.map(c => c.code))
