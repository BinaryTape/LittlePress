/*
 * Everything the home page says, in both languages. The example is one week at a bookshop in
 * Bloomsbury, London: sales, transactions, gross profit and ad spend for 21–27 September 2026
 * against the week before, split into three sections (fiction, history and biography, children's).
 * Percentages written out here are rounded to one decimal from the two numbers they compare;
 * tables and charts work theirs out in `figures.ts`.
 */

export type HomeLanguage = "en" | "zh";

export type Tone = "up" | "down" | "flat";
export type Metric = { label: string; value: string; change: string; tone: Tone };
export type Bar = { label: string; value: string; amount: number };
export type Pair = { label: string; current: number; previous: number };

/** A block of the plain chat answer: a paragraph or a bullet list. `**text**` is shown bold. */
export type AnswerBlock = { kind: "p"; text: string } | { kind: "ul"; items: string[] };

export type HomeCopy = {
  /** The page's title and description for browsers and search results. */
  meta: { title: string; description: string };
  docs: string;
  playground: string;
  /** The page's one action, at the top and again at the foot. */
  readDocs: string;
  /** The language menu's name, for screen readers. */
  language: string;
  money: (amount: number) => string;
  count: (amount: number) => string;
  hero: { lines: string[]; lead: string };
  compare: {
    heading: string;
    app: string;
    placeholder: string;
    question: string;
    answer: AnswerBlock[];
    widget: { title: string; period: string; metrics: Metric[]; bars: Bar[]; note: string; action: string };
  };
  report: {
    heading: string;
    contents: string;
    title: string;
    period: string;
    reviewTitle: string;
    review: string[];
    summary: string;
    metrics: Metric[];
    sales: { title: string; text: string; legend: [string, string]; groups: Pair[] };
    transactions: { title: string; text: string; head: [string, string, string, string]; rows: Pair[]; total: Pair };
    profit: { title: string; text: string; pairs: Pair[]; legend: [string, string] };
    next: { title: string; items: string[] };
    footnote: string;
  };
  figures: {
    heading: string;
    lead: string;
    /** Under the two sheets: what the model typed in our test, and the same data's own numbers. */
    captions: [string, string];
    title: string;
    period: string;
    kpi: [string, string, string];
    head: [string, string, string];
    legend: [string, string];
    /** Before the right value, on a mistake found in the model's sheet. */
    dataSays: string;
  };
  byoc: {
    heading: string;
    lead: string;
    /** The parts of the diagram: what runs inside the customer's own cloud, and what comes from us. */
    boundary: string;
    app: string;
    agent: string;
    littlepress: string;
    model: string;
    database: string;
    image: string;
  };
  aegis: {
    heading: string;
    lead: string;
    /** Three short points beside the screenshots: safe, controllable, useful. */
    points: { title: string; text: string }[];
    /** Alt text for the two screenshots. */
    cityWalk: string;
    pelican: string;
  };
  sdk: { heading: string; lead: string };
  /** A line break in `title` (\n) is kept, so a Chinese line can break at its comma. */
  closing: { title: string };
  footer: { copyright: string };
};

const sections = {
  en: ["Fiction", "History & Biography", "Children's"],
  zh: ["小说", "历史与传记", "童书"],
};

const sales = (names: string[]): Pair[] => [
  { label: names[0], current: 9860, previous: 8120 },
  { label: names[1], current: 5240, previous: 5060 },
  { label: names[2], current: 3540, previous: 3320 },
];

const pounds = (amount: number) => `£${amount.toLocaleString("en-GB")}`;

