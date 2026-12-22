const english = {
  search: 'Search the docs',
  searchShort: 'Search',
  noResults: 'No matching pages',
  onThisPage: 'On this page',
  previous: 'Previous',
  next: 'Next',
  edit: 'Edit this page',
  menu: 'Menu',
  home: 'Home',
  minutes: '{n} min read',
  untranslated: 'This page has not been translated yet. It is shown in {language}.',
  copy: 'Copy',
  copied: 'Copied',
  diagramSource: 'Diagram source',
  missingPage: 'Missing page',
  note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution',
}

export type Labels = typeof english

const chinese: Labels = {
  search: '搜索文档',
  searchShort: '搜索',
  noResults: '没有找到相关页面',
  onThisPage: '本页内容',
  previous: '上一页',
  next: '下一页',
  edit: '编辑此页',
  menu: '目录',
  home: '首页',
  minutes: '约 {n} 分钟',
  untranslated: '本页尚未翻译，下面显示的是{language}版本。',
  copy: '复制',
  copied: '已复制',
  diagramSource: '图表源码',
  missingPage: '页面不存在',
  note: '说明', tip: '提示', important: '重要', warning: '注意', caution: '警告',
}

/** Interface text for a language code. Chinese codes get Chinese, everything else English. */
export function labelsFor(code: string): Labels {
  return code.toLowerCase().startsWith('zh') ? chinese : english
}
