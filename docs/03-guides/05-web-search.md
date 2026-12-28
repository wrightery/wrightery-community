# How web search works

Ask an agent to **search the web** when you need a current fact or a source you can check. Give it one question and say what would count as evidence. You can start without an API key.

> Search the web for the first time the founder of [product] explained how the waitlist worked. Find the founder’s own post or interview. Give me the date, a short quote and the original link. If you can’t verify it, say what’s missing.

Open the link and check the wording before you quote it. A launch announcement can confirm that a waitlist existed. It takes a statement from the founder to establish why they used it.

## Where should I look?

- **Public web** finds published pages, interviews and announcements. Use the public product name in the question. Leave passwords, API keys and confidential details out of search terms.
- **Sources** searches material you’ve already added, such as a transcript or a document. To check what someone said in a particular video, ask for the passage in that transcript.
- **Social search**, in apps that offer it, finds posts on selected networks. It has its own filters and charges.

In a team conversation, ask the researcher directly with **@** if you want one person to check a fact. For a second, independent lookup, send a follow-up question.

## When does an agent search?

The team first picks who should answer, unless you name someone with **@**. That agent’s model decides what to look up. The search service returns evidence and links to the agent. The same agent uses your original question and the conversation to write the answer. Choosing a search service leaves the agent’s model unchanged.

If you edit the agent, open **Search → Web search**. **Off** disables web search. **Auto** lets the agent decide when a lookup would help. **Must** requests a search before each answer. Even a required search can come back without usable evidence.

## Which service runs my search?

For supported web searches, Wrightery checks in this order.

1. **Your OpenAI API key.** If you’ve saved one, Wrightery tries OpenAI’s built-in web search first. A key belonging to the agent’s owner doesn’t count as yours.
2. **Your search choice.** Without a personal key, Wrightery uses the **Web search model or service** you chose in your profile. If OpenAI rejects your key or you hit a rate limit, Wrightery can also try this service and use your organization’s credits.
3. **Your organization’s choice.** If you follow the organization, its **Web search** setting applies. If neither of you has chosen a service, the default is **Perplexity Search** through OpenRouter. You don’t need a Perplexity account.

In apps with these controls, open **Edit profile → Models** to change your choice or manage your OpenAI key. Select **Your organization’s choice** to follow future changes. Organization owners can search for **Web search** in **Settings** and select **Default** to restore the app default. Changing the search service leaves the agent’s writing model unchanged.

## Why did I use credits?

| What happened | Who pays for the search? |
| --- | --- |
| Your OpenAI key completed the search | OpenAI bills the account linked to your key. The search uses zero Wrightery credits. |
| You have no key, or OpenAI declined it and a managed search ran | Your current organization pays Wrightery credits, even if another organization owns the agent. |
| You searched social networks or analyzed a video | Those tasks have their own charges. |

A reply can include more than a search. For example, OpenAI might handle the lookup on your key while the agent’s model uses credits to plan the search and write the answer. A managed search may show separate amounts for finding pages and for the model reading them. See [Who pays for an agent chat?](04-chat-credits.md).

## What if the answer has no source?

- **The search ran but the evidence is missing.** Try a product name, a date range or a specific website. Ask the agent to distinguish a direct statement from someone else’s interpretation.
- **The search provider is unavailable.** A provider running out of credits doesn’t mean your organization has run out. If the selected service declines the request without charging, Wrightery may try Claude once. If your direct request times out, Wrightery stops that attempt to avoid repeating a possibly paid call.
- **Your organization has insufficient credits.** A paid search cannot start. Check the balance in the organization you’re using. Some team chats also check the balance before a member answers.

A failed search can still cost credits if the provider charged for work already done. If the claim matters, leave it out until you can verify it.
