import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { CELL_TONES, cellText, cellTone, columnAlignment, columnUnit, numericColumns } from "../src/core/components/comparisonTable.ts";

import {
  MAX_LABEL_LINES,
  MAX_SERIES,
  SCATTER_LABEL_LIMIT,
  SCATTER_MARKS,
  SCATTER_MARK_PATHS,
  SCATTER_MAX_MAGNITUDE,
  SERIES_DASH,
  areaBands,
  areaChartModel,
  axisPercent,
  barChartModel,
  barRows,
  chartTable,
  edgeTicks,
  endpointSeries,
  formatChartNumber,
  labelLines,
  lineChartModel,
  linePaths,
  orderedTone,
  pieSlices,
  radarGrid,
  radarValueColumn,
  radarLayout,
  radarPoints,
  radialTracks,
  readScatterChart,
  readSeriesChart,
  roundedBarEnd,
  rowLabelLayout,
  scatterLabels,
  scatterMark,
  scatterPoints,
  scatterTable,
  scatterXTicks,
  showsLegend,
  showsPointMarkers,
  showsValueAxis,
  showsValueLabels,
  valueAxis,
  widestValueLabel,
} from "../src/core/components/seriesCharts.ts";

const GROUPED = { variant: "grouped", horizontal: false, named: true };
const HORIZONTAL = { variant: "grouped", horizontal: true, named: true };
const STACKED = { variant: "stacked", horizontal: false, named: true };

const traffic = [
  { month: "2026-04", web: 1820, app: 910 },
  { month: "2026-05", web: 2010, app: 1180 },
  { month: "2026-06", web: 1970, app: 1440 },
];

const options = { labelField: "month", seriesFields: ["web", "app"], seriesLabels: ["Web", "App"] };

function eightRowsFourSeries() {
  return Array.from({ length: 8 }, (_value, index) => ({
    quarter: `Q${index + 1}`,
    north: 100 + index,
    south: 80 + index,
    east: 60 + index,
    west: 40 + index,
  }));
}

test("the legend reads the author's series names, and falls back to field names", () => {
  const named = readSeriesChart(traffic, options);
  assert.deepEqual(named.series.map((entry) => entry.label), ["Web", "App"]);
  assert.deepEqual(named.series.map((entry) => entry.field), ["web", "app"]);

  // A partial list would rename the wrong series, so it is ignored entirely.
  const partial = readSeriesChart(traffic, { ...options, seriesLabels: ["Web"] });
  assert.deepEqual(partial.series.map((entry) => entry.label), ["web", "app"]);

});

test("a chart without seriesFields is invalid, so the catalog fallback runs instead of a guess", () => {
  // JSON object key order is not reliable: Object.keys moves integer-like keys such as
  // years first, Swift loses the order, and jsonb storage reorders it. Working the series
  // out from the rows would draw them in a different order on each client (2026-09-24).
  assert.equal(readSeriesChart(traffic, { labelField: "month" }), null);
  assert.equal(readSeriesChart(traffic, { labelField: "month", seriesFields: [] }), null);
  assert.equal(readSeriesChart(traffic, { labelField: "month", seriesFields: null }), null);
  assert.equal(readSeriesChart(traffic, { labelField: "month", seriesFields: [""] }), null);
  const years = JSON.parse(`[
    {"label": "Jan", "zeta": 1, "2025": 4, "alpha": 2},
    {"label": "Feb", "alpha": 1, "2024": 3, "zeta": 2}
  ]`);
  assert.equal(readSeriesChart(years, { labelField: "label" }), null);
  // Named fields are drawn exactly in the order written, whatever order the rows use.
  const named = readSeriesChart(years, { labelField: "label", seriesFields: ["alpha", "2024", "zeta"] });
  assert.deepEqual(named.series.map((entry) => entry.field), ["alpha", "2024", "zeta"]);
});

test("the hidden table repeats every bound value, with the unit in the header", () => {
  const model = readSeriesChart(traffic, options);
  const table = chartTable(model, "visits");
  assert.deepEqual(table.columns, ["", "Web (visits)", "App (visits)"]);
  assert.deepEqual(table.rows, [
    { label: "2026-04", cells: ["1,820", "910"] },
    { label: "2026-05", cells: ["2,010", "1,180"] },
    { label: "2026-06", cells: ["1,970", "1,440"] },
  ]);
  // The unit rides in the header; values stay bare numbers.
  for (const row of table.rows) {
    for (const cell of row.cells) assert.doesNotMatch(cell, /visits/);
  }
});

test("a row with no number reads as a gap in the table and breaks the line", () => {
  const gapped = [traffic[0], { month: "2026-05", web: 2010 }, traffic[2]];
  const model = readSeriesChart(gapped, options);
  assert.deepEqual(chartTable(model, null).rows[1].cells, ["2,010", "—"]);

  const [, appLine] = linePaths(model, { x: 0, y: 0, width: 300, height: 100 });
  assert.equal(appLine.points.length, 2);
  // Two move commands means the stroke restarts instead of bridging the gap.
  assert.equal(appLine.path.match(/M/g).length, 2);
});

test("stacked and grouped bars differ in geometry and in the axis they are measured against", () => {
  const model = readSeriesChart(traffic, options);
  const grouped = barRows(model, "grouped");
  const stackedModel = barChartModel(model, "stacked");
  const stacked = barRows(stackedModel, "stacked");

  // Grouped bars all start at the zero line; stacked ones sit on the series below.
  assert.deepEqual(grouped[0].segments.map((segment) => segment.startPercent), [0, 0]);
  assert.equal(stacked[0].segments[0].startPercent, 0);
  assert.ok(stacked[0].segments[1].startPercent > 0);
  assert.notDeepEqual(
    grouped[0].segments.map((segment) => segment.sizePercent),
    stacked[0].segments.map((segment) => segment.sizePercent),
  );

  // The stacked axis covers row totals, so the tallest stack still fits.
  assert.equal(barChartModel(model, "grouped").max, model.max);
  assert.ok(stackedModel.max >= 1820 + 910);
  const tallest = Math.max(...stacked.map((row) => row.segments.reduce((sum, segment) => sum + segment.sizePercent, 0)));
  assert.ok(tallest <= 100.0001, `stacked rows must stay inside the plot, saw ${tallest}`);
});

test("the horizontal scale labels the ends, and a middle tick only when there is one", () => {
  const even = readSeriesChart(traffic, options);
  assert.deepEqual(even.ticks, [0, 1000, 2000, 3000]);
  assert.deepEqual(edgeTicks(even), [0, 3000]);

  const odd = { labels: [], series: [], min: 0, max: 80, ticks: [0, 20, 40, 60, 80] };
  assert.deepEqual(edgeTicks(odd), [0, 40, 80]);
});

test("the value axis rounds outwards and always contains zero", () => {
  assert.deepEqual(valueAxis([1820, 910, 2010]), { min: 0, max: 3000, ticks: [0, 1000, 2000, 3000] });
  const negative = valueAxis([-12, 30]);
  assert.ok(negative.min < 0 && negative.max > 0);
  assert.ok(negative.ticks.includes(0));
  // A flat series still produces a drawable axis instead of dividing by zero.
  assert.deepEqual(valueAxis([5, 5]).ticks.length >= 2, true);
});

test("nothing is truncated at the declared row and series limits", () => {
  const rows = eightRowsFourSeries();
  const model = readSeriesChart(rows, {
    labelField: "quarter",
    seriesFields: ["north", "south", "east", "west"],
    seriesLabels: ["North", "South", "East", "West"],
  });
  assert.equal(model.labels.length, 8);
  assert.equal(model.series.length, 4);
  for (const variant of ["grouped", "stacked"]) {
    const bars = barRows(barChartModel(model, variant), variant);
    assert.equal(bars.length, 8);
    for (const row of bars) assert.equal(row.segments.length, 4);
  }
  assert.equal(chartTable(model, null).rows.length, 8);

  const twelve = Array.from({ length: 12 }, (_value, index) => ({ label: `P${index + 1}`, a: index, b: 12 - index }));
  const line = readSeriesChart(twelve, { seriesFields: ["a", "b"] });
  assert.equal(line.labels.length, 12);
  for (const series of linePaths(line, { x: 0, y: 0, width: 300, height: 100 })) {
    assert.equal(series.points.length, 12);
  }
  // Only the declared maximum number of series is drawn; the compiler rejects more upstream.
  assert.equal(MAX_SERIES, 4);
  const fiveFields = readSeriesChart([{ a: 1, b: 2, c: 3, d: 4, e: 5 }, { a: 2, b: 3, c: 4, d: 5, e: 6 }], {
    seriesFields: ["a", "b", "c", "d", "e"],
  });
  assert.equal(fiveFields.series.length, 4);
});

test("empty or unusable rows produce no chart, so the catalog fallback runs", () => {
  assert.equal(readSeriesChart([]), null);
  assert.equal(readSeriesChart([{ label: "a" }, { label: "b" }]), null);
  assert.equal(readSeriesChart(["not a row", 7, null]), null);
  assert.equal(readSeriesChart(traffic, { ...options, seriesFields: ["missing"] }), null);
  // A field that exists but never carries a number is the same case.
  assert.equal(readSeriesChart([{ label: "a", web: "1820" }], { seriesFields: ["web"] }), null);
});

test("bars carry their own value whenever the labels fit, and an axis only when they do not", () => {
  const two = readSeriesChart(traffic, options);
  // Three rows of two bars is what a 390px card fits; a horizontal row always fits.
  assert.equal(showsValueLabels(two, GROUPED), true);
  assert.equal(showsValueAxis(two, GROUPED), false);
  assert.equal(showsValueLabels(two, HORIZONTAL), true);
  // A stacked segment ends on a running total the renderer must not compute.
  assert.equal(showsValueLabels(two, STACKED), false);
  assert.equal(showsValueAxis(two, STACKED), true);

  const dense = readSeriesChart(eightRowsFourSeries(), {
    labelField: "quarter",
    seriesFields: ["north", "south", "east", "west"],
  });
  assert.equal(showsValueLabels(dense, GROUPED), false);
  assert.equal(showsValueAxis(dense, GROUPED), true);
  assert.equal(showsValueLabels(dense, HORIZONTAL), true);
});

