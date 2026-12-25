import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  isRecord,
  type A2uiComponent,
  readPointer,
  resolveRecordList,
  resolveStringList,
} from "../foundation.ts";
import { actionHandler, type ComponentRenderer } from "../runtime.tsx";
import { AtlasIcon, isRendererIconName } from "../AtlasIcon.tsx";
import { AtlasMedia, readMediaValue } from "../AtlasMedia.tsx";
import {
  ActionButton,
  EmptyComponent,
  accessibilityLabel,
  flag,
  numberFromRecord,
  printPart,
  recordValue,
  records,
  renderChildren,
  stringFromRecord,
  text,
  withFallback,
} from "../component-support.tsx";
import {
  RADAR_LABEL_LINE,
  SCATTER_LABEL_LIMIT,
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
  lineChartModel,
  linePaths,
  orderedTone,
  pieSlices,
  radarGrid,
  radarLayout,
  radarPoints,
  radarValueColumn,
  radialTracks,
  readSeriesChart,
  readScatterChart,
  roundedBarEnd,
  rowLabelLayout,
  SCATTER_MARK_BOX,
  SCATTER_MARK_PATHS,
  scatterMark,
  scatterTable,
  scatterXTicks,
  scatterAxisPercent,
  scatterLabels,
  scatterPoints,
  showsLegend,
  showsPointMarkers,
  showsValueAxis,
  showsValueLabels,
  type AreaVariant,
  type BarRow,
  type BarSegment,
  type BarVariant,
  type ChartTable,
  type PlotPoint,
  type RadarLayout,
  type ScatterAxis,
  type ScatterChartModel,
  type SeriesChartModel,
  widestValueLabel,
} from "./seriesCharts.ts";
import { cellText, cellTone, columnAlignment, columnUnit, numericColumns } from "./comparisonTable.ts";

function percent(value: number | null, maximum = 100): number {
  if (value === null || maximum <= 0) return 0;
  return Math.max(0, Math.min((value / maximum) * 100, 100));
}

/** The optional overline above a component's title, in the contract's kicker role. */
function Kicker({ component, context }: { component: A2uiComponent; context: Parameters<ComponentRenderer>[1] }) {
  const kicker = text(component, "kicker", context);
  return kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null;
}

/** The line plot's viewBox, shared by every chart that stretches it. */
const TREND_VIEWBOX = { width: 320, height: 124 };

/**
 * Where a point marker sits inside the stretched plot box.
 *
 * `preserveAspectRatio="none"` is what lets the plot fill the card's width, but
 * it scales a circle drawn inside it into an ellipse — 2.65 times wider than
 * tall at 848px. The markers are therefore HTML, placed in the plot's own
 * viewBox coordinates as a percentage and sized in px, so they stay round at
 * every width while the line, the gridlines and the endpoint labels keep the
 * geometry they have always had.
 */
function markerPlacement(x: number, y: number, radius: number): CSSProperties {
  return {
    left: `${((x / TREND_VIEWBOX.width) * 100).toFixed(4)}%`,
    top: `${((y / TREND_VIEWBOX.height) * 100).toFixed(4)}%`,
    "--lp-marker-size": `${radius * 2}px`,
  } as CSSProperties;
}

/* ------------------------------------------------- multi-series charts */

/*
 * One bar chart and one line chart each draw one or several series, in one
 * chart language: a row grid with an 8px square-ended track on surface-2 for
 * horizontal bars, one plot box with hairline rules for lines and areas, and
 * the meta type for labels and values. One unnamed series draws with no legend
 * and labels its values directly. Extra series add a legend, a dash pattern
 * per line, and — only when direct labels no longer fit — a value axis.
 */

/** The line plot box, shared so line and area charts use one geometry. */
const LINE_PLOT = { x: 18, y: 18, width: 284, height: 84 };

/** The scatter plot in percentages: the markers are positioned, not drawn in SVG. */
const SCATTER_PLOT = { x: 6, y: 6, width: 88, height: 88 };

function seriesModel(component: A2uiComponent, context: Parameters<ComponentRenderer>[1]): SeriesChartModel | null {
  return readSeriesChart(records(component, context, "items", "series"), {
    labelField: text(component, "labelField", context),
    seriesFields: resolveStringList(component.seriesFields, context.binding, context.valueFunctions),
    seriesLabels: resolveStringList(component.seriesLabels, context.binding, context.valueFunctions),
  });
}

function hasSeriesNames(component: A2uiComponent, context: Parameters<ComponentRenderer>[1]): boolean {
  return resolveStringList(component.seriesLabels, context.binding, context.valueFunctions).length > 0;
}

/** The part of a chart model an axis reads: its bounds and its ticks. */
type AxisModel = Pick<SeriesChartModel, "min" | "max" | "ticks">;

function tickVariables(model: AxisModel, value: number): CSSProperties {
  return { "--lp-tick": `${axisPercent(model, value)}%` } as CSSProperties;
}

/**
 * Series names always read as text, never as a bare colour chip. Lines repeat
 * their dash pattern in the swatch so the legend matches what is drawn. The
 * unit rides on the names when no axis carries it, so it never floats alone.
 */
