# Writing these docs

This manual is a folder of Markdown files, `docs/`, rendered by the shared `@wrightery/docs` package. Adding a page means adding a file.

## Pages and sections

- Every `.md` file is a page. `index.md` at the top is the home page.
- A folder is a section. Its `index.md` gives the section its title and opening page.
- A number prefix sets the order and is left out of the address: `03-guides/02-agents.md` is served at `/docs/guides/agents`.
- The first `#` heading is the page title. `##` and `###` headings appear under "On this page".
- Files and folders that start with `_` or `.` are not pages. Use `_images/` for pictures.

## Languages

The English file is the original. A translation sits next to it with the language code before `.md`, such as `02-configuration.zh-CN.md`. A page without a translation is shown in English with a short notice.

## Links and pictures

Link to another page by its file, for example `[Configuration](02-configuration.md)` or `[Agent drafts](03-guides/02-agents.md#limits)`. The link follows the reader's language. A link to a page that does not exist is shown greyed out, and the test suite reports it.

Pictures use ordinary Markdown with a path relative to the page: `![Sign-in screen](_images/sign-in.png)`. PNG, JPEG, GIF, WebP, AVIF, SVG and PDF files can be served.

## What you can write

Everything in GitHub-flavored Markdown works: tables, task lists, fenced code with syntax colors and a copy button. Raw HTML is shown as text.

A note, tip, important point, warning or caution starts a quote with its marker:

```markdown
> [!TIP]
> Press / to search.
```

> [!TIP]
> Press / to search.

A `mermaid` code block becomes a diagram:

```mermaid
flowchart LR
  A["Markdown in docs/"] --> B["@wrightery/docs"] --> C["Pages at /docs"]
```
