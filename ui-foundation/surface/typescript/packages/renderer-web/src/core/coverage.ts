/**
 * Atlas semantic components rendered by the Web renderer.
 *
 * `react/components.tsx` composes the Atlas semantic groups into one registry.
 * Unknown component names fall through to Foundation's single placeholder,
 * which reports an `unsupported_component` diagnostic instead of crashing.
 */
import { rendererCatalog, type RendererArchetype, type RendererCatalogEntry } from "./catalog/catalog-index.generated.ts";

export type CoverageReason = "spike_fixture" | "shared_example" | "archetype_representative" | "print_calibration";

export type CoveredComponent = RendererCatalogEntry & {
  reason: CoverageReason;
  /** One line on why this component is in the first batch. */
  note: string;
};

type CoverageSeed = { component: string; reason: CoverageReason; note: string };

/** Batch 1. Order is presentation order in the coverage report, not render order. */
const coverageSeeds: CoverageSeed[] = [
  // --- spike fixture ---
  { component: "LPStack_Default", reason: "spike_fixture", note: "根容器与 related 模板栈;固定 children 数组 + {componentId,path} 模板两条路径" },
  { component: "LPCard_Default", reason: "archetype_representative", note: "Widget 容器;tone 与 padding 只走受控枚举,禁止卡片嵌套" },
  { component: "LPGrid_Default", reason: "archetype_representative", note: "Widget 网格;1-3 列与最小内容宽度共同控制响应式降级" },
  { component: "LPIcon_Default", reason: "archetype_representative", note: "受控 Lucide 图标原子;只接收 Atlas 枚举名,不接收远程 SVG" },
  { component: "LPMetaRow_Default", reason: "archetype_representative", note: "图标 + 简短元信息;替代纯文本 AI 摘要行" },
  { component: "LPChip_Default", reason: "archetype_representative", note: "Widget 状态胶囊;文本与语气均来自受控 contract" },
  { component: "LPAsyncState_Default", reason: "archetype_representative", note: "Widget loading/error/empty 聚合状态;骨架与错误提示共享稳定几何" },
  { component: "LPInputField_Default", reason: "archetype_representative", note: "Host-owned 受控输入;常见格式本地提示,最终提交与业务校验仍由宿主负责" },
  { component: "PageHero_ArticleHeader", reason: "spike_fixture", note: "Article title, introduction, byline, and optional audio and share actions" },
  { component: "LedeParagraph_EditorialLede", reason: "spike_fixture", note: "导语段;dropcap 开关" },
  { component: "LPListRow_ChapterTimeline", reason: "spike_fixture", note: "章节时间线;整段列表绑 DynamicValue,行索引由渲染器隐式补进 event context" },
  { component: "PullQuote_PullQuote", reason: "spike_fixture", note: "引文;逐字段绑 /data/quotes/0/*" },
  { component: "LPListRow_Default", reason: "spike_fixture", note: "列表行模板;模板内使用相对指针" },
  { component: "CtaBlock_ShareCta", reason: "spike_fixture", note: "分享 CTA;intent 双色轨" },

  // --- hero archetype ---
  { component: "PageHero_StoryCover", reason: "archetype_representative", note: "hero · 故事封面:三秒法则 kicker + title + start" },

  // --- text_section archetype ---
  { component: "LPText_Default", reason: "archetype_representative", note: "text · 角色化文本:role 即契约,禁任意字号" },
  { component: "LPKicker_Default", reason: "archetype_representative", note: "text · 眉题:accent/plain 双 tone" },
  { component: "BodySection_BodyProse", reason: "archetype_representative", note: "text · 正文段落:paragraphs[] + crosshead" },
  { component: "LPDivider_Default", reason: "archetype_representative", note: "text · 规则线:hair/bold 两档,替代卡片做分区" },

  // --- media archetype ---
  { component: "LPImage_Default", reason: "archetype_representative", note: "media · 图像原子:alt 必填,比例走枚举档" },
  { component: "EditorialImage_FeatureImage", reason: "archetype_representative", note: "media · 特写图:caption + mono credit 紧贴图下" },

  // --- action archetype ---
  { component: "LPButton_Default", reason: "archetype_representative", note: "action · 按钮原子:ink/accent/ghost 三 intent" },

  // --- shared examples ---
  { component: "LPPager_Default", reason: "shared_example", note: "paged_deck 根容器;indicator 圆点 + 逐页滚动" },
  { component: "CtaBlock_StoryEndCard", reason: "shared_example", note: "故事结尾卡;share + replay 双动作" },
  { component: "MetricStrip_MetricRow", reason: "shared_example", note: "data_viz · 指标条:2-4 格,编辑核算的结论" },
  { component: "LPStat_Default", reason: "shared_example", note: "data_viz · 单指标原子:value + unit + caption" },
  { component: "LPProgress_Default", reason: "archetype_representative", note: "data_viz · 确定型进度:typed index/total 绑定与原生 progress semantics" },
  { component: "BenefitList_ChecklistCard", reason: "shared_example", note: "data_viz · 勾选清单变体" },
  { component: "SourcesPanel_Default", reason: "shared_example", note: "card_group · 来源面板:title + url,合规可追溯" },

  // --- N2 layout engine promotions ---
  { component: "BodySection_NumberedSection", reason: "archetype_representative", note: "text · 编号章节:number + kicker + title + body,media_article 正文主力" },
  { component: "BenefitList_TermDeck", reason: "archetype_representative", note: "card_group · 术语卡组:items[{title, body}] 网格" },

  // --- semantic Atlas recipes ---
  { component: "PullQuote_QuoteWall", reason: "print_calibration", note: "rows · 多条引语卡,逐格 clamp 与来源行" },
  { component: "MediaGallery_MediaGallery", reason: "print_calibration", note: "media · 固定高度 gallery,图片 cover 与计数行" },
  { component: "InsightCard_Default", reason: "print_calibration", note: "card_group · 观点卡五种语气共用一套几何" },
  { component: "TranscriptExcerpt_Default", reason: "print_calibration", note: "rows · 时间戳、speaker 与证据摘录" },
  { component: "InsightChart_BarChart", reason: "archetype_representative", note: "data_viz · 1-20 行 × 1-4 系列的分组 / 堆叠柱状;横向与纵向共用一套几何" },
  { component: "InsightChart_LineChart", reason: "archetype_representative", note: "data_viz · 2-12 行 × 1-4 系列折线;每个系列配固定虚线,缺值断开" },
  { component: "InsightChart_AreaChart", reason: "archetype_representative", note: "data_viz · 3-12 行 × 1-3 系列面积;叠加或堆叠,底边平贴基线" },
  { component: "InsightChart_PieChart", reason: "archetype_representative", note: "data_viz · 2-6 个扇区按给定顺序;每项直接写名字和数值,不算占比" },
  { component: "InsightChart_ScatterChart", reason: "archetype_representative", note: "data_viz · 2-50 行 × 1-4 系列散点;数值横轴,每个系列一种颜色和点形" },
  { component: "InsightChart_RadialBarChart", reason: "archetype_representative", note: "data_viz · 1-4 条同心轨道;横向条形图的 8px 底槽绕成圆,弧端直角" },
  { component: "InsightChart_RadarInsightChart", reason: "print_calibration", note: "data_viz · 5-6 轴 × 1-2 系列雷达与语义数据替代" },
  { component: "InsightChart_QuadrantMap", reason: "print_calibration", note: "data_viz · 命名双轴的 2-24 点散点;variant=quadrant 加象限底色" },
  { component: "InsightChart_DivergingBarChart", reason: "print_calibration", note: "data_viz · 左右极与成对数值" },
  { component: "ComparisonTable_Default", reason: "print_calibration", note: "rows · 1-10 列 × 1-50 行的原生表格;行标签列固定,数字列右对齐,可带上期值" },
  { component: "BenefitList_StepFlow", reason: "print_calibration", note: "rows · 2-5 步和当前进度" },
];

