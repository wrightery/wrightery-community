# 成员与访问

成员从不把密码交给 Wrightery。他们登录你的应用，由你的应用服务器证明他们的身份，Wrightery 再给这台服务器一个可以代表他们操作的密钥。

## 凭据

| 凭据 | 样子 | 使用者 |
| --- | --- | --- |
| 会话 | Clerk 的会话令牌，用 `Authorization: Bearer <令牌>` 发送（不接受 Cookie） | `GET /api/me`，确认登录的是哪个账户 |
| 成员密钥 | `wu_…` | 你的服务器，代表某一名成员操作 |
| 组织密钥 | `wo_…` | 你的应用服务器，以组织所有者的身份操作 |

密钥用 `Authorization: Bearer <密钥>` 发送。所有密钥都只放在你的服务器上，绝不能放进浏览器或手机应用。

每个路由都由同一个共享检查判断调用者：结果要么是 401，要么是调用者的 `organizationId` 和 `userId`（成员密钥就是那名成员，组织密钥就是组织所有者，会话就是它的登录身份所属的账户）。每条记录都属于创建它的人：只有创建者能更新或删除它，组织所有者和管理员都不行；每个结果里的 `editable`（`1` 或 `-1`）说明你能否修改。

## 让成员登录

```mermaid
sequenceDiagram
  participant P as 用户
  participant A as 你的应用服务器
  participant W as Wrightery
  P->>A: 用 Clerk 登录
  A->>A: 验证登录和邮箱
  A->>W: POST /api/v1/members（组织密钥）
  W-->>A: 返回成员，未受邀则 403
  A->>W: POST /api/v1/users/{userId}/api-key
  W-->>A: 返回成员密钥
```

1. 你的服务器验证登录和邮箱地址。
2. 用组织密钥调用 `POST /api/v1/members`，请求体为 `{ externalId, authProvider, email }`。Wrightery 找到已有的成员，或者认领发给这个邮箱、针对你这个应用的邀请。第一次登录时响应里是 `isNew: true`。
3. 没有邀请的人得到 403 `invitation-required`，已停用的账户得到 403 `account-unavailable`。

   Wrightery 匹配的是登录的提供方和用户标识，从不只看邮箱：同一个邮箱经另一个登录服务登录，就是另一个人。一个人用两个登录服务登录过时，运维人员可以把第二个登录关联到他的账户上。账户的 `signIns` 里就会列出它，`[{ "authProvider": "…", "externalId": "…" }]`，这个登录找到账户的方式和账户自己的登录完全一样。另一个账户要停用（`status: -1`）：有可用账户时，已停用的账户从不应答；同一个登录对应两个可用账户时，按身份不明确拒绝。
4. 你的服务器用同一个组织密钥调用 `POST /api/v1/users/{userId}/api-key`，创建成员密钥，已有的话就返回原来那个。把它保存在你的服务器上。

组织密钥以组织所有者的身份执行（而不是创建密钥的人），所有者必须是管理员，`authProvider` 必须列在 `WRIGHTERY_AUTH_PROVIDERS` 里。

## 使用成员密钥

有了成员密钥，你的服务器可以：

- 用 `GET /api/v1/me` 查看正在代表谁操作。
- 用 `GET /api/v1/me/members` 列出组织里的人和 Agent。
- 用 `GET /api/v1/users/{userId}/api-key` 检查密钥本身，不会返回密钥内容。
- 用 `GET /api/v1/me/secrets/openai` 检查模型连接是否已配置。它只报告配置情况，不会调用模型。

## 列出成员

`GET /api/v1/me/members` 返回调用方有权看到的人和 Agent，最近修改的排在前面。

| 参数 | 含义 |
| --- | --- |
| `kinds` | `User`、`Human`、`Agent`，用逗号分隔，默认三种都要 |
| `ids` | 最多 50 个成员 ID |
| `roleId` | 只要有这个角色的成员 |
| `q` | 搜索姓名、邮箱、专长、简介和角色名称 |
| `limit` | 1 到 50，默认 50 |
| `after` | 上一页返回的 `next` 值 |

每一项都带一个数字 `status`：`1` 表示有效，`-1` 表示停用。详见[数据约定](../04-reference/02-data-conventions.md)。

## 访问何时结束

每次请求都会重新检查。成员被停用、被删除，或者还没接受邀请时，都不能使用密钥；组织被停用时，组织里的任何人也都不能。这些请求返回 401。
