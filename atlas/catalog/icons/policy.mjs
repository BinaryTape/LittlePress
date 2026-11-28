/**
 * LittlePress Atlas icon policy.
 *
 * Foundation owns the runtime names, version and SVG geometry. This file reads
 * its generated icon asset contract, then adds only the Atlas search vocabulary
 * that inference uses to choose among those names.
 */

import { readFileSync } from "node:fs";

const ICON_ASSETS = JSON.parse(
  readFileSync(
    new URL("../../../ui-foundation/surface/contracts/catalog/generated/icon-assets.json", import.meta.url),
    "utf8",
  ),
);
if (ICON_ASSETS.schemaVersion !== "icon-assets-v0" || !Array.isArray(ICON_ASSETS.icons)) {
  throw new Error("Foundation icon assets are missing, stale, or malformed.");
}
export const ICON_CATALOG_VERSION = ICON_ASSETS.iconCatalogVersion;
export const LUCIDE_PACKAGE = ICON_ASSETS.lucide.package;
export const LUCIDE_VERSION = ICON_ASSETS.lucide.version;
export const LUCIDE_LICENSE = ICON_ASSETS.lucide.license;
export const LUCIDE_COMMIT = ICON_ASSETS.lucide.commit;
export const LUCIDE_SOURCE_TREE_SHA256 = "d338be88989ce07829966fa69e5a0d58655cd094c00d20f25e887acb00a60d3a";
export const ICON_DESCRIPTION_SHA256 = "79858628721dce3388509f91b7319dd3404c9396bffb50abc1a98f4cf9868117";

const LUCIDE_SOURCE = JSON.parse(
  readFileSync(new URL("./lucide-authoring-source-1.33.0.json", import.meta.url), "utf8"),
);
if (
  LUCIDE_SOURCE.schemaVersion !== "lucide-authoring-source-v1" ||
  LUCIDE_SOURCE.lucide?.version !== LUCIDE_VERSION ||
  LUCIDE_SOURCE.lucide?.commit !== LUCIDE_COMMIT ||
  LUCIDE_SOURCE.lucide?.license !== LUCIDE_LICENSE ||
  LUCIDE_SOURCE.lucide?.sourceTreeSha256 !== LUCIDE_SOURCE_TREE_SHA256 ||
  LUCIDE_SOURCE.descriptions?.sha256 !== ICON_DESCRIPTION_SHA256 ||
  LUCIDE_SOURCE.lucide?.canonicalIconCount !== 1776 ||
  !Array.isArray(LUCIDE_SOURCE.entries)
) {
  throw new Error("Pinned Lucide authoring source is missing, stale, or malformed.");
}

export const ICON_SOURCE_PROVENANCE = Object.freeze({
  lucide: Object.freeze({ ...LUCIDE_SOURCE.lucide }),
  descriptions: Object.freeze({ ...LUCIDE_SOURCE.descriptions }),
});

export const ICON_USAGE_ROLES = Object.freeze([
  "header",
  "status",
  "metric",
  "list-leading",
  "field",
  "action-leading",
  "action-trailing",
  "standalone",
]);

export const CORE_ICON_NAMES = Object.freeze(
  ICON_ASSETS.icons.filter((icon) => icon.core).map((icon) => icon.name),
);



const CORE_MEANINGS = Object.freeze({
  "badge-check": ["Verified or approved", "已验证或已批准"],
  calendar: ["Date or calendar", "日期或日历"],
  "circle-check": ["Successful state", "成功状态"],
  "circle-x": ["Failed or unavailable state", "失败或不可用状态"],
  clock: ["Time or duration", "时间或时长"],
  "external-link": ["Open in another destination", "在外部目标中打开"],
  globe: ["Language, region, or web", "语言、地区或网络"],
  info: ["Supporting information", "补充信息"],
  lock: ["Security or restricted access", "安全或受限访问"],
  mail: ["Email", "电子邮件"],
  "map-pin": ["Place or destination", "地点或目的地"],
  phone: ["Phone number or call", "电话号码或通话"],
  plane: ["Flight or air travel", "航班或航空旅行"],
  "shield-check": ["Protected or policy-checked", "受保护或已通过策略检查"],
  "triangle-alert": ["Warning or attention needed", "警告或需要注意"],
  user: ["Person or account", "人员或账户"],
  utensils: ["Restaurant or dining", "餐厅或用餐"],
});

