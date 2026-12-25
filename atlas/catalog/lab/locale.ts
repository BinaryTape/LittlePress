/**
 * Interface text for the Atlas pages (the Playground's /atlas/ page), in Chinese and English.
 * Keys are also produced by data-shapes.ts (data format rows) and browse-navigation.ts (page
 * titles for several filters), so a key can be in use without appearing as a literal `t('…')`.
 */

export type Language = 'zh' | 'en';

const MESSAGES: Record<Language, Record<string, string>> = {
  zh: {
    workspaceNavigation: '工作区导航', previewSettings: '预览设置', previewLight: '浅色', previewDark: '深色',
    availableIn: '能在哪里用', usageTags: '可用业务', usageMissing: '：不可用',
    unusedComponent: '生成时不使用', deprecatedComponent: '已过时',
    listSeparator: '、', listAnd: '和', availableInBoth: '{list}都能用', availableInAll: '{list}都能用',
    groupBy: '分组方式', groupByType: '按类型', groupByScenario: '按场景',
    noFilterMatches: '没有同时满足这些条件的组件。', clearFilters: '清除筛选',
    style: '风格', previewLanguage: '预览语言', device: '设备', phone: '手机', tablet: '平板',
    toggleMode: '切换预览明暗', expandNavigation: '展开导航', collapseNavigation: '收起导航',
    itemNavigation: '条目导航', components: '组件', designTokens: '设计 tokens', close: '关闭',
    searchItems: '搜索条目', searchTitle: '搜索{name}…', noMatches: '没有匹配的条目',
    rules: '规则',
    back: '返回', platforms: '平台', platformMissing: '：未实现', previous: '上一个', next: '下一个',
    dataFormat: '数据格式', dataFormatHint: '绑定到这个组件的数据要长成下面的样子。', dataRequired: '必填', dataOptional: '可选', dataSeparator: '、',
    dataTypeText: '文字', dataTypeNumber: '数字', dataTypeFlag: '是或否', dataTypeNull: '空值', dataTypeRecord: '一组字段', dataTypeIcon: '图标名', dataTypeAny: '任意值',
    dataTypeListOf: '一个列表，每项是{item}', dataTypeOneOf: '{types}，任选一种',
    dataCountRange: '{min}–{max} 项', dataCountExact: '正好 {min} 项', dataCountMin: '至少 {min} 项', dataCountMax: '最多 {max} 项',
    dataRange: '取值在 {min} 到 {max} 之间', dataRangeMin: '不小于 {min}', dataRangeMax: '不大于 {max}',
    dataNotEmpty: '文字不能留空', dataOneOfValues: '只能填 {values}', dataIconBinding: '也可以用指向图标名的绑定',
    dataMoreFields: '还可以带别的字段', dataNoMoreFields: '不能有别的字段', dataFieldsNotNamed: '契约没有写明里面有哪些字段',
    usageTitle: '用法', copyCode: '复制', copiedCode: '已复制', copyFailed: '复制失败，请手动选择',
    propsTitle: '属性', propName: '名称', propDescription: '说明', propDefault: '默认值', propRequired: '必填', propNoDefault: '无默认值', propValueCount: '{count} 个可选值',
    limitsTitle: '限制', limitsNone: '无特殊限制', docsPending: '文档待补',
    overview: '总览', colors: '色彩', scale: '标尺', spacing: '间距', sizes: '尺寸', radii: '圆角', hierarchy: '层级', typography: '字体', tendency: '倾向',
    alignmentHelp: '对齐倾向 · 组件按语义采纳', notMigrated: '未迁移', transparentBackground: '透明 = background',
    colorBackground: '页面基底', colorSurface: '内容块面', colorSurfaceVariant: '次级块面', colorSurfaceDisabled: '禁用块面', colorText: '主文字 · rest', colorTextVariant: '次要文字', colorTextDisabled: '禁用 · 未达标', colorTextReverse: '反色主文字 · 用于重色底', colorTextReverseVariant: '反色次文字', colorHover: '叠加层 · 盖任意面', colorAccent: '品牌强调', colorAccentContainer: '强调浅染面', colorOutline: '描边 · 恒淡', colorPass: '语义 · 通过', colorCaution: '语义 · 警示', colorError: '语义 · 错误 / live', colorExtendBlue: '扩展 · 蓝（登记）', colorExtendRed: '扩展 · 红（登记）', colorSeries1: '图表系列 1', colorSeries2: '图表系列 2', colorSeries3: '图表系列 3', colorSeries4: '图表系列 4',
    typeDisplay: '刊头 / hero / 大数值', typeHeadline: '文章级标题', typeTitleLarge: '章节 / 大卡片标题', typeTitleSmall: '子标题 / 小卡片标题', typeBodyLarge: '导语 / lede', typeBodyMedium: '正文主号', typeBodySmall: '次要 / 密排正文', typeLabelLarge: '按钮', typeLabelSmall: 'meta / 眉题 / 图注来源', radiusControl: '控件', radiusSurface: '面', radiusLargeSurface: '大面', radiusPill: '药丸',
    tokenRule1: 'demo/renderer 禁止硬编码色值与字号；只消费左侧角色', tokenRule2: '发布 artifact pin (specRevision, stylePackVersion, minRendererVersion)', tokenRule3: 'brand override 只开放显式子集 (accent / 字体族映射)', tokenRule4: 'dark 是 mode 轴，不是独立 pack',
    loading: '正在加载…', pageNotFound: '找不到这个页面，请从导航选择其他内容。', componentNotFound: '找不到这个组件。', notFoundTitle: '404 · 找不到页面', backWidget: '返回 Widget', loadFailure: '无法加载 Atlas', dataUnavailable: 'Atlas 数据暂时无法读取。', startService: '请确认本地 Atlas 服务已启动，再重试。', demoStylesUnavailable: '读不到样例的样式，样例暂时不显示。', retry: '重试',
    apiErrorSourceUnavailable: 'Atlas 数据暂时不可用，请检查服务端日志并修正源文件后重试。',
    apiErrorNetwork: '无法连接 Atlas Lab 服务，请确认本地 Atlas 服务已启动后再重试。',
    apiErrorInvalidResponse: 'Atlas Lab 服务返回了无法读取的数据。',
    apiErrorLocalOnly: 'Atlas Lab 仅接受来自本机或已配置公开域名的请求。',
    apiErrorSameOriginOnly: '请从 Atlas Lab 页面读取接口数据。',
    apiErrorReadOnly: 'Atlas Lab 为只读服务。',
    apiErrorRequestFailed: 'Atlas Lab 请求失败（{status}）。',
  },
  en: {
    workspaceNavigation: 'Workspace navigation', previewSettings: 'Preview settings', previewLight: 'Light', previewDark: 'Dark',
    availableIn: 'Available in', usageTags: 'Available in', usageMissing: ': not available',
    unusedComponent: 'Not used by generation', deprecatedComponent: 'Deprecated',
    listSeparator: ', ', listAnd: ' and ', availableInBoth: 'In both {list}', availableInAll: 'In all of {list}',
    groupBy: 'Group by', groupByType: 'By type', groupByScenario: 'By scenario',
    noFilterMatches: 'No components match all the selected filters.', clearFilters: 'Clear filters',
    style: 'Style', previewLanguage: 'Preview language', device: 'Device', phone: 'Phone', tablet: 'Tablet',
    toggleMode: 'Toggle preview light and dark mode', expandNavigation: 'Expand navigation', collapseNavigation: 'Collapse navigation',
    itemNavigation: 'Item navigation', components: 'Components', designTokens: 'Design tokens', close: 'Close',
    searchItems: 'Search items', searchTitle: 'Search {name}…', noMatches: 'No matching items',
    rules: 'Rules',
    back: 'Back', platforms: 'Platforms', platformMissing: ': not implemented', previous: 'Previous', next: 'Next',
    dataFormat: 'Data format', dataFormatHint: 'The data bound to this component has to look like this.', dataRequired: 'Required', dataOptional: 'Optional', dataSeparator: ', ',
    dataTypeText: 'text', dataTypeNumber: 'a number', dataTypeFlag: 'yes or no', dataTypeNull: 'empty', dataTypeRecord: 'a set of fields', dataTypeIcon: 'an icon name', dataTypeAny: 'any value',
    dataTypeListOf: 'A list; each item is {item}', dataTypeOneOf: 'Any one of: {types}',
    dataCountRange: '{min}–{max} items', dataCountExact: 'exactly {min} items', dataCountMin: 'at least {min} items', dataCountMax: 'at most {max} items',
    dataRange: 'between {min} and {max}', dataRangeMin: 'not below {min}', dataRangeMax: 'not above {max}',
    dataNotEmpty: 'the text cannot be blank', dataOneOfValues: 'only {values}', dataIconBinding: 'or a binding that points to an icon name',
    dataMoreFields: 'other fields are allowed', dataNoMoreFields: 'no other fields allowed', dataFieldsNotNamed: 'the contract does not name the fields inside',
    usageTitle: 'Usage', copyCode: 'Copy', copiedCode: 'Copied', copyFailed: 'Copy failed; select the text instead',
    propsTitle: 'Props', propName: 'Name', propDescription: 'Description', propDefault: 'Default', propRequired: 'Required', propNoDefault: 'No default', propValueCount: '{count} values',
    limitsTitle: 'Limits', limitsNone: 'No special limits', docsPending: 'Docs pending',
    overview: 'Overview', colors: 'Colors', scale: 'Scale', spacing: 'Spacing', sizes: 'Sizes', radii: 'Radii', hierarchy: 'Hierarchy', typography: 'Typography', tendency: 'Tendency',
    alignmentHelp: 'Alignment tendency · components adopt it by meaning', notMigrated: 'Not migrated', transparentBackground: 'Transparent = background',
    colorBackground: 'Page canvas', colorSurface: 'Content surface', colorSurfaceVariant: 'Secondary surface', colorSurfaceDisabled: 'Disabled surface', colorText: 'Primary text · rest', colorTextVariant: 'Secondary text', colorTextDisabled: 'Disabled · below target', colorTextReverse: 'Reverse primary text · on strong backgrounds', colorTextReverseVariant: 'Reverse secondary text', colorHover: 'Overlay · over any surface', colorAccent: 'Brand emphasis', colorAccentContainer: 'Soft accent surface', colorOutline: 'Outline · always subtle', colorPass: 'Semantic · pass', colorCaution: 'Semantic · caution', colorError: 'Semantic · error / live', colorExtendBlue: 'Extension · blue (registered)', colorExtendRed: 'Extension · red (registered)', colorSeries1: 'Chart series 1', colorSeries2: 'Chart series 2', colorSeries3: 'Chart series 3', colorSeries4: 'Chart series 4',
    typeDisplay: 'Masthead / hero / large value', typeHeadline: 'Article heading', typeTitleLarge: 'Section / large card title', typeTitleSmall: 'Subheading / small card title', typeBodyLarge: 'Introduction / lede', typeBodyMedium: 'Primary body', typeBodySmall: 'Secondary / dense body', typeLabelLarge: 'Button', typeLabelSmall: 'Metadata / overline / caption source', radiusControl: 'Control', radiusSurface: 'Surface', radiusLargeSurface: 'Large surface', radiusPill: 'Pill',
    tokenRule1: 'Do not hard-code colors or font sizes in demos or renderers; consume the roles on the left', tokenRule2: 'Pin release artifacts with specRevision, stylePackVersion, and minRendererVersion', tokenRule3: 'Expose only an explicit brand override subset (accent and font-family mapping)', tokenRule4: 'dark is a mode axis, not a separate pack',
    loading: 'Loading…', pageNotFound: 'This page was not found. Choose another item from the navigation.', componentNotFound: 'This component was not found.', notFoundTitle: '404 · Page not found', backWidget: 'Back to Widget', loadFailure: 'Unable to load Atlas', dataUnavailable: 'Atlas data is temporarily unavailable.', startService: 'Start the local Atlas service, then try again.', demoStylesUnavailable: 'The demo styles could not be read, so demos are not shown.', retry: 'Retry',
    apiErrorSourceUnavailable: 'Atlas data is temporarily unavailable. Check the server logs, fix the source files, and retry.',
    apiErrorNetwork: 'Could not connect to the Atlas Lab service. Start the local Atlas service, then try again.',
    apiErrorInvalidResponse: 'The Atlas Lab service returned unreadable data.',
    apiErrorLocalOnly: 'Atlas Lab only accepts requests from localhost or configured public origins.',
    apiErrorSameOriginOnly: 'Read Atlas API data from the Atlas Lab page.',
    apiErrorReadOnly: 'Atlas Lab is read-only.',
    apiErrorRequestFailed: 'Atlas Lab request failed ({status}).',
  },
};

