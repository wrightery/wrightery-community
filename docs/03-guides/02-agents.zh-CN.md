# Agent 草稿

Agent 草稿在你编辑期间保存 Agent 的名称和指令。草稿是私有的，只属于创建它的成员：用成员密钥时就是密钥对应的成员，用组织密钥时就是创建这个组织密钥的成员。

## 创建草稿

```bash
curl -X POST http://127.0.0.1:3101/api/v1/me/agents \
  -H "Authorization: Bearer $WRIGHTERY_USER_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "name": "研究助理", "instructions": "每天早上总结新发布的公告。" }'
```

成功时返回 201 和 `{ agent }`。

## 操作

| 操作 | 请求 |
| --- | --- |
| 列出你的草稿 | `GET /api/v1/me/agents` |
| 创建草稿 | `POST /api/v1/me/agents`，带 `name`，可选 `instructions` |
| 读取一份 | `GET /api/v1/me/agents/{id}` |
| 修改提交的字段 | `PUT /api/v1/me/agents/{id}` |
| 删除一份 | `DELETE /api/v1/me/agents/{id}`，返回 204 |

## 限制

| 字段 | 限制 |
| --- | --- |
| `name` | 创建时必填，1 到 160 个字符 |
| `instructions` | 最多 32,000 个字符 |
| `q`（列表） | 最多 200 个字符，按名称匹配 |
| `limit`（列表） | 1 到 100，默认 50 |
| `after`（列表） | 上一页返回的 `next` 值 |

其他字段或查询参数一律返回 400。别人的草稿对你来说就像不存在，读取、修改或删除都返回 404。
