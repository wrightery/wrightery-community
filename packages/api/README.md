# @wrightery/api

## Evidence and running time

New shorts use duration code 0. The director develops a rough idea into a specific opening, payoff and treatment. The first short storyboard requested by a planning action must include distinct `directorReview.opening`, `payoff` and `design` sentences. They appear in Chat only. A missing review or a `hold` for missing evidence produces no applicable proposal. Pitches, small edits, reference analysis and verbatim transcript imports keep their own workflows. This check verifies the presence of a rationale. It cannot predict retention.

Edit [video-editorial.md](prompts/video-editorial.md) for the director’s research, storytelling and length recommendations. Run `pnpm build:api` after changing it. The shared system prompt applies on drafts and revisions, including projects with custom instructions. A longer alternative belongs in the proposal summary and should use an available preset. Only an explicit planning request can set `requestedSeconds` on an edit. The creator controls the target.

For a speech-led cut with a selected target or the approved natural timeline of a short, `video-runtime.ts` estimates narration at 2.5 English words or four CJK characters per second. The director gets a speaking budget calibrated to the current recording when available. For review, use actual shot durations when available and include intentional silent beats and completed sections. Commercial and native-sound timelines keep their own clocks.

The first short storyboard in Chat compares the estimated reading with the requested length or the planned timeline before the creator applies it or buys pictures. A difference over 10% adds a suggestion to develop the explanation or cut repetition. The note stays in Chat. A new proposal never inherits a prior recording’s approval.

When the difference exceeds 10% of the target, `pass.runtime` reports the target, running time in seconds and whether it was measured. Estimates are advisory. A measured mismatch requires `acceptedSeconds` matching the reviewed duration for cast recording or a staged final export, in addition to the normal revision, media IDs and price approval. A different recording is reviewed again. This never changes playback speed or pads a cut.

## Speaker names and dialogue

Edit [video-dialogue.md](prompts/video-dialogue.md) for the shared script and storyboard output rules. The API supplies these as system instructions on every video drafting and revision turn, including when a creator replaces or clears the creative defaults. Run `pnpm build:api` and the video tests after editing either Markdown file.

Use `speaker` and `presenter` to bind a role and seat. Keep names and role prefixes out of `voice` and `caption`. The API removes leading script cues from new shots and when reading legacy video drafts. It preserves spoken references, quotes and timecodes. The worker applies the same rule before merging turns.

The timed Chat proposal displays supplied speaker roles before cast selection. The review text is separate from the stored line. A role label alone grants no access to a voice sample.

The portrait and displayed name both come from the selected member for that role. The role remains the key for voice samples, portraits and saved takes. A stale preview must be reviewed again. A change to a displayed name alone can reuse the recorded audio. A changed line requires a clean recording, with unchanged takes eligible for reuse.

## Storyboard frame checks

The shared editorial guidance asks for coherent entrances, framing and action across each moving shot. Storyboard and motion checks run separately. A clean opening frame cannot establish continuity through a shot.

The Wrightery Task Worker saves each paid keyframe before building its preview. For jobs with a `visionModel`, it sends a JPEG of the first composed use of each new keyframe and the shot brief to the configured vision model. The check uses the first caption page and initials in place of cast portraits. The quote reserves up to $0.005 per new keyframe for this check. Reused images and the shared reference image skip it.

[video-frame-review.ts](src/video-frame-review.ts) accepts only a compact-caption flag and a predefined issue code. A timeout or invalid result requests manual review. The worker stores the finding beside the keyframe as `<key>.review.json` in organization storage. Preview and export share the caption layout settings. No model response can authorize another image generation.

### Moving footage review and replacement

In development, staged studio exports with moving footage require API 0.74.19 or later on the active Wrightery Task Worker. Deploy the worker before enabling the producer. Production stays opt-in through `VIDEO_MOTION_REVIEW_ENABLED=1` on the API. The v3 task still carries only the job reference and contract version.

The final confirmation includes up to $0.005 per distinct new moving clip in the maximum. The client must acknowledge that allowance separately in the request. [Motion review](src/video-motion-review.ts) samples the visible duration at approximately 10%, 30%, 50%, 70% and 90%. One vision call inspects those five JPEGs with the shot brief. The reviewer can flag anatomy, continuity, object or lettering problems. Short defects between samples and audio issues can escape this check. Inspect the MP4 before publishing.

The worker saves the MP4 before inspection and keeps only the checked duration, issue code and sample number alongside it in private storage. Reused footage has no inspection charge. A missing, invalid or differently timed report requires human review. A flagged final is held at status 4 with a private review URL. It has no finished export or publishable parts. Only explicit acceptance of the current job and revision releases it. Acceptance does not publish.

