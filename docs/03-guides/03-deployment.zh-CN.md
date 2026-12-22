# 部署

生产服务器运行的代码和你电脑上的一样，只是设置不同。

## 构建并启动

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

`pnpm start` 监听 `127.0.0.1` 和 `PORT` 指定的端口，默认 3101。在前面加一层反向代理或平台自带的入口来提供 HTTPS。

## 设置

以 `.env.production.container.example` 为清单注入设置，开发启动程序从不读取它。需要：

- `WRIGHTERY_PROFILE=production` 和 `NODE_ENV=production`。
- 名称以 `-prod` 结尾的数据库账户，以及它专用的加密密钥。
- 与 `setup.mjs` 绑定时相同的 `WRIGHTERY_ORGANIZATION`。

## 多台服务器

流量大时可以运行多份副本。它们必须使用同一组数据库容器，这样才能共享组织绑定和所有密钥。指向其他组织的副本会拒绝服务。

## 查看正在运行的版本

`GET /api/version` 返回构建信息：

```json
{ "version": "1.2612.22183000", "sha": "8187de1", "buildId": "1.2612.22183000+8187de1", "builtAt": "2026-12-22T18:30:00.000Z" }
```

`sha` 后面带 `-dirty` 表示构建时有尚未提交的改动。
