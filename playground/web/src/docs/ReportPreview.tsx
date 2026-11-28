/*
 * The quickstart's picture of the weekly report a reader would see. It is drawn here from the
 * quickstart's numbers, not generated: the Report API it documents is not built yet, and the
 * caption says so. Change rates are worked out from the quickstart's request.
 */

const stores = [
  { name: ["Downtown", "人民广场店"], sales: "58,200", last: "51,000", change: "+14.1%" },
  { name: ["Riverside", "静安寺店"], sales: "46,900", last: "44,100", change: "+6.3%" },
  { name: ["Station Square", "徐家汇店"], sales: "27,500", last: "24,900", change: "+10.4%" },
] as const;

function Computed({ children }: { children: string }) {
  return <span className="underline decoration-dotted underline-offset-4">{children}</span>;
}

export function ReportPreview({ lang }: { lang: string }) {
  const zh = lang.startsWith("zh");
  const t = (english: string, chinese: string) => (zh ? chinese : english);
  const money = (value: string) => (zh ? `${value} 元` : `$${value}`);
  const metrics = [
    { label: t("Sales", "销售额"), value: money("132,600"), change: "+10.5%", tone: "text-ok" },
    { label: t("Gross profit", "毛利"), value: money("41,800"), change: "−8.3%", tone: "text-error" },
    { label: t("Ad spend", "广告费"), value: money("9,600"), change: "+84.6%", tone: "text-muted-foreground" },
  ];
  return (
    <figure className="my-8">
      <div className="grid gap-5 rounded-xl border border-border bg-paper p-6 text-ink shadow-float phone:p-4">
        <p className="text-lg font-semibold tracking-tight">{t("Three-shop weekly report: sales up, gross profit down", "三家门店周报：销售额涨了，毛利降了")}</p>

        {/* Shown near the title, as the design asks (report.issues). */}
        <section className="grid gap-3">
          <p className="text-sm font-semibold">{t("Needs review", "需要核实")}</p>
          <ul className="grid list-disc gap-2 rounded-lg border border-warning-border bg-warning-surface py-3 pr-3 pl-7 text-sm leading-relaxed">
            <li>{t(
              "Gross profit and ad spend are not broken down by shop, so it is not possible to tell which shop the drop in gross profit came from.",
              "没有按门店拆分的毛利和广告费，无法判断毛利下降来自哪家店。",
            )}</li>
            <li>{t(
              "Ad spend rose, but the data does not show that it caused the drop in gross profit. It is listed as a factor to verify.",
              "广告费涨了，但现有数据不能说明它导致了毛利下降，列为待核实的因素。",
            )}</li>
          </ul>
        </section>

        <section className="grid gap-3">
          <p className="text-sm font-semibold">{t("Summary", "结论")}</p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t(
              "The three shops sold $132,600 this week, up from $120,000 last week; gross profit was $41,800, down from $45,600. Ad spend went up, but the data does not show whether it caused the drop in gross profit.",
              "本周三家店销售额合计 132,600 元，高于上周的 120,000 元；毛利 41,800 元，低于上周的 45,600 元。广告费比上周多，但现有数据不能说明它和毛利下降有关。",
            )}
          </p>
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border bg-border phone:grid-cols-1">
            {metrics.map((metric) => (
              <div key={metric.label} className="grid gap-1 bg-paper p-3">
                <span className="text-xs text-muted-foreground">{metric.label}</span>
                <span className="text-lg font-semibold tabular-nums">{metric.value}</span>
                <span className={`text-xs tabular-nums ${metric.tone}`}>
                  <Computed>{metric.change}</Computed> {t("vs last week", "比上周")}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="grid gap-3">
          <p className="text-sm font-semibold">{t("Sales and orders", "销售额和订单")}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">{t("Shop", "门店")}</th>
                  <th className="py-2 pr-3 text-right font-medium">{t("This week", "本周")}</th>
                  <th className="py-2 pr-3 text-right font-medium">{t("Last week", "上周")}</th>
                  <th className="py-2 text-right font-medium">{t("Change", "变化")}</th>
                </tr>
              </thead>
              <tbody>
                {stores.map((store) => (
                  <tr key={store.name[0]} className="border-b border-border last:border-0">
                    <td className="py-2 pr-3">{t(store.name[0], store.name[1])}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(store.sales)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-muted-foreground">{money(store.last)}</td>
                    <td className="py-2 text-right tabular-nums"><Computed>{store.change}</Computed></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <p className="text-xs text-muted-foreground">
          {t(
            "Numbers with a dotted underline are calculated by LittlePress: (this week − last week) ÷ last week.",
            "带虚线下划线的数由 LittlePress 计算：(本期 − 基期) ÷ 基期。",
          )}
        </p>
      </div>
      <figcaption className="mt-3 text-xs text-muted-foreground">
        {t("Illustration drawn from the design. It is not a generated report.", "示意图：按设计画出的效果，不是真实生成的报告。")}
      </figcaption>
    </figure>
  );
}