const ALL_ROLES = ICON_USAGE_ROLES;

function coreEntry(name) {
  const words = name.replace(/-\d+$/, "").replaceAll("-", " ");
  const meaning = CORE_MEANINGS[name] ?? [`${words[0].toUpperCase()}${words.slice(1)}`, words];
  return Object.freeze({
    name,
    aliases: [],
    keywords: { en: [words], "zh-CN": [meaning[1]] },
    categories: ["core"],
    usageRoles: ALL_ROLES,
    meaning: { en: meaning[0], "zh-CN": meaning[1] },
    deprecated: false,
    synonymGroup: null,
    core: true,
  });
}

function extended(
  name,
  meaningEn,
  meaningZh,
  aliases,
  keywordsEn,
  keywordsZh,
  categories,
  usageRoles,
  synonymGroup = null,
) {
  return Object.freeze({
    name,
    aliases: Object.freeze(aliases),
    keywords: Object.freeze({ en: Object.freeze(keywordsEn), "zh-CN": Object.freeze(keywordsZh) }),
    categories: Object.freeze(categories),
    usageRoles: Object.freeze(usageRoles),
    meaning: Object.freeze({ en: meaningEn, "zh-CN": meaningZh }),
    deprecated: false,
    synonymGroup,
    core: false,
  });
}

const HSM = ["header", "status", "metric", "standalone"];
const HLA = ["header", "list-leading", "action-leading", "standalone"];
const MLA = ["metric", "list-leading", "action-leading", "standalone"];

