# LittlePress Web Renderer

`@littlepress/web` turns a validated `SurfaceArtifact` or a sequence of
A2UI messages into React components. Its normal entries include every component
the LittlePress v1 catalog can return: base controls and layouts, charts, metric
strips, comparison tables, step flows, fixed-page containers, five style packs,
and both controlled icon tables.

The runtime resolves JSON Pointer bindings against the data model. In a
repeated template, relative paths read the current item. Pass one action
handler to receive supported events and map your Host's result to an outcome.

## Public Entries

- `@littlepress/web`: complete DOM-free runtime helpers plus the stable
  `rendererProtocolVersion`, `rendererCatalogId`, and `rendererCatalogVersion`
  a Host sends in `render_target`.
- `@littlepress/web/react`: `A2uiSurface`, `LittlePressReportPage`, `LittlePressAppearance`, and the
  Host action, input, layout, and locate types. The package does not expose its complete registry for extension;
  custom partner components are outside the v1 contract.
- `@littlepress/web/styles.css`: self-contained, flattened styles for
  the complete renderer. It contains no CSS `@import` chain.
- `@littlepress/web/licenses/LUCIDE-LICENSE.txt`: license for the
  controlled icon dependency.

The `./internal/*` entries serve LittlePress's own applications and
integrations. Their interfaces may change between releases.

Use `readA2uiSurfaceState(surfaceArtifact)` for a full artifact or
`readA2uiSurfaceStateFromMessages(messages)` for a message list.

Version fields use the format required by their wire contract. Use
`rendererProtocolVersion` (`"1.0"`, without `v`) for
`render_target.protocol_version` and to match `GET /v1/catalogs`. Use
`rendererSpecVersion` (`"v1.0"`) for the A2UI artifact envelope and message
`version`. Both exports come from the same Foundation catalog source.

The package-local component and core-icon lists are generated from the
versioned Foundation catalog. Refresh and verify the catalog, icon, style-token,
flattened-style and theme-preset outputs with:

```bash
corepack pnpm --filter @littlepress/web generate:catalog
corepack pnpm --filter @littlepress/web check:catalog
corepack pnpm --filter @littlepress/web generate:assets
corepack pnpm --filter @littlepress/web check:assets
```

## Appearance

A Host decides how its cards look; nothing about appearance travels in A2UI messages, and a
message's `stylePack` is ignored. Wrap the page (or part of it) in `LittlePressAppearance`:

```tsx
import { themePresets } from "@littlepress/web";
import { A2uiSurface, LittlePressAppearance, useLittlePressAppearance } from "@littlepress/web/react";

<LittlePressAppearance theme={themePresets.companion} textScale={1.5} colorMode="system" onProblems={report}>
  <A2uiSurface state={state} />
  <MyButton />
</LittlePressAppearance>;

function MyButton() {
  const look = useLittlePressAppearance(); // colours, text styles and sizes already resolved
  return <button style={{ ...look.cssVariables, background: look.color.accent, color: look.color.onAccent, minHeight: look.minTouchTarget }}>OK</button>;
}
```

- A theme is a set of explicit values, not a pack name: 16 required colours for light and for dark,
  everything else optional. `themePresets` holds `neutral`, `editorial`, `minimal`, `system`, `m3` and
  `companion`; copy one and change what you need.
- Changing any setting redraws in place: form drafts, selections and running programs are kept.
  Nest `LittlePressAppearance` to change part of the page; an inner one only lists what it changes.
- System settings are followed when a setting is absent: `prefers-color-scheme`, `prefers-contrast`,
  `prefers-reduced-motion` and the browser's text size (read from a hidden `font-size: medium` element, so a page's own `html { font-size }` does not shrink the cards; the Host scale times the browser scale stays within 0.85–3).
- A theme that fails the check is not used; the theme in use before stays, and `onProblems` receives
  every reason with its JSON path (without `onProblems` they are logged with `console.error`).
  `checkTheme(theme)` runs the same check up front, for example in a theme picker.
  A field the SDK does not know (`code: "unknown"`, such as a token a newer version added) is only
  a warning: the theme is used without it. `refusesTheme(problem)` tells warnings from refusals;
  tools that write themes should treat any problem as an error.
- `A2uiSurface`'s `pack` and `mode` props still work for one surface: `pack` picks a preset by name.

