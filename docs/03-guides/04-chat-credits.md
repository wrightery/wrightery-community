# Who pays for an agent chat?

**Your organization pays any Wrightery credits your message uses**, even when the app owns the agent. If you belong to several organizations, the charge goes to the one you’re using for the chat. A direct reply using your own OpenAI or Claude API key costs **zero Wrightery model credits**.

These rules cover signed-in chats with one agent in apps that support personal OpenAI and Claude keys. Some team chats and agents with tools use different settings. Check whether your chat supports personal keys before relying on a zero-credit reply.

[Download this guide as a PDF](_files/Wrightery-Chat-Credits.pdf)

## Which key does the agent use?

For a supported GPT model, Wrightery tries your personal OpenAI key first, and for a Claude model your personal Claude (Anthropic) key. The app can use its own key when you haven’t saved one. Wrightery looks up your key using your signed-in account. You don’t need to send it to the agent or its owner.

| What happens | Whose key is used? | Wrightery model credits |
| --- | --- | --- |
| Your own agent replies using your key | Yours | 0 |
| The app’s agent replies using your key, even if the app has one too | Yours | 0 |
| You have no key and the app’s key works | The app’s | Charged to your organization |
| Neither key is available and OpenRouter handles the reply | Neither | Charged to your organization |
| OpenAI or Anthropic declines a request and OpenRouter handles the reply | Yours or the app’s for the first attempt | Charged once to your organization |

**If you own the app**, the same rules apply when you sign in for your own work. A direct reply on your key costs zero model credits. If OpenRouter handles it, your organization pays. When a customer uses your agent through their own account, their organization covers any Wrightery charges.

## Can my own key use a better model?

Yes. In your profile, under your OpenAI and Claude keys, turn on **Upgrade one tier on my own key**. Each call that runs on your own key then uses the next model up from the same maker:

| Chosen model | Runs on your own key as |
| --- | --- |
| GPT-6 Luna | GPT-6.1 Terra |
| GPT-6.1 Terra | GPT-6.2 Sol |
| GPT-6.2 Sol | GPT-6.3 Astra |
| Claude Haiku 5.5 | Claude Sonnet 5.5 |
| Claude Sonnet 5.5 or 5.6 | Claude Opus 5.5 or 5.6 |
| Claude Opus 5.5 or 5.6 | Claude Fable 5.2 |

GPT-6.3 Astra and Claude Fable 5.2 are the top models and stay as they are. The upgrade costs zero Wrightery credits, but the better model uses more of your OpenAI or Anthropic allowance. When your key fails and the app’s key or OpenRouter handles the reply, it runs the model you chose and is charged as usual. 
## Why did the same agent cost credits this time?

Suppose you ask the app’s writing agent to edit a paragraph. Today your key works, so the edit costs zero model credits. Tomorrow OpenAI declines your key because you’ve reached a limit. Before a reply starts, Wrightery can try once through OpenRouter, a separate service that can provide the same model. If it succeeds, your organization pays for that reply.

When your key fails, Wrightery goes straight to OpenRouter without trying the app’s key. When the app’s key fails, the same fallback applies. Wrightery won’t restart a reply through OpenRouter after output or tool use has begun, or after you cancel.

## Why was I charged?

### I saved a key. Does that cover everything?

Your OpenAI key only covers supported GPT calls, and your Claude key only Claude calls, that succeed directly. Other models can use credits. Tools such as web search can also cost credits. For example, if the reply costs 0 model credits and a search costs 2 credits, your organization pays 2 credits in total.

### My OpenAI account shows no usage. Why did my balance drop?

OpenAI usage and Wrightery credits are separate. When the app’s key or OpenRouter provides the reply, your own OpenAI account won’t show the usage for that reply. Your organization still pays Wrightery for the model usage, even when the app has OpenAI credits of its own. A zero-credit reply in Wrightery can still use your OpenAI allowance or incur OpenAI charges.

### Can I chat with zero credits?

For a supported single-agent chat, a direct reply on your personal key needs no Wrightery credit reservation. If a paid reply is needed and your organization lacks enough credits, Wrightery stops before sending the paid request. Some team chats check the balance before trying any key.

### Why did my balance change twice?

Wrightery reserves credits before a paid request. The final cost depends on the model, how much text it reads and how much it writes. If Wrightery reserves 10 credits and the reply costs 4, you get 6 back. The final charge is 4. A failed request releases the reservation if the provider reports no cost. Work the provider already billed for can still use credits.

## How to check a charge

1. In your profile, check that your OpenAI or Claude key is saved for the account and organization you used for the chat.
2. In **Activity**, if available, find the message by time. Check the model, any tools and the credits charged. The organization’s balance can also change when other members use credits.
3. If the charge is still unclear, give support the organization, agent name, approximate time with time zone, and credit amount. **Never include your API key.**

See also [How web search works](05-web-search.md).