test("row labels follow their own text, not the number of categories", () => {
  // Six short weeks fit side by side; five channel names do not, and one of
  // them broke mid-word ("REFERR/AL") while the rule counted categories.
  assert.equal(rowLabelLayout(["W1", "W2", "W3", "W4", "W5", "W6"]), "flat");
  assert.equal(rowLabelLayout(["2026-04", "2026-05", "2026-06"]), "flat");
  // Two lines each, both centred under the bars they name.
  assert.equal(rowLabelLayout(["Paid search", "Social ads", "Email", "Direct"]), "wrapped");
  assert.equal(rowLabelLayout(["Paid search", "Social", "Email"]), "wrapped");
  // A full-width character takes its own em, so CJK reaches the limit sooner; it
  // writes no spaces, so the second line comes from a break between characters.
  assert.equal(rowLabelLayout(["付费搜索渠道", "自然搜索渠道", "社交媒体渠道", "推荐渠道", "邮件渠道"]), "wrapped");
  // One word wider than its own column can only be drawn sideways: wrapping it
  // would mean breaking inside the word, and cutting it is never allowed.
  // "REFERRAL" is 8 characters in a 54px column at five categories, and eight
  // quarters leave 33px a column, which "2025" alone overruns.
  assert.equal(rowLabelLayout(["Paid search", "Organic", "Social", "Referral", "Email"]), "horizontal");
  assert.equal(rowLabelLayout(["2025 Q1", "2025 Q2", "2025 Q3", "2025 Q4", "2026 Q1", "2026 Q2", "2026 Q3", "2026 Q4"]), "horizontal");
  assert.equal(rowLabelLayout(Array.from({ length: 8 }, (_v, i) => `International ${i + 1}`)), "horizontal");
  assert.equal(rowLabelLayout([]), "flat");
});

test("a wrapped label breaks at spaces and between CJK characters, never inside a word", () => {
  assert.equal(MAX_LABEL_LINES, 2);
  // Five categories in the narrowest card give each label a 54px column.
  assert.deepEqual(labelLines("Paid search", 54), ["Paid", "search"]);
  assert.deepEqual(labelLines("Organic", 54), null);
  // CJK writes no spaces, so the break falls between two characters, and the
  // line is filled greedily the way a renderer fills it.
  assert.deepEqual(labelLines("付费搜索渠道", 54), ["付费搜索", "渠道"]);
  assert.deepEqual(labelLines("推荐渠道", 54), ["推荐渠道"]);
  // A run wider than the column is what turns the chart sideways; it is never
  // broken and never cut.
  assert.equal(labelLines("International", 54), null);
  assert.deepEqual(labelLines("", 54), [""]);
  // A wider column keeps the label on one line.
  assert.deepEqual(labelLines("Paid search", 120), ["Paid search"]);
});

test("one unnamed series draws with no legend, direct labels and no axis", () => {
  const one = readSeriesChart(traffic, { labelField: "month", seriesFields: ["web"] });
  assert.equal(one.series.length, 1);
  // series-1 is the pack accent, so one series draws in the accent colour.
  assert.equal(one.series[0].index, 0);
  assert.equal(showsLegend(one, false), false);
  assert.equal(showsValueLabels(one, { variant: "grouped", horizontal: true, named: false }), true);
  assert.equal(showsValueAxis(one, { variant: "grouped", horizontal: true, named: false }), false);
  assert.equal(showsValueLabels(one, { variant: "grouped", horizontal: false, named: false }), true);

  // Naming the one series is an explicit request for a legend.
  const named = readSeriesChart(traffic, { labelField: "month", seriesFields: ["web"], seriesLabels: ["Web"] });
  assert.equal(showsLegend(named, true), true);
  assert.equal(showsLegend(readSeriesChart(traffic, options), true), true);
});

test("a line labels its endpoints per series until the labels would collide", () => {
  const two = readSeriesChart(traffic, options);
  assert.deepEqual(endpointSeries(two).map((entry) => entry.field), ["web", "app"]);
  const three = readSeriesChart(
    [{ label: "a", x: 1, y: 2, z: 3 }, { label: "b", x: 2, y: 3, z: 4 }],
    { seriesFields: ["x", "y", "z"] },
  );
  assert.deepEqual(endpointSeries(three).map((entry) => entry.field), ["x"]);
});

test("a line fills the plot between its own extremes", () => {
  const model = readSeriesChart(traffic, options);
  const line = lineChartModel(model);
  // The bar axis is pinned to zero; the line axis is not, so the shape stays readable.
  assert.equal(model.min, 0);
  assert.ok(line.min > 0);
  assert.ok(line.max >= 2010);
});

test("every series has its own dash pattern so a line is identifiable without colour", () => {
  assert.equal(SERIES_DASH.length, MAX_SERIES);
  assert.equal(new Set(SERIES_DASH).size, MAX_SERIES);
});

/* --------------------------------- areas, slices, rings and scatter (S44-S46) */

const PLOT = { x: 18, y: 18, width: 284, height: 84 };

const backlog = [
  { day: "09-14", low: 26, medium: 12, high: 4 },
  { day: "09-15", low: 28, medium: 14, high: 5 },
  { day: "09-16", low: 31, medium: 13, high: 4 },
];
const backlogOptions = { labelField: "day", seriesFields: ["low", "medium", "high"] };

test("a stacked area is measured against row totals and sits flat on the baseline", () => {
  const base = readSeriesChart(backlog, backlogOptions);
  const stacked = areaChartModel(base, "stacked");
  assert.ok(stacked.max >= 26 + 12 + 4);
  // An overlay shares the plain axis, so two bands can be compared directly.
  assert.equal(areaChartModel(base, "overlay").max, base.max);

  const bands = areaBands(stacked, "stacked", PLOT);
  assert.equal(bands.length, 3);
  const baseline = PLOT.y + PLOT.height;
  // The first band closes on the baseline; the ones above close on the band below.
  assert.match(bands[0].areas[0], new RegExp(`L18.00 ${baseline.toFixed(2)}`));
  assert.ok(bands[1].points.every((point, index) => point.y < bands[0].points[index].y));
  for (const band of bands) {
    assert.equal(band.areas.length, 1);
    assert.equal(band.lines.length, 1);
    assert.equal(band.points.length, 3);
    // The filled shape ends on Z and the top edge does not: they are the same run.
    assert.match(band.areas[0], /Z$/);
    assert.doesNotMatch(band.lines[0], /Z/);
  }
});

test("an area breaks at a row with no number instead of dropping to zero", () => {
  const gapped = [
    ...backlog,
    { day: "09-17", medium: 15, high: 6 },
    { day: "09-18", low: 34, medium: 17, high: 5 },
    { day: "09-19", low: 33, medium: 16, high: 4 },
  ];
  const [low] = areaBands(readSeriesChart(gapped, backlogOptions), "overlay", PLOT);
  // Two shapes with a hole between them: the gap is a gap, not a dip to the baseline.
  assert.equal(low.areas.length, 2);
  assert.equal(low.points.length, 5);
  // A run of one point is no shape at all, so it is not filled either.
  const lone = areaBands(
    readSeriesChart([backlog[0], { day: "09-15" }, backlog[2]], backlogOptions),
    "overlay",
    PLOT,
  );
  assert.deepEqual(lone[0].areas, []);
});

const refunds = [
  { reason: "Arrived damaged", requests: 186 },
  { reason: "Wrong size", requests: 142 },
  { reason: "Late delivery", requests: 97 },
];

test("slices keep the order they arrived in and carry their own bound value", () => {
  const model = readSeriesChart(refunds, { labelField: "reason", seriesFields: ["requests"] });
  const slices = pieSlices(model, true);
  assert.deepEqual(slices.map((slice) => slice.label), refunds.map((row) => row.reason));
  assert.deepEqual(slices.map((slice) => slice.value), [186, 142, 97]);
  // No share, no total: the renderer returns geometry, never a derived number.
  for (const slice of slices) {
    assert.deepEqual(Object.keys(slice).sort(), ["index", "label", "path", "value"]);
    assert.match(slice.path, /^M[\d. ]+A/);
  }
  // A donut cuts a hole; a pie closes on the centre.
  assert.match(pieSlices(model, false)[0].path, /L50 50 Z$/);
  assert.doesNotMatch(slices[0].path, /L50 50 Z$/);
});

test("one slice covering the whole circle still draws", () => {
  const model = readSeriesChart(
    [{ label: "All of it", value: 12 }, { label: "None", value: 0 }],
    { seriesFields: ["value"] },
  );
  const [whole] = pieSlices(model, true);
  // A single arc command whose ends round together draws nothing, so it is halved.
  assert.equal(whole.path.match(/A/g).length, 4);
});

test("a pie of nothing draws nothing, so the catalog fallback runs", () => {
  const zeros = readSeriesChart([{ label: "a", value: 0 }, { label: "b", value: 0 }], { seriesFields: ["value"] });
  assert.deepEqual(pieSlices(zeros, true), []);
  assert.deepEqual(radialTracks(zeros), []);
});

test("ordered shapes reuse the four series colours at a lower opacity past the fourth", () => {
  assert.deepEqual(orderedTone(0), { series: 1, dim: false });
  assert.deepEqual(orderedTone(3), { series: 4, dim: false });
  assert.deepEqual(orderedTone(4), { series: 1, dim: true });
  assert.deepEqual(orderedTone(5), { series: 2, dim: true });
});

test("radial tracks run outside in, scaled against the largest value in the set", () => {
  const model = readSeriesChart(
    [{ label: "API", used: 812 }, { label: "Storage", used: 540 }, { label: "Seats", used: 233 }],
    { seriesFields: ["used"] },
  );
  const tracks = radialTracks(model);
  assert.deepEqual(tracks.map((track) => track.value), [812, 540, 233]);
  assert.deepEqual(tracks.map((track) => track.radius), [44, 32, 20]);
  // The largest value is a full turn, drawn as two arcs so both ends exist.
  assert.equal(tracks[0].path.match(/A/g).length, 2);

  // A fourth track has to fit inside the third without swallowing its own groove.
  const four = radialTracks(readSeriesChart(
    Array.from({ length: 4 }, (_value, index) => ({ label: `Q${index}`, used: 10 * (index + 1) })),
    { seriesFields: ["used"] },
  ));
  assert.deepEqual(four.map((track) => track.radius), [44, 34, 24, 14]);
});

const requests = [
  { label: "Bulk export", effort: 2, impact: 8, accounts: 14 },
  { label: "SSO", effort: 5, impact: 9, accounts: 22 },
  { label: "Dark mode", effort: 1, impact: 4, accounts: 9 },
];

