# Agent drafts

An agent draft holds an agent's name and instructions while you work on it. Drafts are private: each belongs to the member who created it. With a member key that is the key's member. With an organization key it is the member who created that key.

## Create a draft

```bash
curl -X POST http://127.0.0.1:3101/api/v1/me/agents \
  -H "Authorization: Bearer $WRIGHTERY_USER_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Research assistant", "instructions": "Summarize new filings every morning." }'
```

The response is 201 with `{ agent }`.

## Operations

| Operation | Request |
| --- | --- |
| List your drafts | `GET /api/v1/me/agents` |
| Create a draft | `POST /api/v1/me/agents` with `name` and optional `instructions` |
| Read one | `GET /api/v1/me/agents/{id}` |
| Change the fields you send | `PUT /api/v1/me/agents/{id}` |
| Delete one | `DELETE /api/v1/me/agents/{id}` returns 204 |

## Limits

| Field | Limit |
| --- | --- |
| `name` | Required to create, 1 to 160 characters |
| `instructions` | Up to 32,000 characters |
| `q` (list) | Up to 200 characters, matched against the name |
| `limit` (list) | 1 to 100. Defaults to 50 |
| `after` (list) | The `next` value from the previous page |

Any other field or query parameter is refused with 400. Someone else's draft looks like it does not exist, so reading, changing or deleting it returns 404.
