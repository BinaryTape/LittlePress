# Cross-Platform Visual Contract (Neutral Preset, Chat Widget)

One A2UI artifact must render consistently across Web, Jetpack Compose, and SwiftUI. This page summarizes the concrete measurements from the Web reference implementation (`ui-foundation/surface/typescript/packages/renderer-web/src/styles/renderer.css`, `pack-tokens.generated.css`, and `semantic-components.css`) that native renderers follow.

Rules:

- **Schema completeness**: Every property declared in the catalog (such as `lp.button.trailingIcon`, `lp.input-field.hint`, and `lp.progress.label`) must render on all three platforms.
- **Single visual source**: Update this specification and the Web reference together, then sync Compose and SwiftUI.
- **Units**: Web `px` maps 1:1 to Compose `dp`/`sp` and SwiftUI `pt`. Font weights use CSS numeric values (`400`, `500`, `600`).

For Host-supplied theme overrides and display settings (`textScale`, high contrast, bold text, reduced motion, minimum touch targets), see [Host Appearance](../../playground/web/content/docs/en/host-appearance.mdx).

## Colors (neutral light preset)

| Token | Web value | Composited on white | Usage |
| --- | --- | --- | --- |
| `ink` | `rgba(0,0,0,.91)` | `#171717` | Headings, primary button fill |
| `ink-2` / `muted` | `rgba(0,0,0,.733)` | `#444444` | Body, caption, meta, default kicker, default chip text |
| `hairline` | `rgba(0,0,0,.106)` | `#E4E4E4` | Borders, dividers |
| `surface-2` | `rgba(0,0,0,.043)` | `#F4F4F4` | Tonal cards, progress bar tracks |
| `accent` | `#171717` | `#171717` | Kicker, current step, accent chip text |
| `accent-soft` | `rgba(23,23,23,.06)` | `#F0F0F0` | Accent chip fill, completed step fill, highlighted table cells |

## Status tones

`info`, `positive`, `warning`, and `danger` have two rendering contexts:

- **Pills** (`lp.chip`, comparison table status badges): Always light-tinted pills using the pill triplet below in both light and dark modes.
- **Text and icons on base surface** (`lp.icon`, danger buttons, field validation errors, required asterisks): Match the pill text color in light mode, and switch to high-contrast lightened tones (`>= 8.2:1` on neutral dark) in dark mode.

| Tone | Pill (light & dark): fg / bg / border | Surface text & icon (light) | Surface text & icon (dark) |
| --- | --- | --- | --- |
| `info` | `#174A91` / `#EAF1FC` / `#9CB9E5` | `#174A91` | `#A8C7FA` |
| `positive` | `#175B37` / `#E9F5EE` / `#91C7A6` | `#175B37` | `#8FD6B0` |
| `warning` | `#754006` / `#FFF3DF` / `#D8AA68` | `#754006` | `#F6BD72` |
| `danger` | `#8F1B13` / `#FFF0EE` / `#DF9A94` | `#8F1B13` | `#FFB4AB` |

Danger button hover background (Web only): `#FFF0EE` in light mode, `12%` of `#FFB4AB` (`~#312827`) in dark mode.

## Typography (`size/line-height`, weight)

| Role | Spec | Color |
| --- | --- | --- |
| `display` | `24/1.3`, 500 | `ink` |
| `title` / `headline` | `21/1.22`, 500 | `ink` |
| `heading` | `18/1.32`, 500 | `ink` |
| `dek` | `17/1.5`, 400 | `ink-2` |
| `body` | `15/1.6`, 400 | `ink-2` |
| `caption` | `13/1.5`, 500 | `muted` |
| `kicker` (`overline`) | `12/1.35`, 500, uppercase | `accent` (`muted` for `tone: default`) |
| `meta` | `13/1.5`, 500, uppercase | `muted` |
| `button` | `14/1.2`, 500 | Per button intent |
| `stat` | `32/1.15`, 500 | `ink` |