test("a scatter reads x, y and an optional weight, each axis scaled on its own", () => {
  const model = readSeriesChart(requests, {
    seriesFields: ["effort", "impact", "accounts"],
    seriesLabels: ["Effort", "Impact", "Accounts"],
  });
  const points = scatterPoints(model, { x: 6, y: 6, width: 88, height: 88 });
  assert.equal(points.length, 3);
  // The cloud fills the plot: the extremes land on its edges, not in one corner.
  assert.deepEqual([Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x))], [6, 94]);
  assert.deepEqual([Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.y))], [6, 94]);
  // The weight is a size, and the heaviest point is the largest marker.
  assert.ok(points[1].radius > points[2].radius);

  // Without a third field every marker is the same size.
  const plain = scatterPoints(readSeriesChart(requests, { seriesFields: ["effort", "impact"] }), PLOT);
  assert.equal(new Set(plain.map((point) => point.radius)).size, 1);
  // Two fields are the minimum; one is not a plot.
  assert.deepEqual(scatterPoints(readSeriesChart(requests, { seriesFields: ["effort"] }), PLOT), []);
});

test("a scatter drops a row missing either coordinate rather than guessing a zero", () => {
  const model = readSeriesChart(
    [...requests, { label: "Audit log", effort: 8 }],
    { seriesFields: ["effort", "impact"] },
  );
  assert.equal(model.labels.length, 4);
  assert.equal(scatterPoints(model, PLOT).length, 3);
  // The table still carries the row, with the missing value marked.
  assert.deepEqual(chartTable(model, null).rows[3].cells, ["8", "—"]);
});

test("a point name stays inside the plot, flipping sides, and is dropped rather than clipped", () => {
  const box = { width: 270, height: 176 };
  const model = readSeriesChart(requests, { seriesFields: ["effort", "impact"] });
  const points = scatterPoints(model, { x: 6, y: 6, width: 88, height: 88 });
  const names = scatterLabels(points, box);
  assert.equal(names.length, 3);

  // Every placed name sits fully inside the box.
  for (const name of names) {
    const point = points.find((item) => item.index === name.index);
    const width = name.label.length * 8 + 6;
    const left = name.align === "center" ? (point.x / 100) * box.width - width / 2
      : name.align === "start" ? (point.x / 100) * box.width
      : (point.x / 100) * box.width - width;
    const y = (point.y / 100) * box.height;
    const top = name.below ? y + name.gap : y - name.gap - 14;
    assert.ok(left >= 0 && left + width <= box.width, `${name.label} must stay inside sideways`);
    assert.ok(top >= 0 && top + 14 <= box.height, `${name.label} must stay inside vertically`);
  }
  // The highest point has no room above it, so its name flips below.
  const highest = points.reduce((best, item) => (item.y < best.y ? item : best));
  assert.equal(names.find((name) => name.index === highest.index).below, true);
  // A point against the left edge anchors its name to the point instead of centring.
  const leftmost = points.reduce((best, item) => (item.x < best.x ? item : best));
  assert.equal(names.find((name) => name.index === leftmost.index).align, "start");

  // Two points on top of each other: the second name has nowhere to go, so it
  // is dropped from the plot rather than clipped or overlapped.
  const stacked = readSeriesChart(
    [
      { label: "Alpha service", a: 1, b: 1 },
      { label: "Beta service", a: 1.001, b: 1.001 },
      { label: "Gamma service", a: 2, b: 2 },
    ],
    { seriesFields: ["a", "b"] },
  );
  const crowded = scatterLabels(scatterPoints(stacked, { x: 6, y: 6, width: 88, height: 88 }), box);
  assert.ok(crowded.length < 3, "a name that cannot be placed is dropped");
  assert.ok(crowded.every((name) => typeof name.label === "string"));
});

/* ------------------------------------------------- scatter chart (S47) */

const deliveries = [
  { km: 1.2, bike: 14 },
  { km: 2.5, bike: 19, car: 12 },
  { km: 4, bike: 27 },
  { km: 6.8, car: 24 },
  { km: 8.5, car: 29 },
];
const deliveryOptions = { labelField: "km", seriesFields: ["bike", "car"], seriesLabels: ["Bike", "Car"] };

test("a scatter chart draws one point per row and series, on two value axes of its own", () => {
  const model = readScatterChart(deliveries, deliveryOptions);
  // A row with no number for a series has no point for it; nothing is placed at zero.
  assert.equal(model.points.length, 6);
  assert.deepEqual(model.points.map((point) => [point.seriesIndex, point.x, point.y]), [
    [0, 1.2, 14], [0, 2.5, 19], [0, 4, 27], [1, 2.5, 12], [1, 6.8, 24], [1, 8.5, 29],
  ]);
  // Both axes hug the data the way the line chart's value axis does, rounded outwards.
  assert.deepEqual(model.x, { min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10] });
  assert.deepEqual(model.y, { min: 10, max: 30, ticks: [10, 15, 20, 25, 30] });
  const last = model.points.at(-1);
  assert.equal(last.left, 85);
  assert.equal(last.bottom, 95);
  // The series keep the author's names and order, as in every other chart.
  assert.deepEqual(model.series.map((entry) => entry.label), ["Bike", "Car"]);
});

test("a scatter chart's x is a number: a row without one has no point at all", () => {
  const model = readScatterChart([...deliveries, { km: "far", bike: 40 }, { bike: 41 }], deliveryOptions);
  assert.equal(model.points.length, 6);
  assert.ok(model.points.every((point) => point.y < 40));
  // The table keeps the rows, with the missing x marked like a missing value.
  assert.deepEqual(scatterTable(model, "Distance").rows.slice(-2), [
    { label: "—", cells: ["40", "—"] },
    { label: "—", cells: ["41", "—"] },
  ]);
});

test("a scatter chart with nothing to place falls back instead of drawing an empty plot", () => {
  assert.equal(readScatterChart([], deliveryOptions), null);
  assert.equal(readScatterChart(deliveries, { labelField: "km" }), null);
  assert.equal(readScatterChart([{ km: "a", bike: 1 }, { km: "b", bike: 2 }], deliveryOptions), null);
  assert.equal(readScatterChart([{ km: 1 }, { km: 2, bike: null }], deliveryOptions), null);
});

test("a single scatter point sits in the middle of a plot that spans around it", () => {
  const model = readScatterChart([{ x: 5, y: 7 }, { x: 5, y: 7 }], { labelField: "x", seriesFields: ["y"] });
  assert.deepEqual([model.points[0].left, model.points[0].bottom], [50, 50]);
  assert.deepEqual(model.x, { min: 4, max: 6, ticks: [5] });
  assert.deepEqual(scatterXTicks(model.x), [{ value: 5, label: "5", align: "center" }]);
});

test("a flat axis of huge values keeps its real value in the middle of the plot", () => {
  // Two points at the same nanosecond timestamp used to get a 0-1 axis and land off the plot.
  const at = 1.7e18;
  const model = readScatterChart([{ t: at, v: 3 }, { t: at, v: 4 }], { labelField: "t", seriesFields: ["v"] });
  assert.deepEqual(model.x.ticks, [at]);
  assert.ok(model.x.min < at && at < model.x.max);
  for (const point of model.points) assert.equal(Math.round(point.left), 50);
  assert.deepEqual(scatterXTicks(model.x), [{ value: at, label: "1,700,000,000,000,000,000", align: "center" }]);
  // The same holds for y.
  const flat = readScatterChart([{ t: 1, v: at }, { t: 2, v: at }], { labelField: "t", seriesFields: ["v"] });
  assert.deepEqual(flat.y.ticks, [at]);
  for (const point of flat.points) assert.equal(Math.round(point.bottom), 50);
});

test("a short span of huge values gets distinct ticks inside the axis", () => {
  // Millisecond timestamps 12 ms apart: twelve significant digits merged two ticks into one
  // label and put the last one past the axis.
  const base = 1_700_000_000_000;
  const rows = [{ t: base + 1, v: 2 }, { t: base + 13, v: 9 }];
  for (const [field, other] of [["t", "v"], ["v", "t"]]) {
    const swapped = rows.map((row) => ({ [field]: row.t, [other]: row.v }));
    const model = readScatterChart(swapped, { labelField: "t", seriesFields: ["v"] });
    const axis = field === "t" ? model.x : model.y;
    assert.deepEqual(axis.ticks, [base, base + 5, base + 10, base + 15]);
    assert.equal(axis.min, base);
    assert.equal(axis.max, base + 15);
    assert.equal(new Set(axis.ticks.map(formatChartNumber)).size, axis.ticks.length);
    const placed = field === "t" ? model.points.map((point) => point.left) : model.points.map((point) => point.bottom);
    assert.ok(placed.every((percent) => percent >= 0 && percent <= 100));
  }
  // Too wide to label in full, so the x labels after the first are offsets from it.
  const model = readScatterChart(rows, { labelField: "t", seriesFields: ["v"] });
  assert.deepEqual(scatterXTicks(model.x), [
    { value: base, label: "1,700,000,000,000", align: "start" },
    { value: base + 15, label: "+15", align: "end" },
  ]);
});

test("values whose span is not a finite number draw the fallback, never a plot", () => {
  // -1e308 and 1e308 are finite, but 1e308 - -1e308 is Infinity: both points used to land at 50%.
  const options = { labelField: "t", seriesFields: ["v"] };
  assert.equal(readScatterChart([{ t: -1e308, v: 1 }, { t: 1e308, v: 2 }], options), null);
  assert.equal(readScatterChart([{ t: 1, v: -1e308 }, { t: 2, v: 1e308 }], options), null);
  assert.equal(readScatterChart([{ t: 1, v: 1e300 }, { t: 2, v: 1e300 }], options), null);
  // Just below the limit the axes, their ticks and every point are finite and on the plot.
  const edge = readScatterChart([{ t: -9.9e299, v: 1 }, { t: 9.9e299, v: 2 }], options);
  assert.ok([edge.x.min, edge.x.max, ...edge.x.ticks].every(Number.isFinite));
  assert.ok(edge.points.every((point) => point.left >= 0 && point.left <= 100));
  assert.equal(SCATTER_MAX_MAGNITUDE, 1e300);
});

/** Every axis invariant the plot relies on: finite, ordered, and holding every value. */
function assertHonestAxis(axis, values) {
  assert.ok([axis.min, axis.max, ...axis.ticks].every(Number.isFinite), JSON.stringify(axis));
  assert.ok(axis.ticks.every((tick, index) => index === 0 || tick > axis.ticks[index - 1]), JSON.stringify(axis));
  assert.ok(axis.ticks.every((tick) => tick >= axis.min && tick <= axis.max), JSON.stringify(axis));
  assert.ok(values.every((value) => value >= axis.min && value <= axis.max), JSON.stringify(axis));
  assert.ok(axis.ticks.length <= 11);
}

