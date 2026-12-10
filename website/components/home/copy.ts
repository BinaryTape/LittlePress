export type HomeLanguage = "en" | "zh";

export type SpeedChapter = {
  id: string;
  timeSec: number;
  metric: string;
  title: string;
  prompt: string;
};

export type AegisDemoMeta = {
  id: "galaxy-forge" | "data-city" | "orbits" | "seed-hill" | "budget";
  label: string;
  prompt: string;
  hint: string;
  theme: "dark" | "light";
  height: number;
};

export type SurfacePillar = {
  id: string;
  name: string;
  summary: string;
};

export type IntegrationCard = {
  name: string;
  summary: string;
  cta: string;
  href: string;
};

export type HomeCopy = {
  meta: {
    title: string;
    description: string;
  };
  skipToContent: string;
  nav: {
    ariaLabel: string;
    showcase: string;
    aegis: string;
    speed: string;
    quickStart: string;
    docs: string;
    docsHref: string;
    github: string;
    switchLangLabel: string;
    switchLangHref: string;
    switchLangText: string;
  };
  motion: {
    pause: string;
    play: string;
  };
  hero: {
    titleLine1: string;
    titleAccent: string;
    lead: string;
    primaryCta: string;
    secondaryCta: string;
    replayPress: string;
    promptRole: string;
    pressingStatus: string;
    heroTabsAria: string;
  };
  speed: {
    heading: string;
    lead: string;
    attribution: string;
    playWithSound: string;
    muteSound: string;
    chapters: SpeedChapter[];
  };
  aegis: {
    heading: string;
    lead: string;
    tabsAria: string;
    promptPrefix: string;
    resetBtn: string;
    launchBtn: string;
    loadingText: string;
    demos: AegisDemoMeta[];
  };
  gallery: {
    heading: string;
    lead: string;
    filtersAria: string;
    categories: {
      all: string;
      analytics: string;
      operations: string;
      booking: string;
      forms: string;
    };
  };
  surfaces: {
    heading: string;
    lead: string;
    items: SurfacePillar[];
  };
  quickStart: {
    heading: string;
    lead: string;
    copyBtn: string;
    copiedBtn: string;
    note: string;
    integrationsHeading: string;
    integrations: IntegrationCard[];
    sdkLine: string;
    releasesLinkText: string;
  };
  actionToast: {
    title: string;
    dismiss: string;
  };
  footer: {
    license: string;
    maintainedBy: string;
    github: string;
    releases: string;
  };
};

const GITHUB_REPO = "https://github.com/BinaryTape/LittlePress";

