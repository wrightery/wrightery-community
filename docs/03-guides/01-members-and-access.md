# Members and access

Members never give their password to Wrightery. They sign in to your application, your application server proves who they are, and Wrightery gives that server a key to act for them.

## Credentials

| Credential | Looks like | Used by |
| --- | --- | --- |
| Session | A Clerk session token, sent as `Authorization: Bearer <token>` (never a cookie) | `GET /api/me`, to confirm which account signed in |
| Member key | `wu_…` | Your server, acting for one member |
| Organization key | `wo_…` | Your application server, acting as the organization's owner |

Send keys as `Authorization: Bearer <key>`. Keep every key on your server. Never put one in a browser or a mobile app.

One shared check decides who is calling, for every route: it answers 401, or the caller's `organizationId` and `userId` (a member key is that member, the organization key is the organization's owner, a session is the account whose sign-in it is). Every record is its maker's: only the user who made it updates or deletes it, never the organization's owner or an Admin; each answer's `editable` (`1` or `-1`) says whether you may.

## Sign a member in

```mermaid
sequenceDiagram
  participant P as Person
  participant A as Your application server
  participant W as Wrightery
  P->>A: Signs in with Clerk
  A->>A: Verifies the sign-in and the email
  A->>W: POST /api/v1/members (organization key)
  W-->>A: The member, or 403 if not invited
  A->>W: POST /api/v1/users/{userId}/api-key
  W-->>A: The member's key
```

1. Your server verifies the sign-in and the email address.
2. It calls `POST /api/v1/members` with its organization key and `{ externalId, authProvider, email }`. Wrightery finds the existing member, or claims an invitation sent to that email for your application. The response says `isNew: true` the first time.
3. A person without an invitation gets 403 `invitation-required`. A disabled account gets 403 `account-unavailable`.

   Wrightery matches the sign-in's provider and subject, never the email alone: the same address through another sign-in service is another person. When one person has signed in through two services, an operator can link the second sign-in to their account. The account's `signIns` then lists it, `[{ "authProvider": "…", "externalId": "…" }]`, and that sign-in finds the account exactly as its own does. Retire the other account (`status: -1`): a disabled account never answers when a usable one does, and two usable accounts for one sign-in are refused as ambiguous.
4. Your server calls `POST /api/v1/users/{userId}/api-key` with the same organization key. This creates the member's key, or returns the existing one. Store it on your server.

The organization key acts as the organization's owner, never as whoever made the key, and the owner must be an Admin, and `authProvider` must be listed in `WRIGHTERY_AUTH_PROVIDERS`.

## Use a member key

With the member's key your server can:

- Read who it is acting for with `GET /api/v1/me`.
- List the organization's people and agents with `GET /api/v1/me/members`.
- Check the key itself with `GET /api/v1/users/{userId}/api-key`. No secret is returned.
- Check whether a model connection is set up with `GET /api/v1/me/secrets/openai`. This only reports the configuration. It never calls the model.

## List members

`GET /api/v1/me/members` returns people and agents the caller may see, newest change first.

| Parameter | Meaning |
| --- | --- |
| `kinds` | Comma-separated `User`, `Human` and `Agent`. Defaults to all three |
| `ids` | Up to 50 member IDs |
| `roleId` | Only members with this role |
| `q` | Search names, emails, specialties, descriptions and role names |
| `limit` | 1 to 50. Defaults to 50 |
| `after` | The `next` value from the previous page |

Each entry includes a numeric `status`. `1` means active and `-1` means disabled. See [Data conventions](../04-reference/02-data-conventions.md).

## When access ends

Every request is checked again. A member who is disabled, removed or still waiting to accept an invitation cannot use a key, and neither can anyone in a disabled organization. Those requests get 401.
