# 和 Agent 对话，扣谁的积分？

**如果对话需要扣积分，费用由你发消息时所在的组织承担。** 即使 Agent 属于应用方，规则也一样。用你自己的 OpenAI 或 Claude API 密钥（Key）直连成功时，这次回复的 **Wrightery 模型积分为 0**。

本指南适用于已登录、支持个人 OpenAI 和 Claude Key 的单个 Agent 对话。部分团队对话和带工具的 Agent 有不同设置。如果你想在零积分时使用，请先确认当前对话支持个人 Key。

[下载本指南的 PDF 版](_files/Wrightery-Chat-Credits.zh-CN.pdf)

## Agent 会用谁的 Key？

对于支持直连的 GPT 模型，Wrightery 优先使用你的个人 OpenAI Key；对于 Claude 模型，优先使用你的个人 Claude（Anthropic）Key。你没有配置个人 Key 时，应用方可以用自己的 Key。Wrightery 根据你的登录身份在服务端读取 Key，你无需把它发给 Agent 或其所有者。

| 对话情况 | 使用谁的 Key | Wrightery 模型积分 |
| --- | --- | --- |
| 你用自己的 Agent，个人 Key 直连成功 | 你的 | 0 |
| 你用应用方的 Agent，双方都有 Key，你的 Key 直连成功 | 你的 | 0 |
| 你没有 Key，应用方的 Key 直连成功 | 应用方的 | 扣你所在组织的积分 |
| 双方都没配 Key，走 OpenRouter | 无 | 扣你所在组织的积分 |
| OpenAI 或 Anthropic 拒绝请求，转到 OpenRouter | 先尝试了你或应用方的 Key | 只扣你所在组织一次 |

**如果你是应用所有者（App User）**，本人登录后为自己使用 Agent，也适用同一规则。自己的 Key 直连成功，模型积分为 0。改由 OpenRouter 回复，就扣你所在组织的积分。客户用自己的账号调用你的 Agent 时，产生的 Wrightery 费用由客户所在的组织承担。

## 用自己的 Key 时能换更好的模型吗？

可以。在个人资料的 OpenAI 和 Claude Key 下面，打开 **Upgrade one tier on my own key**（用自己的 Key 时升一档）。之后每次用你自己的 Key 完成的调用，都会换成同一厂商高一档的模型：

| 选定的模型 | 用你自己的 Key 时实际使用 |
| --- | --- |
| GPT-6 Luna | GPT-6.1 Terra |
| GPT-6.1 Terra | GPT-6.2 Sol |
| GPT-6.2 Sol | GPT-6.3 Astra |
| Claude Haiku 5.5 | Claude Sonnet 5.5 |
| Claude Sonnet 5.5 或 5.6 | Claude Opus 5.5 或 5.6 |
| Claude Opus 5.5 或 5.6 | Claude Fable 5.2 |

GPT-6.3 Astra 和 Claude Fable 5.2 已经是最高档，保持不变。升级不扣 Wrightery 积分，但更好的模型会用掉更多你在 OpenAI 或 Anthropic 的额度。如果你的 Key 失败，改由应用方的 Key 或 OpenRouter 回复，就按你选定的模型运行，照常计费。

## 为什么同一个 Agent 今天没扣分，明天却扣了？

假设你请应用里的写作 Agent 润色一段文字。今天你的 Key 直连成功，模型积分为 0。明天你的 Key 达到使用上限，OpenAI 拒绝了请求。如果还没开始回复，Wrightery 可以自动通过 OpenRouter 再试一次。OpenRouter 是另一个能提供相同模型的服务。它成功回复后，就会扣你所在组织的积分。

你的 Key 失败后，Wrightery 会直接尝试 OpenRouter，跳过应用方的 Key。如果一开始用的是应用方的 Key，失败后也会尝试 OpenRouter。回复已开始、工具已开始执行或你已取消请求时，Wrightery 不会再通过 OpenRouter 重跑这次请求。

## 为什么我被扣了积分？

### 我已经配了 Key，为什么还有费用？

使用支持直连的 GPT 模型时，你的 OpenAI Key 直连成功才免扣模型积分；Claude 模型则要你的 Claude Key 直连成功。其他模型可能消耗积分。网页搜索等工具也可能单独计费。比如，模型回复用了 0 积分，搜索用了 2 积分，你所在的组织合计扣 2 积分。

### 我的 OpenAI 账户没有用量，为什么 Wrightery 余额减少了？

OpenAI 用量和 Wrightery 积分分开计算。用应用方的 Key 或通过 OpenRouter 完成的回复，用量不会记到你的 OpenAI 账户。即使应用方有 OpenAI 赠送额度，你所在的组织仍需按模型用量支付 Wrightery 积分。反过来，Wrightery 显示 0 积分时，你的 OpenAI 账户仍可能消耗额度或产生费用。

### 组织余额为零，还能对话吗？

在支持个人 Key 的单个 Agent 对话中，你的 Key 直连成功，无需预扣 Wrightery 积分。如果需要付费调用，而你所在组织的积分不足，Wrightery 会在发出付费请求前停止。部分团队对话会在尝试任何 Key 之前先检查余额。

### 为什么余额变了两次？

Wrightery 会在付费请求开始前预扣积分，结束后按实际费用结算。具体金额取决于所用模型、模型读取的内容和生成的回复有多长。比如，先预扣 10 积分，回复实际用了 4 积分，就会退回 6 积分，最终只扣 4 积分。请求失败且服务商未收取费用时，预扣会全部退回。如果服务商已经对完成的部分收费，这部分仍可能扣分。

## 如何核对一笔费用？

1. 在个人资料里确认你使用的是当时对话的账号和组织，并且已保存自己的 OpenAI 或 Claude Key。
2. 如果应用提供**活动记录（Activity）**，按时间找到对应消息，查看模型、工具和积分金额。同一组织里其他成员的使用也会影响组织余额。
3. 如果仍有疑问，请向客服提供组织名称、Agent 名称、大致时间和时区，以及扣除的积分数。**请勿提供 API Key。**

另见[网页搜索怎么用，怎么扣积分？](05-web-search.md)。