| Setting | Values | When absent |
| --- | --- | --- |
| `theme` | a theme object | the `neutral` preset |
| `colorMode` | `light`, `dark`, `system` | follows the system |
| `textScale` | 0.85–3, multiplied with the browser text size; body text grows most, large figures least | 1 |
| `contrast` | `standard`, `high`, `system`; high derives 7:1 accent and button text | follows the system |
| `boldText` | `true`, `false`; adds 300 to every text weight, at most 800 | `false` (browsers have no such setting) |
| `reducedMotion` | `true` turns motion off; a Host cannot turn it back on | follows the system |
| `minTouchTarget` | CSS px; never below 44 | 44 |

The schema is `ui-foundation/surface/contracts/schema/appearance.json`; the shared cases every renderer
asserts are `ui-foundation/surface/contracts/fixtures/renderer/appearance.json`. Without a provider a
surface draws with the `neutral` preset, as before.

## A Whole Report

`LittlePressReportPage` draws the `ReportDocument` the Report API returns: its title, the question it
answers, what the reader must check (`issues`), the contents, the body, and the sources.

```tsx
import { LittlePressReportPage } from "@littlepress/web/react";

<LittlePressReportPage report={report} />
```

- An entry of the contents moves the reader to its section, as described below.
- The page scrolls with yours and has no buttons. Put your own controls above it, and set its look
  with `LittlePressAppearance`.
- A new `report` redraws in place, so a draft and the finished report can use the same element.
- The labels it adds, such as "Needs checking" and "Sources", are in Chinese for a Chinese report and
  in English for any other.
- Other props, such as `actionHandler` and `images`, go to the `A2uiSurface` that draws the body.

To arrange the title, contents and sources yourself, draw `report.body` with `A2uiSurface`.

## Moving the Reader to a Heading

A Host table of contents can send the reader to a heading inside a surface. Pass
a `ref` to `A2uiSurface` to get an `A2uiSurfaceHandle`:

```tsx
const surface = useRef<A2uiSurfaceHandle>(null);
<A2uiSurface ref={surface} state={state} layout="flow" />;
surface.current?.locateComponent("title_06", { behavior: "smooth" });
```

`locateComponent(componentId, options?)` scrolls the component to the top of its
scroll container and moves keyboard focus to it. A heading cannot normally take
focus, so the renderer adds `tabindex="-1"` the first time; this does not add a
Tab stop. It returns `false` and changes nothing when the surface draws no
locatable element for that id.

Only a text heading (`LPText` with `role` `title` or `headline`, drawn as an H2)
that is drawn once can be located. Headings inside repeated rows get no id,
because one component id is drawn once per row. Each mounted surface puts its
own prefix in front of the ids it writes and searches only inside its own
element, so two surfaces on one page that both contain `title_02` never find
each other's heading. Do not build these ids yourself; the prefix is not part
of the API. The call does not change the surface contract, and native renderers
do not offer it yet.

If your page has a fixed header, set `scroll-padding-top` on the scrolling
element so the heading is not hidden under it.

## Printing and PDF

The browser's print command, its "Save as PDF" and headless Chrome print a surface in full. The
styles are part of `styles.css`. On paper:

- a page does not end inside a table row, or inside a card or chart that fits on one page, and a
  heading stays with what follows it;
- a table shows every column, every tab and carousel item is printed, and long lines of code wrap;
- a dark surface uses its theme's light colours, and background colours are printed.

The page around the surface is yours:

- Keep the surface in normal page flow. A container with a fixed height that scrolls prints only the
  part in view, and Safari cuts through charts and lines of text inside a flex or grid container.
- Hide your own navigation in `@media print`, and set the paper and its margins with
  `@page { size: A4; margin: 12mm }`.
- A dark page also needs `:root { color-scheme: light }` and `body { background: none }` there.
  Without them, the dark background prints around the surface when the reader prints backgrounds.

Chrome repeats the header of a table on each page it continues on, and before it prints it loads the
images the reader has not scrolled to yet. Safari does neither: scroll to the end first, or those
images are missing on paper. The surface sets `lang` from the artifact's `language`, which browsers
need to hyphenate the words in a narrow column.
Printing is checked with Chrome and Safari's engine on macOS, not with Firefox or phone browsers.
A Fixed Layout page (`layout="print"`) keeps its own geometry, and none of this applies to it.