function scatterOf(xs) {
  return readScatterChart(xs.map((t, index) => ({ t, v: index })), { labelField: "t", seriesFields: ["v"] });
}

// A broken step used to loop forever on a float counter; each case must finish at once.
const EDGE = { timeout: 2000 };

test("chart numbers print alike on every renderer, in ECMAScript's own forms", () => {
  // The same table is asserted by Compose (ScatterChartModelTest) and SwiftUI (AtlasSeriesChartTests):
  // exponent form below 1e-6 and from 1e21, every digit in between, grouped in threes.
  assert.deepEqual(
    [1e-7, 1e-6, 1e21, 1.7e18, 123.45, -1.5e-6, 1.5e-24, 5e-324, 2.2250738585072014e-308, 0.1 + 0.2, 1e23]
      .map(formatChartNumber),
    [
      "1e-7", "0.000001", "1e+21", "1,700,000,000,000,000,000", "123.45", "−0.0000015", "1.5e-24",
      "5e-324", "2.2250738585072014e-308", "0.30000000000000004", "1e+23",
    ],
  );
});

test("every shared scatter axis case draws the ticks, bounds, positions and labels it lists", EDGE, async () => {
  // Compose and SwiftUI assert the same cases from their synced copies.
  const fixture = JSON.parse(await readFile(
    new URL("../../../../contracts/fixtures/renderer/scatter-axes.json", import.meta.url), "utf8"));
  assert.ok(fixture.cases.length > 1000);
  for (const expected of fixture.cases) {
    const model = readScatterChart(expected.values.map((t, v) => ({ t, v })), { labelField: "t", seriesFields: ["v"] });
    const where = JSON.stringify(expected.values);
    if (expected.fallback) {
      assert.equal(model, null, where);
      continue;
    }
    assert.deepEqual([model.x.min, model.x.max], [expected.min, expected.max], where);
    assert.deepEqual(model.x.ticks, expected.ticks, where);
    assert.deepEqual(model.points.map((point) => point.left), expected.positions, where);
    assert.deepEqual(scatterXTicks(model.x).map((tick) => tick.label), expected.labels, where);
  }
});

test("chart numbers take the shortest digits closest to the exact value, as ECMAScript does", () => {
  // Pre-JDK-19 Double.toString printed these with a farther digit (JDK-4511638); powers of two have
  // a narrower rounding interval below them, so 2^-24 takes the upper 16-digit neighbour.
  // Compose (ScatterChartModelTest) and SwiftUI (AtlasSeriesChartTests) assert the same table.
  const bits = (value) => new Float64Array(new BigUint64Array([value]).buffer)[0];
  assert.deepEqual(
    [bits(0x43a462446e20ce16n), bits(0x43bc411758f0fd01n), bits(0x43d875620ce7f345n),
      2 ** -24, 2 ** -1074, 2 ** -1022, 2 ** 53, 2 ** 1023].map(formatChartNumber),
    ["734,405,834,131,835,600", "2,035,934,177,315,848,400", "7,049,690,547,024,106,000", "5.960464477539063e-8", "5e-324", "2.2250738585072014e-308", "9,007,199,254,740,992", "8.98846567431158e+307"],
  );
});

test("adjacent doubles near 1e17 get their two true endpoints as ticks", EDGE, () => {
  const low = 1e17;
  const high = 1e17 + 16; // the next double up
  assert.notEqual(low, high);
  const model = scatterOf([low, high]);
  assertHonestAxis(model.x, [low, high]);
  assert.deepEqual(model.x.ticks, [low, high]);
  assert.deepEqual(model.points.map((point) => point.left), [0, 100]);
  assert.deepEqual(scatterXTicks(model.x).map((tick) => tick.label), ["100,000,000,000,000,000", "+16"]);
});

test("neighbours at the 1e300 limit are drawn on finite, ordered ticks", EDGE, () => {
  const below = 9.999999999999999e299;
  for (const pair of [[below, 9.999999999999998e299], [-below, -9.999999999999998e299], [-below, below]]) {
    const model = scatterOf(pair);
    assert.ok(model, String(pair));
    assertHonestAxis(model.x, pair);
  }
});

test("a step that underflows falls back to the endpoints instead of NaN bounds", EDGE, () => {
  for (const pair of [[1e-300, 2e-300], [0, 5e-324], [0, 1e-320], [-5e-324, 5e-324]]) {
    const model = scatterOf(pair);
    assert.ok(model, String(pair));
    assertHonestAxis(model.x, pair);
    assert.ok(scatterXTicks(model.x).every((tick) => tick.label.length > 0 && !tick.label.includes("NaN")));
  }
  assert.deepEqual(scatterOf([1e-300, 2e-300]).x.ticks, [1e-300, 1.5e-300, 2e-300]);
  assert.deepEqual(scatterOf([0, 5e-324]).x.ticks, [0, 5e-324]);
});

test("values around 1e-24 keep their own ticks instead of rounding to zero", EDGE, () => {
  const model = scatterOf([1.2e-24, 3.4e-24]);
  assertHonestAxis(model.x, [1.2e-24, 3.4e-24]);
  assert.deepEqual(model.x.ticks, [1e-24, 2e-24, 3e-24, 4e-24]);
  assert.deepEqual(scatterXTicks(model.x).map((tick) => tick.label), ["1e-24", "2e-24", "3e-24", "4e-24"]);
  // Steps finer than a twentieth decimal place are kept too.
  const fine = scatterOf([1.2e-24, 1.4e-24]);
  assertHonestAxis(fine.x, [1.2e-24, 1.4e-24]);
  assert.deepEqual(fine.x.ticks, [1.1e-24, 1.2e-24, 1.3e-24, 1.4e-24, 1.5e-24]);
});

test("fractional steps print as the step writes them, never with float noise", () => {
  const model = readScatterChart([{ x: 0.1, y: 1 }, { x: 0.7, y: 2 }], { labelField: "x", seriesFields: ["y"] });
  // 3 * 0.2 is 0.6000000000000001 in floating point.
  assert.deepEqual(model.x.ticks, [0, 0.2, 0.4, 0.6, 0.8]);
});

test("every scatter series has its own marker shape, so a point is identifiable without colour", () => {
  assert.equal(new Set(SCATTER_MARKS).size, MAX_SERIES);
  assert.deepEqual([0, 1, 2, 3].map(scatterMark), ["circle", "square", "triangle", "diamond"]);
  assert.equal(new Set(Object.values(SCATTER_MARK_PATHS)).size, MAX_SERIES);
});

test("x ticks are all labelled while they fit, and thinned to the ends and middle when not", () => {
  const labels = (axis) => scatterXTicks(axis).map((tick) => [tick.label, tick.align]);
  assert.deepEqual(labels({ min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10] }), [
    ["0", "start"], ["2", "center"], ["4", "center"], ["6", "center"], ["8", "center"], ["10", "end"],
  ]);
  const wide = { min: 1000000, max: 1600000, ticks: [1000000, 1100000, 1200000, 1300000, 1400000, 1500000, 1600000] };
  assert.deepEqual(labels(wide), [["1,000,000", "start"], ["1,300,000", "center"], ["1,600,000", "end"]]);
});

test("the scatter chart's text alternative reads each row's x with every series value", () => {
  const table = scatterTable(readScatterChart(deliveries, deliveryOptions), "Distance (km)", "min");
  assert.deepEqual(table.columns, ["Distance (km)", "Bike (min)", "Car (min)"]);
  assert.deepEqual(table.rows[1], { label: "2.5", cells: ["19", "12"] });
  assert.deepEqual(table.rows[3], { label: "6.8", cells: ["—", "24"] });
});

test("the scatter chart is a figure with a hidden table and markers that keep their shape", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const renderScatterChart"), source.indexOf("const renderPieChart"));
  assert.match(block, /<figure/);
  assert.match(block, /aria-label=\{accessibilityLabel\(component, context\) \?\? title \?\? "Scatter chart"\}/);
  assert.match(block, /className="lp-series-plot vertical lp-scatter-axes" aria-hidden="true"/);
  assert.match(block, /<ChartDataTable\n\s+table=\{scatterTable\(model, /);
  // Markers are HTML over the plot, sized in px, like the line chart's.
  assert.doesNotMatch(block, /preserveAspectRatio/);
  assert.match(block, /<ScatterMarkSvg/);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const marker = css.slice(css.indexOf(".a2ui-surface .lp-scatter-mark {"), css.indexOf(".a2ui-surface .lp-scatter-mark.accent"));
  assert.match(marker, /width: 12px;/);
  assert.match(marker, /stroke: var\(--surface\);/);
  assert.match(marker, /fill-opacity: 1;/);
});

test("point names are drawn up to eight points and never hidden behind a hover", async () => {
  assert.equal(SCATTER_LABEL_LIMIT, 8);
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const scatter = source.slice(source.indexOf("function renderScatterPlot"), source.indexOf("const renderQuadrantMap"));
  assert.match(scatter, /points\.length <= SCATTER_LABEL_LIMIT \? scatterLabels\(points\) : \[\]/);
  // No point name lives in a title attribute: a tooltip is not available to everyone.
  assert.doesNotMatch(scatter, /title=/);
  assert.match(scatter, /<SeriesTable model=\{model\}/);
});

test("every new chart is a figure with a hidden table and an aria-hidden drawing", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  for (const [name, next] of [
    ["renderAreaChart", "const renderPieChart"],
    ["renderPieChart", "function radarPolygon"],
    ["function renderRadar(", "const renderRadarInsightChart"],
    ["renderScatterPlot", "const renderQuadrantMap"],
    ["renderRadialBarChart", "const renderDivergingBarChart"],
  ]) {
    const block = source.slice(source.indexOf(name), source.indexOf(next));
    assert.ok(block.length > 300, name);
    assert.match(block, /<figure/, name);
    assert.match(block, /aria-label=\{accessibilityLabel\(component, context\)/, name);
    assert.match(block, /aria-hidden="true"/, name);
    assert.match(block, /<SeriesTable model=\{model\} unit=\{unit\} summary=\{summary\} \/>/, name);
  }
});

test("the radar and the quadrant map read only named fields, and fall back without them", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  // The axes + values radar and the plain x/y point map were removed on 2026-09-24:
  // a surface without seriesFields gets the catalog fallback, like every other chart.
  for (const [name, draw] of [
    ["renderRadarInsightChart", "renderRadar"],
    ["renderQuadrantMap", "renderScatterPlot"],
  ]) {
    const start = source.indexOf(`const ${name}`);
    const block = source.slice(start, source.indexOf("\n};", start));
    assert.match(
      block,
      new RegExp(`return model \\? ${draw}\\(component, context, model\\) : withFallback\\(component, false, null\\);`),
      name,
    );
  }
  for (const removed of [/component\.axes/, /"compare"/, /"points"/, /lp-radar-main/, /lp-radar-compare/, /lp-quadrant-point/, /lp-quadrant-zone/]) {
    assert.doesNotMatch(source, removed);
  }
});