const en: HomeCopy = {
  meta: {
    title: "LittlePress — Open Intelligent UI for AI Agents",
    description:
      "As your model writes a reply, LittlePress presses raw output and tool data into interactive widgets, reports, and sandboxed mini-apps right inside your AI agent.",
  },
  skipToContent: "Skip to content",
  nav: {
    ariaLabel: "Primary",
    speed: "Speed",
    aegis: "Aegis 3D",
    showcase: "Showcase",
    quickStart: "Quick Start",
    docs: "Docs",
    docsHref: "/en/docs",
    github: "GitHub",
    switchLangLabel: "Switch language to Chinese",
    switchLangHref: "/zh-Hans",
    switchLangText: "中文",
  },
  motion: {
    pause: "Pause motion",
    play: "Play motion",
  },
  hero: {
    titleLine1: "Open Intelligent UI",
    titleAccent: "for your AI agents.",
    lead: "As your model writes a reply, LittlePress presses raw output and tool data into interactive widgets, reports, and sandboxed mini-apps—ready to use right inside the conversation.",
    primaryCta: "View on GitHub",
    secondaryCta: "Try live demos",
    replayPress: "Press again",
    promptRole: "User prompt",
    pressingStatus: "Pressing agent output into live UI…",
    heroTabsAria: "Choose a live hero scenario",
  },
  speed: {
    heading: "Models are fast enough now—generated UI feels like part of the conversation.",
    lead: "Watch three live single-take runs turn plain prompts and spoken voice into interactive dashboards, calculators, and timers in seconds.",
    attribution: "Measured with LittlePress running DeepSeek V4.1 Flash Fast on Baseten.",
    playWithSound: "Unmute audio",
    muteSound: "Mute audio",
    chapters: [
      {
        id: "arr",
        timeSec: 2.6,
        metric: "2.58s",
        title: "Interactive ARR Dashboard",
        prompt: "Summarize Q3 ARR and regional growth into a clickable dashboard.",
      },
      {
        id: "calc",
        timeSec: 11.4,
        metric: "3.31s",
        title: "LLM Inference Cost Calculator",
        prompt: "Build an interactive inference cost calculator with live token sliders.",
      },
      {
        id: "voice",
        timeSec: 20.6,
        metric: "4.51s",
        title: "Voice to Pour-Over Timer",
        prompt: "“Can you make me a pour-over coffee recipe for two, with a timer?”",
      },
    ],
  },
  aegis: {
    heading: "Model-written mini-apps, running live in Aegis.",
    lead: "When an agent needs custom physics, 3D visualization, or rich local state, Aegis runs model-authored code safely in a sandbox right inside the reply. Drag, tap, and play below.",
    tabsAria: "Choose a live Aegis sandbox program",
    promptPrefix: "Agent mini-app",
    resetBtn: "Reset",
    launchBtn: "Launch interactive sandbox",
    loadingText: "Booting QuickJS + WebGL sandbox…",
    demos: [
      {
        id: "galaxy-forge",
        label: "Galaxy Forge 3D",
        prompt: "Simulate 100,000 interactive stars with Big Bang, Supernova, and Collapse modes.",
        hint: "Drag to orbit, hover to scatter stars, tap to trigger shockwaves.",
        theme: "dark",
        height: 648,
      },
      {
        id: "data-city",
        label: "Sales City 3D",
        prompt: "Turn multi-year regional revenue into an interactive 3D waterfront city.",
        hint: "Switch years to morph towers live, or tap any building to inspect sales.",
        theme: "dark",
        height: 600,
      },
      {
        id: "orbits",
        label: "Planetary Orbits 3D",
        prompt: "Build a 3D orbital mechanics sandbox with interactive time and camera controls.",
        hint: "Drag the camera and adjust orbital speed inside the sandbox.",
        theme: "dark",
        height: 540,
      },
      {
        id: "seed-hill",
        label: "Seed Hill 3D",
        prompt: "Generate a stylized 3D mini-game rendered with cel-shading and live controls.",
        hint: "Interactive stylized 3D world running inside QuickJS.",
        theme: "light",
        height: 560,
      },
      {
        id: "budget",
        label: "Budget Allocator",
        prompt: "Create an interactive $8,000 budget splitter that confirms changes with the host.",
        hint: "Drag the allocation sliders and click Apply to trigger Host confirmation.",
        theme: "light",
        height: 460,
      },
    ],
  },
  gallery: {
    heading: "Real agent answers. Every control works.",
    lead: "Every card below is a real compiled LittlePress artifact rendered live in your browser. Click buttons, toggle tabs, and submit forms to inspect the structured action routed back to your agent.",
    filtersAria: "Filter real agent scenarios",
    categories: {
      all: "All scenarios",
      analytics: "Analytics",
      operations: "Approvals & Ops",
      booking: "Travel & Booking",
      forms: "Interactive Forms",
    },
  },
  surfaces: {
    heading: "Four surfaces, one open architecture.",
    lead: "Everything in LittlePress 1.0 & 1.1 is open source under Apache-2.0, model-agnostic, and ready to drop into your existing agent stack.",
    items: [
      {
        id: "lp-mdx",
        name: "LP-MDX",
        summary: "Restricted MDX that streams a model’s reply directly into charts, forms, maps, widgets, and Aegis blocks in one pass.",
      },
      {
        id: "widget",
        name: "Widget",
        summary: "Interactive cards built directly from tool data—usable standalone or attached inside any conversational answer.",
      },
      {
        id: "aegis",
        name: "Aegis",
        summary: "An isolated QuickJS + WebGL web sandbox where model-written mini-apps run safely without risking the host app.",
      },
      {
        id: "report",
        name: "Report",
        summary: "Structured, multi-section documents backed by verified data provenance, tables of contents, and interactive charts.",
      },
    ],
  },
  quickStart: {
    heading: "Run the local Playground on your machine.",
    lead: "Explore 46 saved Widget presets, streaming LP-MDX answers, Reports, and Aegis mini-apps locally—no API key or database required.",
    copyBtn: "Copy commands",
    copiedBtn: "Copied",
    note: "Requires Node.js 24, pnpm 11.22, uv, and Python 3.13. Add your OpenAI-compatible key in .env whenever you want live generation.",
    integrationsHeading: "Try & integrate with your agent stack",
    integrations: [
      {
        name: "DeepSeek Harness",
        summary: "Install the LittlePress plugin so your DeepSeek Harness agent responds with live interactive widgets and mini-apps.",
        cta: "Integration guide",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#deepseek-harness`,
      },
      {
        name: "LangChain & LangGraph",
        summary: "Connect the Python answer node straight into your LangGraph workflow and route user actions back through HostBridge.",
        cta: "View LangGraph demo",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#langgraph-demo`,
      },
      {
        name: "Google ADK",
        summary: "Add the Python answer callback to your ADK agent and stream its answers into your app as interactive UI.",
        cta: "View ADK demo",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#google-adk-demo`,
      },
      {
        name: "Web + Python Starter",
        summary: "Self-host the generation service via Docker or run the complete full-stack Web + Python starter with published packages.",
        cta: "Open starter",
        href: `${GITHUB_REPO}/blob/main/integrations/examples/web-python-service/README.md`,
      },
    ],
    sdkLine: "Official client SDKs are published for Web (npm), Python (PyPI), Android / Compose Multiplatform (Maven Central), and Swift (SPM).",
    releasesLinkText: "Browse GitHub Releases",
  },
  actionToast: {
    title: "Action routed to your agent",
    dismiss: "Dismiss",
  },
  footer: {
    license: "Apache License 2.0",
    maintainedBy: "© BinaryTape",
    github: "GitHub",
    releases: "Releases",
  },
};