const CURATED_ICON_OVERRIDES = Object.freeze([
  extended("activity", "Activity or vital signal", "活动或生命体征", ["vitals"], ["activity", "vital signs", "pulse"], ["活动", "生命体征", "脉搏"], ["health", "monitoring"], HSM, "vital-signal"),
  extended("ambulance", "Emergency medical transport", "急救与救护车", ["emergency"], ["ambulance", "emergency transport"], ["救护车", "急救", "急诊"], ["health", "emergency"], HLA),
  extended("banknote", "Cash or monetary amount", "现金或金额", ["cash"], ["cash", "money", "amount"], ["现金", "金额", "钱"], ["finance"], MLA, "money"),
  extended("bed-double", "Hotel room or overnight stay", "酒店房间或住宿", ["hotel-room"], ["bed", "hotel room", "overnight stay"], ["酒店房间", "床", "住宿"], ["travel", "lodging"], HLA, "lodging"),
  extended("bike", "Bicycle transport", "自行车出行", ["bicycle"], ["bike", "cycling"], ["自行车", "骑行"], ["transport"], HLA),
  extended("book-open", "Reading or learning material", "阅读或学习资料", ["guide"], ["book", "guide", "documentation"], ["书", "指南", "文档"], ["education", "content"], HLA),
  extended("briefcase-business", "Work or business", "工作或商务", ["briefcase"], ["business", "work", "job"], ["商务", "工作", "职位"], ["business"], HLA),
  extended("building-2", "Company or office building", "公司或办公楼", ["office"], ["company", "office", "building"], ["公司", "办公室", "建筑"], ["business", "place"], HLA),
  extended("bus", "Bus or public transport", "公交或公共交通", ["coach"], ["bus", "public transport"], ["公交", "巴士", "公共交通"], ["transport"], HLA),
  extended("calendar-check", "Confirmed appointment or schedule", "已确认的预约或日程", ["appointment-confirmed"], ["confirmed appointment", "scheduled"], ["预约确认", "日程确认", "已安排"], ["booking", "time"], HSM, "scheduled-time"),
  extended("calendar-clock", "Scheduled date or time", "已安排的日期或时间", ["appointment", "reservation"], ["booking time", "reservation slot", "appointment"], ["预约时间", "订座时段", "日程"], ["booking", "time"], MLA, "scheduled-time"),
  extended("calendar-days", "Date range or multi-day schedule", "日期范围或多日日程", ["date-range"], ["date range", "days", "schedule"], ["日期范围", "多日", "日程"], ["time"], HSM),
  extended("car", "Car or road transport", "汽车或道路交通", ["vehicle"], ["car", "vehicle", "drive"], ["汽车", "车辆", "驾车"], ["transport"], HLA),
  extended("chart-no-axes-column-increasing", "Growth or increasing metric", "增长或上升指标", ["growth-chart"], ["growth", "revenue growth", "increase"], ["增长", "营收增长", "上升"], ["analytics", "finance"], HSM, "growth-chart"),
  extended("chart-spline", "Time-series trend", "时间序列趋势", ["trend-line"], ["trend", "time series", "line chart"], ["趋势", "时间序列", "折线图"], ["analytics"], HSM, "trend-chart"),
  extended("chef-hat", "Chef or restaurant service", "厨师或餐厅服务", ["chef", "restaurant", "dining"], ["chef", "restaurant", "menu"], ["厨师", "餐厅", "菜单"], ["food", "dining"], HLA, "dining"),
  extended("circle-dollar-sign", "Price, revenue, or cost", "价格、营收或成本", ["price"], ["price", "revenue", "cost", "dollar"], ["价格", "营收", "成本", "美元"], ["finance", "commerce"], HSM, "money"),
  extended("circle-parking", "Parking availability", "停车位信息", ["parking"], ["parking", "car park"], ["停车", "停车位"], ["transport", "place"], MLA),
  extended("clipboard-check", "Completed checklist or review", "已完成的清单或审核", ["checklist"], ["checklist", "review", "approved"], ["清单", "审核", "已完成"], ["workflow"], HSM),
  extended("cloud", "Cloud service or weather", "云服务或天气", ["cloud-service"], ["cloud", "hosting", "weather"], ["云服务", "云计算", "天气"], ["technology", "weather"], HLA),
  extended("cloud-rain", "Rainy weather", "降雨天气", ["rain"], ["rain", "weather", "forecast"], ["下雨", "天气", "预报"], ["weather"], HSM),
  extended("coffee", "Cafe or coffee", "咖啡馆或咖啡", ["cafe"], ["coffee", "cafe", "drink"], ["咖啡", "咖啡馆", "饮品"], ["food", "dining"], HLA, "dining"),
  extended("credit-card", "Card payment or billing", "银行卡支付或账单", ["payment-card"], ["card", "payment", "billing"], ["银行卡", "支付", "账单"], ["finance", "commerce"], MLA, "payment"),
  extended("cross", "Medical care or first aid", "医疗或急救", ["medical"], ["medical", "healthcare", "first aid"], ["医疗", "健康", "急救"], ["health"], HLA, "medical-symbol"),
  extended("database", "Stored data or database", "数据或数据库", ["data-store"], ["database", "data", "storage"], ["数据库", "数据", "存储"], ["technology"], HLA),
  extended("dumbbell", "Fitness or workout", "健身或训练", ["fitness"], ["fitness", "workout", "gym"], ["健身", "训练", "健身房"], ["health", "fitness"], HLA),
  extended("factory", "Manufacturing or production", "制造或生产", ["manufacturing"], ["factory", "manufacturing", "production"], ["工厂", "制造", "生产"], ["operations"], HLA),
  extended("file-chart-column-increasing", "Analytics report", "数据分析报告", ["report"], ["report", "analytics", "results"], ["报告", "分析", "结果"], ["analytics", "content"], HLA),
  extended("gauge", "Performance, speed, or capacity", "性能、速度或容量", ["performance"], ["performance", "speed", "capacity"], ["性能", "速度", "容量"], ["analytics", "operations"], HSM),
  extended("graduation-cap", "Education or qualification", "教育或资质", ["education"], ["education", "course", "qualification"], ["教育", "课程", "学历"], ["education"], HLA),
  extended("heart-pulse", "Heart rate or health signal", "心率或健康信号", ["heartbeat"], ["heart rate", "health", "vitals"], ["心率", "心跳", "健康"], ["health", "monitoring"], HSM, "vital-signal"),
  extended("hospital", "Hospital or medical facility", "医院或医疗机构", ["clinic"], ["hospital", "clinic", "medical facility"], ["医院", "诊所", "医疗机构"], ["health", "place"], HLA, "medical-place"),
  extended("hotel", "Hotel or accommodation", "酒店或住宿", ["accommodation"], ["hotel", "accommodation", "stay"], ["酒店", "住宿", "旅馆"], ["travel", "lodging"], HLA, "lodging"),
  extended("landmark", "Bank, institution, or civic place", "银行、机构或公共场所", ["institution"], ["bank", "institution", "government"], ["银行", "机构", "政府"], ["finance", "place"], HLA),
  extended("languages", "Language or translation", "语言或翻译", ["translate"], ["language", "translation", "locale"], ["语言", "翻译", "本地化"], ["content"], HLA),
  extended("locate-fixed", "Current or precise location", "当前或精确位置", ["current-location"], ["current location", "nearby", "position"], ["当前位置", "附近", "定位"], ["place", "navigation"], MLA, "location"),
  extended("luggage", "Baggage or trip", "行李或旅程", ["baggage"], ["luggage", "baggage", "trip"], ["行李", "托运行李", "旅程"], ["travel"], HLA),
  extended("map", "Map or geographic area", "地图或地理区域", ["area-map"], ["map", "area", "geography"], ["地图", "区域", "地理"], ["place", "navigation"], HLA, "location"),
  extended("monitor", "Computer or dashboard", "电脑或控制台", ["desktop"], ["computer", "dashboard", "screen"], ["电脑", "控制台", "屏幕"], ["technology"], HLA),
  extended("navigation", "Directions or route guidance", "方向或路线导航", ["directions"], ["navigation", "directions", "route"], ["导航", "方向", "路线"], ["transport", "navigation"], MLA, "route"),
  extended("package", "Parcel or shipment", "包裹或货件", ["parcel", "shipment"], ["package", "parcel", "shipment"], ["包裹", "快递", "货件"], ["logistics"], HLA, "parcel-shape"),
  extended("package-check", "Delivered or verified package", "已送达或已核验包裹", ["delivered", "signed-for"], ["delivered", "package complete", "shipment confirmed"], ["已送达", "签收", "包裹完成"], ["logistics", "status"], HSM, "parcel-shape"),
  extended("pill", "Medicine or prescription", "药物或处方", ["medicine"], ["medicine", "medication", "prescription"], ["药", "药物", "处方"], ["health"], HLA, "medication"),
  extended("plane-landing", "Flight arrival", "航班到达", ["arrival"], ["arrival", "landing", "flight status"], ["到达", "降落", "航班动态"], ["travel", "transport"], HSM),
  extended("plane-takeoff", "Flight departure", "航班出发", ["departure", "boarding", "flight"], ["departure", "takeoff", "boarding", "flight"], ["出发", "起飞", "登机", "航班"], ["travel", "transport"], HSM),
  extended("receipt-text", "Receipt, invoice, or itemized bill", "收据、发票或账单明细", ["invoice"], ["receipt", "invoice", "bill"], ["收据", "发票", "账单"], ["finance", "commerce"], HLA),
  extended("route", "Journey, route, or delivery path", "行程、路线或配送路径", ["journey"], ["route", "journey", "tracking path"], ["路线", "行程", "配送路径"], ["transport", "logistics"], HLA, "route"),
  extended("salad", "Food or dietary preference", "食物或饮食偏好", ["food"], ["food", "meal", "diet"], ["食物", "餐食", "饮食偏好"], ["food", "health"], HLA, "dining"),
  extended("scale", "Balanced decision or approval", "权衡决策或审批", ["approval", "decision"], ["approval", "decision", "weigh trade-offs"], ["审批", "决策", "权衡"], ["governance", "legal"], HSM, "governance-decision"),
  extended("scan-heart", "Health scan or clinical reading", "健康扫描或临床读数", ["health-scan"], ["health scan", "clinical reading", "cardiology"], ["健康扫描", "临床读数", "心脏检查"], ["health", "monitoring"], HSM, "vital-signal"),
  extended("shopping-bag", "Purchase or retail item", "购买或零售商品", ["purchase"], ["shopping", "purchase", "retail"], ["购物", "购买", "零售"], ["commerce"], HLA, "shopping"),
  extended("shopping-cart", "Cart or checkout", "购物车或结账", ["checkout"], ["cart", "checkout", "order"], ["购物车", "结账", "订单"], ["commerce"], MLA, "shopping"),
  extended("siren", "Incident or urgent alert", "事故或紧急告警", ["incident"], ["incident", "emergency", "alert"], ["事故", "故障", "紧急告警"], ["operations", "emergency"], HSM),
  extended("stethoscope", "Clinical care or doctor", "临床医疗或医生", ["doctor"], ["doctor", "clinical", "healthcare"], ["医生", "临床", "医疗"], ["health"], HLA, "clinical-care"),
  extended("store", "Store or merchant", "商店或商家", ["merchant"], ["store", "merchant", "shop"], ["商店", "商家", "门店"], ["commerce", "place"], HLA),
  extended("syringe", "Injection or vaccination", "注射或疫苗", ["vaccine", "vaccination"], ["injection", "vaccine", "vaccination"], ["注射", "疫苗", "接种"], ["health"], HLA, "injection"),
  extended("tag", "Category or price tag", "分类或价格标签", ["category"], ["tag", "category", "label"], ["标签", "分类", "价格签"], ["content", "commerce"], MLA),
  extended("target", "Goal or objective", "目标", ["goal"], ["goal", "target", "objective"], ["目标", "指标", "目的"], ["analytics", "workflow"], HSM),
  extended("thermometer", "Temperature reading", "温度读数", ["temperature"], ["temperature", "fever", "weather"], ["温度", "体温", "天气"], ["health", "weather"], HSM),
  extended("ticket", "Ticket, pass, or reservation", "票券、通行证或预订", ["pass"], ["ticket", "pass", "reservation"], ["票", "通行证", "预订"], ["travel", "events"], HLA),
  extended("train-front", "Train or rail transport", "火车或轨道交通", ["rail"], ["train", "rail", "metro"], ["火车", "铁路", "地铁"], ["transport"], HLA),
  extended("truck", "Delivery vehicle or freight", "配送车辆或货运", ["delivery-truck"], ["truck", "delivery", "freight"], ["货车", "配送", "货运"], ["logistics", "transport"], HLA),
  extended("wallet-cards", "Wallet, cards, or payment methods", "钱包、卡片或支付方式", ["wallet"], ["wallet", "payment method", "cards"], ["钱包", "支付方式", "卡片"], ["finance", "commerce"], HLA, "payment"),
  extended("warehouse", "Warehouse, hub, or inventory", "仓库、中转站或库存", ["depot", "hub"], ["warehouse", "depot", "hub", "inventory"], ["仓库", "网点", "中转站", "库存"], ["logistics", "operations"], HLA),
  extended("wifi", "Network or connectivity", "网络或连接状态", ["network"], ["wifi", "network", "connectivity"], ["网络", "无线网络", "连接"], ["technology"], HSM),
  extended("wine", "Wine or dining", "酒水或用餐", ["drink"], ["wine", "drink", "dining"], ["酒", "酒水", "用餐"], ["food", "dining"], HLA, "dining"),
  extended("workflow", "Workflow or connected process", "工作流或关联流程", ["process"], ["workflow", "process", "automation"], ["工作流", "流程", "自动化"], ["workflow"], HLA),
  extended("wrench", "Repair, maintenance, or settings", "维修、维护或设置", ["repair"], ["repair", "maintenance", "service"], ["维修", "维护", "服务"], ["operations"], HLA),
]);