const en: HomeCopy = {
  meta: {
    title: "LittlePress",
    description: "UI inside your agent. LittlePress turns the data your agent finds into Widgets and Reports that show up right in your app.",
  },
  docs: "Docs",
  playground: "Playground",
  readDocs: "Read the docs",
  language: "Language",
  money: pounds,
  count: (amount) => amount.toLocaleString("en-GB"),
  hero: {
    lines: ["UI inside", "your agent"],
    lead: "No more long walls of text. Make Widgets and Reports your agent's native language.",
  },
  compare: {
    heading: "Widgets in the conversation",
    app: "Shop assistant",
    placeholder: "Ask anything",
    question: "How did the shop do this week?",
    answer: [
      { kind: "p", text: "The shop had a good week. Sales came to **£18,640**, up **13.0%** from £16,500 last week. By section:" },
      {
        kind: "ul",
        items: [
          "**Fiction**: £9,860, up 21.4% from £8,120",
          "**History & Biography**: £5,240, up 3.6% from £5,060",
          "**Children's**: £3,540, up 6.6% from £3,320",
        ],
      },
      { kind: "p", text: "There were 1,139 transactions, against 1,045 last week, an increase of 9.0%. One thing to note: gross profit was **£6,150**, down **1.9%** from £6,270, while ad spend went from £380 to £720, an increase of 89.5%." },
      { kind: "p", text: "Gross profit and ad spend aren't split by section yet, so it isn't possible to say which section the drop came from, or whether the extra ad spend is behind the growth in fiction. If you like, I can split gross profit by section, compare ad spend over the last few weeks, or put all of this into a weekly report." },
    ],
    widget: {
      title: "This week",
      period: "21–27 September",
      metrics: [
        { label: "Sales", value: "£18,640", change: "+13.0%", tone: "up" },
        { label: "Gross profit", value: "£6,150", change: "−1.9%", tone: "down" },
        { label: "Ad spend", value: "£720", change: "+89.5%", tone: "flat" },
      ],
      bars: sales(sections.en).map((pair) => ({ label: pair.label, value: pounds(pair.current), amount: pair.current })),
      note: "Gross profit isn't split by section yet, so the cause of the drop is still open.",
      action: "Write the weekly report",
    },
  },
  report: {
    heading: "Reports, one tap away",
    contents: "In this report",
    title: "Week 39: sales up 13.0%, gross profit down 1.9%",
    period: "21–27 September 2026, compared with the week before",
    reviewTitle: "Needs review",
    review: [
      "Gross profit isn't split by section, so the drop can't be traced to one section.",
      "Ad spend rose 89.5%. The data doesn't show that it drove the growth in fiction.",
    ],
    summary:
      "Sales were £18,640, 13.0% more than last week, and every section grew, fiction most of all. Gross profit was £6,150, 1.9% lower: sales rose by £2,140 while gross profit fell by £120, so this week's books earned less on each sale. Gross profit by section is needed to find out why.",
    metrics: [
      { label: "Sales", value: "£18,640", change: "+13.0%", tone: "up" },
      { label: "Transactions", value: "1,139", change: "+9.0%", tone: "up" },
      { label: "Gross profit", value: "£6,150", change: "−1.9%", tone: "down" },
      { label: "Ad spend", value: "£720", change: "+89.5%", tone: "flat" },
    ],
    sales: {
      title: "Sales: fiction grew the most",
      text: "Fiction sold £1,740 more than last week (+21.4%) and made up more than half of the week's sales. History & Biography grew 3.6% and Children's 6.6%.",
      legend: ["This week", "Last week"],
      groups: sales(sections.en),
    },
    transactions: {
      title: "Transactions: 27 fewer in Children's",
      text: "Children's sales rose 6.6%, but its transactions fell from 268 to 241 (−10.1%), so each customer bought more. Fiction transactions grew 22.9%.",
      head: ["Section", "This week", "Last week", "Change"],
      rows: [
        { label: sections.en[0], current: 612, previous: 498 },
        { label: sections.en[1], current: 286, previous: 279 },
        { label: sections.en[2], current: 241, previous: 268 },
      ],
      total: { label: "Total", current: 1139, previous: 1045 },
    },
    profit: {
      title: "Gross profit and ad spend",
      text: "Ad spend went from £380 to £720, and gross profit from £6,270 to £6,150. Neither is split by section, so the data can't show how the two are related.",
      legend: ["Last week", "This week"],
      pairs: [
        { label: "Gross profit", current: 6150, previous: 6270 },
        { label: "Ad spend", current: 720, previous: 380 },
      ],
    },
    next: {
      title: "For next week",
      items: [
        "Split gross profit by section to see where the drop came from.",
        "Look at what each Children's transaction included, and whether school reading lists explain it.",
        "Check where the extra £340 of ad spend went.",
      ],
    },
    footnote: "Every number here is read from your data; the model never types one.",
  },
  figures: {
    heading: "Tables and charts that never invent a number",
    lead: "When a model types numbers itself, it can copy them wrong or work them out wrong, and nothing looks off. LittlePress has the model mark only where each number sits in your data, and the program reads the value from there.",
    captions: [
      "A model typing the numbers itself: taken from two September 2026 test runs on the same mock data",
      "The same data, every number read from it by the program",
    ],
    title: "Contribution profit by channel (SGD)",
    period: "12–18 September, against the week before",
    kpi: ["This week", "Last week", "Change"],
    head: ["Channel", "Last week", "This week"],
    legend: ["Last week", "This week"],
    dataSays: "Your data says",
  },
  byoc: {
    heading: "Runs in your own cloud",
    lead: "LittlePress ships as a container image you run in your own cloud account or data centre, calling your own model service. Your data, your users' questions and the UI it sets stay inside your network, behind the same API as the Playground you run on your own machine.",
    boundary: "Your cloud account or data centre",
    app: "Your app",
    agent: "Your agent",
    littlepress: "LittlePress",
    model: "Your model service",
    database: "PostgreSQL",
    image: "Image and updates",
  },
  aegis: {
    heading: "Mini apps in the conversation",
    lead: "Some answers work better as a mini app than as text or a card: a day plan you can rearrange, a quiz for a class, a game to break the ice. Aegis runs mini apps inside the conversation, in a web sandbox on every platform.",
    points: [
      { title: "Sealed off", text: "Each mini app runs in its own sandbox. It reads only the data your app hands it, and cannot reach credentials or the network on its own." },
      { title: "On your terms", text: "It can only ask for the actions you allow, and your app decides whether to carry them out." },
      { title: "Made for real use", text: "Planning, practice and learning in everyday tools, classrooms and support desks." },
    ],
    cityWalk: "A day in Kyoto: three stops on a route the user can rearrange, run as an Aegis mini app",
    pelican: "Pelican Rider, a small game from the Aegis demo",
  },
  sdk: {
    heading: "Native on Web, iOS and Android",
    lead: "LittlePress returns a description of the UI, not a screenshot or a web page. The Web, iOS and Android SDKs draw it with each platform's own components. Pick one of five built-in styles, or we tailor a theme to the design system you already have.",
  },
  closing: { title: "The next app your customers open will be written by your agent." },
  footer: { copyright: "© 2026 LittlePress" },
};