const atlasByComponent = new Map(rendererCatalog.map((entry) => [entry.component, entry]));

export const coveredComponents: readonly CoveredComponent[] = coverageSeeds.map((seed) => {
  const entry = atlasByComponent.get(seed.component);
  if (!entry) {
    throw new Error(
      `Atlas renderer coverage lists "${seed.component}", which is not in the Atlas catalog export. ` +
        "Regenerate src/catalog/catalog-index.generated.ts or fix the coverage list.",
    );
  }
  return { ...entry, reason: seed.reason, note: seed.note };
});

export const coveredComponentIds: ReadonlySet<string> = new Set(coveredComponents.map((entry) => entry.component));

export function isCoveredComponent(component: string): boolean {
  return coveredComponentIds.has(component);
}

/** Remaining meta atoms: rendered by the placeholder card until a real surface needs them directly. */
export const uncoveredComponents: readonly RendererCatalogEntry[] = rendererCatalog.filter(
  (entry) => !coveredComponentIds.has(entry.component),
);

export type CoverageReport = {
  catalogTotal: number;
  coveredTotal: number;
  uncoveredTotal: number;
  byArchetype: { archetype: RendererArchetype; covered: number; total: number }[];
};

export function describeCoverage(): CoverageReport {
  const archetypes = [...new Set(rendererCatalog.map((entry) => entry.archetype))].sort();
  return {
    catalogTotal: rendererCatalog.length,
    coveredTotal: coveredComponents.length,
    uncoveredTotal: uncoveredComponents.length,
    byArchetype: archetypes.map((archetype) => ({
      archetype,
      covered: coveredComponents.filter((entry) => entry.archetype === archetype).length,
      total: rendererCatalog.filter((entry) => entry.archetype === archetype).length,
    })),
  };
}
