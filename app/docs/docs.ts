import { createDocs } from '@wrightery/docs/next'

/** The Community user manual: Markdown files in `docs/`, served at /docs. */
export const docs = createDocs({
  root: 'docs',
  basePath: '/docs',
  title: { en: 'Wrightery Community', 'zh-CN': 'Wrightery 社区版' },
  description: {
    en: 'How to install, configure and use Wrightery Community Edition.',
    'zh-CN': '如何安装、配置和使用 Wrightery 社区版。',
  },
  languages: [{ code: 'en', label: 'English' }, { code: 'zh-CN', label: '中文' }],
  editUrl: 'https://github.com/wrightery/wrightery-community/edit/main/docs/',
  links: [{ label: 'GitHub', href: 'https://github.com/wrightery/wrightery-community' }],
})