Use the timestamp to inspect a finding. Ask the director for a motion correction or save a replacement request for one shot. A new motion take changes that clip’s cache key. If only motion changed, the approved picture and audio can be reused subject to the existing asset, cast and model checks. The next confirmation quotes the remaining work. No automatic paid retry occurs.

## Editing the default video instructions

Edit [prompts/video-instructions.md](prompts/video-instructions.md). Keep it in English and use short paragraphs. The editor displays the Markdown as plain text, including headings and comments. Keep maintenance notes here. The build normalizes line endings, trims surrounding whitespace and rejects empty text or more than 2,000 characters.

Run \`pnpm build:api\` from the Community root, then \`node --test test/videos.test.ts\`. The generated module is ignored by Git. \`pnpm pack:api\` includes the compiled text and the source Markdown. Refresh the API package in each host after changing the file. Keep Premium and its worker on matching versions.

Settings, the video form, the director and full-slide redraws share this default. A per-video instruction takes priority over a personal default. Clearing an override deliberately disables the default. Restoring it resumes inheritance. This file controls creative preferences. Keep tool permissions, response schemas, credit approvals and renderer constraints in application code.

The director checks the mode and style before drafting. For a preset, save its matching numeric `production` and `type`. For **Others**, save a supported `production` and `customStyle` (up to 480 characters) without a preset type. `otherMode: 1` records that the user selected Others at the mode level. The treatment travels as creator data. It informs both keyframe reuse and clip prompts. A new empty studio draft sets `requireStyle` so an incomplete plan cannot enqueue paid rendering. Existing projects retain their previous render eligibility.

For the editorial rationale, see [YouTube on Shorts openings and covers](https://blog.youtube/creator-and-artist-stories/youtube-shorts-deep-dive/), [TikTok on creative framing and ad structure](https://ads.tiktok.com/resources/help/article/creative-best-practices?lang=en) and [W3C on captions](https://www.w3.org/WAI/media/av/captions/).

In 0.46.1, a replacement agent avatar gets fresh public paths for the JPEG and thumbnail under
`{org}/portraits/{revision}/avatar/`. The existing image remains available until the owner saves the
new URL. The original avatar path and versioned paths work as saved references for sheets and illustrations.
Editor draft endpoints accept a reviewed prompt as the entire user message. Server output rules still apply.

In 0.43.0, `/api/v1/me/members/{id}/audio-sample` stores one private sample for a member. Use a member key.
A user manages their own voice. An agent or human record's owner manages that character's sample.
`GET` returns the audio bytes or 204 for an empty slot. `PUT` takes raw MP3, WAV, Ogg, WebM or M4A
with its audio content type, up to 4 MiB. `DELETE` clears the sample. Successful changes return 204.
A missing or inaccessible member returns 404, a concurrent change 409, invalid media 415, an oversized
body 413 and unconfigured private storage 503. Audio stays outside the public avatar and library paths.

In 0.42.0, a catalog Claude model runs on the member's own Anthropic key the way a GPT model runs on their OpenAI
key: agent and team chats, a work's conversation and improvements call Anthropic's Messages API directly, streamed,
at zero Wrightery credits. The key is the member's `setting-user-anthropic-{userId}` setting (`UserAnthropic`). A
forced tool becomes an instruction with `tool_choice: auto`, since the top Claude models refuse a forced one. A refusal
before output falls back once to the gateway on credits, and `upgradeOnOwnKey` applies to Claude as to GPT.

In 0.41.0, send `POST /api/v1/improvements` with a member key and `{text, prompt, model?, reasoningEffort?}`.
The response contains the actual `model` and the rewritten `text`. The default role is `@default:assistant`
(Improve with AI). A direct OpenAI call follows the payer’s own-key upgrade setting and uses zero model credits.
A gateway fallback uses the original model and charges the payer’s organization. This call does not save the draft.

In 0.40.0, conversation clients receive live member text through the NDJSON stream, including when tools
are available. Append each `delta` to that member's preview. Clear it first when `reset` is true. A
`reply` replaces the preview and supplies the complete answer. Keep only complete replies in history.
Discard unfinished previews on `memberError` or disconnect. Video edits become actionable only with a
validated proposal in the final reply. A provider returning a complete response can send all text at once.

In 0.39.0, a member can run their own-key calls one tier up. `PATCH /api/v1/me/settings` with
`{ "upgradeOnOwnKey": 1 }` turns it on and `-1` turns it off; `GET` returns it in `settings` once set. With it on,
a GPT call that runs directly on the member's own OpenAI key (agent and team chats, editor chats, web search) uses
the catalog's `upgrade` for its model, so GPT-6.1 Terra runs as GPT-6.2 Sol and Sol as GPT-6.3 Astra. A fallback to
the app's key or to OpenRouter runs the model as chosen and is charged as before.

In 0.38.0, `GET /api/v1/teams/{id}/chat` reads the available conversation roster. Use a member key to
`POST` a turn to the same path. Send `messages` ending with a user question. Optionally restrict the
roster with `memberIds`, or set `answerAll` with those IDs for named replies. The decision model scores
responders, commands and follow-up targets. Each selected agent answers with its configured model and
decides whether to use search. Read newline-delimited JSON through `done`. Request `costs` to see the
selection, model, search and digest charges. The server derives the payer from the credential.

In 0.37.0, an agent or prompt chat with web search enabled sends a tool request from its own model. The search service returns evidence. The same model receives the tool result with the original instructions and history, with further tools disabled. Each model call and search is metered independently. A failed final call never exposes an intermediate search response as the agent's reply.

Shared server API for Wrightery, an AI agent platform for teams. Requires Node 24.16+, Clerk for browser sessions and remote Azure Cosmos DB for API credentials and drafts.

| Entry | Responsibility |
|---|---|
| `@wrightery/api` | API key checks, installation binding, member sign-in, keys, roster and drafts |
| `@wrightery/api/next` | Next.js handlers and Clerk session identity |
| `@wrightery/api/testing` | Generated credentials, contract checks and development-only integration fixtures |

Mount `createNextHandlers()` at `app/api/v1/[...path]/route.ts` and `sessionResponse` as GET at `app/api/me/route.ts`. Use the Node runtime. Start the host with `startServer` from `@wrightery/api/server`, given the same `configKey` and `open`, in a `server.ts` or `server.mjs` entry: it serves the Next.js app and the live dictation WebSocket, which Next.js cannot accept, on one port. `dev.mjs` runs that entry in development mode, with hot reload. The host extension is `open(input, db)`. Return a resolver that verifies the complete bearer token for each request. Keep credentials and settings on the server. Never log bearer values.

Run `bindInstallation(organizationId, connect(), true)` once during explicit setup on a dedicated installation. Ordinary requests require an existing binding. Supply a single UUID encoded as JSON in `WRIGHTERY_ORGANIZATION`. See the Community README for the remote environment settings.

The 0.4 server API checks live Admin roles before member sign-in or key issuance. Configure trusted sign-ins with an exact provider map. The shared membership functions operate within one partition. Pass application configuration only from trusted server settings.

Version 0.6.1 adds owner-scoped work pages, profile and credit reads, full-text public library search and ordered chapter references. The integration tests use fresh partitions on the remote development database. Enable them with `TEST_REMOTE=1` and `WRIGHTERY_PROFILE=development` after loading development settings.

Version 0.7.1 adds owner-only Markdown drafts, inline brief slots, article metadata and member conversations. Bind the PATCH method alongside GET, POST, PUT and DELETE. Historical works require a separate conversion. The draft API rejects incompatible records without replacing them.

Version 0.20.0 adds one published work for a site's reading page, `GET /api/published/{key}` by id or slug, and its pictures, `GET /api/published/{id}/images/{filename}`, which answers with a short-lived signed redirect. Both take the site's organization key and `site` and apply the library's rules. Library cards for Posts carry an `excerpt`. Mount `app/api/published/[...path]/route.ts` beside `app/api/published/route.ts`. Pictures need the private storage settings (`STORAGE_URI`, `STORAGE_KEY`, `STORAGE_PRIVATE_CONTAINER`); without them a picture answers 503.

Version 0.21.0 adds Commands and Roles (API 10). A Command is something a member asks the team to do from a conversation's "/" menu: `Prompt` (an agent does it from a task prompt per kind of work, its answer applied as the `apply` code says), `WebApi`, `Database` or `SendEmail` (a run of one Capability of that kind). A Role holds commands (`commandIds`, in menu order); a common Role (0.22.0) is held by every agent of the organization. Both are the organization's: every member reads them, their owner or a manager changes them. `GET`, `POST /api/v1/commands`, `GET`, `PUT`, `DELETE /api/v1/commands/{id}`, `GET /api/v1/commands/options`, and the same for `/api/v1/roles` (no options; DELETE retires a role someone holds). A command's name is unique (409 `name-taken`), and what a command or role refers to must be the organization's (400 `invalid-reference`).

Version 0.21.1 protects the Admin role: it keeps its name and is never retired or deleted (409 `built-in-role`), and no other role may be named Admin in any letter case (409 `reserved-name`). A capability or context a save adds to a command must be one the saving member reaches (their own, or any for a manager), as an agent's references are; one already there stays. Roles in the garbage bin are left out.

Version 0.22.0 renames a role's `base` to `common` (`1`, or `-1` and absent): every agent of the organization holds a common role, and an organization may have several. Only an application's own organization has common roles, and only its owner and Admins make a role common or change or retire one (403 `common-not-allowed`). `GET /api/v1/roles/options` answers `canSetCommon` (`1` or `-1`) for the caller. A host that passes an `Extension` says whether the organization is an application's own with `applicationOrganization`; without an extension it is. A User record may also list linked sign-ins, `signIns: [{ authProvider, externalId }]`, matched exactly like its own identity and never by email. Of the accounts a sign-in finds, a usable one answers before a disabled one, two usable ones are ambiguous, and `findAccount` reports `usable` so a host choosing among organizations can prefer it. Key issuance, profile reads and a member key's application count the linked sign-ins as the member's own.

Version 0.24.0 makes the shared credential check's contract explicit (`openOrganization`: fail, or the caller's `organizationId`, `userId` and credential kind) and has an organization key act as the organization's owner (its `ownedBy`), never as whoever made the key; an organization without an active user owner refuses its key. An organization key may manage the organization's own agents (`/api/v1/agents`); a model call stays a member's. The editor's model calls read the credential kind from the shared check instead of the request's header.

Version 0.25.0 lets only a record's owner change it (owner, 2026-12-26): the user who made a record (`ownedBy`) is the only one who updates or deletes it, through the API or any UI. The organization's owner and its Admins keep reading every member's capabilities, contexts and teams, and keep running the organization (inviting, making their own roles common), but no longer change another member's agents' roles, roles, commands, teams, contexts or capabilities; running or cloning a record you may read is a use. The organization's model settings are the organization owner's (`PATCH /api/v1/settings`). Every answer returning such a record has `editable` (`1` or `-1`). An agent's photo moves from the platform: `POST /api/v1/agents/{id}/avatar/upload-url` (owner only) gives short-lived write addresses in the public container (`STORAGE_PUBLIC_CONTAINER`) for `{org}/avatar/{id}.jpeg` and its thumb, the old photo kept as a retired copy, and an agent's `avatar` accepts only its own upload (400 `invalid-avatar`). A Clerk session is a credential kind of the shared check (`session`, a bearer token, never a cookie): `GET /api/me` answers through it with `organizationId` and `userId`, the account whose sign-in the session names; `sessionResponse` is gone, and a session opens no other route yet.

Version 0.23.0 adds Teams (API 11): a member's groups of agents, `GET`, `POST /api/v1/teams`, `GET`, `PUT`, `DELETE /api/v1/teams/{id}`, `GET /api/v1/teams/{id}/members` (who is on the team, in its order), `POST`, `DELETE /api/v1/teams/{id}/publish` and `GET /api/v1/teams/options`. A team has `name`, `description`, `maxResponders` (1 to 10, default 3), `minMatch` (0 to 100, default 80), `members` (up to 50 `{ entityName: "Agent", id }`), `webSites` and `subscriptions`, narrowed to the organization's own lists. It belongs to its owner: the owner, the organization's owner and its Admins read and change it, and anyone else gets 404. A member a save adds must be an agent the saving member reaches in the members list (400 `invalid-reference`); one already on the team stays while it is still an agent there. Publishing is its own request, never part of a save: `visibility` and `publishAudience` `1` while published, `visibility` `-1` once taken down, and only for an organization listed in `ORGANIZATION_IDS_FOR_PUBLISH` (403 `internet-not-allowed`). Rows written before keep every field a save does not set.

Version 0.29.0 routes eligible GPT editor calls through the initiating member's OpenAI key. A published team agent can use the application owner's key when the caller has none. A member who uses their own key directly pays zero Wrightery model credits. When the app supplies its key for a customer, the customer's organization pays for actual tokens at catalog rates. Set `MODEL_GATEWAY_KEY` for paid OpenRouter calls and automatic fallback. The requesting member's organization pays. Other providers continue to use `MEMBER_CHAT_ORIGIN`.

For a published, unrestricted text agent, check `GET /api/v1/teams/{teamId}/agents/{agentId}/chat` as the member. A successful check returns `{ "available": 1 }`. POST the conversation's `messages` to the same URL. Each request verifies access independently.

### Managed video commands

Each file in [prompts/video-commands](prompts/video-commands/) defines one command. The filename is its stable slash name. The first heading and paragraph supply the label and description. Under **Phrases**, put one exact trigger per bullet. Include **Instructions** only for AI tasks. The build reads these files into the API package alongside the video instructions. Run `pnpm build:api` after editing them.

`GET /api/v1/commands/video` resolves defaults against the current organization and application. `GET /api/v1/commands/video-default-<name>` reads a template without creating data. Administrators save an override through the usual command routes, with Prompt kind, Video work scope, apply code 0, triggers in `prompts.default` and AI guidance in `prompts.Video`. Only the owning administrator can edit or delete a saved override. The built-in operation stays fixed. Restoring the default requires deleting only the override.

Command text never grants new permissions. The editor validates proposals against the current choices and keeps paid media, retries and publication behind the existing review controls.