A server can write a report's PDF without a web page: `renderToStaticMarkup` from `react-dom/server`
turns `LittlePressReportPage` into HTML, and headless Chrome prints it. The
[report guide](https://github.com/BinaryTape/LittlePress/blob/main/playground/web/content/docs/en/report/display.mdx)
has the script.

## Streaming LP-MDX

A whole assistant answer reaches the page as one snapshot (a `SurfaceArtifact`)
and then only `SurfaceUpdate`s, the messages that changed from `base_revision` to
`revision`. Keep one stream per answer and draw it:

```tsx
const stream = createSurfaceStream();
const result = stream.snapshot(firstArtifact); // later: stream.update(update)
if (result.status === "needs_snapshot") askHostForSnapshot(result.reason);

<A2uiSurface stream={stream} actionHandler={handler} />
```

Both calls take the object or its JSON text and return `applied`, `ignored` (a
late or repeated revision; nothing to do) or `needs_snapshot` with
`no_snapshot`, `surface_mismatch`, `base_mismatch` or `invalid_update`. Nothing
changes on the page unless the result is `applied`. Each message gets the same
checks as on Compose and SwiftUI and is applied to the state already shown.

Once `/runtimeState/answerState` is `"done"`, the answer itself is final: an
update or a snapshot may change only the Widget that follows it (components whose
id starts with `w.` and data under `/data`), and anything else is refused with
`invalid_update`. Do not send a refused snapshot again; to show the whole answer
anew, create a new stream. Nothing is drawn before the first snapshot.

## Downloads in an answer

`LPDownload_Default` (LP-MDX `<download>`) writes the value at its `/data/` path
into a CSV or JSON file in the browser: CSV is RFC 4180, UTF-8 with a BOM and
CRLF line endings, with a `'` before text that starts like a formula; JSON is
indented by two spaces. A file over 1 MiB is not written, and the button shows
an error instead. By default the browser downloads it through a Blob URL that is
revoked afterwards. To take over (a native share sheet, cloud storage), pass
`saveFile`:

```tsx
<A2uiSurface
  stream={stream}
  saveFile={async (name, mime, bytes) => (await myPicker.save(name, mime, bytes)) ? "saved" : "cancelled"}
/>
```

Resolve with `"cancelled"` when the user backs out (nothing is shown), `"saved"`
or nothing once saved, and reject when it fails. The button is disabled while
the answer streams and ignores taps while a save is open; results are announced
through a polite live region.

## Form drafts during refresh

Keep the same surface identity and React key when replacing data. Untouched
fields read the new values. Edits stay with their form, field, and stable row
identity. Only actions and forms that need a stale draft pause. The user can
restore the Host's current values with **Discard my changes**. See the
[Widget refresh guide](https://github.com/BinaryTape/LittlePress/blob/main/playground/web/content/docs/en/widget/data-updates.mdx).

## Composed list rows

`rendererCapabilities` advertises `list-row-thumbnail` and `list-row-tap`.
See the [composed row contract](https://github.com/BinaryTape/LittlePress/blob/main/docs/architecture/renderer-visual-contract.md#composed-list-rows)
for thumbnail layout, row identity, and action state.

## Local quotation calculations

Set `GenerateRequest.render_target.capabilities` from the root export
`rendererCapabilities` to advertise `local-calculation-v1`. The renderer
checks the capabilities required by each artifact. See the
[calculation guide](https://github.com/BinaryTape/LittlePress/blob/main/playground/web/content/docs/en/calculations.mdx)
for inputs, money values, and refresh behavior.

## React Versions

The renderer works with React 18.3 and React 19: `peerDependencies` declares
`react` `^18.3.1 || ^19.0.0`, and the code only uses APIs that both versions
have (for example `forwardRef` for the `A2uiSurface` handle). `corepack pnpm
test` runs every test twice, `test:react18` with React 18.3.1 and
`test:react19` with React 19.3.0, which `scripts/use-react-19.mjs` loads in
place of React 18. The published type declarations are built with
`@types/react` 18.3, and `typecheck` also checks the sources against
`@types/react` 19.3 (`tsconfig.react19.json`), so the declarations compile for a
Host on either version.

## Verify

```bash
cd ui-foundation/surface/typescript
corepack pnpm --filter @littlepress/web test
```

From the repository root, `./scripts/release/pack-renderer-web.sh` first builds its workspace
dependencies, including contracts, then builds this package from a clean `dist/`,
packs the same source twice, checks that both tarballs are byte-identical, and
writes `build/packages/littlepress-web-1.2.0.tgz`. The clean fixture in
`test/package-host/` installs only that tarball plus React and browser test tools;
it renders a Widget and Report and clicks a real action under React 18 and 19.
The tarball declares `license: "Apache-2.0"` and includes this module's `LICENSE`,
`NOTICE`, the Lucide license and the QuickJS licenses.

## Icons

The renderer bundles the pinned Lucide geometry: 1,776 icons and 258 aliases.
Remote content supplies an icon name, and the renderer draws its bundled
geometry. Run `scripts/generate-icons.mjs` to regenerate the geometry,
aliases, and catalog icon enum together.