const zh: HomeCopy = {
  meta: {
    title: "LittlePress",
    description: "Agent 里的 UI。LittlePress 把 Agent 查到的数据排成 Widget 和 Report，直接呈现在你的 App 里。",
  },
  docs: "文档",
  playground: "Playground",
  readDocs: "阅读文档",
  language: "语言",
  money: pounds,
  count: (amount) => amount.toLocaleString("en-GB"),
  hero: {
    lines: ["Agent 里的 UI"],
    lead: "告别大段文字回答，让 Widget 和 Report 成为 Agent 的母语。",
  },
  compare: {
    heading: "对话里的 Widget",
    app: "店务助手",
    placeholder: "问点什么",
    question: "这周书店卖得怎么样？",
    answer: [
      { kind: "p", text: "本周书店销售额 **£18,640**，比上周的 £16,500 增长 **13.0%**。按书类看：" },
      {
        kind: "ul",
        items: [
          "**小说**：£9,860，上周 £8,120，增长 21.4%",
          "**历史与传记**：£5,240，上周 £5,060，增长 3.6%",
          "**童书**：£3,540，上周 £3,320，增长 6.6%",
        ],
      },
      { kind: "p", text: "共成交 1,139 笔，比上周的 1,045 笔增长 9.0%。需要留意的是，毛利为 **£6,150**，比上周的 £6,270 下降 **1.9%**；同期广告费从 £380 涨到 £720，增幅达 89.5%。" },
      { kind: "p", text: "目前毛利和广告费还没有按书类拆分，暂时看不出毛利下降来自哪一类书，也没法判断小说销量增长是不是广告拉动的。如果需要，我可以按书类拆分毛利、对比近几周的广告费，或者把这些整理成一份周报。" },
    ],
    widget: {
      title: "本周经营",
      period: "9 月 21 日 – 27 日",
      metrics: [
        { label: "销售额", value: "£18,640", change: "+13.0%", tone: "up" },
        { label: "毛利", value: "£6,150", change: "−1.9%", tone: "down" },
        { label: "广告费", value: "£720", change: "+89.5%", tone: "flat" },
      ],
      bars: sales(sections.zh).map((pair) => ({ label: pair.label, value: pounds(pair.current), amount: pair.current })),
      note: "毛利尚未按书类拆分，下降原因有待核实。",
      action: "写成周报",
    },
  },
  report: {
    heading: "一键展开的报告",
    contents: "本报告",
    title: "第 39 周：销售额增长 13.0%，毛利下降 1.9%",
    period: "2026 年 9 月 21 日至 27 日，与上一周对比",
    reviewTitle: "需要核实",
    review: ["毛利尚未按书类拆分，无法判断下降来自哪一类书。", "广告费增加了 89.5%，但现有数据还看不出小说增长是不是它带来的。"],
    summary:
      "本周销售额 £18,640，比上周增长 13.0%，三类书都有增长，其中小说增幅最大。毛利 £6,150，比上周下降 1.9%：销售额增加了 £2,140，毛利反而少了 £120，说明本周每卖出一本书赚得更少。要查明原因，需要先按书类拆分毛利。",
    metrics: [
      { label: "销售额", value: "£18,640", change: "+13.0%", tone: "up" },
      { label: "交易笔数", value: "1,139 笔", change: "+9.0%", tone: "up" },
      { label: "毛利", value: "£6,150", change: "−1.9%", tone: "down" },
      { label: "广告费", value: "£720", change: "+89.5%", tone: "flat" },
    ],
    sales: {
      title: "销售额：小说增长最多",
      text: "小说比上周多卖了 £1,740（+21.4%），占本周销售额的一半以上。历史与传记、童书分别增长 3.6% 和 6.6%。",
      legend: ["本周", "上周"],
      groups: sales(sections.zh),
    },
    transactions: {
      title: "交易笔数：童书少了 27 笔",
      text: "童书销售额增长 6.6%，交易笔数却从 268 笔降到 241 笔（−10.1%），说明单笔购买金额更高了。小说交易笔数增长 22.9%。",
      head: ["书类", "本周", "上周", "变化"],
      rows: [
        { label: sections.zh[0], current: 612, previous: 498 },
        { label: sections.zh[1], current: 286, previous: 279 },
        { label: sections.zh[2], current: 241, previous: 268 },
      ],
      total: { label: "合计", current: 1139, previous: 1045 },
    },
    profit: {
      title: "毛利与广告费",
      text: "广告费从 £380 涨到 £720，毛利从 £6,270 降到 £6,150。这两项都未按书类拆分，仅凭现有数据看不出两者之间的关联。",
      legend: ["上周", "本周"],
      pairs: [
        { label: "毛利", current: 6150, previous: 6270 },
        { label: "广告费", current: 720, previous: 380 },
      ],
    },
    next: {
      title: "下周建议",
      items: ["按书类拆分毛利，找出下降来自哪一类书。", "查看童书订单明细，确认客单价上升是否与开学书单有关。", "核对广告投放明细，确认新增的 £340 投向了哪些书。"],
    },
    footnote: "这里的每个数字都直接取自你的数据，不由模型手写。",
  },
  figures: {
    heading: "不编造数字的表格与图表",
    lead: "让模型自己写数字，难免抄错、算错，而且表面上看不出来。LittlePress 只让模型标出每个数字在数据里的位置，再由程序直接从源数据读取。",
    captions: ["模型自己写数字：取自 2026 年 9 月基于同一份模拟数据的两次测试", "同一份数据，每个数字都由程序直接从源数据读取"],
    title: "各渠道贡献利润（新元）",
    period: "9 月 12 日至 18 日，与上一周对比",
    kpi: ["本周", "上周", "变化"],
    head: ["渠道", "上周", "本周"],
    legend: ["上周", "本周"],
    dataSays: "数据里是",
  },
  byoc: {
    heading: "部署在你自己的云里",
    lead: "LittlePress 以容器镜像交付，直接运行在你自己的云账号或机房里，调用你自己的模型服务。业务数据、用户提问和生成的界面都留在你的网络内，接口与你在自己电脑上跑的 Playground 完全一致。",
    boundary: "你的云账号或机房",
    app: "你的 App",
    agent: "你的 Agent",
    littlepress: "LittlePress",
    model: "你的模型服务",
    database: "PostgreSQL",
    image: "镜像与更新",
  },
  aegis: {
    heading: "对话里的 Mini App",
    lead: "有些回答，做成可交互的 Mini App 比写成文字或静态卡片更合适：比如能随时调整顺序的一日行程、课堂小测验、破冰小游戏。Aegis 通过各端网页沙箱，在对话里安全运行这类 Mini App。",
    points: [
      { title: "隔离运行", text: "每个 Mini App 都在独立沙箱里运行，只能读取你的 App 交给它的数据，不能自行读取账号凭据，也不能访问网络。" },
      { title: "由你掌控", text: "它只能发起你允许的操作，是否执行由你的 App 决定。" },
      { title: "贴近日常场景", text: "可用于效率工具里的行程规划、课堂教学里的互动练习，以及客服对话里的分步指引。" },
    ],
    cityWalk: "京都一日行程：由三个地点组成的路线，用户可以调整顺序，作为 Aegis Mini App 运行",
    pelican: "Aegis 演示里的鹈鹕骑车小游戏",
  },
  sdk: {
    heading: "Web、iOS、Android 原生呈现",
    lead: "LittlePress 返回的是界面描述，不是截图，也不是网页。Web、iOS 和 Android SDK 会用各自平台的原生组件把它画出来。内置五套风格，也可以按你现有的设计规范定制主题。",
  },
  closing: { title: "客户打开的下一个应用，\n由你的 Agent 创造。" },
  footer: { copyright: "© 2026 LittlePress" },
};

export function homeCopy(lang: string): { language: HomeLanguage; copy: HomeCopy } {
  return lang.startsWith("zh") ? { language: "zh", copy: zh } : { language: "en", copy: en };
}