function SeriesLegend({
  component,
  model,
  unit,
  stroke,
  marks = false,
}: {
  component: A2uiComponent;
  model: Pick<SeriesChartModel, "series">;
  unit: string | null;
  stroke: boolean;
  /** Draw each series' scatter marker as its swatch. */
  marks?: boolean;
}) {
  return (
    <div className="lp-series-legend">
      {model.series.map((entry) => (
        <span key={entry.field} className={`lp-series-key lp-series-${entry.index + 1}`}>
          {marks ? (
            <ScatterMarkSvg className="lp-series-swatch lp-scatter-swatch" seriesIndex={entry.index} />
          ) : stroke ? (
            <svg className="lp-series-swatch" viewBox="0 0 18 8" aria-hidden="true">
              <line className="lp-series-stroke" x1="0" y1="4" x2="18" y2="4" strokeDasharray={SERIES_DASH[entry.index]} />
            </svg>
          ) : (
            <i className="lp-series-chip" aria-hidden="true" />
          )}
          <span {...printPart(component, "legend", "clamp")}>
            {unit ? `${entry.label} (${unit})` : entry.label}
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * The text alternative for the drawing. Multi-series values can never all be
 * visible, so every row and series is repeated here in full.
 *
 * The clip class goes on a block wrapper, never on the table itself: `display:
 * table` treats `width` as a minimum, so a 1px rule cannot shrink a data table —
 * it grows to its content (measured 1228px) and widens any host that does not
 * clip. A block element does shrink, and the table inside keeps its table
 * semantics, so assistive technology still reads the rows.
 */
function SeriesTable({ model, unit, summary }: { model: SeriesChartModel; unit: string | null; summary: string | null }) {
  return <ChartDataTable table={chartTable(model, unit)} summary={summary} />;
}

function ChartDataTable({ table, summary }: { table: ChartTable; summary: string | null }) {
  return (
    <div className="a2ui-visually-hidden">
      <table>
        {summary ? <caption>{summary}</caption> : null}
        <thead>
          <tr>
            {table.columns.map((column, index) => (
              <th key={`column-${index}`} scope="col">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={`row-${rowIndex}`}>
              <th scope="row">{row.label}</th>
              {row.cells.map((cell, cellIndex) => (
                <td key={`cell-${rowIndex}-${cellIndex}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The value axis: hairline ticks down the leading edge of the plot. The ticks
 * are positioned, so a hidden copy of the widest one gives the gutter a real
 * width and keeps every label inside the card's content box.
 */
function SeriesAxis({ model }: { model: AxisModel }) {
  const labels = model.ticks.map(formatChartNumber);
  const widest = labels.reduce((longest, label) => (label.length > longest.length ? label : longest), labels[0]);
  return (
    <div className="lp-series-axis">
      <span className="lp-series-tick lp-series-gutter" aria-hidden="true">{widest}</span>
      {model.ticks.map((tick) => (
        <span key={`tick-${tick}`} className="lp-series-tick" style={tickVariables(model, tick)}>{formatChartNumber(tick)}</span>
      ))}
    </div>
  );
}

function SeriesGrid({ model }: { model: AxisModel }) {
  return (
    <>
      {model.ticks.map((tick) => (
        <i
          key={`grid-${tick}`}
          className={`lp-series-gridline${tick === 0 ? " zero" : ""}`}
          style={tickVariables(model, tick)}
        />
      ))}
    </>
  );
}

/** The class that rounds a column's free end; the end on the zero line stays square. */
function barEndClass(row: BarRow, segment: BarSegment, variant: BarVariant): string {
  const end = roundedBarEnd(row, segment, variant);
  return end ? ` round-${end}` : "";
}

/** One lane: an 8px track on surface-2, with the fill inside it. */
function SeriesLane({ segments, seriesIndex }: { segments: BarSegment[]; seriesIndex?: number }) {
  return (
    <span className="lp-signal-track">
      {segments.map((segment) => (
        <i
          key={`fill-${segment.seriesIndex}`}
          className={`lp-series-${segment.seriesIndex + 1}${seriesIndex === undefined ? " stacked" : ""}`}
          style={{
            "--lp-bar-start": `${segment.startPercent}%`,
            "--lp-bar-size": `${segment.sizePercent}%`,
          } as CSSProperties}
        />
      ))}
    </span>
  );
}

const renderBarChart: ComponentRenderer = (component, context) => {
  const model = seriesModel(component, context);
  const variant: BarVariant = text(component, "variant", context) === "stacked" ? "stacked" : "grouped";
  // The labels decide the layout: one that cannot fit whole words across two
  // centred lines turns the chart sideways, where each category has a row.
  const labelLayout = model ? rowLabelLayout(model.labels) : "flat";
  const sideways = text(component, "orientation", context) === "horizontal";
  const horizontal = sideways || labelLayout === "horizontal";
  const named = hasSeriesNames(component, context);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);

  const plot = model ? barChartModel(model, variant) : null;
  const layout = { variant, horizontal, named };
  const rows = plot ? barRows(plot, variant) : [];
  const direct = model !== null && showsValueLabels(model, layout);
  const axis = model !== null && showsValueAxis(model, layout);
  // A sideways chart the author did not ask for got there because its labels
  // are long, so the label column follows the text instead of a fixed share.
  const wideLabels = !sideways && labelLayout === "horizontal";
  const legend = model !== null && showsLegend(model, named);

  return withFallback(
    component,
    model !== null,
    model && plot ? (
      <figure
        className={`lp-chart-frame lp-series-chart lp-series-chart-bar ${variant}${wideLabels ? " labels-wide" : ""}`}
        aria-label={accessibilityLabel(component, context) ?? title ?? "Bar chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {legend ? <SeriesLegend component={component} model={model} unit={unit} stroke={false} /> : null}
        {horizontal ? (
          <div
            className="lp-signal-bars lp-series-rows"
            aria-hidden="true"
            style={{ "--lp-series-columns": variant === "stacked" ? 1 : model.series.length } as CSSProperties}
          >
            {rows.map((row, rowIndex) => (
              <div key={`row-${rowIndex}`} className="lp-signal-row lp-series-row">
                <span className="lp-meta" {...printPart(component, "barLabel", "clamp")}>{row.label}</span>
                <span className="lp-series-lanes">
                  {variant === "stacked" ? (
                    <SeriesLane segments={row.segments} />
                  ) : (
                    model.series.map((entry) => {
                      const segment = row.segments.find((item) => item.seriesIndex === entry.index);
                      return <SeriesLane key={`lane-${entry.index}`} seriesIndex={entry.index} segments={segment ? [segment] : []} />;
                    })
                  )}
                </span>
                {direct ? (
                  <span className="lp-series-values">
                    {model.series.map((entry) => {
                      const segment = row.segments.find((item) => item.seriesIndex === entry.index);
                      return (
                        <b key={`value-${entry.index}`} className="lp-meta" {...printPart(component, "valueLabel", "clamp")}>
                          {segment ? formatChartNumber(segment.value) : ""}
                        </b>
                      );
                    })}
                  </span>
                ) : null}
              </div>
            ))}
            {axis ? (
              <div className="lp-series-scale">
                <span />
                <span className="lp-series-scale-track">
                  {edgeTicks(plot).map((tick) => (
                    <span key={`scale-${tick}`} className="lp-series-tick" style={tickVariables(plot, tick)}>{formatChartNumber(tick)}</span>
                  ))}
                </span>
                {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className={`lp-series-plot vertical${axis ? "" : " bare"}${direct ? " labelled" : ""}`}
            aria-hidden="true"
            style={{
              "--lp-series-count": model.labels.length,
              "--lp-series-columns": variant === "stacked" ? 1 : model.series.length,
              "--lp-value-chars": direct ? widestValueLabel(rows) : 0,
            } as CSSProperties}
          >
            {/* Without a legend the unit needs its own caption; with one it rides on the names. */}
            {!legend && unit ? (
              <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span>
            ) : null}
            {axis ? <SeriesAxis model={plot} /> : null}
            <div className="lp-series-area">
              <SeriesGrid model={plot} />
              <div className="lp-series-bands">
                {rows.map((row, rowIndex) => (
                  <div key={`band-${rowIndex}`} className="lp-series-band">
                    {variant === "stacked" ? (
                      <span className="lp-series-slot">
                        {row.segments.map((segment) => (
                          <span
                            key={`segment-${segment.seriesIndex}`}
                            className={`lp-series-bar lp-series-${segment.seriesIndex + 1} stacked${barEndClass(row, segment, variant)}`}
                            style={{
                              "--lp-bar-start": `${segment.startPercent}%`,
                              "--lp-bar-size": `${segment.sizePercent}%`,
                            } as CSSProperties}
                          />
                        ))}
                      </span>
                    ) : (
                      model.series.map((entry) => {
                        const segment = row.segments.find((item) => item.seriesIndex === entry.index);
                        return (
                          <span key={`slot-${entry.index}`} className="lp-series-slot">
                            {segment ? (
                              <span
                                className={`lp-series-bar lp-series-${entry.index + 1}${barEndClass(row, segment, variant)}`}
                                style={{
                                  "--lp-bar-start": `${segment.startPercent}%`,
                                  "--lp-bar-size": `${segment.sizePercent}%`,
                                } as CSSProperties}
                              >
                                {direct ? <b className="lp-meta">{formatChartNumber(segment.value)}</b> : null}
                              </span>
                            ) : null}
                          </span>
                        );
                      })
                    )}
                  </div>
                ))}
              </div>
            </div>
            {/* One column per category, every label centred in its own. A label
                too wide for its column wraps at a space (or between two CJK
                characters) onto a second line; one that needs more than two, or
                whose own word will not fit, turned the chart sideways above. */}
            <div className="lp-series-row-labels">
              {model.labels.map((label, index) => (
                <span key={`label-${index}`} className="lp-meta" {...printPart(component, "barLabel", "clamp")}>
                  {label}
                </span>
              ))}
            </div>
          </div>
        )}
        <SeriesTable model={model} unit={unit} summary={summary} />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

const renderLineChart: ComponentRenderer = (component, context) => {
  const base = seriesModel(component, context);
  const model = base ? lineChartModel(base) : null;
  const named = hasSeriesNames(component, context);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const lines = model ? linePaths(model, LINE_PLOT) : [];
  const everyMarker = model === null || showsPointMarkers(model);
  const legend = model !== null && showsLegend(model, named);
  const endpoints = model ? endpointSeries(model) : [];
  const single = model !== null && model.series.length === 1;
  const first = model?.labels[0];
  const last = model?.labels[model.labels.length - 1];

  return withFallback(
    component,
    model !== null && model.labels.length >= 2,
    model ? (
      <figure
        className="lp-chart-frame lp-trend lp-series-chart lp-series-chart-line"
        aria-label={accessibilityLabel(component, context) ?? title ?? "Line chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {legend ? <SeriesLegend component={component} model={model} unit={unit} stroke /> : null}
        <div className="lp-trend-plot-box" aria-hidden="true">
          <svg className="lp-trend-plot" viewBox="0 0 320 124" preserveAspectRatio="none">
            <line className="lp-chart-grid" x1="18" y1="18" x2="302" y2="18" />
            <line className="lp-chart-grid" x1="18" y1="60" x2="302" y2="60" />
            <line className="lp-chart-grid" x1="18" y1="102" x2="302" y2="102" />
            {lines.map((line) => (
              <path key={`underlay-${line.seriesIndex}`} className="lp-chart-line-underlay" d={line.path} />
            ))}
            {/* One series draws in the accent colour: accent stroke, ink-2 points,
                and an accent point on the last value. */}
            {lines.map((line) => (
              <path
                key={`line-${line.seriesIndex}`}
                className={single ? "lp-chart-line accent" : `lp-chart-line lp-series-stroke lp-series-${line.seriesIndex + 1}`}
                strokeDasharray={SERIES_DASH[line.seriesIndex]}
                d={line.path}
              />
            ))}
          </svg>
          {/* A month of daily points would draw a chain of touching beads over the
              line, so past the readable spacing only the two ends keep a marker —
              the ones the endpoint values name. No data leaves the chart. */}
          {lines.flatMap((line) =>
            line.points.map((point, index) => {
              const last = index === line.points.length - 1;
              if (!everyMarker && index !== 0 && !last) return null;
              return (
                <i
                  key={`point-${line.seriesIndex}-${index}`}
                  className={single ? `lp-chart-marker ${last ? "accent" : "variant"}` : `lp-chart-marker lp-series-${line.seriesIndex + 1}`}
                  style={markerPlacement(point.x, point.y, last ? 4 : 2.75)}
                />
              );
            }),
          )}
        </div>
        {first && last ? (
          <div className="lp-trend-endpoints lp-series-endpoints" aria-hidden="true">
            {([[first, 0], [last, -1]] as const).map(([rowLabel, at], side) => (
              <span key={`side-${side}`}>
                {endpoints.map((entry) => {
                  const value = at === 0 ? entry.values[0] : entry.values[entry.values.length - 1];
                  // One series needs no attribution; more than one must say
                  // which line the number is.
                  return single ? (
                    <b key={`value-${entry.field}`}>{value === null || value === undefined ? "—" : formatChartNumber(value)}</b>
                  ) : (
                    <span key={`value-${entry.field}`} className="lp-series-endpoint">
                      <b className={`lp-series-${entry.index + 1}`}>{value === null || value === undefined ? "—" : formatChartNumber(value)}</b>
                      <small>{entry.label}</small>
                    </span>
                  );
                })}
                <small>{rowLabel}</small>
              </span>
            ))}
          </div>
        ) : null}
        <SeriesTable model={model} unit={unit} summary={summary} />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

const renderAreaChart: ComponentRenderer = (component, context) => {
  const base = seriesModel(component, context);
  const variant: AreaVariant = text(component, "variant", context) === "stacked" ? "stacked" : "overlay";
  const model = base ? areaChartModel(base, variant) : null;
  const named = hasSeriesNames(component, context);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const bands = model ? areaBands(model, variant, LINE_PLOT) : [];
  const legend = model !== null && showsLegend(model, named);
  const endpoints = model ? endpointSeries(model) : [];
  const single = model !== null && model.series.length === 1;
  const first = model?.labels[0];
  const last = model?.labels[model.labels.length - 1];

  return withFallback(
    component,
    model !== null && model.labels.length >= 2,
    model ? (
      <figure
        className={`lp-chart-frame lp-trend lp-series-chart lp-series-chart-area ${variant}`}
        aria-label={accessibilityLabel(component, context) ?? title ?? "Area chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {legend ? <SeriesLegend component={component} model={model} unit={unit} stroke /> : null}
        {/* The line chart's plot box, rules and stroke weight: an area is a
            line with the space beneath it filled, not a second chart language. */}
        <svg className="lp-trend-plot" viewBox="0 0 320 124" preserveAspectRatio="none" aria-hidden="true">
          <line className="lp-chart-grid" x1="18" y1="18" x2="302" y2="18" />
          <line className="lp-chart-grid" x1="18" y1="60" x2="302" y2="60" />
          <line className="lp-chart-grid" x1="18" y1="102" x2="302" y2="102" />
          {bands.map((band) =>
            band.areas.map((area, runIndex) => (
              <path
                key={`fill-${band.seriesIndex}-${runIndex}`}
                className={`lp-series-area lp-series-${band.seriesIndex + 1}`}
                d={area}
              />
            )),
          )}
          {/* A surface-coloured seam under every edge, so two stacked bands never
              meet colour to colour and an overlaid line stays readable. */}
          {bands.map((band) =>
            band.lines.map((line, runIndex) => (
              <path key={`seam-${band.seriesIndex}-${runIndex}`} className="lp-series-seam" d={line} />
            )),
          )}
          {bands.map((band) =>
            band.lines.map((line, runIndex) => (
              <path
                key={`edge-${band.seriesIndex}-${runIndex}`}
                className={`lp-chart-line lp-series-stroke lp-series-${band.seriesIndex + 1}`}
                strokeDasharray={SERIES_DASH[band.seriesIndex]}
                d={line}
              />
            )),
          )}
        </svg>
        {first && last ? (
          <div className="lp-trend-endpoints lp-series-endpoints" aria-hidden="true">
            {([[first, 0], [last, -1]] as const).map(([rowLabel, at], side) => (
              <span key={`side-${side}`}>
                {endpoints.map((entry) => {
                  const value = at === 0 ? entry.values[0] : entry.values[entry.values.length - 1];
                  return single ? (
                    <b key={`value-${entry.field}`}>{value === null || value === undefined ? "—" : formatChartNumber(value)}</b>
                  ) : (
                    <span key={`value-${entry.field}`} className="lp-series-endpoint">
                      <b className={`lp-series-${entry.index + 1}`}>{value === null || value === undefined ? "—" : formatChartNumber(value)}</b>
                      <small>{entry.label}</small>
                    </span>
                  );
                })}
                <small>{rowLabel}</small>
              </span>
            ))}
          </div>
        ) : null}
        <SeriesTable model={model} unit={unit} summary={summary} />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

/** One scatter marker: its series' shape inside a 12px box, ringed in the surface colour. */
function ScatterMarkSvg({ className, seriesIndex, style }: { className: string; seriesIndex: number; style?: CSSProperties }) {
  const box = SCATTER_MARK_BOX;
  return (
    <svg className={className} viewBox={`${-box} ${-box} ${box * 2} ${box * 2}`} aria-hidden="true" style={style}>
      <path className="lp-scatter-mark-shape" d={SCATTER_MARK_PATHS[scatterMark(seriesIndex)]} />
    </svg>
  );
}

function scatterModel(component: A2uiComponent, context: Parameters<ComponentRenderer>[1]): ScatterChartModel | null {
  return readScatterChart(records(component, context, "items", "series"), {
    labelField: text(component, "labelField", context),
    seriesFields: resolveStringList(component.seriesFields, context.binding, context.valueFunctions),
    seriesLabels: resolveStringList(component.seriesLabels, context.binding, context.valueFunctions),
  });
}

function scatterTickVariables(axis: ScatterAxis, value: number): CSSProperties {
  return { "--lp-tick": `${scatterAxisPercent(axis, value)}%` } as CSSProperties;
}

/**
 * The scatter chart (S47): two value axes, the line chart's hairline rules
 * across the plot, and one marker per row and series. One unnamed series draws
 * accent circles with no legend; several series each take a series colour and
 * their own marker shape, so colour is never the only difference.
 */
const renderScatterChart: ComponentRenderer = (component, context) => {
  const model = scatterModel(component, context);
  const named = hasSeriesNames(component, context);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const xName = text(component, "xAxisLabel", context);
  const legend = model !== null && (model.series.length > 1 || named);
  const single = model !== null && model.series.length === 1 && !named;

  return withFallback(
    component,
    model !== null,
    model ? (
      <figure
        className="lp-chart-frame lp-series-chart lp-series-chart-scatter"
        aria-label={accessibilityLabel(component, context) ?? title ?? "Scatter chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {legend ? <SeriesLegend component={component} model={model} unit={unit} stroke={false} marks /> : null}
        <div className="lp-series-plot vertical lp-scatter-axes" aria-hidden="true">
          {/* Without a legend the unit names the y axis; with one it rides on the names. */}
          {!legend && unit ? (
            <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span>
          ) : null}
          <SeriesAxis model={model.y} />
          <div className="lp-series-area">
            <SeriesGrid model={model.y} />
            <div className="lp-scatter-points">
              {model.points.map((point) => (
                <ScatterMarkSvg
                  key={`point-${point.seriesIndex}-${point.rowIndex}`}
                  className={`lp-scatter-mark ${single ? "accent" : `lp-series-${point.seriesIndex + 1}`}`}
                  seriesIndex={point.seriesIndex}
                  style={{ left: `${point.left.toFixed(4)}%`, bottom: `${point.bottom.toFixed(4)}%` }}
                />
              ))}
            </div>
          </div>
          <div className="lp-series-scale-track lp-scatter-x-ticks">
            {scatterXTicks(model.x).map((tick) => (
              <span
                key={`x-${tick.value}`}
                className={`lp-series-tick ${tick.align}`}
                style={scatterTickVariables(model.x, tick.value)}
              >
                {tick.label}
              </span>
            ))}
          </div>
          {xName ? (
            <span className="lp-series-unit lp-scatter-x-name" {...printPart(component, "axisLabel", "clamp")}>{xName}</span>
          ) : null}
        </div>
        <ChartDataTable
          table={scatterTable(model, xName ?? text(component, "labelField", context) ?? "label", unit)}
          summary={summary}
        />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

const renderPieChart: ComponentRenderer = (component, context) => {
  const model = seriesModel(component, context);
  const donut = text(component, "variant", context) === "donut";
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const slices = model ? pieSlices(model, donut) : [];

  return withFallback(
    component,
    slices.length > 0,
    model ? (
      <figure
        className={`lp-chart-frame lp-series-chart lp-pie-chart ${donut ? "donut" : "pie"}`}
        aria-label={accessibilityLabel(component, context) ?? title ?? "Share chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {/* Every slice is named with its own value in the list beside the ring,
            so the drawing carries no meaning the text does not. */}
        <div className="lp-pie-body" aria-hidden="true">
          <svg className="lp-pie-plot" viewBox="0 0 100 100">
            {slices.map((slice) => {
              const tone = orderedTone(slice.index);
              return (
                <path
                  key={`slice-${slice.index}`}
                  className={`lp-pie-slice lp-series-${tone.series}${tone.dim ? " dim" : ""}`}
                  d={slice.path}
                />
              );
            })}
          </svg>
          <div className="lp-pie-labels">
            {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
            {slices.map((slice) => {
              const tone = orderedTone(slice.index);
              return (
                <span key={`label-${slice.index}`} className={`lp-pie-label lp-series-${tone.series}${tone.dim ? " dim" : ""}`}>
                  <i className="lp-series-chip" />
                  <span {...printPart(component, "sliceLabel", "clamp")}>{slice.label}</span>
                  <b className="lp-meta">{formatChartNumber(slice.value)}</b>
                </span>
              );
            })}
          </div>
        </div>
        <SeriesTable model={model} unit={unit} summary={summary} />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

function radarPolygon(points: readonly PlotPoint[]): string {
  return points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
}

/** SVG's own name for the alignment the placement model chose. */
const RADAR_TEXT_ANCHOR = { start: "start", middle: "middle", end: "end" } as const;

/**
 * The radar's drawing: a hairline grid, the faces the caller passes in, and one
 * axis name outside every vertex.
 *
 * The box is laid out at one user unit per pixel and capped at its own width, so
 * the names render at the size `radarLayout` measured them at instead of being
 * scaled with the card. Names are drawn inside the SVG because that is the only
 * way they can be positioned against the geometry without a second measuring
 * pass in the browser, and this renderer produces static markup.
 */
function RadarPlot({ layout, count, children }: { layout: RadarLayout; count: number; children: ReactNode }) {
  const grid = radarGrid(count, layout.radius, layout.centre);
  return (
    <div className="lp-radar-visual" aria-hidden="true">
      <svg
        className="lp-chart lp-radar-plot"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width={layout.width}
        height={layout.height}
      >
        {grid.rings.map((ring, index) => (
          <polygon key={`ring-${index}`} className="lp-chart-grid" fill="none" points={radarPolygon(ring)} />
        ))}
        {grid.spokes.map((spoke, index) => (
          <line
            key={`spoke-${index}`}
            className="lp-chart-grid"
            x1={layout.centre.x}
            y1={layout.centre.y}
            x2={spoke.x.toFixed(2)}
            y2={spoke.y.toFixed(2)}
          />
        ))}
        {children}
        {layout.labels.map((label) => (
          <text
            key={`axis-${label.index}`}
            className="lp-radar-axis"
            x={label.x.toFixed(2)}
            y={label.top.toFixed(2)}
            textAnchor={RADAR_TEXT_ANCHOR[label.anchor]}
          >
            {/* The baseline is set on each line: a tspan does not inherit it in Safari. */}
            {label.lines.map((line, index) => (
              <tspan key={`line-${index}`} x={label.x.toFixed(2)} dy={index === 0 ? 1 : RADAR_LABEL_LINE} dominantBaseline="hanging">
                {line}
              </tspan>
            ))}
          </text>
        ))}
      </svg>
    </div>
  );
}

/**
 * Every axis named with its own score, the way the share and ring charts name
 * every slice and track.
 *
 * A radar's numbers are its vertices, and a vertex carries no number a reader
 * can read off the drawing: six axes across two series is twelve values that
 * used to live only in the hidden table. The column heads repeat the series
 * names in the legend's order, because two bare columns of numbers cannot say
 * which vendor they belong to, and the numbers stay in ink — the series colours
 * are drawn to clear a 3:1 shape contrast, not the 4.5:1 that text needs.
 */
function RadarValues({
  component,
  model,
  unit,
}: {
  component: A2uiComponent;
  model: SeriesChartModel;
  unit: string | null;
}) {
  const table = chartTable(model, null);
  return (
    <div
      className="lp-radar-values"
      aria-hidden="true"
      style={
        {
          "--lp-radar-columns": model.series.length,
          "--lp-radar-column": `${radarValueColumn(model)}px`,
        } as CSSProperties
      }
    >
      {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
      {model.series.length > 1 ? (
        <span className="lp-radar-value head">
          <span />
          {model.series.map((entry) => (
            <b key={`head-${entry.field}`} {...printPart(component, "legend", "clamp")}>{entry.label}</b>
          ))}
        </span>
      ) : null}
      {table.rows.map((row, rowIndex) => (
        <span key={`row-${rowIndex}`} className="lp-radar-value">
          <span {...printPart(component, "axisLabel", "clamp")}>{row.label}</span>
          {row.cells.map((cell, cellIndex) => (
            <b key={`cell-${rowIndex}-${cellIndex}`}>{cell}</b>
          ))}
        </span>
      ))}
    </div>
  );
}

/**
 * The radar (S16). Every axis is a row and every series a named field, exactly
 * as the other charts read their data. A second series is told apart by a dash
 * pattern and a lighter fill, not by colour; every axis is named at its own
 * vertex and valued in the list below.
 */
function renderRadar(
  component: A2uiComponent,
  context: Parameters<ComponentRenderer>[1],
  model: SeriesChartModel,
): ReactNode {
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const named = hasSeriesNames(component, context);
  const legend = showsLegend(model, named);
  const layout = radarLayout(model.labels);
  return withFallback(
    component,
    model.labels.length >= 3,
    <figure
      className="lp-chart-frame lp-radar lp-series-chart lp-series-chart-radar"
      aria-label={accessibilityLabel(component, context) ?? title ?? "Radar chart"}
    >
      <Kicker component={component} context={context} />
      {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
      {legend ? <SeriesLegend component={component} model={model} unit={unit} stroke /> : null}
      <RadarPlot layout={layout} count={model.labels.length}>
        {/* Later faces are drawn first so the lead series is never covered. */}
        {[...model.series].reverse().map((entry) => (
          <polygon
            key={`face-${entry.field}`}
            className={`lp-radar-face lp-series-${entry.index + 1}`}
            strokeDasharray={SERIES_DASH[entry.index]}
            points={radarPolygon(radarPoints(entry.values, layout.radius, layout.centre))}
          />
        ))}
      </RadarPlot>
      {/* All or nothing: when one name could not be placed beside its vertex,
          every name falls back to this row, in the order they are drawn in. */}
      {layout.row ? (
        <div className="lp-chart-legend" aria-hidden="true">
          {model.labels.map((label, index) => (
            <span key={`axis-${index}`} {...printPart(component, "axisLabel", "clamp")}>{label}</span>
          ))}
        </div>
      ) : null}
      <RadarValues component={component} model={model} unit={legend ? null : unit} />
      <SeriesTable model={model} unit={unit} summary={summary} />
      {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
    </figure>,
  );
}

const renderRadarInsightChart: ComponentRenderer = (component, context) => {
  // Without seriesFields there is nothing to read, so the catalog fallback runs,
  // as for every chart that names its series.
  const model = seriesModel(component, context);
  return model ? renderRadar(component, context, model) : withFallback(component, false, null);
};

/**
 * The quadrant map (S17) as a scatter: a plot sized from the two named fields,
 * with an optional third read as the marker weight. Quadrant tint
 * belongs to `variant="quadrant"` alone, and nothing is hidden behind a hover —
 * up to eight points are named on the plot, and the table always names them all.
 */
function renderScatterPlot(
  component: A2uiComponent,
  context: Parameters<ComponentRenderer>[1],
  model: SeriesChartModel,
): ReactNode {
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const quadrant = text(component, "variant", context) === "quadrant";
  const points = scatterPoints(model, SCATTER_PLOT);
  // Past the limit the plot stops naming points at all; under it, a name is
  // drawn only where it fits, and the hidden table names every point either way.
  const names = points.length <= SCATTER_LABEL_LIMIT ? scatterLabels(points) : [];
  const [across, up] = model.series;
  // The two axes of a scatter measure two different things, so one `unit` cannot
  // name both: gluing it onto each axis produced "Effort (story points, weighted
  // score, accounts)". The series names are the axis names, and the compiler drops
  // `unit` for this kind rather than letting a replayed bundle re-introduce it.
  const axisName = (entry: typeof across, fallback: string) => entry?.label ?? fallback;

  return withFallback(
    component,
    points.length > 0,
    <figure
      className="lp-chart-frame lp-series-chart lp-scatter-chart"
      aria-label={accessibilityLabel(component, context) ?? title ?? "Scatter chart"}
    >
      <Kicker component={component} context={context} />
      {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
      <div className={`lp-quadrant-plot lp-scatter-plot${quadrant ? " quadrant" : ""}`} aria-hidden="true">
        <span className="lp-quadrant-x" {...printPart(component, "axisLabel", "clamp")}>
          {axisName(across, "X axis")}
        </span>
        <span className="lp-quadrant-y" {...printPart(component, "axisLabel", "clamp")}>
          {axisName(up, "Y axis")}
        </span>
        {points.map((point) => (
          <span
            key={`point-${point.index}`}
            className="lp-scatter-point lp-series-1"
            style={{
              left: `${point.x}%`,
              bottom: `${100 - point.y}%`,
              "--lp-point-size": `${point.radius * 2}px`,
            } as CSSProperties}
          />
        ))}
        {names.map((name) => {
          const point = points[points.findIndex((item) => item.index === name.index)];
          const part = printPart(component, "pointLabel", "clamp");
          return (
            <span
              key={`name-${name.index}`}
              className={`lp-scatter-name${name.below ? " below" : ""}${name.align === "center" ? "" : ` ${name.align}`}`}
              {...part}
              style={{
                ...part.style,
                left: `${point.x}%`,
                bottom: `${100 - point.y}%`,
                "--lp-name-gap": `${name.gap}px`,
              } as CSSProperties}
            >
              {name.label}
            </span>
          );
        })}
      </div>
      <SeriesTable model={model} unit={unit} summary={summary} />
      {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
    </figure>,
  );
}

const renderQuadrantMap: ComponentRenderer = (component, context) => {
  // Without seriesFields there is nothing to read, so the catalog fallback runs,
  // as for every chart that names its series.
  const model = seriesModel(component, context);
  return model ? renderScatterPlot(component, context, model) : withFallback(component, false, null);
};

const renderRadialBarChart: ComponentRenderer = (component, context) => {
  const model = seriesModel(component, context);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const unit = text(component, "unit", context);
  const summary = text(component, "summary", context);
  const caption = text(component, "caption", context);
  const tracks = model ? radialTracks(model) : [];

  return withFallback(
    component,
    tracks.length > 0,
    model ? (
      <figure
        className="lp-chart-frame lp-series-chart lp-radial-chart"
        aria-label={accessibilityLabel(component, context) ?? title ?? "Radial chart"}
      >
        {title ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{title}</p> : null}
        {/* The horizontal bar chart's groove bent into a circle: same weight,
            same surface-2 track, square ends. Every track is named with its value. */}
        <div className="lp-pie-body" aria-hidden="true">
          <svg className="lp-pie-plot" viewBox="0 0 100 100">
            {tracks.map((track) => (
              <circle key={`track-${track.index}`} className="lp-radial-track" cx="50" cy="50" r={track.radius} />
            ))}
            {tracks.map((track) => (
              <path
                key={`arc-${track.index}`}
                className={`lp-radial-arc lp-series-${orderedTone(track.index).series}`}
                d={track.path}
              />
            ))}
          </svg>
          <div className="lp-pie-labels">
            {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
            {tracks.map((track) => (
              <span key={`label-${track.index}`} className={`lp-pie-label lp-series-${orderedTone(track.index).series}`}>
                <i className="lp-series-chip" />
                <span {...printPart(component, "trackLabel", "clamp")}>{track.label}</span>
                <b className="lp-meta">{formatChartNumber(track.value)}</b>
              </span>
            ))}
          </div>
        </div>
        <SeriesTable model={model} unit={unit} summary={summary} />
        {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
      </figure>
    ) : null,
  );
};

const renderDivergingBarChart: ComponentRenderer = (component, context) => {
  const poles = recordValue(component, "poles", context) ?? {};
  const leftPole = stringFromRecord(poles, "left", "negative") ?? "Left";
  const rightPole = stringFromRecord(poles, "right", "positive") ?? "Right";
  const pairs = records(component, context, "items", "pairs").slice(0, 6);
  const title = text(component, "title", context) ?? text(component, "heading", context);
  const caption = text(component, "caption", context);
  const unit = text(component, "unit", context);
  const maximum = Math.max(1, ...pairs.flatMap((pair) => [numberFromRecord(pair, "left") ?? 0, numberFromRecord(pair, "right") ?? 0]));
  return withFallback(
    component,
    pairs.length > 0,
    <figure className="lp-chart-frame lp-diverging" aria-label={accessibilityLabel(component, context) ?? "Diverging bar chart"}>
      <Kicker component={component} context={context} />
      {title ? <p className="lp-title" {...printPart(component, "title", "clamp")}>{title}</p> : null}
      {/* One unit for both sides heads the values, as it heads the list beside a pie or ring. */}
      {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
      <div className="lp-diverging-poles">
        <span {...printPart(component, "poleLabel", "clamp")}>{leftPole}</span>
        <span {...printPart(component, "poleLabel", "clamp")}>{rightPole}</span>
      </div>
      {pairs.map((pair, index) => {
        const label = stringFromRecord(pair, "label", "name") ?? `Pair ${index + 1}`;
        const left = numberFromRecord(pair, "left") ?? 0;
        const right = numberFromRecord(pair, "right") ?? 0;
        return (
          <div key={`${label}-${index}`} className="lp-diverging-row">
            <span className="lp-diverging-left"><i style={{ width: `${percent(left, maximum)}%` }} /><b>{formatChartNumber(left)}</b></span>
            <span className="lp-meta" {...printPart(component, "rowLabel", "clamp")}>{label}</span>
            <span className="lp-diverging-right"><i style={{ width: `${percent(right, maximum)}%` }} /><b>{formatChartNumber(right)}</b></span>
          </div>
        );
      })}
      {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
    </figure>,
  );
};

/** The catalog allows 1-10 columns and 1-50 rows and the server refuses anything
 *  larger, so the renderer draws every row and column it is given: a nine-row channel
 *  table grows downwards and never scrolls vertically, and columns that do not fit
 *  scroll sideways beside a pinned row-label column (2026-09-23). */
/** The class that lines a value column's header and cells up the same way. */
function alignmentClass(numeric: readonly boolean[], index: number): string {
  return columnAlignment(numeric, index) === "end" ? "numeric" : "text";
}

const renderComparisonTable: ComponentRenderer = (component, context) => {
  const columns = records(component, context, "columns", "cols");
  const rows = records(component, context, "items", "rows");
  const caption = text(component, "caption", context);
  const numeric = numericColumns(
    rows,
    Math.max(columns.length, ...rows.map((row) => (Array.isArray(row.cells) ? row.cells.length : 0))),
  );
  // The scroll region is named only when the component carries a name. The caption
  // is a disclosure sentence, not a name, so an unnamed table leaves the scroller a
  // plain focus stop rather than an anonymous group.
  const label = accessibilityLabel(component, context) ?? text(component, "label", context);
  return withFallback(
    component,
    rows.length > 0,
    <figure className="lp-comparison-table" aria-label={accessibilityLabel(component, context)}>
      <Kicker component={component} context={context} />
      {/* Column widths never drop below the token minimum; narrow hosts scroll sideways
          instead, with the row-label column pinned. The scroller is a focus stop so a
          keyboard can reach the last column — at 390px a third column sat entirely
          outside the card with no way in — and it keeps a drawn scrollbar, because the
          platform's overlay bar shows nothing until something is already scrolling it.
          Compose and SwiftUI split the label column off and draw the same bar. */}
      <div
        className="lp-comparison-scroll"
        tabIndex={0}
        {...(label ? { role: "group", "aria-label": label } : {})}
      >
      <table style={{ "--lp-table-columns": columns.length } as CSSProperties}>
        {columns.length > 0 ? (
          <thead>
            <tr>
              <th scope="col" />
              {columns.map((column, index) => {
                const unit = columnUnit(column);
                return (
                  <th key={`column-${index}`} scope="col" className={alignmentClass(numeric, index)}>
                    <span {...printPart(component, "colHeader", "clamp")}>
                      {stringFromRecord(column, "label", "title", "name") ?? `Column ${index + 1}`}
                    </span>
                    {/* The unit is a smaller second line under the label. The hidden
                        brackets make the header read "Sales (SGD)", the same name Compose
                        and SwiftUI read with each value (`columnHeaderText`). */}
                    {unit ? (
                      <span className="lp-comparison-unit">
                        <span className="a2ui-visually-hidden"> (</span>
                        <span {...printPart(component, "colUnit", "clamp")}>{unit}</span>
                        <span className="a2ui-visually-hidden">)</span>
                      </span>
                    ) : null}
                  </th>
                );
              })}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, rowIndex) => {
            const rawCells = row.cells;
            const cells = Array.isArray(rawCells) ? rawCells : [];
            return (
              <tr key={`row-${rowIndex}`}>
                <th scope="row">
                  <span {...printPart(component, "rowLabel", "clamp")}>
                    {stringFromRecord(row, "label", "title", "name") ?? `Row ${rowIndex + 1}`}
                  </span>
                </th>
                {cells.map((cell, cellIndex) => {
                  const record = isRecord(cell) ? cell : null;
                  const previous = record ? cellText(record.previous) : null;
                  const tone = cellTone(cell);
                  const classes = [
                    record?.highlight === true ? "highlight" : "",
                    alignmentClass(numeric, cellIndex),
                  ].filter(Boolean).join(" ");
                  const value = (
                    <span {...printPart(component, "cell", "clamp")}>
                      {(record ? cellText(record.value) ?? cellText(record.label) : cellText(cell)) ?? ""}
                    </span>
                  );
                  return (
                    <td key={`cell-${rowIndex}-${cellIndex}`} className={classes || undefined}>
                      {/* A status tone draws the value as a chip-coloured badge. The words
                          in it name the state, so colour is never the only signal; the
                          clamp sits on the inner span, clear of the badge's padding. */}
                      {tone ? <span className="lp-comparison-tone" data-tone={tone}>{value}</span> : value}
                      {/* The prior period sits under the value as a quieter line; the
                          hidden prefix keeps a screen reader from reading two bare
                          numbers back to back. */}
                      {previous !== null ? (
                        <span className="lp-comparison-previous" {...printPart(component, "cellPrevious", "clamp")}>
                          <span className="a2ui-visually-hidden">previous: </span>
                          {previous}
                        </span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {caption ? <figcaption className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</figcaption> : null}
    </figure>,
  );
};

export {
  renderBarChart,
  renderLineChart,
  renderAreaChart,
  renderPieChart,
  renderScatterChart,
  renderRadialBarChart,
  renderRadarInsightChart,
  renderQuadrantMap,
  renderDivergingBarChart,
  renderComparisonTable,
};
