/**
 * Geometry and text for the multi-series charts.
 *
 * The renderer only ever receives records plus the field names to read; it
 * never reshapes or pads the data. Everything that can be decided without JSX
 * lives here so it stays testable and so `charts.tsx` keeps no numbers of its
 * own. Colour is chosen by series index through the `--series-1..4` tokens, so
 * this module returns indices, never colour values.
 */

export type ChartRecord = Readonly<Record<string, unknown>>;

/** How many series one chart may draw; the compiler rejects more upstream. */
export const MAX_SERIES = 4;

/** Stroke patterns per series index, so a line is identifiable without colour. */
export const SERIES_DASH: readonly (string | undefined)[] = [undefined, "7 4", "2 4", "10 4 2 4"];

export type SeriesChartOptions = {
  labelField?: string | null;
  seriesFields?: readonly string[] | null;
  seriesLabels?: readonly string[] | null;
};

export type ChartSeries = {
  /** Record field this series reads. */
  field: string;
  /** Legend text: the author's label when given, otherwise the field name. */
  label: string;
  /** 0-based; picks the colour token and the dash pattern. */
  index: number;
  /** One entry per row, in row order. `null` means the row had no number. */
  values: (number | null)[];
};

export type SeriesChartModel = {
  labels: string[];
  series: ChartSeries[];
  /** Lower end of the drawn value axis (never above zero). */
  min: number;
  /** Upper end of the drawn value axis. */
  max: number;
  ticks: number[];
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** U+2212, the minus sign report text is written with ("−620"), not the hyphen `String()` prints. */
export const MINUS_SIGN = "−";

/**
 * A chart value as it is printed on the card, on its axis and in its text
 * alternative: the integer digits grouped in threes with a comma, and a true
 * minus sign, so 2320 reads "2,320" and -620 reads "−620" — the way the numbers
 * in a report's tables and sentences are written. Nothing is rounded: every
 * digit `String()` prints is kept (1234.5678 → "1,234.5678"). A number that only
 * prints in exponent form (1e21, 1e-7) keeps that form apart from its sign.
 *
 * Only values go through here. A category name that happens to be a number,
 * such as the year 2024, is a label and is printed as sent.
 */
export function formatChartNumber(value: number): string {
  const plain = String(value);
  const negative = plain.startsWith("-");
  const digits = negative ? plain.slice(1) : plain;
  const match = /^(\d+)(\.\d+)?$/.exec(digits);
  const body = match ? match[1].replace(/\B(?=(\d{3})+$)/g, ",") + (match[2] ?? "") : digits;
  return negative ? `${MINUS_SIGN}${body}` : body;
}

function readLabel(row: ChartRecord, field: string, index: number): string {
  const value = row[field];
  if (typeof value === "string" && value.length > 0) return value;
  if (isFiniteNumber(value)) return String(value);
  return `Row ${index + 1}`;
}

function niceStep(rough: number): number {
  if (!(rough > 0)) return 1;
  const exponent = Math.floor(Math.log10(rough));
  const magnitude = 10 ** exponent;
  const fraction = rough / magnitude;
  const step = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return step * magnitude;
}

/**
 * Rounded axis bounds and tick values. The axis always contains zero so bar
 * lengths stay proportional to the numbers they show.
 */
export function valueAxis(
  values: readonly number[],
  targetTicks = 4,
  includeZero = true,
): { min: number; max: number; ticks: number[] } {
  const finite = values.filter(isFiniteNumber);
  const rawMin = includeZero ? Math.min(0, ...finite) : Math.min(...finite);
  const rawMax = includeZero ? Math.max(0, ...finite) : Math.max(...finite);
  const span = rawMax - rawMin;
  if (span === 0) return { min: 0, max: 1, ticks: [0, 1] };
  const step = niceStep(span / Math.max(1, targetTicks));
  const min = Math.floor(rawMin / step) * step;
  const max = Math.ceil(rawMax / step) * step;
  const ticks: number[] = [];
  // Integer arithmetic on the step index avoids float drift on tick labels.
  for (let index = 0; min + index * step <= max + step / 1000; index += 1) {
    ticks.push(Number((min + index * step).toPrecision(12)));
  }
  return { min, max, ticks };
}

/**
 * Normalizes the bound rows into a drawable model, or `null` when there is
 * nothing honest to draw. `null` is what sends the component to its catalog
 * fallback; the renderer never draws half a chart.
 *
 * `seriesFields` is required. Without it there is no chart: JSON object key
 * order is not reliable across platforms and storage, so working the series
 * out from the rows would colour and order them differently on each client.
 */
export function readSeriesChart(
  rows: readonly ChartRecord[],
  options: SeriesChartOptions = {},
): SeriesChartModel | null {
  const usable = rows.filter((row): row is ChartRecord => typeof row === "object" && row !== null && !Array.isArray(row));
  if (usable.length === 0) return null;

  const labelField = options.labelField && options.labelField.length > 0 ? options.labelField : "label";
  const fields = (options.seriesFields ?? [])
    .filter((field) => typeof field === "string" && field.length > 0)
    .slice(0, MAX_SERIES);
  if (fields.length === 0) return null;

  const labels = (options.seriesLabels ?? []).filter((label) => typeof label === "string" && label.length > 0);
  const series: ChartSeries[] = fields.map((field, index) => ({
    field,
    // Labels only apply when the author gave one per field; a partial list
    // would silently rename the wrong series.
    label: labels.length === fields.length ? labels[index] : field,
    index,
    values: usable.map((row) => (isFiniteNumber(row[field]) ? row[field] : null)),
  }));
  if (series.every((entry) => entry.values.every((value) => value === null))) return null;

  const axis = valueAxis(series.flatMap((entry) => entry.values.filter(isFiniteNumber)));
  return {
    labels: usable.map((row, index) => readLabel(row, labelField, index)),
    series,
    min: axis.min,
    max: axis.max,
    ticks: axis.ticks,
  };
}

/**
 * A line is read for its shape, so it fills the plot between its own extremes
 * instead of being pinned to zero.
 */
export function lineChartModel(model: SeriesChartModel): SeriesChartModel {
  const values = model.series.flatMap((entry) => entry.values.filter(isFiniteNumber));
  if (values.length === 0) return model;
  const axis = valueAxis(values, 3, false);
  return { ...model, min: axis.min, max: axis.max, ticks: axis.ticks };
}

/** Where a value sits on the axis, as a percentage from the axis minimum. */
export function axisPercent(model: Pick<SeriesChartModel, "min" | "max">, value: number): number {
  const span = model.max - model.min;
  if (span <= 0) return 0;
  return ((value - model.min) / span) * 100;
}

export type BarSegment = {
  seriesIndex: number;
  /** Percentage of the axis this segment covers. */
  sizePercent: number;
  /** Percentage from the axis minimum to where the segment begins. */
  startPercent: number;
  value: number;
};

export type BarRow = {
  label: string;
  segments: BarSegment[];
};

export type BarVariant = "grouped" | "stacked";

/**
 * A stacked chart is measured against its row totals, not its single values;
 * scaling it like a grouped chart would push the top of every stack off the plot.
 */
export function barChartModel(model: SeriesChartModel, variant: BarVariant): SeriesChartModel {
  if (variant !== "stacked") return model;
  const totals = model.labels.flatMap((_label, rowIndex) => {
    let positive = 0;
    let negative = 0;
    for (const entry of model.series) {
      const value = entry.values[rowIndex];
      if (value === null || value === undefined) continue;
      if (value < 0) negative += value;
      else positive += value;
    }
    return [positive, negative];
  });
  const axis = valueAxis(totals);
  return { ...model, min: axis.min, max: axis.max, ticks: axis.ticks };
}

/**
 * Bar rectangles per row. Grouped bars all grow from the zero line; stacked
 * bars sit on top of each other in series order. Rows with a missing value
 * simply have one fewer segment — nothing is padded to zero.
 */
/**
 * The longest value label an upright bar chart prints, in characters. Grouped
 * labels sit centred over bars 18px wide, so a label wider than the gap to the
 * next bar ran into its neighbour ("2,1002,320"); the stylesheet widens the gap
 * between the bars of one category by this many digit widths.
 */
export function widestValueLabel(rows: readonly BarRow[]): number {
  return rows.reduce(
    (widest, row) => row.segments.reduce((most, segment) => Math.max(most, formatChartNumber(segment.value).length), widest),
    0,
  );
}

export function barRows(model: SeriesChartModel, variant: BarVariant): BarRow[] {
  const zero = axisPercent(model, 0);
  return model.labels.map((label, rowIndex) => {
    const segments: BarSegment[] = [];
    let stackTop = zero;
    let stackBottom = zero;
    for (const entry of model.series) {
      const value = entry.values[rowIndex];
      if (value === null || value === undefined) continue;
      const point = axisPercent(model, value);
      if (variant === "stacked") {
        const size = Math.abs(point - zero);
        // Negative stacked values grow downwards from the same baseline; the
        // compiler rejects them, but the renderer must not overlap if one slips through.
        const start = value < 0 ? stackBottom - size : stackTop;
        if (value < 0) stackBottom -= size;
        else stackTop += size;
        segments.push({ seriesIndex: entry.index, sizePercent: size, startPercent: start, value });
      } else {
        segments.push({
          seriesIndex: entry.index,
          sizePercent: Math.abs(point - zero),
          startPercent: Math.min(point, zero),
          value,
        });
      }
    }
    return { label, segments };
  });
}

/**
 * The end of an upright column that is rounded. The end on the zero line is
 * always square and only the free end, away from zero, is rounded: the top of
 * a positive column, the bottom of a negative one. In a stack only the outermost
 * segment on each side of zero has a free end; every other segment touches a
 * neighbour at both ends. A segment with no length draws nothing, so it has no
 * end to round. Horizontal rows are an 8px track and stay square at
 * both ends, so they never ask.
 */
export type RoundedBarEnd = "top" | "bottom" | null;

export function roundedBarEnd(row: BarRow, segment: BarSegment, variant: BarVariant): RoundedBarEnd {
  if (!(segment.sizePercent > 0) || segment.value === 0) return null;
  const positive = segment.value > 0;
  if (variant === "stacked") {
    const sameSide = row.segments.filter((item) => item.sizePercent > 0 && item.value !== 0 && item.value > 0 === positive);
    // Series stack in order, so the last one on a side is the one furthest from zero.
    if (sameSide[sameSide.length - 1]?.seriesIndex !== segment.seriesIndex) return null;
  }
  return positive ? "top" : "bottom";
}

export type BarLayout = {
  variant: BarVariant;
  horizontal: boolean;
  /** Author-supplied series names; an unnamed single series needs no legend. */
  named: boolean;
};

/**
 * Whether every bar can carry its own value beside or above it.
 * Horizontal rows always have room beside the track; a vertical group only has
 * room while the labels stay wider apart than they are long, which is eight
 * bars across a 390px card. Stacked segments never do: their end is a running
 * total the renderer is not allowed to compute.
 */
export function showsValueLabels(model: SeriesChartModel, layout: BarLayout): boolean {
  if (layout.variant === "stacked") return false;
  if (layout.horizontal) return true;
  return model.series.length <= 2 && model.labels.length * model.series.length <= 8;
}

/** A value axis only appears when the bars could not be labelled directly. */
export function showsValueAxis(model: SeriesChartModel, layout: BarLayout): boolean {
  return !showsValueLabels(model, layout);
}

/**
 * One unnamed series needs nothing to tell it apart from another, so it
 * draws without a legend.
 */
export function showsLegend(model: SeriesChartModel, named: boolean): boolean {
  return model.series.length > 1 || named;
}

/** Inline size of the line plot inside the narrowest card (310px x 284/320). */
const NARROW_PLOT_WIDTH = 275;

/** Smallest gap between two markers that still reads as two points, in px. */
const MARKER_MIN_GAP = 16;

/**
 * Whether every point on a line or an area gets its own marker.
 *
 * A month of daily points is 31 markers across 275px: 9px apart, drawn 5.5px
 * wide, which turns the line into a chain of beads and hides the shape the chart
 * exists to show. Past that only the two endpoints keep a marker, because those
 * are the points the endpoint values name. Nothing is dropped from the data or
 * the text table — this is the marker layer only, and a chart inside the old
 * twelve-point limit is unchanged.
 */
export function showsPointMarkers(model: SeriesChartModel): boolean {
  if (model.labels.length < 2) return true;
  return NARROW_PLOT_WIDTH / (model.labels.length - 1) >= MARKER_MIN_GAP;
}

/**
 * Which series get their first and last value called out on a line. Three or
 * more sets of endpoint labels collide at 390px, so past two only the lead
 * series is labelled; the rest stay in the legend and in the text table.
 */
export function endpointSeries(model: SeriesChartModel): ChartSeries[] {
  return model.series.length <= 2 ? model.series : model.series.slice(0, 1);
}

/**
 * Ticks a narrow horizontal scale can label without crowding: the ends, plus
 * the middle one only when the tick count actually has a middle.
 */
export function edgeTicks(model: SeriesChartModel): number[] {
  const { ticks } = model;
  if (ticks.length <= 3) return ticks;
  const ends = [ticks[0], ticks[ticks.length - 1]];
  return ticks.length % 2 === 1 ? [ends[0], ticks[(ticks.length - 1) / 2], ends[1]] : ends;
}

export type LinePoint = { x: number; y: number; value: number };

/**
 * Point coordinates inside `plot`, plus the SVG path for each series. A run of
 * points breaks wherever a row has no number, so a gap reads as a gap.
 */
export function linePaths(
  model: SeriesChartModel,
  plot: { x: number; y: number; width: number; height: number },
): { seriesIndex: number; path: string; points: LinePoint[] }[] {
  const lastIndex = Math.max(1, model.labels.length - 1);
  return model.series.map((entry) => {
    const points: LinePoint[] = [];
    const commands: string[] = [];
    let penDown = false;
    entry.values.forEach((value, rowIndex) => {
      if (value === null || value === undefined) {
        penDown = false;
        return;
      }
      const x = plot.x + (rowIndex / lastIndex) * plot.width;
      const y = plot.y + plot.height - (axisPercent(model, value) / 100) * plot.height;
      points.push({ x, y, value });
      commands.push(`${penDown ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`);
      penDown = true;
    });
    return { seriesIndex: entry.index, path: commands.join(" "), points };
  });
}

/* ------------------------------------------------------------------ areas */

export type AreaVariant = "overlay" | "stacked";

export type AreaBand = {
  seriesIndex: number;
  /** Filled shapes, one per unbroken run of values. */
  areas: string[];
  /** The top edge of the same runs: the 2px stroke and the stacked seam. */
  lines: string[];
  points: LinePoint[];
};

/**
 * Stacked areas are measured against row totals, the way stacked bars are; an
 * overlay keeps the shared axis so the two shapes can be compared directly.
 * Either way the axis contains zero, because an area is read from its baseline.
 */
export function areaChartModel(model: SeriesChartModel, variant: AreaVariant): SeriesChartModel {
  if (variant !== "stacked") return model;
  const totals = model.labels.map((_label, rowIndex) =>
    model.series.reduce((sum, entry) => {
      const value = entry.values[rowIndex];
      return isFiniteNumber(value) ? sum + value : sum;
    }, 0),
  );
  const axis = valueAxis(totals);
  return { ...model, min: axis.min, max: axis.max, ticks: axis.ticks };
}

/**
 * The filled shapes and their top edges. A row with no number ends the run, so
 * a gap in the data is a gap in the area rather than a silent zero; the shape
 * always closes on the baseline, never on a rounded cap.
 */
export function areaBands(
  model: SeriesChartModel,
  variant: AreaVariant,
  plot: { x: number; y: number; width: number; height: number },
): AreaBand[] {
  const lastIndex = Math.max(1, model.labels.length - 1);
  const atX = (rowIndex: number) => plot.x + (rowIndex / lastIndex) * plot.width;
  const atY = (value: number) => plot.y + plot.height - (axisPercent(model, value) / 100) * plot.height;
  const base = model.labels.map(() => 0);
  return model.series.map((entry) => {
    const areas: string[] = [];
    const lines: string[] = [];
    const points: LinePoint[] = [];
    let run: { rowIndex: number; top: number; floor: number }[] = [];
    const close = () => {
      if (run.length >= 2) {
        const edge = run.map((step, index) => `${index === 0 ? "M" : "L"}${atX(step.rowIndex).toFixed(2)} ${atY(step.top).toFixed(2)}`);
        const floor = [...run]
          .reverse()
          .map((step) => `L${atX(step.rowIndex).toFixed(2)} ${atY(step.floor).toFixed(2)}`);
        lines.push(edge.join(" "));
        areas.push(`${edge.join(" ")} ${floor.join(" ")} Z`);
      }
      run = [];
    };
    entry.values.forEach((value, rowIndex) => {
      if (!isFiniteNumber(value)) {
        close();
        return;
      }
      const floor = variant === "stacked" ? base[rowIndex] : model.min;
      const top = variant === "stacked" ? floor + value : value;
      if (variant === "stacked") base[rowIndex] = top;
      run.push({ rowIndex, top, floor });
      points.push({ x: atX(rowIndex), y: atY(top), value });
    });
    close();
    return { seriesIndex: entry.index, areas, lines, points };
  });
}

/* ------------------------------------------------------------------ slices */

export type PieSlice = {
  label: string;
  value: number;
  /** 0-based slice order; picks the colour token, cycling past four. */
  index: number;
  /** Outline of the slice, with the hole already cut for a donut. */
  path: string;
};

/** Radius of the hole, as a share of the outer radius. A pie has none.
 *  0.618 is the ratio Swift Charts uses in its own donut example. */
const DONUT_HOLE = 0.618;

function arcPoint(centre: number, radius: number, degrees: number): [number, number] {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return [centre + radius * Math.cos(radians), centre + radius * Math.sin(radians)];
}

/**
 * An arc drawn as two halves. A single arc command whose ends round to the same
 * point draws nothing, which silently loses a track or a slice that covers the
 * whole circle; halving it keeps the two ends apart at every sweep.
 */
function arcPath(centre: number, radius: number, from: number, sweep: number): string {
  const middle = from + sweep / 2;
  const [x0, y0] = arcPoint(centre, radius, from);
  const [xm, ym] = arcPoint(centre, radius, middle);
  const [x1, y1] = arcPoint(centre, radius, from + sweep);
  const r = radius.toFixed(2);
  const clockwise = sweep >= 0 ? 1 : 0;
  return (
    `M${x0.toFixed(2)} ${y0.toFixed(2)}` +
    ` A${r} ${r} 0 0 ${clockwise} ${xm.toFixed(2)} ${ym.toFixed(2)}` +
    ` A${r} ${r} 0 0 ${clockwise} ${x1.toFixed(2)} ${y1.toFixed(2)}`
  );
}

/**
 * Slices in the order the rows arrived, sized by their share of the total.
 *
 * The share is geometry, not a number the card shows: the renderer never writes
 * a percentage or a total, because neither is a value the author bound. Rows
 * with no number, or a total of zero, produce nothing so the fallback runs.
 */
export function pieSlices(model: SeriesChartModel, donut: boolean, size = 100): PieSlice[] {
  const entry = model.series[0];
  if (!entry) return [];
  const values = entry.values.map((value) => (isFiniteNumber(value) && value > 0 ? value : 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return [];
  const centre = size / 2;
  const outer = centre * 0.84;
  const inner = donut ? outer * DONUT_HOLE : 0;
  let start = 0;
  return model.labels.map((label, rowIndex) => {
    const sweep = (values[rowIndex] / total) * 360;
    const end = start + sweep;
    const [xi1, yi1] = arcPoint(centre, inner, end);
    const outerArc = arcPath(centre, outer, start, sweep);
    // The inner edge runs back the other way, so it is drawn from the end angle.
    const innerArc = arcPath(centre, inner, end, -sweep).replace(/^M[^A]+/, "");
    const path = donut
      ? `${outerArc} L${xi1.toFixed(2)} ${yi1.toFixed(2)}${innerArc} Z`
      : `${outerArc} L${centre} ${centre} Z`;
    start = end;
    return { label, value: values[rowIndex], index: rowIndex, path };
  });
}

/**
 * Colour token for an ordered shape. There are four series colours, so a fifth
 * or sixth slice reuses the first two at a lower opacity; the name and value
 * next to every slice are what actually tells them apart.
 */
export function orderedTone(index: number): { series: number; dim: boolean } {
  return { series: (index % MAX_SERIES) + 1, dim: index >= MAX_SERIES };
}

/* ------------------------------------------------------------------ rings */

export type RadialTrack = {
  label: string;
  value: number;
  /** 0-based track order, outside in; picks the colour token. */
  index: number;
  radius: number;
  /** Full circle in the track colour's groove. */
  path: string;
};

/** Outermost track radius, the widest step inwards, and the smallest track. */
const RADIAL_OUTER = 44;
const RADIAL_STEP = 12;
const RADIAL_INNERMOST = 14;

/**
 * One track per row, outside in, scaled against the largest value in the set.
 *
 * The scale is the renderer's own reading of the bound numbers, the way the
 * bar chart already sizes its bars; the card still shows only the values
 * the author bound, never a share or a total.
 */
export function radialTracks(model: SeriesChartModel, size = 100): RadialTrack[] {
  const entry = model.series[0];
  if (!entry) return [];
  const values = entry.values.map((value) => (isFiniteNumber(value) && value > 0 ? value : 0));
  const top = Math.max(...values);
  if (!(top > 0)) return [];
  const centre = size / 2;
  // Four tracks need a tighter step, or the innermost ring would be narrower
  // than the groove it is drawn in.
  const step = Math.min(RADIAL_STEP, (RADIAL_OUTER - RADIAL_INNERMOST) / Math.max(1, model.labels.length - 1));
  return model.labels.map((label, rowIndex) => {
    const radius = RADIAL_OUTER - rowIndex * step;
    // A full turn stops a thousandth short of closing, so the ends stay apart.
    const sweep = Math.min((values[rowIndex] / top) * 360, 359.999);
    return {
      label,
      value: values[rowIndex],
      index: rowIndex,
      radius,
      path: arcPath(centre, radius, 0, sweep),
    };
  });
}

/* --------------------------------------------------------------- scatter */

export type ScatterPoint = {
  label: string;
  index: number;
  /** Plot coordinates. */
  x: number;
  y: number;
  /** Marker radius; constant unless a third field carries a weight. */
  radius: number;
  /** Bound values in series order, for the text alternative and the labels. */
  values: number[];
};

/** Point radius range. The small end still clears a 24px target with its label. */
const POINT_MIN_RADIUS = 4;
const POINT_MAX_RADIUS = 11;

/** Points drawn with their names beside them; past this only the table names them. */
export const SCATTER_LABEL_LIMIT = 8;

function span(values: readonly (number | null)[]): { low: number; high: number } {
  const finite = values.filter(isFiniteNumber);
  const low = Math.min(...finite);
  const high = Math.max(...finite);
  // A flat axis would divide by zero; centring it keeps the point on the plot.
  return high > low ? { low, high } : { low: low - 1, high: high + 1 };
}

/**
 * Points placed inside `plot` from the first two named fields, with an optional
 * third read as the marker weight. Each axis is scaled against its own range,
 * so the cloud fills the plot instead of hugging a corner. A row missing either
 * coordinate is dropped rather than placed at a guessed zero.
 */
export function scatterPoints(
  model: SeriesChartModel,
  plot: { x: number; y: number; width: number; height: number },
): ScatterPoint[] {
  const [across, up, weight] = model.series;
  if (!across || !up) return [];
  const horizontal = span(across.values);
  const vertical = span(up.values);
  const weights = weight ? span(weight.values) : null;
  const points: ScatterPoint[] = [];
  model.labels.forEach((label, rowIndex) => {
    const x = across.values[rowIndex];
    const y = up.values[rowIndex];
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return;
    const size = weight ? weight.values[rowIndex] : null;
    const ratio =
      weights && isFiniteNumber(size) ? (size - weights.low) / (weights.high - weights.low) : null;
    points.push({
      label,
      index: rowIndex,
      x: plot.x + ((x - horizontal.low) / (horizontal.high - horizontal.low)) * plot.width,
      y: plot.y + plot.height - ((y - vertical.low) / (vertical.high - vertical.low)) * plot.height,
      radius:
        ratio === null
          ? POINT_MIN_RADIUS + 1
          : POINT_MIN_RADIUS + ratio * (POINT_MAX_RADIUS - POINT_MIN_RADIUS),
      values: model.series.map((entry) => entry.values[rowIndex]).filter(isFiniteNumber),
    });
  });
  return points;
}

export type ScatterLabel = {
  index: number;
  label: string;
  /** The name sits under its point instead of above it. */
  below: boolean;
  /** How the name lines up with its point when an edge is in the way. */
  align: "center" | "start" | "end";
  /** Clearance between the point's centre and the near edge of the name, in px. */
  gap: number;
};

/**
 * The plot box point names are placed in: the narrowest card the Widget
 * supports. The plot's height is fixed, and a wider card only spreads the
 * points further apart, so a placement that works here works everywhere.
 */
const SCATTER_LABEL_BOX = { width: 270, height: 176 };

/** One line of the label type role, and the clearance past the marker's edge. */
const SCATTER_LABEL_LINE = 14;
const SCATTER_LABEL_CLEARANCE = 4;

type Rect = { left: number; top: number; right: number; bottom: number };

function overlaps(one: Rect, other: Rect): boolean {
  return one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
}

/**
 * Where each point's name goes, or nothing when it cannot go anywhere.
 *
 * A name is never cut and never hangs outside the plot: it starts above its
 * point and flips below, then to one side, until it fits the box without
 * touching a name already placed. A point that still has nowhere to put its
 * name keeps it in the hidden table only — dropping the label is honest, a
 * clipped or overlapping one is not.
 */
export function scatterLabels(
  points: readonly ScatterPoint[],
  box: { width: number; height: number } = SCATTER_LABEL_BOX,
): ScatterLabel[] {
  const placed: Rect[] = [];
  const names: ScatterLabel[] = [];
  for (const point of points) {
    const width = labelWidth(point.label);
    const x = (point.x / 100) * box.width;
    const y = (point.y / 100) * box.height;
    const gap = point.radius + SCATTER_LABEL_CLEARANCE;
    let chosen: (ScatterLabel & { rect: Rect }) | null = null;
    for (const below of [false, true]) {
      for (const align of ["center", "start", "end"] as const) {
        const left = align === "center" ? x - width / 2 : align === "start" ? x : x - width;
        const top = below ? y + gap : y - gap - SCATTER_LABEL_LINE;
        const rect: Rect = { left, top, right: left + width, bottom: top + SCATTER_LABEL_LINE };
        if (rect.left < 0 || rect.right > box.width || rect.top < 0 || rect.bottom > box.height) continue;
        if (placed.some((other) => overlaps(rect, other))) continue;
        chosen = { index: point.index, label: point.label, below, align, gap, rect };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) continue;
    placed.push(chosen.rect);
    const { rect: _rect, ...name } = chosen;
    names.push(name);
  }
  return names;
}

/* ------------------------------------------------------------- row labels */

/**
 * How the category labels under a vertical bar chart are laid out.
 *
 * A label is never cut, never broken inside a word and never rotated, so the
 * layout follows the text instead of the number of categories: a label that fits
 * its own column keeps one line, a longer one wraps onto at most two lines, each
 * centred under its own category, and a label that even two lines cannot hold
 * turns the whole chart on its side, where every category has a row of its own.
 *
 * Every label stays over its own bars. The previous rule staggered alternate
 * labels onto a second row, which moved them away from the categories they
 * name — at 390px "PAID SEARCH" sat left-aligned under the axis and "ORGANIC"
 * dropped between two groups. Rotating the labels 45 degrees was considered and
 * rejected: tilted text reads worse, it has no sensible form for CJK, and none
 * of the five reference design languages rotates a category label.
 */
export type RowLabelLayout = "flat" | "wrapped" | "horizontal";

/** Lines a wrapped label may take before the chart is turned sideways instead. */
export const MAX_LABEL_LINES = 2;

/**
 * Width of one label character. The labels use the `--meta` role: 11-12px
 * uppercase with per-pack tracking, which is 8px per Latin character in the
 * widest of the five packs. A full-width character takes its own em.
 */
const LABEL_CHAR_WIDTH = 8;
const LABEL_WIDE_CHAR_WIDTH = 12;

/** Breathing room kept between two neighbouring labels. */
const LABEL_GAP = 6;

/** Inline size of the chart inside the narrowest card the Widget supports. */
const NARROW_CHART_WIDTH = 310;

/** Room the value axis and its gap take out of the chart's inline size. */
const AXIS_GUTTER_WIDTH = 40;

/**
 * Categories an upright bar chart can hold before it turns sideways whatever its
 * labels say.
 *
 * The label rule alone is not enough once a report binds sixteen channels: short
 * names such as "W1".."W16" fit their own column, but that column is 17px wide and
 * four grouped bars inside it are 4px each. Eight is the width this chart was
 * measured at, so nothing drawn today changes; past it every category gets a row of
 * its own on the sideways skeleton, where the number of rows costs no width at all.
 */
export const MAX_UPRIGHT_CATEGORIES = 8;

/** CJK, kana and other full-width characters, which take about one em each. */
const WIDE_CHARACTER = /[ᄀ-ᅟ⺀-꓏ꥠ-꥿가-힣豈-﫿︰-﹯＀-｠￠-￦]/;

function labelWidth(label: string): number {
  let width = LABEL_GAP;
  for (const character of label) {
    width += WIDE_CHARACTER.test(character) ? LABEL_WIDE_CHAR_WIDTH : LABEL_CHAR_WIDTH;
  }
  return width;
}

function widestLabel(labels: readonly string[]): number {
  return labels.reduce((widest, label) => Math.max(widest, labelWidth(label)), 0);
}

/**
 * The pieces of a label that may not be broken.
 *
 * A run of Latin letters, digits or punctuation stays whole. A full-width
 * character is a piece of its own, because CJK writes no spaces: without a break
 * between two characters a label such as "客户端访问" could never take a second
 * line and would turn every chart sideways.
 */
function labelSegments(label: string): string[] {
  const segments: string[] = [];
  let word = "";
  for (const character of label) {
    if (/\s/.test(character)) {
      if (word) segments.push(word);
      word = "";
    } else if (WIDE_CHARACTER.test(character)) {
      if (word) segments.push(word);
      word = "";
      segments.push(character);
    } else {
      word += character;
    }
  }
  if (word) segments.push(word);
  return segments;
}

/** A space is written back only between two Latin runs; CJK runs together. */
function joinsWithSpace(line: string, segment: string): boolean {
  return !WIDE_CHARACTER.test(line.slice(-1)) && !WIDE_CHARACTER.test(segment.slice(0, 1));
}

/**
 * The lines a label takes in a column this wide, greedily filled the way a
 * renderer wraps it, or `null` when one of its unbreakable runs is wider than
 * the column and the label can only be drawn on a sideways chart.
 */
export function labelLines(label: string, column: number): string[] | null {
  const lines: string[] = [];
  let line = "";
  for (const segment of labelSegments(label)) {
    if (labelWidth(segment) > column) return null;
    if (line === "") {
      line = segment;
      continue;
    }
    const joined = `${line}${joinsWithSpace(line, segment) ? " " : ""}${segment}`;
    if (labelWidth(joined) > column) {
      lines.push(line);
      line = segment;
    } else {
      line = joined;
    }
  }
  lines.push(line);
  return lines;
}

/** The layout the labels need at the narrowest width the chart has to survive. */
export function rowLabelLayout(labels: readonly string[]): RowLabelLayout {
  if (labels.length === 0) return "flat";
  if (labels.length > MAX_UPRIGHT_CATEGORIES) return "horizontal";
  const column = (NARROW_CHART_WIDTH - AXIS_GUTTER_WIDTH) / labels.length;
  // Step 1 measures the whole label, step 2 the longest run inside it.
  if (widestLabel(labels) <= column) return "flat";
  const wraps = labels.every((label) => {
    const lines = labelLines(label, column);
    return lines !== null && lines.length <= MAX_LABEL_LINES;
  });
  return wraps ? "wrapped" : "horizontal";
}

/* ------------------------------------------------------------------ radar */

/**
 * Where a radar axis name goes, and how big the polygon has to be to leave room
 * for it.
 *
 * The drawing is a fixed box, laid out once for the narrowest card the Widget
 * supports, exactly the way the share and ring charts keep one drawn size at
 * every width: a radar is read for the shape of its polygon, and the shape does
 * not get clearer by being stretched across a wide card. Everything below is
 * plain arithmetic on that box so the Kotlin and Swift twins can hold the same
 * numbers and the same tests.
 */

export type PlotPoint = { x: number; y: number };

/** How a name lines up with the point it is anchored to, across and down. */
export type RadarAnchor = "start" | "middle" | "end";
export type RadarRise = "above" | "middle" | "below";

export type RadarAxisLabel = {
  /** Axis index, clockwise from twelve o'clock. */
  index: number;
  /** One or two lines from `labelLines`: never cut, never broken inside a word. */
  lines: string[];
  /** Horizontal alignment of the text block at `x`. */
  anchor: RadarAnchor;
  /** Which side of its vertex the block sits on; `middle` centres it on the vertex. */
  rise: RadarRise;
  /** The anchor point, in the radar box. */
  x: number;
  /** Top edge of the text block, in the radar box. */
  top: number;
};

export type RadarLayout = {
  width: number;
  height: number;
  centre: PlotPoint;
  /** Radius the outermost ring and a 1.0 score reach. */
  radius: number;
  /** Placed names in axis order; empty when `row` is true. */
  labels: RadarAxisLabel[];
  /** True when no radius could hold every name and they all drop to one row under the chart. */
  row: boolean;
};

/** The radar box is as wide as the chart inside the narrowest card. */
export const RADAR_BOX_WIDTH = NARROW_CHART_WIDTH;

/**
 * The polygon's natural radius, the smallest it may shrink to, and the step it
 * shrinks by. The natural radius is the size S16 already drew at (38 of a
 * 100-unit box scaled to 180px), so a radar whose names fit is not made smaller
 * by this change.
 */
const RADAR_RADIUS = 68;
const RADAR_MIN_RADIUS = 44;
const RADAR_RADIUS_STEP = 4;

/** Clearance from a vertex to the near edge of its name, and one line of the name. */
const RADAR_LABEL_GAP = 8;
export const RADAR_LABEL_LINE = 14;

/** Breathing room kept inside the box's own edges. */
const RADAR_EDGE_PAD = 2;

/**
 * How far off the centre line a vertex has to sit before it counts as being on
 * that side. A vertex on the vertical gets a centred name, one on the horizontal
 * gets a name centred on its own line.
 */
const RADAR_SIDE = 0.15;

/**
 * Height of the box at a given radius: the polygon plus the tallest name it can
 * carry, on both sides. The room is always reserved for the tallest name a rule
 * allows, so the vertical always fits and the fit test below only ever has to
 * measure width — and a polygon that shrank to make room takes a shorter box
 * with it instead of leaving a band of nothing.
 */
export function radarBoxHeight(radius: number): number {
  return 2 * (radius + RADAR_LABEL_GAP + MAX_LABEL_LINES * RADAR_LABEL_LINE);
}

/**
 * Guide rings, as fractions of the declared 0-1 range. Two is what the reading
 * needs — "past halfway" and "at the top" — and the spokes already say how many
 * axes there are; a quarter ring is 22px across at the narrowest card and only
 * adds clutter at the centre, where every polygon is at its busiest.
 */
export const RADAR_RINGS: readonly number[] = [0.5, 1];

/** Angle of one axis in radians, starting at twelve o'clock and running clockwise. */
export function radarAngle(index: number, count: number): number {
  return -Math.PI / 2 + (index * Math.PI * 2) / Math.max(count, 3);
}

/**
 * Vertex coordinates of one radar face. Values outside 0-1 are clamped, because
 * an axis only reaches the outer ring; a row with no number sits at the centre
 * rather than breaking the closed shape.
 */
export function radarPoints(
  values: readonly (number | null)[],
  radius: number,
  centre: PlotPoint,
): PlotPoint[] {
  return values.map((raw, index) => {
    const angle = radarAngle(index, values.length);
    const value = Math.max(0, Math.min(isFiniteNumber(raw) ? raw : 0, 1));
    return { x: centre.x + Math.cos(angle) * radius * value, y: centre.y + Math.sin(angle) * radius * value };
  });
}

/**
 * The grid behind the faces: one hairline polygon per ring and one spoke from
 * the centre to each vertex.
 *
 * The rings are polygons, not circles, because the data is a polygon: a circle
 * only touches the axes it happens to cross, so it cannot tell a reader where
 * "half" is on the axis they are looking at. The spokes are what tie a vertex to
 * the name printed outside it, and they make the number of axes countable even
 * where a face covers the outer ring.
 */
export function radarGrid(
  count: number,
  radius: number,
  centre: PlotPoint,
): { rings: PlotPoint[][]; spokes: PlotPoint[] } {
  const axes = Math.max(count, 3);
  const full = new Array<number>(axes).fill(1);
  return {
    rings: RADAR_RINGS.map((fraction) => radarPoints(full, radius * fraction, centre)),
    spokes: radarPoints(full, radius, centre),
  };
}

/** Width a name may take at `x`, given how it lines up there. */
function radarColumn(x: number, anchor: RadarAnchor, width: number): number {
  if (anchor === "start") return width - x - RADAR_EDGE_PAD;
  if (anchor === "end") return x - RADAR_EDGE_PAD;
  return 2 * Math.min(x - RADAR_EDGE_PAD, width - x - RADAR_EDGE_PAD);
}

/** Every name placed at this radius, or `null` as soon as one of them cannot fit. */
function radarNames(
  labels: readonly string[],
  radius: number,
  centre: PlotPoint,
  width: number,
): RadarAxisLabel[] | null {
  const placed: RadarAxisLabel[] = [];
  for (let index = 0; index < labels.length; index += 1) {
    const angle = radarAngle(index, labels.length);
    const across = Math.cos(angle);
    const down = Math.sin(angle);
    // The anchor sits straight out from the vertex, so the name clears the
    // polygon on the diagonals as well as on the axes.
    const x = centre.x + (radius + RADAR_LABEL_GAP) * across;
    const y = centre.y + (radius + RADAR_LABEL_GAP) * down;
    const anchor: RadarAnchor = across > RADAR_SIDE ? "start" : across < -RADAR_SIDE ? "end" : "middle";
    const rise: RadarRise = down < -RADAR_SIDE ? "above" : down > RADAR_SIDE ? "below" : "middle";
    const lines = labelLines(labels[index], radarColumn(x, anchor, width));
    if (lines === null || lines.length > MAX_LABEL_LINES) return null;
    const block = lines.length * RADAR_LABEL_LINE;
    const top = rise === "above" ? y - block : rise === "below" ? y : y - block / 2;
    placed.push({ index, lines, anchor, rise, x, top });
  }
  return placed;
}

/**
 * Where every axis name goes, and how large the polygon may be.
 *
 * Each name sits outside its own vertex, lined up by the side of the chart it is
 * on: a vertex on the right starts its name there and runs outwards, one on the
 * left ends it there, and one straight above or below the centre gets a centred
 * name. Nothing is rotated and nothing is cut. A name that does not fit on one
 * line wraps onto a second with the same `labelLines` rule the bar chart uses,
 * and if two lines still do not fit, the polygon shrinks — a smaller polygon
 * moves its side vertices inwards, which is exactly the room a side name needs.
 * Only when the smallest polygon still cannot hold every name do all the names
 * drop to one row under the chart, the way S16 drew them before. It is all or
 * nothing: half the names beside their vertices and half in a row below would be
 * read as two different things.
 */
export function radarLayout(labels: readonly string[], width = RADAR_BOX_WIDTH): RadarLayout {
  for (let radius = RADAR_RADIUS; radius >= RADAR_MIN_RADIUS; radius -= RADAR_RADIUS_STEP) {
    const height = radarBoxHeight(radius);
    const centre = { x: width / 2, y: height / 2 };
    const placed = radarNames(labels, radius, centre, width);
    if (placed === null) continue;
    // The box reserved room for the tallest name the rule allows; now that every
    // name is placed, it is trimmed to the one that actually reaches furthest, so
    // a chart whose names all fit on one line does not carry a band of nothing.
    const first = Math.min(...placed.map((label) => label.top));
    const last = Math.max(...placed.map((label) => label.top + label.lines.length * RADAR_LABEL_LINE));
    return {
      width,
      height: last - first,
      centre: { x: centre.x, y: centre.y - first },
      radius,
      labels: placed.map((label) => ({ ...label, top: label.top - first })),
      row: false,
    };
  }
  // No name is drawn beside the polygon, so the box keeps only the drawing.
  const height = 2 * (RADAR_RADIUS + RADAR_LABEL_GAP);
  return { width, height, centre: { x: width / 2, y: height / 2 }, radius: RADAR_RADIUS, labels: [], row: true };
}

export type ChartTable = {
  /** Row-label column header first, then one header per series. */
  columns: string[];
  rows: { label: string; cells: string[] }[];
};

/**
 * The text alternative. It carries every row and every series, and the unit
 * rides in the column header instead of being glued onto each number.
 */
export function chartTable(model: SeriesChartModel, unit?: string | null): ChartTable {
  const suffix = unit && unit.length > 0 ? ` (${unit})` : "";
  return {
    columns: ["", ...model.series.map((entry) => `${entry.label}${suffix}`)],
    rows: model.labels.map((label, rowIndex) => ({
      label,
      cells: model.series.map((entry) => {
        const value = entry.values[rowIndex];
        return value === null || value === undefined ? "—" : formatChartNumber(value);
      }),
    })),
  };
}

/**
 * Width one value column under a radar needs, in px.
 *
 * The column has to hold a 0-1 score and, when there are two series, the series
 * name over it. A fixed column wrapped "Northwind" into "North"/"wind" on both
 * native renderers, and a name broken in the middle is exactly what this chart's
 * label rules forbid. Past the cap the head wraps instead of eating the room the
 * axis names need on the other side of the row.
 */
const RADAR_VALUE_COLUMN_MIN = 38;
const RADAR_VALUE_COLUMN_MAX = 96;

export function radarValueColumn(model: SeriesChartModel): number {
  const table = chartTable(model, null);
  const texts = [
    ...(model.series.length > 1 ? model.series.map((entry) => entry.label) : []),
    ...table.rows.flatMap((row) => row.cells),
  ];
  return Math.min(RADAR_VALUE_COLUMN_MAX, Math.max(RADAR_VALUE_COLUMN_MIN, ...texts.map(labelWidth)));
}

/* --------------------------------------------------------- scatter chart */

/*
 * The scatter chart (S47) reads its rows the way the line chart does — one
 * `labelField` and up to four `seriesFields` — except that the label field holds
 * a number: each row is one x value, and each series a y value drawn as a point
 * at it. A row with no number for a series simply has no point for it, so two
 * groups measured at different x values share one list of rows.
 */

/** Marker shape per series index, so a series is identifiable without colour. */
export const SCATTER_MARKS = ["circle", "square", "triangle", "diamond"] as const;
export type ScatterMark = (typeof SCATTER_MARKS)[number];

/**
 * Marker outlines around (0, 0), in px. Each covers about the area of the 8px
 * circle, so no series looks heavier than another; the box they share is 12px,
 * which leaves room for the 1px surface ring.
 */
export const SCATTER_MARK_PATHS: Readonly<Record<ScatterMark, string>> = {
  circle: "M -4 0 A 4 4 0 1 0 4 0 A 4 4 0 1 0 -4 0 Z",
  square: "M -3.5 -3.5 L 3.5 -3.5 L 3.5 3.5 L -3.5 3.5 Z",
  triangle: "M 0 -5 L 4.8 3.4 L -4.8 3.4 Z",
  diamond: "M 0 -4.8 L 4.8 0 L 0 4.8 L -4.8 0 Z",
};

/** Half the side of the box every marker is drawn in. */
export const SCATTER_MARK_BOX = 6;

export function scatterMark(seriesIndex: number): ScatterMark {
  return SCATTER_MARKS[seriesIndex % SCATTER_MARKS.length];
}

export type ScatterAxis = { min: number; max: number; ticks: number[] };

export type ScatterChartPoint = {
  seriesIndex: number;
  rowIndex: number;
  /** The bound values. */
  x: number;
  y: number;
  /** Where the point sits, as percentages from the plot's left and bottom edges. */
  left: number;
  bottom: number;
};

export type ScatterChartModel = {
  /** One entry per row: its x value, or `null` when the row has none. */
  xs: (number | null)[];
  series: ChartSeries[];
  x: ScatterAxis;
  y: ScatterAxis;
  /** Every drawable point, series by series in row order. */
  points: ScatterChartPoint[];
};

/** Ticks per axis the plot aims for, before rounding to a readable step. */
const SCATTER_TARGET_TICKS = 4;

/** How far a flat axis reaches either side of its one value: a tenth of it, and at least 1. */
const SCATTER_FLAT_REACH = 0.1;

/**
 * The largest magnitude a scatter value may have. Below it every span, step, tick and bound the
 * axes are built from is a finite number; -1e308 and 1e308 are each finite, but the span between
 * them is not, and a plot built on it would put both points in the middle. The LP-MDX compiler
 * refuses such rows with `invalid_chart_data`; a renderer given them anyway draws the fallback.
 */
export const SCATTER_MAX_MAGNITUDE = 1e300;

/** The most steps an axis is built from; four are aimed for, so more means a broken step. */
const SCATTER_MAX_STEPS = 10;

/** Past this many steps from zero a tick is already a whole number of them, so is kept as is. */
const SCATTER_EXACT_STEPS = 1e15;

/**
 * 10^`exponent` as the double nearest it, read from its decimal text rather than from `pow`: the
 * JVM's `Math.pow(10, -5)` is 9.999999999999999e-6, one unit off, and it moved Compose's ticks.
 * Compose and SwiftUI compute every scatter step with these same operations in the same order.
 */
function decimalPower(exponent: number): number {
  return Number(`1e${exponent}`);
}

/** The largest e with `decimalPower(e) <= value`, for a positive finite value; `log10` is only a guess. */
function decimalExponent(value: number): number {
  const guess = Math.floor(Math.log10(value));
  if (decimalPower(guess) > value) return guess - 1;
  return decimalPower(guess + 1) <= value ? guess + 1 : guess;
}

/** A readable step (1, 2 or 5 times a power of ten) at least `rough`. */
function scatterStep(rough: number): number {
  const magnitude = decimalPower(decimalExponent(rough));
  const fraction = rough / magnitude;
  const factor = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return factor * magnitude;
}

/**
 * `value` rounded (half up) one decimal place finer than `step`, read back from its decimal
 * digits so it carries no float noise at any magnitude: 3 x 0.2 reads 0.6, and 3 x 1e-25 reads
 * 3e-25. A value too far from zero for that, or a place that cannot be represented, is kept.
 */
function roundTick(value: number, step: number): number {
  if (value === 0 || !Number.isFinite(value)) return value;
  const place = decimalExponent(step) - 1;
  const scale = decimalPower(Math.abs(place));
  if (!Number.isFinite(scale) || scale === 0) return value;
  const scaled = place >= 0 ? value / scale : value * scale;
  if (!Number.isFinite(scaled) || Math.abs(scaled) >= SCATTER_EXACT_STEPS) return value;
  const rounded = Number(`${Math.floor(scaled + 0.5)}e${place}`);
  return Number.isFinite(rounded) ? rounded : value;
}

/**
 * Rounded bounds and ticks for one axis, hugging the data like the line chart's value axis.
 *
 * The step comes from the span, never from the size of the values: thirteen-digit millisecond
 * timestamps 12 ms apart get ticks 5 ms apart. The ticks are counted before they are built and
 * there are never more than `SCATTER_MAX_STEPS + 1`, so no loop runs on a float counter. When
 * the step cannot be told apart from the values (it underflows, adding it changes nothing, or
 * the ticks it gives are not strictly increasing and around the data), the axis is just the two
 * true endpoints. The bounds always hold every tick and every value. A flat axis keeps its one
 * value as its only tick, in the middle of a reach of a tenth of it either side (at least 1).
 */
export function scatterAxis(values: readonly number[]): ScatterAxis {
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low === high) {
    const reach = Math.max(Math.abs(low) * SCATTER_FLAT_REACH, 1);
    return { min: low - reach, max: low + reach, ticks: [low] };
  }
  const endpoints: ScatterAxis = { min: low, max: high, ticks: [low, high] };
  const rough = (high - low) / SCATTER_TARGET_TICKS;
  if (!(rough > 0) || !Number.isFinite(rough)) return endpoints;
  const step = scatterStep(rough);
  if (!(step > 0) || !Number.isFinite(step) || low + step === low || high - step === high) return endpoints;
  const start = Math.floor(low / step) * step;
  const count = Math.ceil((high - start) / step);
  if (!Number.isFinite(start) || !Number.isFinite(count) || count < 1 || count > SCATTER_MAX_STEPS) return endpoints;
  const ticks = Array.from({ length: count + 1 }, (_value, index) => roundTick(start + index * step, step));
  const ordered = ticks.every((tick, index) => Number.isFinite(tick) && (index === 0 || tick > ticks[index - 1]));
  if (!ordered || ticks[0] > low || ticks[count] < high) return endpoints;
  return { min: ticks[0], max: ticks[count], ticks };
}

export function scatterAxisPercent(axis: ScatterAxis, value: number): number {
  const span = axis.max - axis.min;
  return span > 0 ? ((value - axis.min) / span) * 100 : 50;
}

/**
 * The drawable scatter, or `null` when there is no point to draw. As for the
 * other charts, `seriesFields` is required and `labelField` defaults to
 * `"label"`; a row whose x is not a number has no point in any series.
 */
export function readScatterChart(
  rows: readonly ChartRecord[],
  options: SeriesChartOptions = {},
): ScatterChartModel | null {
  const usable = rows.filter((row): row is ChartRecord => typeof row === "object" && row !== null && !Array.isArray(row));
  const base = readSeriesChart(usable, options);
  if (!base) return null;
  const labelField = options.labelField && options.labelField.length > 0 ? options.labelField : "label";
  const xs = usable.map((row) => (isFiniteNumber(row[labelField]) ? row[labelField] : null));
  const pairs = base.series.flatMap((entry) =>
    entry.values.flatMap((y, rowIndex) => {
      const x = xs[rowIndex];
      return x === null || y === null ? [] : [{ seriesIndex: entry.index, rowIndex, x, y }];
    }),
  );
  if (pairs.length === 0) return null;
  if (pairs.some((pair) => Math.abs(pair.x) >= SCATTER_MAX_MAGNITUDE || Math.abs(pair.y) >= SCATTER_MAX_MAGNITUDE)) return null;
  const x = scatterAxis(pairs.map((pair) => pair.x));
  const y = scatterAxis(pairs.map((pair) => pair.y));
  return {
    xs,
    series: base.series,
    x,
    y,
    points: pairs.map((pair) => ({ ...pair, left: scatterAxisPercent(x, pair.x), bottom: scatterAxisPercent(y, pair.y) })),
  };
}

/** Inline size the x labels share in the narrowest card, after the y axis gutter. */
const SCATTER_X_LABEL_WIDTH = NARROW_CHART_WIDTH - AXIS_GUTTER_WIDTH;

export type ScatterTickAlign = "start" | "center" | "end";
export type ScatterTick = { value: number; label: string; align: ScatterTickAlign };

function tickWidth(labels: readonly string[]): number {
  return labels.reduce((total, label) => total + labelWidth(label), 0);
}

/**
 * The x ticks that are labelled, and how. Every tick while the labels fit side by side in the
 * narrowest card; past that, the ends and the middle tick, the way the horizontal bar scale thins
 * its own. When even those do not fit — large values a short span apart, such as timestamps —
 * the first keeps its full value and the others are written as offsets from it ("+5"), so
 * neighbouring labels never collide or read the same. The first label starts at its tick and
 * the last ends at its tick, so neither hangs past the plot; a lone tick is centred.
 */
export function scatterXTicks(axis: ScatterAxis): ScatterTick[] {
  const { ticks } = axis;
  const align = (index: number, count: number): ScatterTickAlign =>
    count === 1 ? "center" : index === 0 ? "start" : index === count - 1 ? "end" : "center";
  const labelled = (values: readonly number[], labels: readonly string[]): ScatterTick[] =>
    values.map((value, index) => ({ value, label: labels[index], align: align(index, values.length) }));
  const full = ticks.map(formatChartNumber);
  if (widestLabel(full) * ticks.length <= SCATTER_X_LABEL_WIDTH) return labelled(ticks, full);
  const thinned = ticks.length % 2 === 1
    ? [ticks[0], ticks[(ticks.length - 1) / 2], ticks[ticks.length - 1]]
    : [ticks[0], ticks[ticks.length - 1]];
  const thinnedFull = thinned.map(formatChartNumber);
  if (widestLabel(thinnedFull) * thinned.length <= SCATTER_X_LABEL_WIDTH) return labelled(thinned, thinnedFull);
  const offsets = thinned.map((value, index) =>
    index === 0 ? thinnedFull[0] : `+${formatChartNumber(roundTick(value - thinned[0], ticks[1] - ticks[0]))}`);
  if (tickWidth(offsets) <= SCATTER_X_LABEL_WIDTH) return labelled(thinned, offsets);
  const ends = [ticks[0], ticks[ticks.length - 1]];
  return labelled(ends, ends.map(formatChartNumber));
}

/**
 * The text alternative: one row per record, its x value first and then every
 * series, so each point is read with both of its numbers.
 */
export function scatterTable(model: ScatterChartModel, xName: string, unit?: string | null): ChartTable {
  const suffix = unit && unit.length > 0 ? ` (${unit})` : "";
  return {
    columns: [xName, ...model.series.map((entry) => `${entry.label}${suffix}`)],
    rows: model.xs.map((x, rowIndex) => ({
      label: x === null ? "—" : formatChartNumber(x),
      cells: model.series.map((entry) => {
        const value = entry.values[rowIndex];
        return value === null || value === undefined ? "—" : formatChartNumber(value);
      }),
    })),
  };
}
