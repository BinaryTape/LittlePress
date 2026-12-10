import { readA2uiSurfaceState, type A2uiSurfaceState } from "@littlepress/web";
import rawPresets from "@/lib/presets.generated.json";
import type { HomeLanguage } from "./copy";

export type ShowcaseCategory = "analytics" | "operations" | "booking" | "forms";

export type PresetId = keyof typeof rawPresets;

export interface PresetShowcaseItem {
  id: PresetId;
  category: ShowcaseCategory;
  shortLabel: { en: string; zh: string };
  prompt: { en: string; zh: string };
  rawSnippet: string;
  state: A2uiSurfaceState;
}

const META: Record<
  PresetId,
  {
    category: ShowcaseCategory;
    shortLabel: { en: string; zh: string };
    zhPrompt: string;
    rawSnippet: string;
  }
> = {
  "vendor-fit-profile": {
    category: "analytics",
    shortLabel: { en: "Radar Chart", zh: "五维雷达图" },
    zhPrompt: "备选供应商只剩 Northwind 和 Beacon，按五个评估维度画出对比雷达图。",
    rawSnippet: `<radar-chart vendors={["Northwind","Beacon"]} axes={["Latency","Security","Cost","SDK","SLA"]} />`,
  },
  "interactive-quote": {
    category: "forms",
    shortLabel: { en: "Live Quote", zh: "实时报价器" },
    zhPrompt: "按可编辑的数量和折扣在本地实时计算人民币报价，不要直接提交表单。",
    rawSnippet: `<quote-calculator currency="CNY" unitPrice={29} editable={["quantity","discount"]} liveFormula />`,
  },
  "workshop-registration": {
    category: "forms",
    shortLabel: { en: "Smart Form", zh: "交互表单" },
    zhPrompt: "帮我报名工作坊：填写备注、选择日期时间并设置参会偏好。",
    rawSnippet: `<registration-form tabs={["Session","Preferences"]} controls={["input","select","slider","checkbox"]} />`,
  },
  "metered-cost-rings": {
    category: "analytics",
    shortLabel: { en: "Cost Rings", zh: "计量环形图" },
    zhPrompt: "这个月三条按量计费产线各自花了多少美元？直接用环形图展示。",
    rawSnippet: `<radial-rings billing="metered" lines={["Inference","Storage","Bandwidth"]} currency="USD" />`,
  },
  "refund-reason-mix": {
    category: "analytics",
    shortLabel: { en: "Pie Chart", zh: "退款占比饼图" },
    zhPrompt: "本季度退款量上升了，用户退货的主要原因构成和占比是多少？",
    rawSnippet: `<pie-chart metric="refunds" quarter="Q3" breakdown="reason" />`,
  },
  "backlog-effort-impact": {
    category: "analytics",
    shortLabel: { en: "Quadrant Map", zh: "四象限矩阵" },
    zhPrompt: "待办需求里哪些投入产出比最高？按工作量与收益画出四象限图。",
    rawSnippet: `<quadrant-map x="effort" y="impact" items="backlog_open" highlight="quick_wins" />`,
  },
  "campaign-channel-compare": {
    category: "analytics",
    shortLabel: { en: "Bar Chart", zh: "多渠道柱状图" },
    zhPrompt: "整理周一营销周报：各投放渠道本周和上周的转化对比如何？",
    rawSnippet: `<bar-chart series={["This week","Last week"]} channels={["Search","Social","Email","Partner"]} />`,
  },
  "retention-trend": {
    category: "analytics",
    shortLabel: { en: "Line Trend", zh: "留存折线图" },
    zhPrompt: "新手引导改版后留存提升了吗？展示六个月趋势和关键证据。",
    rawSnippet: `<line-chart metric="retention_m3" window="6m" delta="+7pts" />`,
  },
  "pricing-comparison": {
    category: "operations",
    shortLabel: { en: "Pricing Table", zh: "方案对比表" },
    zhPrompt: "按 18 个席位对比 Starter、Team 和 Enterprise 的真实年费和配额上限。",
    rawSnippet: `<comparison-table seats={18} billing="annual" tiers={["Starter","Team","Enterprise"]} />`,
  },
  "export-progress": {
    category: "operations",
    shortLabel: { en: "Live Progress", zh: "导出进度面板" },
    zhPrompt: "帮我查一下刚才启动的客户 CSV 导出任务：当前进度、耗时和状态。",
    rawSnippet: `<progress-card job="customer_csv_export" metrics={["percent","elapsed","rows"]} />`,
  },
  "package-tracking": {
    category: "booking",
    shortLabel: { en: "Step Tracker", zh: "物流步骤条" },
    zhPrompt: "包裹 LP4920186 现在走到哪一步了？今天还能按时送达吗？",
    rawSnippet: `<step-flow trackingId="LP4920186" eta="today" steps={4} />`,
  },
  "support-multi-issue": {
    category: "forms",
    shortLabel: { en: "Tabbed Triage", zh: "多标签诊断卡" },
    zhPrompt: "切到 Unlimited 5G 后账单、流量额度和欢迎券全不对，分项帮我查清楚。",
    rawSnippet: `<tabbed-card tabs={["Bill","Data","Coupon"]} actions={["credit.apply","plan.verify"]} />`,
  },
};

function buildItem(id: PresetId): PresetShowcaseItem {
  const entry = rawPresets[id];
  const state = readA2uiSurfaceState(entry.artifact);
  if (!state) {
    throw new Error(`Failed to parse LittlePress preset state: ${id}`);
  }
  const meta = META[id];
  return {
    id,
    category: meta.category,
    shortLabel: meta.shortLabel,
    prompt: {
      en: entry.prompt,
      zh: meta.zhPrompt,
    },
    rawSnippet: meta.rawSnippet,
    state,
  };
}

export const HERO_PRESET_IDS: readonly PresetId[] = [
  "vendor-fit-profile",
  "workshop-registration",
  "metered-cost-rings",
  "interactive-quote",
];

export const GALLERY_PRESET_IDS: readonly PresetId[] = [
  "refund-reason-mix",
  "backlog-effort-impact",
  "campaign-channel-compare",
  "retention-trend",
  "pricing-comparison",
  "export-progress",
  "package-tracking",
  "support-multi-issue",
];

const cache = new Map<PresetId, PresetShowcaseItem>();

export function getPresetItem(id: PresetId): PresetShowcaseItem {
  let item = cache.get(id);
  if (!item) {
    item = buildItem(id);
    cache.set(id, item);
  }
  return item;
}

export function promptFor(item: PresetShowcaseItem, language: HomeLanguage): string {
  return language === "zh" ? item.prompt.zh : item.prompt.en;
}
