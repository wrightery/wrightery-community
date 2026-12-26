# 配置

Wrightery 从服务器环境读取设置。开发时这些设置来自 `.env.development.local`，生产环境在部署时注入。真实的凭据绝不能放进代码仓库，也不能放进任何发给浏览器的内容。

## 设置项

| 设置 | 值 |
| --- | --- |
| `PORT` | 监听的端口，默认 3101 |
| `WRIGHTERY_PROFILE` | 在你的电脑上用 `development`，只有生产部署才用 `production` |
| `DATABASE_URI` | Azure Cosmos DB 的地址。开发环境的账户名必须以 `-dev` 结尾，生产环境以 `-prod` 结尾 |
| `DATABASE_KEY` | 该账户的密钥 |
| `DATABASE_ID` | 数据库名称 |
| `DATABASE_CONTAINER_ID_FOR_DATA` | 存放记录的容器，按 `/partitionKey` 分区 |
| `DATABASE_CONTAINER_ID_FOR_SETTINGS` | 另一个存放密钥和设置的容器，同样按 `/partitionKey` 分区 |
| `ENCRYPTION_KEY` | Base64 编码的 32 字节密钥，用来加密保存的 API 密钥 |
| `WRIGHTERY_ORGANIZATION` | 组织的小写 UUID，写成带引号的 JSON 字符串，例如 `'"<organization-uuid>"'` |
| `WRIGHTERY_AUTH_PROVIDERS` | 可选的 JSON 对象，把每个 `clerk:<app>:<issuer>` 登录方式映射到它的 `<app>`。所有条目必须指向同一个应用。不填则关闭应用登录 |
| `CLERK_JWT_KEY` | Clerk 的 PEM 格式公钥 |
| `CLERK_ISSUER` | 准确的 Clerk 签发方 |
| `CLERK_AUTHORIZED_PARTIES` | 允许发送会话的网页来源，用逗号分隔 |
| `STORAGE_PUBLIC_CONTAINER` | 可选。存储账户（`STORAGE_URI`、`STORAGE_KEY`）里存放人员和 Agent 照片的公开容器；没有它就不能上传照片 |
| `MODEL_GATEWAY_KEY` | 模型网关的密钥，所有模型都经由它调用。没有它时，语音输入返回 503，实时语音输入返回 409 |
| `MODEL_GATEWAY_URL` | 网关兼容 OpenRouter 的地址，默认 `https://openrouter.ai/api/v1` |
| `MODEL_GATEWAY_REALTIME_URL` | 网关用于实时语音输入的 WebSocket 地址，须为 `wss://`。网关是 OpenRouter 时默认为 `wss://openrouter.ai/api/alpha/realtime` |
| `ORGANIZATION_IDS_FOR_PUBLISH` | 允许在其注册域名上展示公开卡片的组织，用逗号分隔。留空表示都不允许 |
| `WRIGHTERY_DEV_SETTINGS` | 仅用于开发。提供六项数据库和加密设置的文件 |

## 用配置档区分环境

配置档和数据库账户必须一致。`development` 只连接名称以 `-dev` 结尾的账户。`production` 只连接以 `-prod` 结尾的账户，而且要求 `NODE_ENV` 为 `production`。只要不一致，服务器在接触数据之前就会停下。

> [!WARNING]
> 开发和生产环境要使用不同的数据库账户和加密密钥。在一个环境里加密的密钥，到另一个环境无法读取。
