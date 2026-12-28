# API 参考

API 位于你服务器的 `/api` 下，请求和响应都是 JSON。密钥用 `Authorization: Bearer <密钥>` 发送。

## 接口

每个路由的调用者都由同一个共享函数判断。它接受成员密钥、组织密钥或会话，结果要么是 401，要么是调用者的 `organizationId` 和 `userId`。组织密钥以组织所有者（`ownedBy`）的身份执行，而不是创建密钥的人。Clerk 会话（`Authorization: Bearer <会话令牌>`，不接受 cookie）对应的是它的登录身份所属的账户，从不按邮箱；目前它只能打开 `GET /api/me`。每次写入都记下调用者（`createdBy`、`updatedBy`、`ownedBy`）。

只有记录的所有者能修改它：谁创建了记录，谁就拥有它，也只有这个用户能更新或删除它。组织所有者和管理员照旧能读取每个成员的能力、上下文和团队，但不能修改；运行或复制你能读取的记录属于使用，不算修改。返回这类记录的每个结果都用 `editable` 说明你能否修改：`1` 或 `-1`。

| 请求 | 凭据 | 返回 |
| --- | --- | --- |
| `GET /api/version` | 无 | 正在运行的构建 |
| `GET /api/me` | 成员或组织密钥，或 Clerk 会话 | `organizationId` 和 `userId`：共享检查判断出的调用者 |
| `GET /api/v1/me` | 成员密钥 | `organizationId` 和 `userId` |
| `POST /api/v1/members` | 组织密钥（管理员） | 已验证登录对应的成员，必要时认领邀请 |
| `POST /api/v1/users/{userId}/api-key` | 组织密钥（管理员） | 成员密钥，只创建一次，之后复用 |
| `GET /api/v1/users/{userId}/api-key` | 成员密钥 | 你自己的密钥是否存在，以及创建和最近使用的时间 |
| `GET /api/v1/me/members` | 成员密钥 | 你有权看到的人和 Agent，见[成员与访问](../03-guides/01-members-and-access.md#列出成员) |
| `GET /api/v1/me/secrets/openai` | 成员密钥 | 模型连接是否已配置 |
| `GET /api/v1/settings` | 成员或组织密钥 | 组织为每类工作选的模型，以及所有选项和说明 |
| `PATCH /api/v1/settings` | 组织所有者：其成员密钥，或组织密钥 | 修改组织的选择后，返回同样的内容。结果里的 `editable` 说明你能否修改 |
| `GET`、`PATCH /api/v1/me/settings` | 成员密钥 | 你自己为每个人可以自选的工作（目前是语音输入）选的模型。没有选择时使用组织的模型 |
| `POST /api/v1/dictation` | 成员密钥 | 把一段录音写成文字，不含 [laughs] 这类声音标注和口头语，使用你自己的语音输入模型，没有则用组织的，从积分中付费 |
| `POST /api/v1/dictation/live` | 成员密钥 | 一次性票据，60 秒内有效，用于边说边出字的实时会话。你的语音输入模型没有实时版本时返回 409 `live-unavailable` |
| `GET /api/v1/dictation/live?ticket=…`（WebSocket） | 票据 | 实时会话：发送 16 kHz PCM 音频，收到边说边出的文字和最终文字，按会话时长从积分中付费 |
| `GET /api/v1/users/{userId}/activity?limit=&after=` | 成员或组织密钥 | 某位成员用过积分的操作，最新的在前，每页最多 50 条：每次操作的代码、状态、结果、积分、美元金额以及每个模型的用量。把 `next` 作为 `after` 发回即可取下一页。只能看自己的；组织所有者和管理员可以看任何人的，其他人看别人的返回 403 `forbidden` |
| `GET /api/v1/organizations/{orgId}/usage?limit=&after=` | 成员或组织密钥 | 你所在组织的用量：每次用过组织积分的操作，最新的在前，默认每页 50 条，最多 100 条，不写是谁做的。把 `next` 作为 `after` 发回即可取下一页。读别的组织返回 404 |
| `GET /api/v1/organizations/{orgId}/usage/summary` | 成员或组织密钥 | 余额、套餐，以及最近 500 次操作按操作、服务、模型和日期的汇总，每项都有积分和美元金额 |
| `PUT /api/v1/organizations/{orgId}/members/{userId}/profile` | 你本人的成员密钥 | 保存你的姓名、用户名、头像、专长、简短介绍、详细说明和时区，从不写入邮箱、状态或角色。用户名已被占用时返回 409 `handle-taken` |
| `GET /api/v1/organizations/{orgId}/members/{userId}/chats` | 你本人的成员密钥，或你的应用替它的某位成员使用的组织密钥 | 你保存的对话，最新的在前：普通对话、某条记录的对话（`ownerEntityName` 和 `ownerId` 一起给出），或所有关于记录的对话（`owned=true`）。`latest=true` 会附上要打开的那一个的全文 |
| `GET`、`PUT`、`PATCH`、`DELETE …/chats/{chatId}`；`PUT …/chats/latest` | 同上 | 一个对话：读取（`remember=true` 把它设为要打开的那个）、保存标题和消息（第一次保存时记下它关于什么，之后不变）、改名、删除。`PUT chats/latest` `{ chatId }` 记住一个普通对话。别人的对话 ID 保存时返回 403，其他请求返回 404 |
| `GET`、`PATCH …/members/{userId}/chat-settings` | 同上 | 你的对话偏好，只包含设置过的：`defaultTeam` 和 `defaultFriends`（各最多 20 个 ID）、`navMode`（1 图标，−1 自动）、`chatSide`（1 右侧，−1 左侧）和 `appearance` `{ mode, background }`（mode 0 跟随系统、1 浅色、−1 深色；background 0 灰色到 22）。`null` 清除某一项 |
| `GET`、`POST …/chats/{chatId}/invitations` | 同上；发出邀请需要应用的组织密钥 | 对话中没有失败的邀请、是否发出过邀请，以及谁已加入（`joinedPeople`）。`POST` 最多邀请 10 个 `emails`（状态为 Sent，之后由应用发邮件），或所有者最多 10 位 `friends`（立即加入），只能邀请到所有者自己的对话。拒绝时用 `own-address`、`invalid-email`、`not-friend` 和 `unavailable-member` 说明原因 |
| `GET …/shared-chats`、`GET …/invitations/waiting`、`POST …/invitations/notice` | 同上 | 某人加入的对话，每个一条；在他们看到之前等着他们的对话；看到其中一个 `{ chatId }`，这会让他们加入，并和对话所有者成为好友 |
| `GET`、`POST …/members/{userId}/friends` | 同上；添加需要应用的组织密钥 | 他们的好友，最早的在前。`POST` `{ friendId }` 让应用的两位成员互相成为好友 |
| `PUT …/chats/{chatId}?shared=true` | 应用的组织密钥，用所有者的路径 | 好友保存到所有者的对话里。`friendId` 必须已加入。不会新建对话；`ifUpdatedAt` 与对话的 `updatedAt` 不同时返回 409 `changed` |
| `GET`、`PATCH /api/v1/members/invitations/{id}`；`PATCH /api/v1/members/invitations` | 应用的组织密钥 | 加入链接对应的邀请及其步骤：`Opened`、`Joined` `{ userId, organizationId }`（只有邀请地址的那位成员可以加入；先加入的保留这份邀请）、`Sent`、`Failed` `{ error }`（已加入的邀请不会失败）。不带 ID 时，一次发送最多 10 个 `ids` 的结果。保存的状态代码：1 Sent、2 Opened、3 Joined、−1 Failed |
| `GET /api/v1/members?email=` 或 `?ids=` | 应用的组织密钥 | 应用中是否有当前成员使用这个邮箱；或按 ID 查最多 100 位成员，每位带 `email`、`name`、`handle` 和 `photo` |
| `GET`、`POST /api/v1/me/agents` | 成员或组织密钥 | 你的 Agent 草稿，见[Agent 草稿](../03-guides/02-agents.md) |
| `GET`、`PUT`、`DELETE /api/v1/me/agents/{id}` | 成员或组织密钥 | 单份草稿 |
| `GET`、`POST /api/v1/agents`；`GET`、`PUT`、`DELETE /api/v1/agents/{id}` | 成员或组织密钥 | 你拥有的 Agent。用组织密钥时是组织自己的 Agent，以组织所有者的身份创建和修改。调用模型（`POST /api/v1/agents/{id}/chat`、`/api/v1/agents/ai/{field}`）需要成员密钥，否则返回 403 `insufficient-scope`。Agent 的 `avatar` 只能是它自己上传的照片：`POST /api/v1/agents/{id}/avatar/upload-url` `{ contentType: "image/jpeg" }` 给出短时有效的地址，由你自己上传 512px 的肖像（`uploadUrl`）和 128px 的缩略图（`thumbUploadUrl`），然后把 `publicUrl` 存为 `avatar`；其他地址返回 400 `invalid-avatar` |
| `GET`、`POST /api/v1/commands` | 成员或组织密钥 | 组织的命令，即成员在对话的“/”菜单里请团队做的事，按最近修改排序，每页 50 条（`limit`、`after`、`q`、`kinds`、`ids`）。新命令的名字不能已被占用：409 `name-taken` |
| `GET`、`PUT`、`DELETE /api/v1/commands/{id}` | 读取：任何成员。修改：只有所有者 | 单个命令。保存会替换全部字段 |
| `GET /api/v1/commands/options` | 成员或组织密钥 | 命令类型、`apply` 代码、作品类型和参数类型，各带标签 |
| `GET`、`POST /api/v1/roles` | 成员或组织密钥 | 组织的角色及每个角色拥有的命令，按最近修改排序，每页 50 条（`limit`、`after`、`q`、`ids`；已停用的用 `archived=1`） |
| `GET`、`PUT`、`DELETE /api/v1/roles/{id}` | 读取：任何成员。修改：只有所有者 | 单个角色。DELETE 会停用有人担任的角色，删除没人用的角色 |
| `GET /api/v1/roles/options` | 成员或组织密钥 | `canSetCommon`：你可以把角色设为通用角色（组织的每个智能体都担任它）时为 `1`，否则为 `-1`。只有应用自己组织的所有者和管理员可以，也只有他们能修改或停用通用角色（403 `common-not-allowed`） |
| `GET`、`POST /api/v1/teams` | 成员或组织密钥 | 你的团队，即你一起交谈的一组智能体，按最近修改排序，每页 50 条（`limit`、`after`、`q`、`ids`）。组织所有者和管理员能看到所有团队。成员必须是你在成员列表里能看到的智能体：400 `invalid-reference` |
| `GET`、`PUT`、`DELETE /api/v1/teams/{id}` | 读取：团队所有者、组织所有者和管理员。修改：只有团队所有者 | 单个团队：`name`、`description`、`maxResponders`（1 到 10，默认 3）、`minMatch`（0 到 100 的百分比，默认 80）、`members`（最多 50 个智能体，`{ "entityName": "Agent", "id" }`）、`webSites` 和 `subscriptions`（只保留组织列出的）。保存从不改变发布状态。别人的团队返回 404 |
| `GET /api/v1/teams/{id}/chat` | 成员密钥或本组织密钥 | 可对话的成员名单，不含指令和凭据。 |
| `POST /api/v1/teams/{id}/chat` | 成员密钥 | 发送以用户提问结尾的 `messages`。可用 `memberIds` 限定候选人，加 `answerAll: true` 逐一点名。响应为逐行 JSON，以 `done` 结束。`costs: true` 显示选人、回答、检索和摘要费用。 |
| `GET /api/v1/teams/{id}/members` | 团队所有者、组织所有者和管理员 | 团队里有谁，按团队的顺序：每个智能体的 `id`、`name`、`status`，以及设置了的 `specialty`、`tagline` 和 `avatar` |
| `POST`、`DELETE /api/v1/teams/{id}/publish` | 只有团队所有者 | 把团队发布到互联网（`visibility` 和 `publishAudience` 为 `1`，并记下 `publishedAt`），或撤下（`visibility` 为 `-1`）。只有本安装允许对外发布的组织才能发布：否则 403 `internet-not-allowed` |
| `GET /api/v1/teams/options` | 成员或组织密钥 | 团队表单需要的内容：`maxMembers`、`maxResponders`、组织的 `webSites` 和 `subscriptions`，以及 `canPublish`（`1` 或 `-1`） |

## 错误

错误响应带一个可以依赖的简短代码，有时附带说明：

```json
{ "error": "unauthorized", "message": "A valid API key is required." }
```

| 状态码 | 代码 | 含义 |
| --- | --- | --- |
| 400 | `invalid-request`、`invalid-body`、`invalid-kinds`、`invalid-ids`、`invalid-limit`、`invalid-after`、`invalid-reference` | 请求格式不对，或带了接口不接受的字段 |
| 401 | `unauthorized` | 没有密钥、密钥错误，或者密钥对应的成员或组织已不能操作 |
| 403 | `insufficient-scope`、`forbidden`、`invitation-required`、`account-unavailable`、`common-not-allowed`、`internet-not-allowed` | 凭据有效，但无权做这件事 |
| 404 | `not-found` | 不存在，或你无权看到 |
| 405 | 无响应体 | 方法不对，`Allow` 响应头列出正确的方法 |
| 409 | `conflict`、`changed`、`name-taken`、`reserved-name`、`built-in-role` | 记录已被别人先改了（重新读取后再试），名字已被其他记录使用或是保留名，或记录是内置的（Admin 角色不能改名、停用或删除） |
| 503 | `service-unavailable` | 服务器连不上自己的设置或数据库 |

带有密钥或机密信息的响应都使用 `Cache-Control: no-store`。
