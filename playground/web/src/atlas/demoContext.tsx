import { ArrowRight, ChevronLeft, Ellipsis, Sparkles, Star, X } from "lucide-react";
import type { ReactNode } from "react";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * A line in both preview languages, marked up as `<en>…</en><zh>…</zh>` the way component demos
 * mark their text; demo.css shows one of them, following `data-lang` on the preview. (React has
 * no element for these tag names, so the pair is written as HTML inside a `display: contents` span.)
 */
function L({ en, zh }: { en: string; zh: string }) {
  return <span style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: `<en>${escapeHtml(en)}</en><zh>${escapeHtml(zh)}</zh>` }} />;
}

type DemoContext = { nav: ReactNode; top: ReactNode; bottom: ReactNode };

/**
 * Made-up app content around a demo on the device page, faded so the demo stands out. Which
 * one depends on the component's scenario cluster.
 */
const CONTEXTS: Record<string, DemoContext> = {
  editorial: {
    nav: <L en="The Long Read" zh="深读" />,
    top: <>
      <div className="lp-kicker"><L en="The Long Read · Issue 07" zh="深读 · 第 07 期" /></div>
      <div className="lp-title" style={{ marginTop: 8 }}><L en="The Quiet Rise of the Waiting List" zh="等待名单的安静崛起" /></div>
      <div className="lp-meta" style={{ marginTop: 8 }}>BY LITTLEPRESS EDITORIAL · <L en="12 MIN READ" zh="12 分钟" /></div>
      <p className="lp-body" style={{ marginTop: 12 }}><L en="Nobody queues for three years to buy a commodity. Yet every spring, in a quiet showroom outside Modena, several thousand people do exactly that." zh="没有人会为一件普通商品排队三年。然而每年春天,在摩德纳郊外一间安静的展厅里,几千个人恰恰在做这件事。" /></p>
    </>,
    bottom: <>
      <p className="lp-body"><L en="Allocation goes to loyalty, and loyalty is measured in years. The house keeps supply flat by design — demand is not managed; it is manufactured." zh="配额给忠诚,而忠诚以年计。品牌刻意让供给保持水平——需求不是被管理的,是被制造的。" /></p>
      <hr className="lp-rule" style={{ margin: "14px 0" }} />
      <div className="lp-row"><div className="lp-thumb ph-c" style={{ width: 44, height: 44 }} /><div style={{ minWidth: 0 }}><div className="lp-label-large"><L en="The Refusal Economy" zh="拒绝经济学" /></div><div className="lp-meta" style={{ marginTop: 4 }}><L en="RELATED · 8 MIN" zh="相关阅读 · 8 分钟" /></div></div></div>
    </>,
  },
  data: {
    nav: <L en="The Coffee Index" zh="咖啡指数" />,
    top: <>
      <div className="lp-kicker"><L en="Data Story · No.03" zh="数据故事 · 第 03 期" /></div>
      <div className="lp-title" style={{ marginTop: 8 }}><L en="The Coffee Index: six charts, one verdict" zh="咖啡指数,六张图一个判断" /></div>
      <p className="lp-body" style={{ marginTop: 10 }}><L en={"Nearly every point of the index gain comes from \"cheaper\", not \"finer\". The charts below are the evidence."} zh="指数上涨的每一分,几乎都来自「更便宜」而不是「更高级」。下面这组数据是判断的证据。" /></p>
    </>,
    bottom: <>
      <div className="lp-caption" style={{ marginTop: 4 }}><L en="FIG. 04 · SUPPLY-SIDE BASIS · 2026.07" zh="图 04 · 供给侧口径 · 2026.07" /></div>
      <div className="lp-heading" style={{ marginTop: 16 }}><L en="Next signal: store density" zh="下一个信号:门店密度" /></div>
      <p className="lp-body" style={{ marginTop: 8 }}><L en="Stores per 10k residents doubled in two years in tier-1 cities, while the average ticket fell…" zh="一线城市每万人门店数在过去两年翻了一倍,而客单价同期下跌了……" /></p>
    </>,
  },
  campaign: {
    nav: <L en="Solara+ · Summer" zh="Solara+ · 夏季" />,
    top: <>
      <div className="lp-progress" style={{ marginBottom: 14 }}><span className="on" /><span className="on" /><span /><span /></div>
      <span className="lp-pill solid"><Sparkles size={12} strokeWidth={1.5} className="lp-icon" aria-hidden="true" /><L en="NEW · SUMMER DROP" zh="新 · 夏季企划" /></span>
      <div className="lp-title-large" style={{ marginTop: 12 }}><L en="Double points. All July." zh="双倍积分,整个七月。" /></div>
      <p className="lp-dek" style={{ marginTop: 8 }}><L en="Solara+ members earn 2× on every single order this month." zh="本月 Solara+ 会员每一单都赚双倍积分。" /></p>
    </>,
    bottom: <>
      <div className="lp-sticky-cta" style={{ marginTop: 18 }}><div><b className="lp-heading"><L en="Free" zh="免费" /></b> <span className="lp-caption" style={{ textDecoration: "underline" }}><L en="terms" zh="条款" /></span></div><span className="lp-btn accent" style={{ marginLeft: "auto" }}><L en="Join Solara+" zh="加入 Solara+" /></span></div>
      <div className="lp-caption" style={{ textAlign: "center", marginTop: 8 }}><L en="By tapping Join you agree to the Program Terms." zh="点按「加入」即表示同意会员计划条款。" /></div>
    </>,
  },
  social: {
    nav: <L en="Community Night No.4" zh="社区之夜 No.4" />,
    top: <>
      <div className="lp-kicker"><L en="Community Night" zh="社区之夜" /></div>
      <div className="lp-title" style={{ marginTop: 8 }}><L en="Espresso v. Filter · Pick-a-side Night" zh="Espresso v. Filter · 站队之夜" /></div>
      <p className="lp-body" style={{ marginTop: 10 }}><L en="One night, two faiths in a cup. Cast your vote and defend your side — the score freezes at 20:00 nightly." zh="一晚,两种信仰。投下你的一票,为你的阵营应援——比分每晚 20:00 冻结存档。" /></p>
    </>,
    bottom: <>
      <div className="lp-row" style={{ marginTop: 14 }}><span className="lp-avatar" style={{ background: "#f3d9c4", color: "#5a3d1e" }}><L en="K" zh="小" /></span><div style={{ minWidth: 0 }}><div className="lp-label-large"><L en="Kenji T." zh="小屏幕爱好者" /> <span className="lp-caption">· 2d</span></div><p className="lp-body-small" style={{ marginTop: 3 }}><L en="First time I've seen people take sides this seriously." zh="第一次觉得站队站得这么认真。" /></p></div></div>
      <div className="lp-input" style={{ marginTop: 12 }}><L en="Share your take…" zh="写下你的看法…" /> <span style={{ marginLeft: "auto", color: "var(--accent)", fontWeight: 700 }}><L en="Post" zh="发布" /></span></div>
    </>,
  },
  commerce: {
    nav: <L en="Picked for you" zh="编辑选物" />,
    top: <>
      <div className="lp-kicker default"><L en="Editor's Market" zh="编辑部小市集" /></div>
      <div className="lp-title" style={{ marginTop: 8 }}><L en="This week's picks" zh="本周编辑选物" /></div>
      <p className="lp-body" style={{ marginTop: 8 }}><L en="Three small things in the spirit of this issue — all actually used by the desk." zh="和本期内容气质一致的三件小东西,都经过编辑部实际使用。" /></p>
    </>,
    bottom: <>
      <div className="lp-row" style={{ marginTop: 14 }}><div className="lp-thumb ph-d" style={{ width: 44, height: 44 }} /><div style={{ minWidth: 0 }}><div className="lp-label-large">Field Notes 07</div><div className="lp-meta lp-icon-label" style={{ marginTop: 4 }}><Star size={11} className="lp-icon lp-icon-fill" aria-hidden="true" /><span>4.9 (312) · $12</span></div></div><span className="lp-meta" style={{ marginLeft: "auto" }}><ArrowRight size={14} strokeWidth={1.5} className="lp-icon" aria-hidden="true" /></span></div>
      <div className="lp-caption" style={{ marginTop: 12 }}><L en="Prices and stock as shown at checkout · Ad content produced independently of the editorial desk" zh="价格与库存以下单页为准 · 广告内容独立于编辑部制作" /></div>
    </>,
  },
};

const CONTEXT_BY_CLUSTER: Record<string, string> = { meta: "editorial", a: "editorial", b: "data", c: "campaign", d: "social", e: "commerce" };

export function demoContext(cluster: string | undefined): DemoContext {
  return CONTEXTS[CONTEXT_BY_CLUSTER[cluster ?? "meta"]] ?? CONTEXTS.editorial;
}

/** The app's top bar: back, the page title, more. */
export function AppNavbar({ title }: { title: ReactNode }) {
  return (
    <div className="app-navbar">
      <span className="nav-action nav-back"><ChevronLeft size={24} strokeWidth={1.5} className="lp-icon" aria-hidden="true" /></span>
      <span className="nav-title">{title}</span>
      <span className="nav-action nav-more"><Ellipsis size={24} strokeWidth={1.5} className="lp-icon" aria-hidden="true" /></span>
    </div>
  );
}

export function ModalClose() {
  return <i><X size={16} strokeWidth={1.5} className="lp-icon" aria-hidden="true" /></i>;
}
