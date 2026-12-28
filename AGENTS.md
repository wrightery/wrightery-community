<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Mandatory conversation streaming

**Every generated response displayed in a conversation thread must stream end to end.** This covers every
conversation URL, API route, proxy, button, command, follow-up, retry and fallback, in team and individual chats.
Forward and render readable content as it arrives. A spinner, progress updates alone or animating an already
completed answer do not qualify. Verify that the first text is visible while the final chunk is still withheld.

**Any exception requires the project owner’s explicit prior approval.** Explain the affected path, why streaming is
impractical and what the user would see. Wait for approval before implementing or retaining the exception.
Provider limitations, caching and structured output never grant an automatic exception.