const CORE_SOURCE_ALIASES = Object.freeze(Object.fromEntries(
  ICON_ASSETS.icons
    .filter((icon) => icon.name !== icon.lucideName)
    .map((icon) => [icon.name, icon.lucideName]),
));
const CORE_ALIAS_SOURCES = new Set(Object.values(CORE_SOURCE_ALIASES));
const COMPONENT_OWNED_EXACT = new Set([
  "app-window",
  "app-window-mac",
  "badge-alert",
  "badge-x",
  "circle-alert",
  "circle-check-big",
  "circle-ellipsis",
  "circle-x",
  "bring-to-front",
  "delete",
  "expand",
  "remove-formatting",
  "send-to-back",
  "shrink",
  "ratio",
  "octagon-alert",
  "shield-alert",
  "shield-check",
  "shield-x",
  "square-check-big",
  "square-menu",
  "square-x",
  "triangle-alert",
]);
const COMPONENT_OWNED_PREFIXES = Object.freeze([
  "align-",
  "arrow-",
  "arrows-",
  "between-",
  "chevron-",
  "chevrons-",
  "columns-",
  "eye-",
  "ellipsis",
  "heading-",
  "indent-",
  "layer-arrow-",
  "layout-",
  "loader",
  "list-sort-",
  "maximize",
  "menu",
  "minimize",
  "move-",
  "outdent",
  "panel-",
  "panels-",
  "redo",
  "refresh-",
  "rotate-ccw",
  "rotate-cw",
  "rows-",
  "sidebar",
  "step-",
  "table-cells-",
  "table-columns-",
  "table-rows-",
  "undo",
  "zoom-",
]);
const VARIANT_FAMILY_LIMITS = Object.freeze({
  calendar: 1,
  chart: 2,
  clock: 1,
  database: 1,
  file: 2,
  folder: 2,
  hand: 1,
  list: 3,
  message: 2,
  notebook: 2,
  package: 2,
  phone: 1,
  plane: 2,
  save: 1,
  scroll: 1,
  signal: 1,
  ticket: 1,
  timer: 1,
  user: 2,
  wifi: 1,
});
const GENERIC_STRUCTURAL_MODIFIERS = new Set([
  "alert",
  "check",
  "cog",
  "dashed",
  "minus",
  "plus",
  "search",
  "slash",
  "off",
  "x",
]);

