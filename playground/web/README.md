# LittlePress Playground Web

`playground/web` is the Web-first local Playground for generating, previewing, and validating LittlePress surfaces. The page switcher exposes four peer pages at a single flat level: **Widget**, **LP-MDX**, **Report**, and **Aegis**. **Widget**, **Report**, and the **Aegis live assistant** support live generation.

This application is a local developer Playground, not a customer admin console or production sharing portal. It has no database, job queue, or production publishing backend. All new generations go through the official Python SDK and the official generation service `/v1` API:

```text
question + answer / JSON data + instructions
  -> official Widget or Report generation contract
  -> Playground service relay
  -> public SurfaceArtifact or locally checked Report display document
  -> isolated Web preview (@littlepress/web)
```

## Capabilities and Boundaries

- **Live and offline generation**: Widget and Report submit user materials to the official generation service `/v1` API via `playground/service` (`engine=offline` uses the same SDK path).
- **Presets and browser-local history**: Opening saved presets never calls models. Completed Widget and Report runs persist in browser `localStorage` so they can be reopened from History after a refresh.
- **Official renderer only**: Widget renders public `SurfaceArtifact` payloads and Report validates its display document with `reportLoader.ts`; both render through `@littlepress/web` inside Shadow DOM rather than bespoke Playground UI.
- **Optional read-only diagnostics**: Disabled by default. When enabled on `playground/service`, runs with a `run_id` display a "View diagnostics" dialog querying `GET /api/internal/diagnostics/runs/{run_id}` with the Playground token.

## Workspace Routes