const API_ERROR_KEYS: Record<string, string> = {
  source_unavailable: 'apiErrorSourceUnavailable',
  network_error: 'apiErrorNetwork',
  invalid_response: 'apiErrorInvalidResponse',
  local_only: 'apiErrorLocalOnly',
  same_origin_only: 'apiErrorSameOriginOnly',
  read_only: 'apiErrorReadOnly',
};

/** Localized UI copy for an Atlas Lab API error code, falling back to `startService`. */
export function translateApiError(language: Language, code: string | null | undefined, status?: number): string {
  if (code && Object.prototype.hasOwnProperty.call(API_ERROR_KEYS, code)) {
    return translate(language, API_ERROR_KEYS[code]);
  }
  if (code === 'request_failed' && typeof status === 'number' && status > 0) {
    return translate(language, 'apiErrorRequestFailed', { status });
  }
  return translate(language, 'startService');
}

/** The preview language a reader stored; anything else, a first visit included, is English. */
export function normalizePreviewLanguage(value: unknown): Language {
  return value === 'zh' ? 'zh' : 'en';
}

export function hasMessage(language: Language, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(MESSAGES[language] ?? {}, key);
}

/** The message for `key` with `{name}` placeholders filled; a missing English entry falls back to Chinese, a missing key to the key. */
export function translate(language: Language, key: string, values: Record<string, unknown> = {}): string {
  const catalog = MESSAGES[language] || MESSAGES.zh;
  const template = catalog[key] || MESSAGES.zh[key] || key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
}