test("every line of a radar label sets its own baseline", async () => {
  // Safari does not pass `dominant-baseline` from a text to its tspans: the label above the
  // drawing moved up by 10px there and lost its top half.
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const plot = source.slice(source.indexOf("function RadarPlot"), source.indexOf("function RadarPlot") + 2600);
  assert.match(plot, /<tspan [^>]*dominantBaseline="hanging">/);
});

test("the multi-series renderer and its styles name colour only through tokens", async () => {
  const sources = await Promise.all([
    readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/core/components/seriesCharts.ts", import.meta.url), "utf8"),
  ]);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const seriesBlock = css.slice(css.indexOf("/* Bar and line charts (S42, S43)"), css.indexOf(".a2ui-surface .lp-radar-visual"));
  assert.ok(seriesBlock.length > 500);

  const literal = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bcolor-mix\(/;
  for (const source of [...sources, seriesBlock]) {
    assert.doesNotMatch(source, literal);
  }
  for (const token of ["--series-1", "--series-2", "--series-3", "--series-4"]) {
    assert.ok(seriesBlock.includes(`var(${token})`), `${token} must be the only source of series colour`);
  }
});

test("the shared bar rules keep a square base", async () => {
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  // The horizontal track and the diverging bars are square on both native
  // renderers too, so their rules carry no corner radius.
  const track = css.slice(css.indexOf(".lp-signal-track {"), css.indexOf(".a2ui-surface .lp-trend {"));
  assert.ok(track.length > 0);
  assert.doesNotMatch(track, /border-radius/);
  const diverging = css.slice(css.indexOf(".lp-diverging-left i,"), css.indexOf(".lp-comparison-table {"));
  assert.doesNotMatch(diverging, /border-radius/);

  const series = css.slice(css.indexOf("/* Bar and line charts (S42, S43)"), css.indexOf(".a2ui-surface .lp-radar-visual"));
  // A column is square unless `roundedBarEnd` names its free end, and each
  // named end rounds only its own two corners.
  const bars = series.slice(0, series.indexOf("/* ---- lines:"));
  assert.ok(bars.length > 500);
  assert.match(bars, /\.lp-series-bar \{[^}]*border-radius: 0;/);
  assert.match(bars, /\.lp-series-bar\.round-top \{ border-radius: 3px 3px 0 0; \}/);
  assert.match(bars, /\.lp-series-bar\.round-bottom \{ border-radius: 0 0 3px 3px; \}/);
  assert.deepEqual(
    [...bars.matchAll(/border-radius: ([^;]+);/g)].map((match) => match[1].trim()).sort(),
    ["0", "0 0 3px 3px", "3px 3px 0 0"],
  );
  assert.doesNotMatch(bars, /:last-child/);
  // Past the bars only a round marker is allowed to be round; areas, slices and
  // radial arcs all keep a square end on the baseline they are measured from.
  const rest = [...series.slice(bars.length).matchAll(/border-radius: ([^;]+);/g)].map((match) => match[1].trim());
  assert.deepEqual([...new Set(rest)], ["50%"]);
  assert.match(series, /\.lp-radial-arc \{[^}]*stroke-linecap: butt;/);
  // Horizontal lanes are the square 8px track, so they add no radius.
  const lanes = series.slice(series.indexOf(".lp-series-lanes i {"), series.indexOf(".lp-series-scale {"));
  assert.doesNotMatch(lanes, /border-radius/);
  // The axis gutter is a real column inside the plot, not an overhang.
  assert.match(series, /\.lp-series-gutter \{ position: static;/);
  // Labels wrap at spaces and between CJK characters, never inside a Latin word,
  // and are never cut. Every label stays in its own centred column.
  assert.match(series, /\.lp-series-row-labels span \{[^}]*overflow-wrap: normal; word-break: normal;/);
  assert.doesNotMatch(series, /lp-series-row-labels[^}]*(break-word|text-overflow)/);
  assert.match(series, /\.lp-series-row-labels \{[^}]*text-align: center; align-items: start;/);
  // The stagger is gone: it moved a label away from the bars it names.
  assert.doesNotMatch(series, /staggered/);
  assert.doesNotMatch(series, /data-flat-at/);
});

test("a column is square on the zero line and rounded only on its free end", () => {
  const model = readSeriesChart(
    [{ label: "Organic", previous: 2100, current: 2320 }, { label: "Paid ads", previous: 300, current: -620 }, { label: "Flat", previous: 0, current: 40 }],
    { labelField: "label", seriesFields: ["previous", "current"] },
  );
  const rows = barRows(model, "grouped");
  const ends = rows.map((row) => row.segments.map((segment) => roundedBarEnd(row, segment, "grouped")));
  // Positive columns round their top, the negative one its bottom, and a zero
  // column has no length to round.
  assert.deepEqual(ends, [["top", "top"], ["top", "bottom"], [null, "top"]]);
  const paid = rows[1].segments[1];
  assert.equal(paid.startPercent + paid.sizePercent, axisPercent(model, 0), "the negative column hangs from the zero line");
});

test("a stack rounds only its outermost segment on each side of zero", () => {
  const model = readSeriesChart(
    [
      { day: "Mon", gross: 900, refunds: -240, fees: -120 },
      { day: "Tue", gross: 700, refunds: 0, fees: -90 },
      { day: "Wed", gross: 0, refunds: -300, fees: 0 },
      { day: "Thu", gross: 400, refunds: 300, fees: 0 },
    ],
    { labelField: "day", seriesFields: ["gross", "refunds", "fees"] },
  );
  const rows = barRows(barChartModel(model, "stacked"), "stacked");
  const ends = rows.map((row) => row.segments.map((segment) => roundedBarEnd(row, segment, "stacked")));
  assert.deepEqual(ends, [
    ["top", null, "bottom"],
    ["top", null, "bottom"],
    [null, "bottom", null],
    [null, "top", null],
  ]);
});

test("the renderer draws the free end the model names, and horizontal lanes stay square", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  assert.match(source, /const end = roundedBarEnd\(row, segment, variant\);\n\s+return end \? ` round-\$\{end\}` : "";/);
  assert.equal(source.match(/\$\{barEndClass\(row, segment, variant\)\}/g)?.length, 2);
  const lane = source.slice(source.indexOf("function SeriesLane("), source.indexOf("const renderBarChart"));
  assert.doesNotMatch(lane, /round-|barEndClass/);
});

test("bar and line charts share one row grid and one plot box", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  // Horizontal bars are one row per category with one lane per series.
  assert.match(source, /orientation", context\) === "horizontal"/);
  assert.match(source, /className="lp-signal-bars lp-series-rows"/);
  assert.match(source, /className="lp-signal-row lp-series-row"/);
  assert.match(source, /<span className="lp-signal-track">/);
  // Lines use the shared plot box, gridlines and endpoint block.
  assert.match(source, /className="lp-trend-plot" viewBox="0 0 320 124"/);
  assert.match(source, /className="lp-chart-grid" x1="18" y1="60" x2="302" y2="60"/);
  assert.match(source, /className="lp-chart-line-underlay"/);
  assert.match(source, /className="lp-trend-endpoints lp-series-endpoints"/);
  // The drawing is hidden from assistive technology; the table is not.
  assert.match(source, /aria-hidden="true"\n\s+style=\{\{ "--lp-series-columns"/);
  assert.match(source, /<div className="a2ui-visually-hidden">\n\s+<table>/);
  assert.match(source, /<caption>\{summary\}<\/caption>/);
  // A single mapped series draws in the accent colour.
  assert.match(source, /single \? "lp-chart-line accent"/);
  assert.match(source, /single \? `lp-chart-marker \$\{last \? "accent" : "variant"\}`/);
  // The label layout is read from the labels themselves, not from a count.
  assert.match(source, /rowLabelLayout\(model\.labels\)/);
  assert.match(source, /horizontal = sideways \|\| labelLayout === "horizontal"/);
  assert.match(source, /className="lp-series-row-labels">/);
  assert.doesNotMatch(source, /staggered|data-flat-at/);
  assert.match(source, /className="lp-series-tick lp-series-gutter"/);
});

test("one row is a whole bar chart", () => {
  // S42's data shape allows a single row, so the geometry has to hold up
  // with one bar.
  const model = readSeriesChart([{ label: "Inference", value: 20269 }], {
    labelField: "label",
    seriesFields: ["value"],
  });

  assert.equal(model.labels.length, 1);
  assert.deepEqual(model.series[0].values, [20269]);
  const rows = barRows(barChartModel(model, "grouped"), "grouped");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].segments.length, 1);
  assert.ok(rows[0].segments[0].sizePercent > 0);
  // One unnamed series still draws no legend.
  assert.equal(showsLegend(model, false), false);
  assert.deepEqual(chartTable(model, null).columns, ["", "value"]);
});