- `/playground/flow/chat-widget` (default): `src/playground/flow/widget/ChatPlaygroundApp.tsx` and `useChatPlaygroundController.ts` manage questions, materials, streaming generation, side-by-side model comparison, native previews, demo actions, and preset playback via `POST /api/service/widget-generations/stream`.
- `/playground/flow/chat-answer`: LP-MDX streaming demo backed by `POST /api/service/answers/stream` and `createSurfaceStream`.
- `/playground/flow/report`: `src/playground/flow/report/ReportPlaygroundApp.tsx`, `useReportGeneration.ts`, `reportPresetCatalog.ts`, and `reportLoader.ts` load saved presets from `public/presets/report/catalog.json` (and `catalog.zh.json`) and stream new reports via `POST /api/service/report-generations/stream` (preserving raw JSON text for pasted requests so integers > 2^53 - 1 retain precision). Printing the page prints the open report alone, light, over as many pages as it needs.
- `/playground/aegis`: `src/playground/aegis/AegisWorkspace.tsx` defaults to the Aegis live voice/text assistant and lists four static examples in the sidebar: Kyoto city walk (`CityWalkWidget.tsx`), Pelican bicycle (`pelicanGame.ts`), Neon Breaker (`?example=neon-breaker`), and Snake Garden (`?example=snake`, via `AegisGame.tsx`). Static examples run locally without calling models and do not write to Widget history. See [Aegis flow](../README.md#generation-and-testing).
- `/playground/flow/chat-widget/relationship-graph`: Direct developer verification route for a hand-authored device relationship graph running inside Aegis (not listed in the sidebar or presets; see [Aegis host design](../../docs/architecture/surface-pipeline.md#admission-and-isolation)).
- [`/atlas/`](#atlas-catalog) displays Atlas components and previews.
- [`/docs`](#integration-docs) serves the English integration guides.

### Aegis Runtime Asset Setup

`scripts/release/pack-aegis-runtime.sh` builds `@littlepress/aegis` into `build/packages/littlepress-aegis-1.2.0.tgz`, installed via `pnpm-workspace.yaml`. Vite serves `/program-assets/` from the installed package's `assets/*`. By default (`VITE_LITTLEPRESS_PROGRAM_BOOTSTRAP_URL` unset), Web verifies same-origin fixed assets fetched with `credentials: "same-origin"` (programs never receive cookies) and constructs an embedded sandbox; hosts with strict CSP can follow [Partner Aegis Docs](content/docs/en/foundation/aegis.mdx#web-runtime). Setting `VITE_LITTLEPRESS_PROGRAM_BOOTSTRAP_URL` uses an isolated HTTPS origin with anonymous CORS and SRI.

## Service Proxying

The browser calls only same-origin paths (`apiBaseUrl = ""` in `src/playground/playgroundApi.ts`). In development and `vite preview`, `vite.config.ts` proxies:

| Path | Upstream | Override Env Var |
| --- | --- | --- |
| `/api/*` | `playground/service` (`http://localhost:8200`) | `VITE_LITTLEPRESS_PLAYGROUND_URL` |
| `/atlas-lab/*` | Atlas data service (`http://127.0.0.1:8123`) | `LITTLEPRESS_ATLAS_TEST_URL` |

Vite forwards requests verbatim without reading `LITTLEPRESS_TOKEN` or injecting `Authorization` (when started with `--portless`, the proxy can accept connections on other interfaces and callers still must supply the token). If an upstream service is stopped, Vite returns `502` naming the missing service.

Additional web env var: `VITE_LITTLEPRESS_WEBSITE_URL` sets the website link on the top-left Logo (default `http://localhost:5176`).

## Playground Token

The default `./scripts/dev.sh` address opens directly on this computer. Portless and hosted sessions prompt for the Playground token. Submitting it to `POST /api/studio/unlock` sets an HttpOnly cookie used by the browser's requests and event streams. See [Service README](../README.md#playground-token).

- SwiftUI preview checks `GET /api/preview/capabilities` (`SwiftuiPreviewAccess.tsx`): if `swiftui` is `false`, the SwiftUI tab explains the macOS local-debug requirement and omits `Show all`.

## Generation History

Widget and Report store completed runs in the browser. See the
[history rules](README.md#workspace-routes).

## Internal Diagnostics

See [the service diagnostics guide](../README.md#generation-and-testing)
for the enable flag and read-only run diagnostics route.

## Static Presets and Pre-Rendered Compose Previews

Widget presets load directly from `public/presets/chat-widget/catalog.json` (46 entries) even when `playground/service` is offline. For containerized or release builds, `playground/compose-preview/scripts/build-compose-preset-previews.sh` can pre-render Compose device PNGs into `/presets/compose/` (untracked in Git); `src/playground/presetComposePreview.ts` matches by full artifact SHA-256, device profile, dimensions, density, and file hash before reusing cached PNGs, falling back to live Compose rendering on any mismatch or for newly generated widgets and reports.

Validate or refresh the catalog via `playground/service/scripts/bake_widget_presets.py` (see [Service README](../README.md#generation-and-testing)).

## UI Stack and Styling

Playground chrome uses Tailwind CSS v4 utility classes and shadcn/ui components backed by Base UI (`@base-ui/react`, style `base-nova`):

- Generated UI primitives live in `src/components/ui/` (owned locally; modifications such as 44 px narrow-viewport touch targets, 16 px mobile select font size, `shadow-float` elevation, and dark-button focus ring spacing are documented inline). Keep pinned CLI versions and verify new packages pass `scripts/ci/check-web-package-age.py` (minimum 7-day release age).
- Design tokens (`--paper`, `--ink`, `--ink-label`, `--border`, `--tone-*`, `--shadow-float`) and shadcn role mappings live in `src/styles/tailwind.css`; shadcn data-attribute variants live in `src/styles/shadcn-variants.css`. Reference theme utilities in components instead of raw hex colors.
- Responsive custom variants: `narrow:` (<= 900 px, matching `NARROW_QUERY` in `src/shared/useMediaQuery.ts`), `wide:` (>= 901 px), and `phone:` (<= 680 px). Options panel uses `(min-width: 1201px)` in `OptionsPanel.tsx`. Always write inclusive media queries rather than Tailwind's exclusive `max-*` shorthands.
- Keep selector classes referenced by tests and layout hooks intact (`chat-widget-host`, `report-body`, `chat-scenario`, `d-panel`, `workspace-menu`, `compose-preview-toolbar`, `options-panel`).
- `src/styles/global.css` holds only preview `@font-face` registration on the document (required by Chromium) and vendor-prefixed native range slider track/thumb rules.

## CSS Isolation (Required)

Playground styles and rendered surface previews are strictly isolated. Previews must represent exactly what a host app sees regardless of Playground theme changes:

- **Always render previews through `IsolatedPreview`** (`src/shared/preview/IsolatedPreview.tsx`) inside a Shadow DOM root. Placing previews in the light DOM lets Tailwind Preflight and Playground classes alter buttons, headings, and font sizes.
- **Keep Playground CSS out of previews**: Never apply Tailwind/shadcn utilities or `global.css` inside preview markup. Preview stylesheets live under `src/styles/preview/` (plus Atlas `packs.css`, `demo.css`, `fonts.css` for `/atlas/`) and attach as constructable stylesheets on the shadow root.
- **Reset inherited properties and CSS variables at the shadow boundary**: Inside the shadow root, the root wrapper applies `all: initial` plus a fixed baseline. Because CSS custom properties pierce Shadow DOM, `boundaryCss()` in `src/shared/preview/previewStyles.ts` scans every `var(--...)` used by preview stylesheets and resets it to `initial`. Always build preview sheets through `previewSheets()` so new variables are automatically shielded from Playground variables (`--accent`, `--background`, `--font-sans`, etc.).
- **Register fonts on the document and absolutize URLs**: Chromium ignores `@font-face` inside shadow roots and ignores constructed stylesheet `baseURL` for relative `url()`. Register preview fonts on the document (`global.css` / `src/atlas/atlasPreviewStyles.ts`) and run `absoluteUrls()` on preview CSS.
- **Run isolation tests after any style or preview change**: Execute `tests/e2e/preview-isolation.spec.ts` (and the theme-isolation test in `tests/e2e/atlas-navigation.spec.ts`), which deliberately mutates Playground fonts, colors, line heights, and CSS variables and asserts preview computed styles and screenshots stay identical.

## Atlas catalog

`src/atlas/` renders components in React using data from the
[Atlas local server](../../atlas/catalog/README.md). The
"Not used by generation" badge marks components the generation service
does not emit. A 401 response opens `StudioTokenGate` before the catalog reloads.

## Integration docs

Fumadocs compiles `content/docs/en/` and loads the docs UI in `src/docs/`.
Keep `fumadocs-core` at 16.15.15 or newer. Version 16.15.14 can recurse
indefinitely when it serializes the search index.

To add or edit a page, follow these steps.

1. Create or edit the `.mdx` file under `playground/web/content/docs/en/` with `title` and `description` frontmatter.
2. Register the page in reading order in `playground/web/content/docs/en/meta.json` (group separators use `---Group Name---`).
3. Give headings explicit stable anchors: `## Heading [#anchor]`.
4. Link between docs pages using relative `.mdx` paths (for example `[API reference](./reference/api.mdx)`), which render as `/docs/reference/api` while keeping valid file links in copied Markdown.
5. Group multi-language code snippets as adjacent fenced blocks with `tab="curl" tab-group="language"` on the first block and `tab="Python"` on subsequent blocks (optional `title="request.json"`). Supported custom MDX components are `<Callout title="...">` and `<ReportPreview />`.
6. Run verification from `playground/web`:

```bash
corepack pnpm test:unit
corepack pnpm build
```

`tests/docs-content.test.mjs` checks links and the page index,
`tests/docs-samples.test.mjs` exercises code samples, and `tests/e2e/docs.spec.ts`
covers the reader UI.

## Running and Verification

```bash
corepack pnpm --dir playground/web dev
./playground/scripts/check.sh
```

Web package commands (from `playground/web`):

```bash
corepack pnpm test        # typecheck + test:unit + test:render
corepack pnpm test:unit   # unit tests (tests/*.test.mjs); also run by playground/scripts/check.sh
corepack pnpm build
```

- Every `tests/*.test.mjs` file must be wired into `package.json`'s `test:unit` script (verified by `tests/playground-contracts.test.mjs`).
- `tests/docs-samples.test.mjs` executes Python doc snippets via `uv run --with httpx`.
- `corepack pnpm build` enforces single-copy React and ReactDOM bundling via `resolve.dedupe` in `vite.config.ts` (preventing React error #525 from linked renderer packages).
- `corepack pnpm test:render` starts Vite (5185) and reuses or starts the Atlas server (8123, needed for device frame and status bar assets). To target an already-running frontend (ensure port 8123 is also running):

```bash
LITTLEPRESS_PLAYGROUND_TEST_BASE_URL=http://127.0.0.1:5175 corepack pnpm --dir playground/web test:render
```

Key test suites:

- `tests/playground-contracts.test.mjs`: catalog compatibility, `test:unit` wiring, package exports.
- `tests/studio-token.test.mjs` and `tests/e2e/studio-token.spec.ts`: unlock flow, token stripping, proxy non-injection, `StudioTokenGate`.
- `tests/swiftui-preview.test.mjs`: `swiftuiPreviewAccess()` gating.
- `tests/run-history.test.mjs` and `tests/e2e/run-history.spec.ts`: local history storage, quota eviction, swipe/keyboard delete, large-integer preservation.
- `tests/e2e/tone-contrast.spec.ts`: light/dark/system tone contrast across 360 and 1440 px using `ui-foundation/surface/contracts/fixtures/renderer/form-controls.json`.
- `tests/e2e/preview-isolation.spec.ts`: Shadow DOM CSS isolation under mutated Playground styles.
