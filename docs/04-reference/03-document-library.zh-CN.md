# 编写本手册

本手册就是一个 Markdown 文件夹 `docs/`，由共享的 `@wrightery/docs` 包渲染。新增一页就是新增一个文件。

## 页面和分组

- 每个 `.md` 文件是一页，最上层的 `index.md` 是首页。
- 一个文件夹是一个分组，它的 `index.md` 提供分组标题和开头那一页。
- 数字前缀决定顺序，不出现在网址里：`03-guides/02-agents.md` 的网址是 `/docs/guides/agents`。
- 第一个 `#` 标题是页面标题，`##` 和 `###` 标题会出现在“本页内容”里。
- 以 `_` 或 `.` 开头的文件和文件夹不算页面。图片放在 `_images/` 里。

## 语言

英文文件是原文。译文放在旁边，在 `.md` 前加语言代码，例如 `02-configuration.zh-CN.md`。没有译文的页面以英文显示，并附一句提示。

## 链接和图片

链接到另一页时写它的文件名，例如 `[配置](02-configuration.md)` 或 `[Agent 草稿](03-guides/02-agents.md#limits)`。链接会跟随读者当前的语言。指向不存在页面的链接显示为灰色，测试也会报告出来。

图片用普通的 Markdown 写法，路径相对于当前页面：`![登录界面](_images/sign-in.png)`。可以提供 PNG、JPEG、GIF、WebP、AVIF、SVG 和 PDF 文件。

## 能写什么

GitHub 风格 Markdown 的写法都可以用：表格、任务列表、带语法高亮和复制按钮的代码块。原始 HTML 会按文字显示。

说明、提示、重点、注意和警告，用引用块加标记开头：

```markdown
> [!TIP]
> 按 / 搜索。
```

> [!TIP]
> 按 / 搜索。

`mermaid` 代码块会变成图表：

```mermaid
flowchart LR
  A["docs/ 里的 Markdown"] --> B["@wrightery/docs"] --> C["/docs 下的页面"]
```