const zh: HomeCopy = {
  meta: {
    title: "LittlePress — 给 AI Agent 的开源 Intelligent UI",
    description:
      "模型生成回答的同时，LittlePress 将原始输出与工具数据压制成可交互的 Widget、报告与沙箱小应用，直接呈现在你的 AI Agent 对话中。",
  },
  skipToContent: "跳到正文内容",
  nav: {
    ariaLabel: "主导航",
    speed: "实测速度",
    aegis: "Aegis 3D 沙箱",
    showcase: "真实用例",
    quickStart: "快速开始",
    docs: "文档",
    docsHref: "/zh-Hans/docs",
    github: "GitHub",
    switchLangLabel: "切换到英文版",
    switchLangHref: "/en",
    switchLangText: "EN",
  },
  motion: {
    pause: "暂停动效",
    play: "开启动效",
  },
  hero: {
    titleLine1: "给 AI Agent 的",
    titleAccent: "开源 Intelligent UI",
    lead: "模型生成回答的同时，LittlePress 将原始输出与工具数据压制成可交互的 Widget、报告与沙箱小应用，直接呈现在对话之中。",
    primaryCta: "访问 GitHub",
    secondaryCta: "体验真实案例",
    replayPress: "再压一次",
    promptRole: "用户提问",
    pressingStatus: "正在将 Agent 输出压制成可交互界面…",
    heroTabsAria: "切换首屏实时场景",
  },
  speed: {
    heading: "今天的模型已经够快，实时生成的界面就像对话本身。",
    lead: "三段一镜到底的真实录制：从文字提问或语音开口，到可点击的经营看板、推理费用计算器和手冲计时器，几秒内直接可用。",
    attribution: "实测环境：LittlePress 接入 Baseten 运行 DeepSeek V4.1 Flash Fast。",
    playWithSound: "开启声音",
    muteSound: "静音播放",
    chapters: [
      {
        id: "arr",
        timeSec: 2.6,
        metric: "2.58s",
        title: "交互式 ARR 经营看板",
        prompt: "汇总 Q3 ARR 与区域增速，直接生成可切换指标的经营看板。",
      },
      {
        id: "calc",
        timeSec: 11.4,
        metric: "3.31s",
        title: "LLM 推理成本计算器",
        prompt: "现场生成带滑块的推理成本计算器，拖动参数总价实时变化。",
      },
      {
        id: "voice",
        timeSec: 20.6,
        metric: "4.51s",
        title: "语音直出手冲咖啡计时器",
        prompt: "语音提问：“帮我做一个双人手冲咖啡配方和计时器”，说完 4.51 秒即可点 Start。",
      },
    ],
  },
  aegis: {
    heading: "模型现写的小程序，在 Aegis 沙箱里直接运行。",
    lead: "当 Agent 需要 3D 粒子可视化、物理模拟或复杂本地状态时，Aegis 在隔离沙箱中安全运行模型生成的代码。下面全部为浏览器内实时运行的真沙箱，直接拖动和点击体验。",
    tabsAria: "切换实时运行的 Aegis 沙箱程序",
    promptPrefix: "Agent 沙箱小应用",
    resetBtn: "重置沙箱",
    launchBtn: "启动交互沙箱",
    loadingText: "正在启动 QuickJS + WebGL 沙箱…",
    demos: [
      {
        id: "galaxy-forge",
        label: "星系锻造炉 3D",
        prompt: "用 10 万颗可交互粒子模拟星系演化，支持大爆炸、超新星、星团与坍缩切换。",
        hint: "拖动旋转视角、悬停推开星辰、点击释放星环冲击波。",
        theme: "dark",
        height: 648,
      },
      {
        id: "data-city",
        label: "区域销售之城 3D",
        prompt: "把跨年度区域销售数据变成水上 3D 夜景城市，点击每栋楼查看精确营收。",
        hint: "切换 2024–2026 年份实时变形，点击任意楼宇查看该区销售额。",
        theme: "dark",
        height: 600,
      },
      {
        id: "orbits",
        label: "行星轨道 3D",
        prompt: "生成一个支持自由旋转镜头和实时调速的 3D 行星公转物理模拟。",
        hint: "拖动 3D 镜头并调节公转速度参数。",
        theme: "dark",
        height: 540,
      },
      {
        id: "seed-hill",
        label: "种子山丘 3D",
        prompt: "生成一款带卡通渲染与交互控制的轻量 3D 小游戏。",
        hint: "在 QuickJS 沙箱中实时驱动的风格化 3D 世界。",
        theme: "light",
        height: 560,
      },
      {
        id: "budget",
        label: "预算分配器",
        prompt: "生成一个带实时滑块与宿主二次确认机制的 8,000 元预算分配小工具。",
        hint: "拖动分配滑块并点击应用，体验宿主安全确认流。",
        theme: "light",
        height: 460,
      },
    ],
  },
  gallery: {
    heading: "真实 Agent 回答，每个控件都能直接点。",
    lead: "下方每张卡片都由 LittlePress 真实编译产物在你的浏览器中现场渲染。点击按钮、切换标签页或提交表单，观察结构化操作如何回传给 Agent。",
    filtersAria: "按场景筛选真实用例",
    categories: {
      all: "全部场景",
      analytics: "数据分析",
      operations: "审批与运维",
      booking: "出行与预订",
      forms: "交互表单",
    },
  },
  surfaces: {
    heading: "四种交互形态，一套开源底座。",
    lead: "LittlePress 1.0 / 1.1 采用 Apache-2.0 协议开源，不绑定特定模型，可直接接入你现有的 Agent 工程栈。",
    items: [
      {
        id: "lp-mdx",
        name: "LP-MDX",
        summary: "受限 MDX 语法，让模型回复一边流式输出、一边实时编译为图表、表单、地图、Widget 与 Aegis 区块。",
      },
      {
        id: "widget",
        name: "Widget",
        summary: "基于工具返回数据生成的交互式卡片，既可独立展示，也能自然嵌入任意对话回答。",
      },
      {
        id: "aegis",
        name: "Aegis",
        summary: "内置 QuickJS 与 WebGL 的隔离沙箱，让模型现写的小应用安全运行而不触碰宿主权限。",
      },
      {
        id: "report",
        name: "Report",
        summary: "面向深度分析的多章节结构化报告，自带目录导航、交互图表与数据溯源视图。",
      },
    ],
  },
  quickStart: {
    heading: "一键在本地跑起 Playground。",
    lead: "无需配置模型 API Key 或数据库，即可在本地浏览器直接体验 46 个真实 Widget 样本、LP-MDX 流式编译、Report 报告与 Aegis 沙箱。",
    copyBtn: "复制命令",
    copiedBtn: "已复制",
    note: "环境要求：Node.js 24、pnpm 11.22、uv 与 Python 3.13。需要实时调用模型生成时，在 .env 填入任意 OpenAI 兼容接口即可。",
    integrationsHeading: "与现有 Agent 框架及工具集成",
    integrations: [
      {
        name: "DeepSeek Harness",
        summary: "安装 LittlePress 插件，让 DeepSeek Harness 的模型回答直接呈现可交互控件与迷你应用。",
        cta: "查看接入说明",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#deepseek-harness`,
      },
      {
        name: "LangChain & LangGraph",
        summary: "将 Python Answer 节点接入 LangGraph 工作流，并通过 HostBridge 校验与路由用户操作。",
        cta: "查看 LangGraph 示例",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#langgraph-demo`,
      },
      {
        name: "Google ADK",
        summary: "为 ADK Agent 挂上 Python 回答回调，把它的回答以可交互界面流式呈现在你的应用中。",
        cta: "查看 ADK 示例",
        href: `${GITHUB_REPO}/blob/main/integrations/README.md#google-adk-demo`,
      },
      {
        name: "Web + Python 全栈示例",
        summary: "支持 Docker 自托管生成服务，或直接基于已发布包运行完整的 Web + Python 端到端示例。",
        cta: "打开全栈示例",
        href: `${GITHUB_REPO}/blob/main/integrations/examples/web-python-service/README.md`,
      },
    ],
    sdkLine: "官方客户端 SDK 已覆盖 Web（npm）、Python（PyPI）、Android / Compose Multiplatform（Maven Central）与 Swift（SPM）。",
    releasesLinkText: "查看 GitHub Releases",
  },
  actionToast: {
    title: "操作已回传给 Agent",
    dismiss: "关闭",
  },
  footer: {
    license: "Apache License 2.0",
    maintainedBy: "© BinaryTape",
    github: "GitHub",
    releases: "Releases",
  },
};

export function homeCopy(lang: string): { language: HomeLanguage; copy: HomeCopy } {
  if (lang.startsWith("zh")) {
    return { language: "zh", copy: zh };
  }
  return { language: "en", copy: en };
}
