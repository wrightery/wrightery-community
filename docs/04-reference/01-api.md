# API reference

The API lives under `/api` on your server. Requests and responses are JSON. Send a key as `Authorization: Bearer <key>`.

## Endpoints

The caller is decided by one shared function for every route. It takes a member key, an organization key or a session, and answers either 401 or the caller's `organizationId` and `userId`. An organization key acts as the organization's owner (its `ownedBy`), never as whoever made the key. A Clerk session (`Authorization: Bearer <session token>`, never a cookie) names the account whose sign-in it is, never an email; for now it opens only `GET /api/me`. Every write is stamped with the caller (`createdBy`, `updatedBy`, `ownedBy`).

Only a record's owner changes it: the user who made a record owns it, and only that user updates or deletes it. The organization's owner and its Admins read every member's agents' references, capabilities, contexts and teams as before, but never change them; running or cloning a record you may read is a use, not a change. Every answer that returns such a record says whether you may change it: `editable` is `1` or `-1`.

| Request | Credential | Returns |
| --- | --- | --- |
| `GET /api/version` | None | The running build |
| `GET /api/me` | Member or organization key, or a Clerk session | `organizationId` and `userId`: who the shared check says is calling |
| `GET /api/v1/me` | Member key | `organizationId` and `userId` |
| `POST /api/v1/members` | Organization key (Admin) | The member for a verified sign-in, claiming an invitation if needed |
| `POST /api/v1/users/{userId}/api-key` | Organization key (Admin) | The member's key, created once and then reused |
| `GET /api/v1/users/{userId}/api-key` | Member key | Whether your own key exists, and when it was created and last used |
| `GET /api/v1/me/members` | Member key | People and agents you may see. See [Members and access](../03-guides/01-members-and-access.md#list-members) |
| `GET /api/v1/me/secrets/openai` | Member key | Whether a model connection is configured |
| `GET /api/v1/settings` | Member or organization key | The organization's model for each kind of work, with every option and its help |
| `PATCH /api/v1/settings` | The organization's owner: their member key, or the organization key | The same, after changing the organization's choices. The answer's `editable` says whether you may |
| `GET`, `PATCH /api/v1/me/settings` | Member key | Your own model for the kinds of work each person may choose, today dictation. Without a choice, the organization's model runs |
| `POST /api/v1/dictation` | Member key | One recording as written text, without sound notes such as [laughs] or filler words, on your own dictation model or else the organization's, paid from credits |
| `POST /api/v1/dictation/live` | Member key | A single-use ticket, good for 60 seconds, for a live session that writes the words while you speak. 409 `live-unavailable` when your dictation model has no live version |
| `GET /api/v1/dictation/live?ticket=…` (WebSocket) | The ticket | The live session: 16 kHz PCM audio in, the words as you speak and the final text out, paid from credits for the session's time |
| `GET /api/v1/users/{userId}/activity?limit=&after=` | Member or organization key | What a member did that used credits, newest first, 50 a page at most: each action's code, status, outcome, credits, USD and what each model used. Send `next` back as `after` for the page after. Your own, or, for the organization's owner and its Admins, anyone's; anyone else's is 403 `forbidden` |
| `GET /api/v1/organizations/{orgId}/usage?limit=&after=` | Member or organization key | Your organization's usage, every action that used its credits, newest first, 50 a page by default and 100 at most, without who did it. Send `next` back as `after`. Another organization's is 404 |
| `GET /api/v1/organizations/{orgId}/usage/summary` | Member or organization key | The balance, the plan and the latest 500 actions added up by action, service, model and day, each with credits and USD |
| `PUT /api/v1/organizations/{orgId}/members/{userId}/profile` | Your own member key | Saves your profile's names, handle, photo, specialty, tagline, description and time zone, never your email, status or roles. A taken handle is 409 `handle-taken` |
| `GET /api/v1/organizations/{orgId}/members/{userId}/chats` | Your own member key, or your application's organization key for one of its members | Your saved conversations, newest first: the general ones, one record's (`ownerEntityName` and `ownerId` together), or every one about a record (`owned=true`). `latest=true` adds the one to open in full |
| `GET`, `PUT`, `PATCH`, `DELETE …/chats/{chatId}`; `PUT …/chats/latest` | The same | One conversation: read it (`remember=true` makes it the one to open), save its title and messages (the first save keeps what it is about), rename it, delete it. `PUT chats/latest` `{ chatId }` remembers a general one. Someone else's id is 403 on a save and 404 otherwise |
| `GET`, `PATCH …/members/{userId}/chat-settings` | The same | Your chat preferences, only the ones set: `defaultTeam` and `defaultFriends` (up to 20 IDs each), `navMode` (1 icons, −1 automatic), `chatSide` (1 right, −1 left) and `appearance` `{ mode, background }` (mode 0 system, 1 light, −1 dark; background 0 Gray to 22). `null` clears one |
| `GET`, `POST …/chats/{chatId}/invitations` | The same; inviting needs the application's organization key | A conversation's invitations that didn't fail, whether any went out, and who joined (`joinedPeople`). `POST` invites up to 10 `emails` (Sent, before the application emails them) or up to 10 of the owner's `friends` (in at once), only to the owner's own conversation. `own-address`, `invalid-email`, `not-friend` and `unavailable-member` explain a refusal |
| `GET …/shared-chats`, `GET …/invitations/waiting`, `POST …/invitations/notice` | The same | The conversations someone joined, one each; those waiting for them until they notice one; noticing one `{ chatId }`, which joins them and makes them friends with its owner |
| `GET`, `POST …/members/{userId}/friends` | The same; adding needs the application's organization key | Their friends, earliest first. `POST` `{ friendId }` makes two of the application's members friends both ways |
| `PUT …/chats/{chatId}?shared=true` | The application's organization key, on the owner's path | A friend's save onto the owner's conversation. `friendId` must have joined it. It never creates one; `ifUpdatedAt` that isn't the conversation's `updatedAt` is 409 `changed` |
| `GET`, `PATCH /api/v1/members/invitations/{id}`; `PATCH /api/v1/members/invitations` | The application's organization key | A join link's invitation, and its steps: `Opened`, `Joined` `{ userId, organizationId }` (only the member with its address; the first to join keeps it), `Sent`, `Failed` `{ error }` (never a joined one). Without an id, one send's outcome for up to 10 `ids`. Stored status codes: 1 Sent, 2 Opened, 3 Joined, −1 Failed |
| `GET /api/v1/members?email=` or `?ids=` | The application's organization key | Whether a current member of the application has that address; or up to 100 of its members by ID, each with `email`, `name`, `handle` and `photo` |
| `GET`, `POST /api/v1/me/agents` | Member or organization key | Your agent drafts. See [Agent drafts](../03-guides/02-agents.md) |
| `GET`, `PUT`, `DELETE /api/v1/me/agents/{id}` | Member or organization key | One draft |
| `GET`, `POST /api/v1/agents`; `GET`, `PUT`, `DELETE /api/v1/agents/{id}` | Member or organization key | The agents you own. With an organization key, the organization's own agents, made and changed as its owner. A model call (`POST /api/v1/agents/{id}/chat`, `/api/v1/agents/ai/{field}`) needs a member key: 403 `insufficient-scope`. An agent's `avatar` is only its own upload: `POST /api/v1/agents/{id}/avatar/upload-url` `{ contentType: "image/jpeg" }` gives short-lived addresses to upload its 512px portrait (`uploadUrl`) and 128px thumb (`thumbUploadUrl`) yourself, then save `publicUrl` as `avatar`; any other address is 400 `invalid-avatar` |
| `GET`, `POST /api/v1/commands` | Member or organization key | The organization's commands, what members ask the team to do from a conversation's "/" menu, newest change first, 50 a page (`limit`, `after`, `q`, `kinds`, `ids`). A new command's name must be free: 409 `name-taken` |
| `GET`, `PUT`, `DELETE /api/v1/commands/{id}` | Read: any member. Change: its owner only | One command. A save replaces every field |
| `GET /api/v1/commands/options` | Member or organization key | The command kinds, the `apply` codes, the kinds of work and the parameter kinds, with labels |
| `GET`, `POST /api/v1/roles` | Member or organization key | The organization's roles and the commands each holds, newest change first, 50 a page (`limit`, `after`, `q`, `ids`; retired ones with `archived=1`) |
| `GET`, `PUT`, `DELETE /api/v1/roles/{id}` | Read: any member. Change: its owner only | One role. DELETE retires a role someone holds and deletes an unused one |
| `GET /api/v1/roles/options` | Member or organization key | `canSetCommon`: `1` when you may make a role common (every agent of the organization holds it), else `-1`. Only the owner and Admins of an application's own organization may, and only they change or retire a common role (403 `common-not-allowed`) |
| `GET`, `POST /api/v1/teams` | Member or organization key | Your teams, groups of agents you talk to together, newest change first, 50 a page (`limit`, `after`, `q`, `ids`). The organization's owner and its Admins see every team. A member must be an agent you can see in the members list: 400 `invalid-reference` |
| `GET`, `PUT`, `DELETE /api/v1/teams/{id}` | Read: its owner, the organization's owner and Admins. Change: its owner only | One team: `name`, `description`, `maxResponders` (1 to 10, default 3), `minMatch` (0 to 100 percent, default 80), `members` (up to 50 agents, `{ "entityName": "Agent", "id" }`), `webSites` and `subscriptions` (kept only where the organization lists them). A save never changes the publication. Anyone else's team is 404 |
| `GET /api/v1/teams/{id}/chat` | Member key or own organization key | Available members without instructions or credentials. |
| `POST /api/v1/teams/{id}/chat` | Member key | Send `messages` ending with a user question. Optional `memberIds` limits candidates. Add `answerAll: true` for named replies. Read newline-delimited JSON through `done`. Set `costs: true` for selection, reply, search and digest charges. |
| `GET /api/v1/teams/{id}/members` | Its owner, the organization's owner and Admins | Who is on the team, in its order: each agent's `id`, `name`, `status` and its `specialty`, `tagline` and `avatar` when set |
| `POST`, `DELETE /api/v1/teams/{id}/publish` | Its owner only | Publishes the team to the internet (`visibility` and `publishAudience` `1`, with `publishedAt`) or takes it down (`visibility` `-1`). Publishing needs an organization this installation lets publish outward: 403 `internet-not-allowed` |
| `GET /api/v1/teams/options` | Member or organization key | What a team's form needs: `maxMembers`, `maxResponders`, the organization's `webSites` and `subscriptions`, and `canPublish` (`1` or `-1`) |

## Errors

An error response has a short code you can rely on, sometimes with a message:

```json
{ "error": "unauthorized", "message": "A valid API key is required." }
```

| Status | Codes | Meaning |
| --- | --- | --- |
| 400 | `invalid-request`, `invalid-body`, `invalid-kinds`, `invalid-ids`, `invalid-limit`, `invalid-after`, `invalid-reference` | The request is malformed or has a field the endpoint does not take |
| 401 | `unauthorized` | No key, a wrong key, or a key whose member or organization can no longer act |
| 403 | `insufficient-scope`, `forbidden`, `invitation-required`, `account-unavailable`, `common-not-allowed`, `internet-not-allowed` | The credential is valid but may not do this |
| 404 | `not-found` | Nothing there, or nothing you may see |
| 405 | No body | Wrong method. The `Allow` header lists the right ones |
| 409 | `conflict`, `changed`, `name-taken`, `reserved-name`, `built-in-role` | Someone changed the record first (read it again and retry), the name is another record's or is reserved, or the record is built in (the Admin role keeps its name and stays) |
| 503 | `service-unavailable` | The server cannot reach its settings or database |

Responses that carry key or secret information are sent with `Cache-Control: no-store`.
