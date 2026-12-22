# 快速开始

本页带你从一份新的代码，到在自己电脑上跑起服务器。

## 准备

- Node.js 24.16 或更高版本，以及 pnpm 10.30.3。
- 一个用于开发的 Azure Cosmos DB 账户。Wrightery 不在你的电脑上保存数据，所以本地运行也连接远程数据库。
- 一个 Clerk 应用，如果需要成员登录的话。

## 1. 获取代码

```bash
git clone https://github.com/wrightery/wrightery-community.git
cd wrightery-community
pnpm install --frozen-lockfile
```

## 2. 填写设置

把 `.env.development.local.example` 复制为 `.env.development.local`，再填入各项的值。每一项的含义见[配置](02-configuration.md)。Git 会忽略这个文件，请不要外传。

> [!TIP]
> 如果数据库和加密设置另外保存在别的文件里，把 `WRIGHTERY_DEV_SETTINGS` 指向那个文件。启动程序只从中读取这六项。

## 3. 把安装实例绑定到你的组织

社区版只服务一个组织。数据库里必须已经有这个组织、一名成员和一个 API 密钥。导出设置后运行：

```bash
pnpm build:api
node setup.mjs
```

这一步会在 settings 容器里写入一个永久绑定。服务器的每一份副本都必须使用相同的容器。组织不一致或缺少绑定时，服务器会拒绝处理请求。

## 4. 启动服务器

```bash
pnpm dev
```

服务器监听 `127.0.0.1` 的 3101 端口。打开[版本接口](http://127.0.0.1:3101/api/version)检查一下，数据库还没配置好时它也能返回。本手册在 `/docs`。

端口按以下顺序取第一个设置了的值：命令行的 `--port` 或 `-p`、环境变量 `PORT`、设置文件里的 `PORT`，最后是 3101。端口被占用时，启动程序绝不会去关闭占用它的程序。

## 5. 检查访问

用成员的密钥调用 `GET /api/v1/me`，会返回组织 ID 和成员 ID。

```bash
curl -H "Authorization: Bearer $WRIGHTERY_USER_KEY" http://127.0.0.1:3101/api/v1/me
```

## 运行测试

```bash
pnpm test
```

导出开发数据库设置后，`TEST_REMOTE=1 pnpm test` 还会连数据库检查草稿、邀请认领、角色和分页。这些测试使用各自独立的分区，结束时删除自己写入的记录。