function unique(values) {
  const seen = new Set();
  return values.filter((value) => {
    const normalized = String(value).trim();
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isComponentOwned(name) {
  return COMPONENT_OWNED_EXACT.has(name)
    || COMPONENT_OWNED_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function variantPolicy(name) {
  if (name === "clock" || name.startsWith("clock-") || name.includes("-clock")) {
    return { family: "clock", limit: 2 };
  }
  if (name === "quote" || name.startsWith("quote-") || name.endsWith("-quote")) {
    return { family: "quote", limit: 1 };
  }
  const head = name.split("-", 1)[0].replace(/^tickets$/, "ticket").replace(/^users$/, "user");
  const limit = VARIANT_FAMILY_LIMITS[head];
  return limit ? { family: head, limit } : { family: null, limit: null };
}

function isGenericStructuralVariant(name) {
  return name.split("-").some((part) => GENERIC_STRUCTURAL_MODIFIERS.has(part));
}

function isUncuratedNumberedVariant(name) {
  return /-\d+$/.test(name);
}

function entryFromSource(source, name = source.name) {
  const core = CORE_ICON_NAMES.includes(name);
  const coreOverride = core ? coreEntry(name) : null;
  const curatedOverride = CURATED_ICON_OVERRIDES.find((entry) => entry.name === name);
  const curated = curatedOverride ?? coreOverride;
  const words = name.replace(/-\d+$/, "").replaceAll("-", " ");
  const aliases = unique([
    ...(curated?.aliases ?? []),
    ...(name !== source.name ? [source.name] : []),
  ]);
  const keywordsEn = unique([
    words,
    source.name.replaceAll("-", " "),
    ...(source.tags ?? []),
    ...(source.useCases ?? []),
    ...(curated?.keywords?.en ?? []),
  ]);
  const keywordsZh = unique(curated?.keywords?.["zh-CN"] ?? []);
  const categories = unique([
    ...(source.categories ?? []),
    ...(curated?.categories ?? []),
    ...(core ? ["core"] : []),
  ]);
  const meaningEn = curated?.meaning?.en ?? source.shortMeaning;
  const meaningZh = curated?.meaning?.["zh-CN"] ?? meaningEn;
  const usageRoles = curated?.usageRoles ?? HLA;
  const description = source.description;
  const searchText = unique([
    words,
    meaningEn,
    description,
    ...aliases,
    ...keywordsEn,
    ...keywordsZh,
    ...categories,
  ]).join(". ");
  const candidateEligible = (
    !core
    && !CORE_ALIAS_SOURCES.has(name)
    && !isComponentOwned(name)
    && (
      curatedOverride != null
      || (!isGenericStructuralVariant(name) && !isUncuratedNumberedVariant(name))
    )
  );
  const variant = variantPolicy(name);
  return Object.freeze({
    name,
    canonicalName: source.name,
    sourceName: source.name,
    aliases: Object.freeze(aliases),
    keywords: Object.freeze({
      en: Object.freeze(keywordsEn),
      "zh-CN": Object.freeze(keywordsZh),
    }),
    categories: Object.freeze(categories),
    usageRoles: Object.freeze(usageRoles),
    meaning: Object.freeze({ en: meaningEn, "zh-CN": meaningZh }),
    description,
    searchText,
    deprecated: false,
    synonymGroup: curated?.synonymGroup ?? null,
    variantFamily: variant.family,
    variantFamilyLimit: variant.limit,
    selectionOwner: candidateEligible ? "authoring" : "component",
    candidateEligible,
    core,
  });
}

const sourceByName = new Map(LUCIDE_SOURCE.entries.map((entry) => [entry.name, entry]));
for (const override of CURATED_ICON_OVERRIDES) {
  if (!sourceByName.has(override.name)) {
    throw new Error(`Curated Atlas icon ${override.name} is absent from Lucide ${LUCIDE_VERSION}.`);
  }
}

const entriesByName = new Map(
  LUCIDE_SOURCE.entries.map((source) => [source.name, entryFromSource(source)]),
);
for (const [name, sourceName] of Object.entries(CORE_SOURCE_ALIASES)) {
  const source = sourceByName.get(sourceName);
  if (!source) throw new Error(`Core compatibility icon ${name} has no source ${sourceName}.`);
  entriesByName.set(name, entryFromSource(source, name));
}

export const CORE_ICON_ENTRIES = Object.freeze(
  CORE_ICON_NAMES.map((name) => {
    const entry = entriesByName.get(name);
    if (!entry) throw new Error(`Atlas core icon ${name} is absent from the pinned source.`);
    return entry;
  }),
);
export const EXTENDED_ICON_ENTRIES = Object.freeze(
  [...entriesByName.values()]
    .filter((entry) => !entry.core)
    .sort((left, right) => left.name.localeCompare(right.name)),
);
export const ICON_CATALOG_ENTRIES = Object.freeze([
  ...CORE_ICON_ENTRIES,
  ...EXTENDED_ICON_ENTRIES,
]);

const names = ICON_CATALOG_ENTRIES.map((entry) => entry.name);
if (CORE_ICON_NAMES.length !== 60) {
  throw new Error(`Atlas core icon policy must contain exactly 60 names; got ${CORE_ICON_NAMES.length}.`);
}
if (new Set(names).size !== names.length) {
  throw new Error("Atlas icon policy contains duplicate names.");
}
if (ICON_CATALOG_ENTRIES.length !== 1778) {
  throw new Error(`Atlas icon policy must contain 1778 names; got ${ICON_CATALOG_ENTRIES.length}.`);
}
for (const entry of ICON_CATALOG_ENTRIES) {
  const invalidRoles = entry.usageRoles.filter((role) => !ICON_USAGE_ROLES.includes(role));
  if (invalidRoles.length) {
    throw new Error(`${entry.name} has unsupported usage roles: ${invalidRoles.join(", ")}`);
  }
}
