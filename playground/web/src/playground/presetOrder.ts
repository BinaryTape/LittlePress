/**
 * The order the preset lists show their presets in (decided 2026-10-27): the results that use
 * the most components and read most like an interface come first, with "Several account issues"
 * (tabs for bill, data and coupon; confirmed, pending and actionable items apart) as the
 * reference. Component counts were the basis; the order itself was read and written by hand.
 *
 * This is the Playground's own display order. The bake scripts and `scenarios.py` keep theirs,
 * so tests that pick scenarios by position there are unaffected. Every catalog scenario must be
 * listed here (a test checks both catalogs); one that is not still shows, after the listed ones.
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */

export const widgetPresetOrder: readonly string[] = [
  // The first rows each organise information a different way (decided 2026-10-27/28): tabs,
  // photo rows, a form, headline numbers, a table, a pie, a photo gallery, progress, a radar,
  // steps, a quadrant, figures with a list; the two photo comparisons are not side by side.
  "support-multi-issue",
  "hotels-with-photos",
  "workshop-registration",
  "flight-status",
  "pricing-comparison",
  "refund-reason-mix",
  "restaurant-with-photos",
  "export-progress",
  "vendor-fit-profile",
  "package-tracking",
  "backlog-effort-impact",
  "support-device-compatibility",
  "headphones-with-photos",
  "campaign-channel-compare",
  "metered-cost-rings",
  "model-comparison",
  "knowledge-troubleshooting",
  "retention-trend",
  "revenue-snapshot",
  "purchase-review",
  "production-approval",
  "spend-breakdown",
  "support-backlog-mix",
  "incident-status",
  "support-channel-trend",
  "onboarding-progress",
  "knowledge-document-search",
  "profile-form-handoff",
  "knowledge-uncertain-answer",
  "sourced-answer",
  "plan-recommendation",
  "hotel-results",
  "conditional-form-handoff",
  "medical-appointment",
  "task-queue",
  "knowledge-policy-answer",
  "support-case-follow-up",
  "restaurant-booking",
  "meeting-slot-handoff",
  "quick-feedback",
  "multi-select-handoff",
  "meeting-brief",
  "support-shared-fault-complaint",
  "knowledge-migration-synthesis",
  "support-return-exception",
  "interactive-quote",
];

export const reportPresetOrder: readonly string[] = [
  // Both languages now have saved results, so the richer visual example leads again.
  "field-ops-1",
  "marketing-profit-conflict",
  "reference-marketing-daily",
  "portfolio-2",
  "engineering-2",
  "fpa-3",
  "permits-1",
  "permits-3",
  "field-ops-2",
  "portfolio-1",
  "portfolio-3",
  "engineering-1",
  "fpa-1",
  "fpa-2",
  "permits-2",
  "field-ops-3",
  "engineering-3",
];

/** `items` in the order of `order` by their id; ids not in `order` follow, in their own order. */
export function inPresetOrder<T>(items: readonly T[], order: readonly string[], idOf: (item: T) => string): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return items
    .map((item, index) => ({ item, index, rank: rank.get(idOf(item)) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}