- Widget text uses zero extra letter-spacing. Chips, step progress captions, and table cells reading `--meta`/`--caption` directly remain 12 px.
- Scalar bindings on `lp.text`: strings preserve line breaks (`white-space: pre-wrap` on Web; native `Text` handles `\n`), finite numbers format as numbers, booleans render literally as `true`/`false`, and objects/arrays/`null`/missing paths use component fallback (`ui-foundation/surface/contracts/fixtures/renderer/scalar-text.json`).

## Layout and components

### Outer frame & stacks

- **`frame=card`**: Padding `22` vertical / `24` horizontal (`17` / `16` when container width `<= 340`). Radius `8`, `1px hairline` border, white surface.
- **`lp.stack`**: Vertical stacks default to `align: stretch`. Gaps: `xs 6`, `sm 10`, `md 16`, `lg 24`, `none 0`. Horizontal `justify: between` preserves intrinsic child widths and puts space between them (text side may shrink); with `between`, `end` or `center`, an answer text block keeps its own width on Compose and SwiftUI too instead of filling its share of the row, so the row places it as Web does (LP-MDX spacers depend on this); `wrap: true` wraps at intrinsic widths. Inside vertical stretch stacks, buttons and text fill width while `lp.chip` always hugs its content (`align-self: flex-start`).
- **Vertical section rhythm**: Three spacing tiers in default-gap (`md`) vertical stacks:
  1. Sibling paragraphs: `16` (stack `md` gap).
  2. Above data blocks (charts, tables, metric rows): `block-gap` (Web Neutral `28`; see [`docs/architecture/renderer-visual-contract.md`](renderer-visual-contract.md#colors-neutral-light-preset)).
  3. Above section-opening headings (`lp.text` with role `title`/`headline`, or a nested vertical stack starting with one, up to 2 levels deep): `block-gap + 8` on Web (36–40 across presets), `36` on Compose and SwiftUI. Never added to the first child of a card or immediately after a `kicker`.
- **`lp.card`**: Radius `8`, padding `compact 12` / `standard 16` / `spacious 22`, direct child gap `10`, top-aligned content inside equal-height rows. `tonal` uses `surface-2` background with no border. `info`, `positive`, `warning` and `danger` are tinted cards: the theme's status colour (`--extend-blue`, `--pass`, `--caution`, `--error`) mixed 10% into the surface in sRGB (`--tone-*-surface`), with a border of that colour at 40% (`--tone-*-edge`) and the usual text colour, so a tinted card is light in light mode and dark in dark mode. `lp.stack` status backgrounds use the same surfaces. Compose and SwiftUI compute the mix, checked against `ui-foundation/surface/contracts/fixtures/renderer/tone-surfaces.json`; without a Host appearance they use the neutral theme's status colours.
- **`lp.grid` (Web)**: Cards containing `.lp-body` prose enforce a 240 px minimum column width (`compact` keeps 80 px, numeric-only `medium` keeps 160 px); `columns` acts as an upper bound and single columns may shrink to fit narrow hosts.
- **`lp.grid` spans**: `columns` is 1 to 4. A grid with `itemSpans` keeps its authored minimum width; it holds `min(columns, floor((width + gap) / (minItemWidth + gap)))` tracks, cuts each cell's column span to them, places cells by CSS Grid sparse auto-placement, sizes each row to its tallest single-row cell (a taller row-spanning cell adds the difference to its rows in equal shares) and stretches every cell to its rows. Web uses CSS Grid with container queries; Compose (`StaticGridLayout.kt`) and SwiftUI (`StaticGridLayout.swift`) compute the same placement, checked against `ui-foundation/surface/contracts/fixtures/renderer/grid-flow-layout.json`. Screen readers read cells in `children` order.
- **Repeated `lp.grid` and `lp.pager` items**: `children: {componentId, path}` draws one cell or carousel item per row of the bound array, with the rules `lp.stack` uses: bindings are relative to the row, a template other than `lp.list-row` is a composed row, and `tapAction` on the template's root makes the whole item one button. Item dividers stay with `lp.stack`. `itemSpans` entry i is for row i; a row without an entry spans one column and one row. `visible` is read per row: a hidden cell takes no space and a hidden carousel item is not counted. The `lp.pager` limit of 12 is for written ids; a longer bound array shows every row, and the count reads `1 / 20`. No compiler writes these templates yet, because released renderers read only an id array there on Web.
- **`lp.flow`**: A masonry of `min(columns, floor((width + gap) / (minItemWidth + gap)))` columns, `columns` 1 to 4. Items keep `children` order down the first column and then the next; each run between full-width items is balanced as CSS multi-column layout balances it (the least column height that holds the run in the columns, filled in order), and a full-width item spans every column one gap below and above its neighbours. An `aspectRatio` item is at least `width / ratio` tall. Web uses CSS `columns` with `break-inside: avoid`; Compose and SwiftUI compute the same placement (`grid-flow-layout.json`). Screen readers read items in `children` order, not across the columns.

### Actions, controls, and feedback

- **`lp.action-row`**: Horizontal flex, gap `8`, wrappable, `justify: end`, hugging buttons. Stacks to full-width buttons when container width `<= 340`.
- **Button rows in `lp.stack`**: A horizontal stack whose visible children are all buttons (`lp.button`, `lp.download`), one or more. In a widget (`surfaceType: chat_widget`) whose content is at most `340` wide inside its frame (padding and the card's 1 px border, so a card `390` wide is narrow), they stack in one column at full width with the stack's own `gap`; `justify`, `align` and `wrap` then place nothing. A row that also holds anything else, buttons inside another horizontal stack, and buttons in a composed list row keep their layout. The width is the widget's, not the row's, so a narrow grid cell in a wide widget keeps its row. Web uses the `lp-surface` container query; Compose and SwiftUI measure the same width.
- **`lp.button`**: Inline hug, min-height `44`, radius `7`, padding `11`/`17` (`10`/`16` ghost), `14/500` label, `16` leading/trailing icons with `7` gap.
  - `default`/`accent`: `ink` fill, light text.
  - `ghost`: transparent fill, `hairline` border, `ink` text.
  - `danger`: outlined button with `1px #DF9A94` border and surface `danger` text (`#8F1B13` light, `#FFB4AB` dark). Reserved for destructive actions (`intent: danger`).
- **`lp.chip`**: Padding `5`/`9`, `12/500`, `1px` border, `16` icon. Corner radius `min(radius-pill, 0.5lh + 6px)` (14 dp/pt on native) so single-line chips form pills while wrapped multi-line chips avoid clipping text. `tone` accepts literals or data bindings (`default`, `accent`, `info`, `positive`, `warning`, `danger`; unknown values fall back to `default`). When `leadingIcon` is omitted, status tones automatically supply default icons (`info`, `circle-check`, `triangle-alert`, `circle-x`), verified by `ui-foundation/surface/contracts/fixtures/renderer/status-tone.json`.
- **`lp.list-row`**: Horizontal flex, gap `12`, centered vertically, vertical padding `10`, min-height `52`. Title uses `body`, subtitle uses `caption`, value uses `meta` (trailing when `tapAction` is present, stacked below text otherwise). `leadingIcon` is `16` muted. Dividers are `1px hairline` between rows (`inset` indents 36 when `leadingIcon` is present, `full` spans edge to edge, `none` omits).
- **`lp.meta-row`**: Leading icon aligns with the first line of text while text wraps in the remaining width.
- **`lp.divider`**: `1px hairline` (`2px ink` for `emphasis: strong`; hidden for `sectionDividers: none`).
- **`lp.progress`**: Track height `6`, radius `3`, `surface-2` background, `accent` fill (RTL-mirrored). Percentage is `floor(clamp(value, 0, total) * 100 / max(total, 1))` in bold tabular caption numerals; missing `label` defaults to `"Progress"`. Labels never truncate.
  - `bar`: Label and percentage on row 1 (gap `8`), full-width track `8` below.
  - `compact`: Label on row 1, track + right-aligned `100%`-width percentage slot `6` below so stacked bars align.
  - Accessibility: Exposed as a single progressbar element with label and percentage value.
- **`lp.icon`**: Sizes `sm 16`, `md 20`, `lg 24`. Draws bundled Lucide geometry (2,034 icons) on all three platforms. `tone` supports literals and data bindings (`default`, `muted`, `accent`, `info`, `positive`, `warning`, `danger`; unknown values fall back to `default`).
- **`lp.image`**: Radius `8`, cropped to aspect ratio (`wide 16:9`, `feature 3:2` default, `square 1:1`, `portrait 4:5`). Optional `caption` sits `8` below in `12/500 muted`. Native renderers only fetch URLs when the Host injects a `WidgetImageLoader`; otherwise they render pre-supplied images or an alt-text placeholder.

### Forms and validation

- **`lp.input-field`**: Label `14/650 ink`; required asterisk uses surface `danger` color with non-breaking attachment (`3` gap) so it never orphans onto a new line. Box: min-height `44`, radius `7`, `hairline` border (`#DF9A94` on error), padding `0`/`12`, internal gap `9`, `15/400` text, `16` muted leading icon, `caption` hint/error. `lp.select`, `lp.checkbox`, `lp.choice-group`, and `lp.slider` share the label spec (`44` min-height option rows, `10` icon-text gap, `2` row gap; slider value uses `meta`).
- **`lp.form`**: `16` gap between fields; submit button uses standard `lp.button` styling. Invalid fields never disable the submit button: clicking submit blocks the Host action, displays inline errors, switches tabs if needed, scrolls the first invalid field and its error into view above the keyboard, and moves focus to it. While required fields are left the button is drawn muted (an 8% ink wash behind muted text) and its accessibility description says how many are left; an untouched field shows no error before the first blocked submit. With `progress`, a caption-size "Required X/N" line sits between the title and the first field, muted until X equals N and then in the positive tone. Read-only previews remain visually high-contrast while semantically disabled.
- **Validation & keyboards**: Exact rules and English messages are pinned in `ui-foundation/surface/contracts/fixtures/renderer/field-validation.json` and tested on all three platforms. Accessible names come from the field label (plus required state, without reading `*`). Keyboard type and autofill hints follow `validation` then `inputType`; Return advances via `Next` to `Done` on single-line fields and inserts newlines on multiline fields.

### Data components (Atlas)

- **Number formatting**: Charts, `ComparisonTable_Default` JSON numbers (including `previous`), and `MetricStrip_MetricRow` JSON numbers format through one shared rule: thousands comma grouping, true minus sign `U+2212` (`2320` -> `"2,320"`, `-620` -> `"−620"`), preserving existing decimal precision and exponential notation. String values and `LPStat` render verbatim.
- **`seriesFields` required**: All field-driven charts (`Bar`, `Line`, `Area`, `Pie`, `Scatter`, `Radial`, `Radar`, `QuadrantMap`) require non-empty `seriesFields`; if missing or empty, all three renderers display the fallback text (`"Content unavailable."`) rather than guessing JSON key order. `labelField` defaults to `"label"`.
- **Shared metadata slots**: `kicker` renders at top (`12/500 uppercase accent`); shared `unit` (MetricRow, DivergingBar) renders right-aligned above values without concatenating into each cell; `title` wins over `heading` when both exist (except MetricRow, which prefers `heading`).
- **`BenefitList_StepFlow`**: Vertical flow of optional `kicker`, `headline` (`title`), `body`, `"Step X of Y"` (`meta`), steps (`25px` circular badges connected by `1px hairline` line, gap `9`, row padding `7`), and `caption`. Statuses: `done`, `current`, `pending` (legacy `upcoming` maps to `pending`), `error`.
- **`ComparisonTable_Default`**: `caption` text, padding `7`/`6`, hairline bottom borders. String columns center both header and cells; all-number columns end-align with tabular numerals. Optional `previous` renders on a second `11/400 muted` line (`"previous: <value>"` for screen readers); optional `tone` renders as a pill badge; optional column `unit` renders as a second header line (`11/400 muted`, read as `"Column (unit)"`). Label column (`>= 120`) pins to the leading edge while value columns (`>= 110` each) scroll horizontally with a visible `6px` scrollbar. Supports up to 10 columns and 50 rows (Widget cards cap at 12 rows on the server). `label` is screen-reader-only (`aria-label` / `contentDescription` / `accessibilityLabel`).
- **`InsightChart_BarChart` (horizontal)**: Shared 3-column grid (`label >= 58`, `track >= 80 / 1fr`, `value auto`, gap `8`, row gap `7`) so all tracks share the same baseline width. `8px` tracks use series colors (`accent` for a single unnamed series).

#### Native charts

Measurements below are in dp on Compose and pt on SwiftUI.

- A single unnamed series uses the accent color and omits the legend.
  Multiple series use the four appearance series colors, a legend, and
  distinct dash patterns. Grouped vertical charts with three or four series
  and stacked bars use an axis when direct labels need more space.
- A horizontal bar chart aligns the label, 8-unit square-ended track, and
  value columns across rows. Vertical bars meet the zero baseline with flat
  inner ends and 3-unit rounded outer ends. Stacks round the outer segment
  and use surface-colored hairlines between segments.
- When a vertical bar chart has more than eight categories or its labels
  cannot fit in two lines, it uses horizontal bars. Labels wrap at word or
  CJK character boundaries. A line chart with more than 18 points retains
  only the first and last point markers and keeps the path and data table.
- Area charts use the line chart frame with three hairline gridlines, 2-unit
  dashed top strokes, and fills at 20% opacity for overlay or 28% for stacks.
- Pie, donut, and radial charts place the breakdown alongside the chart at
  widths of 380 or more. Narrower layouts stack them. A donut's cutout is
  0.618 of the radius. Radial bars use square ends and 8-unit tracks scaled to
  the largest value. Slices five and six reuse the first two colors at 55% opacity.
- Radar charts draw half-scale and full-scale gridlines. The plot radius shrinks
  from 68 to 44 in steps of four to fit labels. If any label still overflows,
  all labels move below the plot. A score table shows each series by axis.
- Scatter charts plot a numeric `labelField` against up to four series on the
  vertical-bar frame (160-unit plot), with a circle, square, triangle or
  diamond marker per series as well as its colour.
- Quadrant maps can use a third field for 4–11 unit bubble diameters.
  Up to eight non-overlapping labels fit inside the plot. The accessibility
  data includes every point.
- Screen readers get the chart title, series names and units, and a complete
  textual data table. The drawn values do not repeat as separate utterances.

## Known platform differences

Tracked intentionally without redefining the baseline above:

- **Line-height ratios**: Web applies role-specific line-height ratios (`display 1.3`, `body 1.6`, `caption/meta 1.5`). Compose (`1.34`) and SwiftUI (`lineSpacing(2)`) use uniform baselines because platform font metrics add built-in leading that differs between preview macOS fonts and device fonts.
- **Android touch target floor**: Compose buttons, inputs, and checkboxes render at `48dp` to satisfy Android's 48 dp touch-target requirement (Web/SwiftUI use `44`).
- **Web-only layout refinements**: 240 px minimum prose card grid width, shrinking long chips inside horizontal stacks, and `<= 340` full-width stacking of the deprecated `lp.action-row`, which SwiftUI does not do. Button rows in `lp.stack` stack on all three.
- **Native control conventions**: Date/time inputs format in OS locale on Web (`10/12/2026`) vs. ISO (`2026-10-12`) on native; Compose/SwiftUI sliders display min/max captions below the track; `lp.async-state` wraps in a bordered card with a ghost Retry button on Web vs. a borderless column on native.
- **Comparison table scrollbar & screen-reader granularity**: Web spans the scrollbar across the full container and reads table cells via `<table>`; native draws the scrollbar under value columns and reads each row as one combined utterance.
- **Icon enums on base controls**: `LPButton`, `LPChip`, `LPMetaRow`, and `LPInputField` currently allow a subset of 13 icon names, while `lp.icon` supports all 2,034 Lucide names.
- **Chart axes**. Compose and SwiftUI place the Y-axis title above the plot.
  Web places it vertically along the axis.
- **Data-block spacing**. Web adds `block-gap` above data blocks after the
  first child of a default-rhythm stack. Compose and SwiftUI use the stack gap.
- **Printing**. Web has styles for the browser's print command and for PDF
  (`browser-print.css`). Compose and SwiftUI have none.
- **SwiftUI chart diagnostics**. Line and radial charts reject `variant`.
  Radar requires `seriesFields` and rejects `axes` and `values`. Missing or
  empty `seriesFields` emits `missing_content`. A nonnumeric bound chart
  value emits `invalid_chart_value`.

## Composed list rows

These rules apply to a repeated custom row and its descendants. A template
whose root is the standard `lp.list-row` keeps standard list behavior.
An inner standard list keeps standard behavior even inside a composed row.
Hosts advertise `list-row-thumbnail` and `list-row-tap` before the generator
emits those layouts or actions.

1. **Thumbnails.** An image directly inside a horizontal stack in a composed
   row is a fixed 56 × 56 square cropped to fill. Keep its alt text, omit its
   caption, and retain a same-size placeholder on load failure. Images outside
   this position keep their usual ratio and width.
2. **Width and wrapping.** Stack, text, meta row, kicker and progress children
   share spare width. Other children keep intrinsic widths so numbers and
   controls stay whole. Text-only rows take natural widths and wrap. Keep
   words together by moving overflowing items to the next line, except when
   one word exceeds the full row width. Apply the row's gap and alignment.
   Nested stacks that wrap onto a new line expand into that line. Error text
   below a button can use the available row width.
3. **Structure.** Keep horizontal stacks horizontal under width pressure.
   Text wraps within that structure. Action rows retain their own
   narrow-screen layout.
4. **Dividers.** For a vertical list repeating a Stack root, `itemDividers:
   none` hides dividers. `inset`, `full`, and the default draw full-width
   rules between rows. Card roots use their own borders.
5. **Action state follows the item.** Use explicit `itemId` first. Otherwise
   use component ID plus canonical nonempty payload (sorted keys, excluding
   `_littlepress`). Use position for an empty payload. For multiple actions
   select the first nonempty payload in action-key order. This keeps pending
   and failure state with the same row across reorder. Container-scoped
   failure text can stay at its previous card position.
6. **Accessible context.** Inside composed rows, expose a button's
   `accessibility.description` without altering its visible label. Web
   appends hidden text to the accessible name, Compose merges it into the
   semantics label, and SwiftUI exposes it as a VoiceOver hint.
7. **Whole-row tap.** A Stack or Card row root can receive `tapAction`.
   Its action binds row fields and is low risk. An interactive row has no
   nested buttons or inputs and exposes one button with the row's reading
   order as its name. Read-only previews show no action. On Web, Tab focuses
   the row, Enter and Space activate it, and Space does not scroll. Compose
   and SwiftUI merge the row into one native button. Reserve the trailing
   chevron space and replace it with a spinner while pending. Announce
   progress without shifting sibling rows. Blocked actions ignore further
   activations, and failure or query feedback appears below the row.
8. **Title-row stats.** A horizontal row with a heading or title and a direct
   `lp.stat` child aligns value and title on their baselines. The value uses
   the title size and weight. Unit and label are smaller. At narrow widths or
   large text sizes wrap the label first and then the unit, preserving reading
   order and the full value. Across all stats, put one space between value
   and unit except before `%`, `‰`, `°`, `×`, `′`, or `″`.