test("a scatter names its axes from the series, and the y name stays inside the card", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const scatter = source.slice(source.indexOf("function renderScatterPlot"), source.indexOf("const renderQuadrantMap"));
  // One unit cannot name two axes. Appending it printed "Effort (story points,
  // weighted score, accounts)" along both of them in the 2026-09-20 acceptance run.
  assert.match(scatter, /const axisName = \(entry: typeof across, fallback: string\) => entry\?\.label \?\? fallback;/);
  assert.doesNotMatch(scatter, /unit \? `\$\{entry\.label\}/);

  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const plot = css.slice(css.indexOf(".a2ui-surface .lp-quadrant-plot {"), css.indexOf(".a2ui-surface .lp-diverging {"));
  // The label hangs outside the plot, so the plot's leading margin has to be a
  // gutter wide enough to hold it, and the label has to stay one line inside it.
  assert.match(plot, /--lp-axis-gutter: 24px;/);
  assert.match(plot, /margin: 0 16px 24px var\(--lp-axis-gutter\);/);
  const yLabel = plot.slice(plot.indexOf(".a2ui-surface .lp-quadrant-y"));
  assert.match(yLabel, /max-width: calc\(var\(--lp-axis-gutter\) - 5px\);/);
  assert.match(yLabel, /max-height: 100%;/);
  assert.match(yLabel, /white-space: nowrap;/);
  assert.match(yLabel, /overflow: hidden;/);
});

test("the hidden data table cannot widen the document it is clipped in", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("function SeriesTable"), source.indexOf("function SeriesAxis"));
  // `display: table` treats `width` as a minimum, so the clip class on the table
  // itself does nothing: it grew to 1228px and scrolled the page sideways. The
  // wrapper is a block, which does shrink, and the table keeps its semantics.
  assert.match(block, /<div className="a2ui-visually-hidden">\n\s+<table>/);
  assert.doesNotMatch(block, /<table className=/);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const clip = css.slice(css.indexOf(".a2ui-visually-hidden {"), css.indexOf(".a2ui-surface .lp-link-button"));
  assert.match(clip, /width: 1px !important;/);
  assert.match(clip, /overflow: hidden !important;/);
});

test("a comparison table too wide for the card is still reachable", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const renderComparisonTable"), source.indexOf("\nexport {"));
  // At 390px the third column sat outside the card with no way to reach it: the
  // scroller was not focusable and the platform's overlay scrollbar drew nothing.
  assert.match(block, /className="lp-comparison-scroll"\n\s+tabIndex=\{0\}/);
  assert.match(block, /label \? \{ role: "group", "aria-label": label \} : \{\}/);

  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const scroll = css.slice(css.indexOf(".a2ui-surface .lp-comparison-table .lp-comparison-scroll {"), css.indexOf(".a2ui-surface .lp-offer "));
  assert.match(scroll, /overflow-x: auto;/);
  assert.match(scroll, /::-webkit-scrollbar \{ height: 6px; \}/);
  // Chromium drops the ::-webkit-scrollbar bar when a standard scrollbar property is set
  // on the same element, so those properties only apply where the bar does not exist.
  const scroller = scroll.slice(0, scroll.indexOf("}"));
  assert.doesNotMatch(scroller, /scrollbar-(width|color):/);
  assert.match(scroll, /@supports not selector\(::-webkit-scrollbar\) \{\n\s+\.a2ui-surface \.lp-comparison-table \.lp-comparison-scroll \{ scrollbar-width: thin;/);
  // The trailing fade was removed on purpose; the bar and the focus stop remain.
  assert.doesNotMatch(scroll, /linear-gradient/);
  assert.match(scroll, /:focus-visible \{ outline: 3px solid var\(--accent\); outline-offset: -3px; \}/);
});

test("a long value in a comparison cell wraps instead of being clipped", async () => {
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  // A clipped 16-digit SKU in a 110px column showed 15 digits and still looked complete.
  assert.match(css, /\.lp-comparison-table :is\(th, td\) \{[^}]*overflow-wrap: anywhere;/);
});

test("a comparison table keeps its row labels in view while the columns scroll", async () => {
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  // The label column and the empty corner above it are both pinned, above the cells
  // sliding underneath them.
  assert.match(css, /\.lp-comparison-table :is\(th\[scope="row"\], thead th:first-child\) \{ position: sticky; left: 0; z-index: 1; background: var\(--surface\); \}/);
  assert.match(css, /\.lp-comparison-previous \{ display: block; font-size: calc\(11px \* var\(--lp-text-zoom, 1\)\); font-weight: 400; color: var\(--muted\); \}/);

  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const renderComparisonTable"), source.indexOf("\nexport {"));
  // A screen reader hears which number is the earlier one.
  assert.match(block, /<span className="a2ui-visually-hidden">previous: <\/span>/);
  assert.match(block, /printPart\(component, "cellPrevious", "clamp"\)/);
});

test("a comparison column is numeric only when every value in it is a number", () => {
  const rows = [
    { label: "Search", cells: [{ value: 12.4, previous: 11.8 }, { value: "High" }, { value: 310 }, { value: "3.1%" }] },
    { label: "Social", cells: [{ value: 8.9 }, { value: "Low" }, {}, { value: 2 }] },
    { label: "Email", cells: [0, { value: "Mid" }] },
  ];
  // A missing cell or value does not make a column textual; a numeric-looking string does.
  assert.deepEqual(numericColumns(rows, 5), [true, false, true, false, false]);
  // Booleans are judgement marks, not quantities.
  assert.deepEqual(numericColumns([{ cells: [{ value: true }] }], 1), [false]);
  assert.deepEqual(numericColumns([], 2), [false, false]);
});

test("a comparison header lines up with the values under it", () => {
  // The Flow Report sample writes its amounts as text ("4,200", "−620"), so none of
  // its columns is numeric: the values are centred, and the header used to sit at
  // the start of the column above them.
  const rows = [
    { label: "Organic", cells: [{ value: "4,200", previous: "4,000" }, { value: 2320 }, { value: "High" }] },
    { label: "Paid ads", cells: [{ value: "5,800" }, { value: -620 }, { value: "Low" }] },
  ];
  const numeric = numericColumns(rows, 3);
  assert.deepEqual(numeric, [false, true, false]);
  // One answer per column, used for the header and for every cell of that column.
  assert.deepEqual([0, 1, 2].map((index) => columnAlignment(numeric, index)), ["center", "end", "center"]);
  // A column the rows do not reach is text, like any column without a number.
  assert.equal(columnAlignment(numeric, 5), "center");
});

test("the table puts numbers at the line's end, so a right-to-left page mirrors them", async () => {
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const table = css.slice(css.indexOf(".a2ui-surface .lp-comparison-table {"), css.indexOf(".a2ui-surface .lp-offer "));
  assert.doesNotMatch(table, /text-align: (left|right)/);
  assert.match(table, /\.lp-comparison-table \.numeric \{ text-align: end; font-variant-numeric: tabular-nums; \}/);
  assert.match(table, /\.lp-comparison-table \.text \{ text-align: center; \}/);
});

test("a chart prints its values the way a report writes numbers", () => {
  assert.equal(formatChartNumber(2320), "2,320");
  assert.equal(formatChartNumber(2100), "2,100");
  assert.equal(formatChartNumber(300), "300");
  assert.equal(formatChartNumber(0), "0");
  assert.equal(formatChartNumber(1234567), "1,234,567");
  // A true minus sign (U+2212), the same character the report's tables use, not a hyphen.
  assert.equal(formatChartNumber(-620), "\u2212620");
  assert.equal(formatChartNumber(-1500), "\u22121,500");
  // Nothing is rounded: every digit that was sent is still there.
  assert.equal(formatChartNumber(1234.5678), "1,234.5678");
  assert.equal(formatChartNumber(0.125), "0.125");
  assert.equal(formatChartNumber(-0.5), "\u22120.5");
  // A number that only prints in exponent form keeps that form.
  assert.equal(formatChartNumber(1e21), "1e+21");
  assert.equal(formatChartNumber(-1e-7), "\u22121e-7");
});

test("a grouped bar chart's labels, ticks and hidden table all use the formatted numbers", () => {
  const rows = [
    { label: "Organic", previous: 2100, current: 2320 },
    { label: "Paid ads", previous: 300, current: -620 },
    { label: "Affiliate", previous: 600, current: 700 },
  ];
  const model = readSeriesChart(rows, { seriesFields: ["previous", "current"], seriesLabels: ["23 Sep", "24 Sep"] });
  const plot = barChartModel(model, "grouped");
  const labels = barRows(plot, "grouped").flatMap((row) => row.segments.map((segment) => formatChartNumber(segment.value)));
  assert.deepEqual(labels, ["2,100", "2,320", "300", "\u2212620", "600", "700"]);
  assert.deepEqual(chartTable(model, "SGD").rows[1], { label: "Paid ads", cells: ["300", "\u2212620"] });
  // The ticks cross zero, so the negative ones carry the same minus sign.
  const ticks = plot.ticks.map(formatChartNumber);
  assert.ok(ticks.some((tick) => tick.startsWith("\u2212")));
  assert.ok(ticks.every((tick) => !tick.includes("-")));
  // A category that is a number is a name, not a value, and is not grouped.
  assert.deepEqual(readSeriesChart([{ label: 2024, v: 1 }], { seriesFields: ["v"] }).labels, ["2024"]);
});

test("grouped bars move apart when their value labels are wider than the gap", async () => {
  const rows = [
    { label: "Organic", previous: 2100, current: 2320 },
    { label: "Paid ads", previous: 300, current: -620 },
  ];
  const model = readSeriesChart(rows, { seriesFields: ["previous", "current"] });
  // "2,100" is the widest label: five characters, one more than the digits alone.
  assert.equal(widestValueLabel(barRows(barChartModel(model, "grouped"), "grouped")), 5);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-series-plot\.labelled \.lp-series-band \{ font: var\(--meta\); gap: max\(16px, calc\(var\(--lp-value-chars, 0\) \* 1ch - 12px\)\); \}/);
});

test("a comparison cell prints a number the way a chart does and text as written", () => {
  // A JSON number is grouped with commas and takes a true minus sign (2026-09-25).
  assert.equal(cellText(12400), "12,400");
  assert.equal(cellText(-620), "\u2212620");
  assert.equal(cellText(1234.5678), "1,234.5678");
  assert.equal(cellText(0), "0");
  assert.equal(cellText(0.5), "0.5");
  // Text is still drawn exactly as written, even when it looks like a number.
  assert.equal(cellText("12000"), "12000");
  assert.equal(cellText("3.1%"), "3.1%");
  assert.equal(cellText(true), "true");
  assert.equal(cellText("Low"), "Low");
  assert.equal(cellText(""), null);
  assert.equal(cellText(Number.NaN), null);
  assert.equal(cellText(null), null);
  assert.equal(cellText(undefined), null);
});

test("a numeric comparison column prints grouped values at the line's end, previous included", () => {
  const rows = [
    { label: "Search", cells: [{ value: 12400, previous: 11800 }, { value: "High" }] },
    { label: "Social", cells: [{ value: -620, previous: 1500 }, { value: "Low" }] },
  ];
  const numeric = numericColumns(rows, 2);
  assert.deepEqual(numeric, [true, false]);
  assert.equal(columnAlignment(numeric, 0), "end");
  assert.deepEqual(rows.map((row) => cellText(row.cells[0].value)), ["12,400", "\u2212620"]);
  assert.deepEqual(rows.map((row) => cellText(row.cells[0].previous)), ["11,800", "1,500"]);
});

test("a comparison cell takes one of the six chip tones and nothing else", () => {
  assert.deepEqual([...CELL_TONES], ["default", "accent", "info", "positive", "warning", "danger"]);
  for (const tone of CELL_TONES) assert.equal(cellTone({ value: "Submitted", tone }), tone);
  // An unknown or misspelt tone, the old name neutral, a bare scalar cell and a cell without
  // one are drawn plain.
  assert.equal(cellTone({ value: "Missing", tone: "success" }), null);
  assert.equal(cellTone({ value: "Missing", tone: "neutral" }), null);
  assert.equal(cellTone({ value: "Missing", tone: 3 }), null);
  assert.equal(cellTone({ value: "Missing" }), null);
  assert.equal(cellTone("Missing"), null);
  assert.equal(cellTone(null), null);
});

test("a toned cell is a chip-coloured badge around the words that name the state", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const renderComparisonTable"), source.indexOf("\nexport {"));
  // The badge wraps the value; its text is the cell's own words, so a screen reader reads
  // the state and colour is never the only signal. The clamp stays on the inner span.
  assert.match(block, /const tone = cellTone\(cell\);/);
  assert.match(block, /\{tone \? <span className="lp-comparison-tone" data-tone=\{tone\}>\{value\}<\/span> : value\}/);
  assert.match(block, /<span \{\.\.\.printPart\(component, "cell", "clamp"\)\}>/);
  // highlight is still a class on the cell, so the two can be combined.
  assert.match(block, /record\?\.highlight === true \? "highlight" : ""/);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  const tokens = { accent: ["--accent", "--accent-soft"], info: ["--tone-info-fg", "--tone-info-bg"], positive: ["--tone-success-fg", "--tone-success-bg"], warning: ["--tone-warning-fg", "--tone-warning-bg"], danger: ["--tone-danger-fg", "--tone-danger-bg"] };
  for (const [tone, [fg, bg]] of Object.entries(tokens)) {
    const rule = css.slice(css.indexOf(`.lp-comparison-tone[data-tone="${tone}"]`)).split("\n")[0];
    assert.match(rule, new RegExp(`color: var\\(${fg}\\); background: var\\(${bg}\\);`), tone);
  }
  // Default is the chip's outline look: muted words in a hairline pill.
  assert.match(css, /\.lp-comparison-tone \{ display: inline-block; max-width: 100%; box-sizing: border-box; padding: 1px 7px; border: 1px solid var\(--hairline\); border-radius: var\(--radius-pill\); color: var\(--ink-2\);/);
});

test("a column unit is read only from a non-empty string and never decides alignment", () => {
  assert.equal(columnUnit({ label: "Revenue", unit: "SGD" }), "SGD");
  assert.equal(columnUnit({ label: "Revenue", unit: "" }), null);
  assert.equal(columnUnit({ label: "Revenue", unit: " " }), null);
  assert.equal(columnUnit({ label: "Revenue", unit: 3 }), null);
  assert.equal(columnUnit({ label: "Revenue" }), null);
  assert.equal(columnUnit(null), null);
  // A unit on a text column leaves it centred; alignment follows the values alone.
  const rows = [{ label: "Harbor", cells: [{ value: "Missing" }, { value: 12400 }] }];
  assert.deepEqual(numericColumns(rows, 2), [false, true]);
});

test("a column unit is a smaller line under the header, read as part of its name", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const renderComparisonTable"), source.indexOf("\nexport {"));
  // The header reads "Sales (SGD)": the brackets are hidden text, the unit is visible.
  assert.match(block, /<span className="lp-comparison-unit">\s*<span className="a2ui-visually-hidden"> \(<\/span>\s*<span \{\.\.\.printPart\(component, "colUnit", "clamp"\)\}>\{unit\}<\/span>\s*<span className="a2ui-visually-hidden">\)<\/span>/);
  // It sits inside the header cell, so it takes the column's alignment class.
  assert.match(block, /<th key=\{`column-\$\{index\}`\} scope="col" className=\{alignmentClass\(numeric, index\)\}>/);
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-comparison-table \.lp-comparison-unit \{ display: block; font-size: calc\(11px \* var\(--lp-text-zoom, 1\)\); font-weight: 400; color: var\(--muted\); \}/);
});

test("a metric strip prints its numbers through the same rule", async () => {
  const source = await readFile(new URL("../src/core/components/cards.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("function metricValue"), source.indexOf("const renderEditorialCard"));
  assert.match(block, /return cellText\(value\) \?\? "—";/);
  // The value that is drawn and the one that sizes the strip are the same text.
  assert.match(block, /const value = metricValue\(item\.value\);/);
  assert.match(block, /items\.map\(\(item\) => metricValue\(item\.value\)\.length\)/);
  assert.doesNotMatch(block, /String\(item\.value/);
});

test("point markers stay round however far the plot is stretched", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  for (const [name, next] of [
    ["const renderLineChart", "const renderAreaChart"],
  ]) {
    const block = source.slice(source.indexOf(name), source.indexOf(next));
    // The plot is stretched to the card's width, which turns a circle drawn inside
    // it into an ellipse — 2.65 times wider than tall at 848px. Markers are laid
    // over the plot instead; the line, the gridlines and the endpoints are not.
    assert.doesNotMatch(block, /<circle/, name);
    assert.match(block, /className="lp-trend-plot-box" aria-hidden="true"/, name);
    assert.match(block, /className="lp-trend-plot" viewBox="0 0 320 124" preserveAspectRatio="none"/, name);
    assert.match(block, /className="lp-chart-grid" x1="18" y1="60" x2="302" y2="60"/, name);
    assert.match(block, /markerPlacement\(point\.x, point\.y, /, name);
  }
  assert.match(source, /left: `\$\{\(\(x \/ TREND_VIEWBOX\.width\) \* 100\)\.toFixed\(4\)\}%`/);
  assert.match(source, /top: `\$\{\(\(y \/ TREND_VIEWBOX\.height\) \* 100\)\.toFixed\(4\)\}%`/);
  const marker = css.slice(css.indexOf(".a2ui-surface .lp-chart-marker {"), css.indexOf(".a2ui-surface .lp-chart-grid"));
  assert.match(marker, /width: var\(--lp-marker-size\);/);
  assert.match(marker, /height: var\(--lp-marker-size\);/);
  assert.match(marker, /border-radius: 50%;/);
  // The circles are gone, so nothing may still be styled as one.
  assert.doesNotMatch(css, /lp-chart-point/);
});

/* ---------------------------------------------------- the report standard */

test("past eight categories a bar chart turns sideways whatever its labels say", () => {
  // The label rule alone keeps "W1".."W16" upright, in 17px columns holding four
  // grouped bars of 4px each. Eight is the width this chart was measured at, so
  // nothing drawn before the report limits changes.
  assert.equal(rowLabelLayout(["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8"]), "flat");
  assert.equal(
    rowLabelLayout(Array.from({ length: 16 }, (_value, index) => `W${index + 1}`)),
    "horizontal",
  );
  assert.equal(
    rowLabelLayout(Array.from({ length: 9 }, (_value, index) => `${index + 1}`)),
    "horizontal",
  );
});

test("a month of daily points keeps only its end markers, and the data keeps all of them", () => {
  const month = Array.from({ length: 31 }, (_value, index) => ({
    day: `09-${String(index + 1).padStart(2, "0")}`,
    spend: 1000 + index * 7,
  }));
  const model = readSeriesChart(month, { labelField: "day", seriesFields: ["spend"] });

  assert.equal(model.labels.length, 31);
  assert.equal(showsPointMarkers(model), false);
  // 18 points is the last spacing that still reads as separate markers.
  assert.equal(showsPointMarkers(readSeriesChart(month.slice(0, 18), { labelField: "day", seriesFields: ["spend"] })), true);
  assert.equal(showsPointMarkers(readSeriesChart(month.slice(0, 19), { labelField: "day", seriesFields: ["spend"] })), false);
  // Every twelve-point chart drawn before this change keeps every marker.
  assert.equal(showsPointMarkers(readSeriesChart(month.slice(0, 12), { labelField: "day", seriesFields: ["spend"] })), true);
  // Nothing leaves the chart: the line and the text table still carry all 31.
  assert.equal(linePaths(model, { x: 18, y: 18, width: 284, height: 84 })[0].points.length, 31);
  assert.equal(chartTable(model, "USD").rows.length, 31);
});

test("the report limits are drawn, not truncated", async () => {
  const charts = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const cards = await readFile(new URL("../src/core/components/cards.tsx", import.meta.url), "utf8");
  // The metric strip used to drop everything past the fourth KPI. A report carries
  // six to ten, and the renderer never silently loses one.
  assert.match(cards, /const METRIC_MAX_CELLS = 12;/);
  assert.match(cards, /\.slice\(\n\s+0,\n\s+METRIC_MAX_CELLS,\n\s+\)/);
  assert.doesNotMatch(cards, /resolveRecordList\(component\.items[^)]*\)\.slice\(0, 4\)/);
  // A nine-row channel table grows downwards and a sixth column scrolls sideways. The
  // catalog limits are enforced on the server, so the table slices neither.
  const table = charts.slice(charts.indexOf("const renderComparisonTable"), charts.indexOf("\nexport {"));
  assert.doesNotMatch(charts, /COMPARISON_MAX_/);
  assert.doesNotMatch(table, /\.slice\(/);
  // Only the two ends keep a marker once the points crowd.
  assert.match(charts, /if \(!everyMarker && index !== 0 && !last\) return null;/);
});

test("a stat value gives way in size, never in content, and one strip keeps one size", async () => {
  const cards = await readFile(new URL("../src/core/components/cards.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/styles/semantic-print-fit.css", import.meta.url), "utf8");
  // The strip publishes its longest value once, so no cell sizes itself alone.
  assert.match(cards, /"--lp-stat-chars": Math\.max\(\s*1,\s*\.\.\.items\.map/);
  assert.match(cards, /<span className="lp-stat-fit">\{value\}<\/span>/);
  // 1em keeps the pack's own size whenever the value fits, so older cards do not move.
  assert.match(css, /\.lp-stat-fit \{[^}]*font-size: min\(1em, calc\(\(\(100cqi \+ 20px - var\(--lp-stat-inset, 0px\)\)/s);
  assert.match(css, /\.lp-metric \{ container-type: inline-size; \}/);
  // Every rule that removes a row-start cell's padding hands the same 10px back.
  const zeroed = css.match(/padding-left: 0;/g)?.length ?? 0;
  assert.equal(css.match(/--lp-stat-inset: 10px;/g)?.length ?? 0, zeroed);
  assert.doesNotMatch(css, /\.lp-stat-num[^{]*\{[^}]*text-overflow/);
});

/* ------------------------------------------------------------------ radar */

const VENDOR_AXES = ["Uptime", "Support", "Pricing", "Security", "Roadmap"];
const LIMIT_AXES = ["Price", "Support", "Security", "Roadmap", "Onboarding", "Integrations"];

test("a radar name sits outside its own vertex, anchored by the side it is on", () => {
  const layout = radarLayout(VENDOR_AXES);
  assert.equal(layout.row, false);
  // Five short names fit at the radius S16 already drew at, so nothing shrank.
  assert.equal(layout.radius, 68);
  assert.deepEqual(
    layout.labels.map((label) => [label.lines.join(" "), label.anchor, label.rise]),
    [
      ["Uptime", "middle", "above"],
      ["Support", "start", "above"],
      ["Pricing", "start", "below"],
      ["Security", "end", "below"],
      ["Roadmap", "end", "above"],
    ],
  );
  // Clockwise from twelve: the right-hand names start to the right of the
  // centre line and the left-hand ones end to the left of it.
  const centre = layout.centre.x;
  assert.ok(layout.labels[1].x > centre && layout.labels[2].x > centre);
  assert.ok(layout.labels[3].x < centre && layout.labels[4].x < centre);
  assert.equal(layout.labels[0].x, centre);
  // Nothing hangs outside the box, on either edge or either end.
  for (const label of layout.labels) {
    const width = Math.max(...label.lines.map((line) => 6 + line.length * 8));
    const left = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - width : label.x - width / 2;
    assert.ok(left >= 0, label.lines[0]);
    assert.ok(left + width <= layout.width, label.lines[0]);
    assert.ok(label.top >= 0 && label.top + label.lines.length * 14 <= layout.height, label.lines[0]);
  }
});

test("six axes get the sixth anchor pair, and the polygon shrinks to make room", () => {
  const layout = radarLayout(LIMIT_AXES);
  assert.equal(layout.row, false);
  assert.deepEqual(
    layout.labels.map((label) => [label.anchor, label.rise]),
    [
      ["middle", "above"],
      ["start", "above"],
      ["start", "below"],
      ["middle", "below"],
      ["end", "below"],
      ["end", "above"],
    ],
  );
  // "Integrations" is one unbreakable word wider than the column the natural
  // radius leaves it, so the radius steps down until the word fits whole.
  assert.ok(layout.radius < 68 && layout.radius >= 44);
  assert.equal(layout.radius, 48);
  assert.deepEqual(layout.labels.map((label) => label.lines.length), [1, 1, 1, 1, 1, 1]);
  // The box is trimmed to the names it actually holds, and the polygon stays inside it.
  assert.equal(Math.min(...layout.labels.map((label) => label.top)), 0);
  assert.equal(Math.max(...layout.labels.map((label) => label.top + label.lines.length * 14)), layout.height);
  assert.ok(layout.centre.y - layout.radius >= 0);
  assert.ok(layout.centre.y + layout.radius <= layout.height);
  // One character wider and even the smallest polygon cannot leave room for
  // that one word, so every name drops to the row: this is the real limit, not
  // a number that happens to pass.
  const wider = radarLayout(LIMIT_AXES.map((axis) => (axis === "Integrations" ? "Integrationss" : axis)));
  assert.equal(wider.row, true);
  assert.deepEqual(wider.labels, []);
});

test("a CJK axis name wraps between characters instead of turning the chart into a row", () => {
  const layout = radarLayout(["价格", "支持", "安全", "路线图", "上手难度", "集成能力"]);
  assert.equal(layout.row, false);
  assert.equal(layout.radius, 68);
  assert.deepEqual(layout.labels.map((label) => label.lines), [["价格"], ["支持"], ["安全"], ["路线图"], ["上手难度"], ["集成能力"]]);
  // A long Chinese name has no spaces, so it may only break between characters.
  const long = radarLayout(["客户端访问稳定性", "支持", "安全", "路线图", "上手难度", "集成"]);
  assert.equal(long.row, false);
  assert.deepEqual(long.labels[0].lines, ["客户端访问稳定性"]);
  // Two Latin words wrap onto the second line the same rule gives the bar chart.
  const wrapped = radarLayout(["Time to value", "Support quality", "Data residency", "Roadmap fit", "Onboarding effort", "Cost per seat"]);
  assert.deepEqual(wrapped.labels[1].lines, ["Support", "quality"]);
  assert.ok(wrapped.labels.every((label) => label.lines.length <= MAX_LABEL_LINES));
});

test("names that cannot be placed all fall back to the row together, never half and half", () => {
  const layout = radarLayout([
    "Implementation effort",
    "Security certifications",
    "Documentation coverage",
    "Partner ecosystem",
    "Total cost of ownership",
  ]);
  assert.equal(layout.row, true);
  assert.deepEqual(layout.labels, []);
  // The drawing keeps its full size, and the box keeps only the drawing.
  assert.equal(layout.radius, 68);
  assert.equal(layout.height, 2 * (68 + 8));
  // One unplaceable name is enough: the other four would have fitted alone.
  const mixed = radarLayout([...VENDOR_AXES.slice(0, 4), "Documentation coverage"]);
  assert.equal(mixed.row, true);
  assert.deepEqual(mixed.labels, []);
});

test("the radar grid is drawn from the same geometry as the faces", () => {
  const layout = radarLayout(LIMIT_AXES);
  const grid = radarGrid(6, layout.radius, layout.centre);
  // Two rings, at half and at the top of the declared 0-1 range.
  assert.equal(grid.rings.length, 2);
  assert.equal(grid.spokes.length, 6);
  // The outer ring runs through the vertices the spokes end at, and the inner
  // one is exactly half the way out, so a reader can place a value on an axis.
  for (let index = 0; index < 6; index += 1) {
    assert.ok(Math.abs(grid.rings[1][index].x - grid.spokes[index].x) < 1e-9);
    assert.ok(Math.abs(grid.rings[1][index].y - grid.spokes[index].y) < 1e-9);
    assert.ok(Math.abs(grid.rings[0][index].x - (layout.centre.x + grid.spokes[index].x) / 2) < 1e-9);
  }
  // A face of all ones lands on the outer ring; a score outside 0-1 is clamped
  // there too, because the axis stops at the ring.
  const full = radarPoints([1, 1, 1, 1, 1, 1], layout.radius, layout.centre);
  assert.deepEqual(full, grid.spokes);
  assert.deepEqual(radarPoints([3.5, 1, 1, 1, 1, 1], layout.radius, layout.centre)[0], grid.spokes[0]);
  // A row with no number sits at the centre rather than breaking the shape.
  assert.deepEqual(radarPoints([null], layout.radius, layout.centre)[0], layout.centre);
  // Twelve o'clock, clockwise: the first vertex is straight up from the centre.
  assert.ok(Math.abs(grid.spokes[0].x - layout.centre.x) < 1e-9);
  assert.ok(grid.spokes[0].y < layout.centre.y);
  assert.ok(grid.spokes[1].x > layout.centre.x && grid.spokes[1].y < layout.centre.y);
});

test("the radar draws its grid with a token the shipped stylesheet has, and names every value", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/styles/semantic-page-frame.css", import.meta.url), "utf8");
  // `.l-hair` only ever had a rule in the Atlas Lab demo stylesheet, so the two
  // guide circles drawn with it painted nothing in a shipped card.
  assert.doesNotMatch(source, /l-hair/);
  assert.match(source, /className="lp-chart-grid"/);
  assert.match(css, /\.a2ui-surface \.lp-chart-grid \{ stroke: var\(--hairline\)/);
  // Every axis is valued in text beside the drawing, the way the share and ring
  // charts name every slice and track.
  const radar = source.slice(source.indexOf("function RadarValues"), source.indexOf("const renderRadarInsightChart"));
  assert.match(radar, /<RadarValues component=\{component\} model=\{model\} unit=\{legend \? null : unit\} \/>/);
  assert.match(radar, /chartTable\(model, null\)/);
  // The names are not rotated, and the drawing is not stretched.
  assert.doesNotMatch(source.slice(source.indexOf("function RadarPlot"), source.indexOf("function RadarValues")), /rotate|writing-mode|preserveAspectRatio="none"/);
  assert.match(css, /\.a2ui-surface \.lp-radar-axis \{ font: var\(--meta\); fill: var\(--muted\); \}/);
});

test("a radar value column holds its own head, so a series name is never broken", () => {
  const scores = [
    { label: "Price", acme: 0.82, northwind: 0.54 },
    { label: "Support", acme: 0.61, northwind: 0.88 },
    { label: "Security", acme: 0.93, northwind: 0.72 },
  ];
  const two = readSeriesChart(scores, { labelField: "label", seriesFields: ["acme", "northwind"], seriesLabels: ["Acme", "Northwind"] });
  // "Northwind" is nine characters; a 38px column broke it into "North" and "wind".
  assert.equal(radarValueColumn(two), 6 + 9 * 8);
  // One series has no head at all, so the column only has to hold a 0-1 score.
  const one = readSeriesChart(scores.map(({ label, acme }) => ({ label, acme })), { labelField: "label", seriesFields: ["acme"], seriesLabels: ["Acme"] });
  assert.equal(radarValueColumn(one), 38);
  // Past the cap the head wraps rather than eating the axis names' half of the row.
  const wide = readSeriesChart(scores, {
    labelField: "label",
    seriesFields: ["acme", "northwind"],
    seriesLabels: ["Acme Corporation International", "Northwind"],
  });
  assert.equal(radarValueColumn(wide), 96);
});

test("a wider primary cell is sized for the strip's narrowest cell", async () => {
  const cards = await readFile(new URL("../src/core/components/cards.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/styles/semantic-print-fit.css", import.meta.url), "utf8");
  // The primary track is 1.22fr, so without the scale its value came out a size larger
  // than its neighbours on a narrow card.
  assert.match(cards, /"--lp-stat-scale": 1 \/ 1\.22/);
  assert.match(css, /\* var\(--lp-stat-scale, 1\) - 20px\)/);
});
