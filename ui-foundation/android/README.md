# Android Compose SDK and Widget Demo App

This directory contains the native Jetpack Compose / Compose Multiplatform SDK and an installable Android demo app (`demo-app`). The demo bundles the same 46 Widget presets as Web Playground, along with LP-MDX stream recordings, report presets, live Playground generation, and Aegis mini apps and live voice sessions. Saved presets open immediately without starting a backend or configuring model keys.

## Install from Maven Central

Use a version listed in [LittlePress Releases](https://github.com/BinaryTape/LittlePress/releases).
Configure `mavenCentral()` for LittlePress and `google()` for Android dependencies.

```kotlin
dependencies {
    implementation("ai.littlepress:compose:1.0.0")
}
```

The same coordinate works in a Kotlin Multiplatform `commonMain` dependency
block. The Gradle metadata selects the Android, JVM, or iOS variant.

## Build and Run

Configure the Android SDK by setting `ANDROID_HOME` or `sdk.dir` in `local.properties` under this directory, then run:

```bash
cd ui-foundation/android
bash scripts/build-widget-sample.sh
```

The script verifies bundled presets, publishes the SDK modules to the local Maven repository (`build/preview-maven`), and builds `demo-app/build/outputs/apk/debug/demo-app-debug.apk`. Publish tasks write only to `build/preview-maven` and never upload to a remote registry.

To verify every SDK publication locally, run `./gradlew publishAllPublicationsToPreviewRepository`
from this directory on macOS with the Android SDK configured. The local repository
contains the Android, JVM, and iOS variants, their sources and documentation
archives, and their consumer dependency metadata. Its version comes from
[`VERSION`](../../VERSION).

Install and launch on a connected emulator or device:

```bash
bash scripts/build-widget-sample.sh :demo-app:installDebug
adb shell am start -n ai.littlepress.demo/.MainActivity
```

The demo app requires Android 10 (API 29) or higher. Examples in the side menu lists the packaged Aegis programs (rendered via the optional `ai.littlepress:aegis` WebView container), the saved widgets rendered by the Compose SDK, recorded LP-MDX answers and reports.

## Module Layout

Maven artifacts use the group `ai.littlepress`. The corresponding Gradle project names appear in parentheses.

- `contracts` (Gradle project `sdk-export`) provides public models, the A2UI state machine, widget input and action contracts, and Aegis artifact decoding.
- `runtime` (Gradle project `sdk-runtime`) handles protocol and manifest validation, data bindings, local calculations, widget draft state, and fallbacks.
- `compose` (Gradle project `sdk-renderer-compose`) renders all 41 Foundation primitives and 29 Atlas compositions. Its 70 built-in canonical names cover all 67 Atlas catalog definitions across Web, Compose, and SwiftUI. See the [native chart contract](../../docs/architecture/renderer-visual-contract.md#native-charts). Shared rendering code lives in `commonMain`, and image decoding and platform hosts live in platform source sets.
- `coil` (Gradle project `sdk-images-coil`) adds an optional HTTPS image loader backed by Coil 3. See [Images](#images).
- `aegis` (Gradle project `sdk-aegis-android`) adds Aegis artifact admission and the sandboxed `AegisView` WebView container on API 29 or higher.
- The `demo-app` Gradle project is a sample host app for widgets, LP-MDX streaming, report pages, Playground generation, and Aegis programs.

`contracts`, `runtime`, and `compose` publish variants for Android, JVM, iOS ARM64, and iOS Simulator ARM64. They use component names generated from the shared catalog. See [architecture overview](../../docs/architecture/overview.md) for boundary rules.

## Integrating Widgets

Use `ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface` with a complete A2UI bundle, `onInputChange`, and an optional `actionHandler`. All Foundation primitives and Atlas compositions (including wire aliases) are built in and require no extensions; `extensions` is reserved for host-defined components and rejects any name that collides with a built-in component. To draw a declared Host component (`host:<org>.<name>`), pass `hostComponents(mapOf(name to renderer))` in `extensions`; the renderer receives `HostComponentProps` with resolved props and one `HostComponentAction` per declared action ([Host components](../../docs/architecture/host-components.md#native-renderers)).

Changing `bundleJson` resets the widget's draft input state; to reset the same bundle, wrap the composable in Compose `key(...)`.

### LP-MDX Streaming (`LittlePressSurfaceStream`)

For streaming answers that render progressively, pass a `LittlePressSurfaceStream` to `LittlePressWidgetSurface(stream = ...)`. Feed the initial `SurfaceArtifact` JSON from `/v1/answers/compile` to `snapshot(artifactJson)` and subsequent `SurfaceUpdate` deltas to `update(updateJson)`. Both return `SurfaceStreamResult`:

- `Applied`: state changed and the UI updated.
- `Ignored`: stale or duplicate version.
- `NeedsSnapshot(reason)`: host should send a fresh full snapshot.

After the answer completes, the surface only accepts widget-local state updates. See the [Answer integration guide](../../playground/web/content/docs/en/answer/index.mdx) for host wiring details.

### Full Report Pages (`LittlePressReportPage`)

Use `ai.littlepress.sdk.compose.a2ui.LittlePressReportPage` to display a report's title, question, verification issues, section table of contents, and body in one scrollable page. Pass the body through `LittlePressWidgetSurface` so image loaders, extensions, and actions work unchanged. Each section's `componentId` corresponds to `sections[].target.component_id`; tapping a section scrolls that heading to the top of the viewport. Optional `header` content scrolls with the page. Do not wrap `LittlePressReportPage` in an outer `verticalScroll`.

```kotlin
LittlePressReportPage(
    title = report.title,
    question = report.question,
    issues = report.issues,
    sections = report.sections.map { LittlePressReportSection(it.id, it.title, it.componentId) },
    modifier = Modifier.fillMaxSize(),
) {
    LittlePressWidgetSurface(bundleJson = report.bodyJson, modifier = Modifier.fillMaxWidth())
}
```

### Action Payload Contract

`WidgetAction` (the `contracts` artifact) mirrors the Web renderer's `ResolvedAction`:

- `payload`: Only fields bound by `payload_bindings` in the generation request, resolved from current data and user inputs. Pass it directly to `HostBridge` for closed `payload_schema` validation; LittlePress does not inject extra fields.
- `metadata`: Compile-time action descriptors (`handler`, `risk`, `loadingBehavior`, `invokesModel`, and optional preset `benchmarkId`), kept separate from `payload`.
- `itemId`: The list row ID when triggered inside a list, or `null` otherwise.

LittlePress does not automatically inject tool call IDs into `payload`; declare business IDs in `payload_schema` and `payload_bindings`, or correlate via the generation `request_id`.

### Capabilities and Local Calculations

Pass `LittlePressRendererCapabilities.all` in `render_target.capabilities` when
requesting widgets for Android. Give `WidgetSurfaceDecoder.decode` or
`StaticSurfaceDecoder.prepare` the `StaticCalculationFieldCheck` when decoding
for `StaticA2uiSurface`. `LittlePressWidgetSurface` supplies the field check
automatically. The SDK expects artifacts to use capabilities the Host advertised.

See the [Widget calculation guide](../../playground/web/content/docs/en/calculations.mdx)
for the supported functions, field validation, and limits.

### Host Appearance

Hosts control surface styling via `LittlePressAppearance`; surface messages do not carry themes (see [Host Appearance](../../playground/web/content/docs/en/host-appearance.mdx)):

```kotlin
LittlePressAppearance(
    theme = ThemePresets.companion,   // Preset, Theme.fromJson(...), or preset.withColours(light = mapOf("accent" to "#A94C2A"))
    colorMode = ColorMode.System,     // Light, Dark, or System
    textScale = 1.5f,                 // Multiplies system font size
    contrast = Contrast.System,
    boldText = null,                  // null follows system setting
    minTouchTarget = 64f,             // Minimum 48 dp
    onProblems = { problems -> /* appearance_rejected */ },
) {
    LittlePressWidgetSurface(bundleJson = bundle, actionHandler = handler)
    val look = LocalLittlePressAppearance.current   // Read resolved colors and dimensions for host UI
}
```

- When `LittlePressAppearance` is omitted, rendering uses the built-in neutral palette and honors message `mode`. Once `LittlePressAppearance` is installed, message `stylePack` and `mode` are ignored (unless overridden explicitly via `LittlePressWidgetSurface(themeMode = ...)`).
- Invalid themes (such as insufficient contrast) are rejected without applying, keeping the previous valid theme (or default) and reporting problems to `onProblems`. Validation matches Web and SwiftUI via `ui-foundation/surface/contracts/fixtures/renderer/appearance.json` (`AppearanceConformanceTest`).
- Nested `LittlePressAppearance` scopes inherit unspecified fields (including the outer scope's active fallback theme when an outer theme was rejected) and report each problem only at the layer that introduced it.
- System accessibility settings map directly: system dark mode, Android 14+ medium/high contrast, Android 12+ bold text, and reduced motion ("remove animations"). Font sizes scale via `sp` multiplied by `textScale` along the shared nonlinear curve; at effective scale >= 1.5, horizontal stacks wrap onto multiple lines.
- Theme-driven properties match Web: 9 base colors, `accentContainer`, `series1`-`series4`, default button (`ink` background / `surface` text) and `accent` button (`accent` background / `onAccent` text), typography scale, surface and pill radii, section heading spacing (`blockGap + space.xs`), segmented/full-width underline tabs, and filled inputs/controls. Card radii/shadows, layout spacing, button radii, status colors, and chart geometry stay fixed as on Web.
- `ThemePresets.generated.kt` is generated alongside SwiftUI's `ThemePresets.generated.swift` from `ui-foundation/surface/contracts/catalog/generated/theme-presets.json` by `ui-foundation/android/scripts/generate-native-themes.mjs` (verified in CI with `--check`).

### Action Handling, Outcomes, and Querying

`LittlePressWidgetSurface` accepts a single `actionHandler: WidgetActionHandler`:

- `canHandle(action)` decides synchronously whether the host takes ownership without starting work.
- `execute(invocation)` returns `CompletionStage<ActionOutcome>` resolving to `ActionOutcome.Succeeded(message)`, `Failed(code, message, retryable)`, `Cancelled`, or `Unknown`.
- Optional `canQuery(invocation)` (default `false`) and `query(invocation): CompletionStage<ActionOutcome>` let the host query the status of an earlier invocation whose outcome was `Unknown` without re-dispatching the business operation.

Android/JVM hosts implement `WidgetActionHandler` in platform source sets returning `CompletionStage` (no `suspend` required); CMP iOS implements the matching `suspend` interface so Java types never enter `commonMain`.

Buttons, list rows, and forms share pending/outcome UI placement based on `loadingBehavior` (`none`, `container`, `surface`, or trigger control). Duplicate execution is blocked while pending or `Unknown`; explicit failures allow retries only when `retryable = true`. Form inputs remain editable while actions are pending. Replacing `bundleJson` creates a new session so late results from an old surface cannot update the new one; this does not cancel in-flight host operations or provide cross-restart idempotency.

When an `Unknown` query completes, the Compose renderer converts the query control in place into the outcome text and removes the click action so TalkBack focus does not jump back to the page title (and leaves focus untouched if the user already navigated away).

### Images

Pass predecoded `images: Map<String, ImageBitmap>` keyed by full URL, or attach
a `WidgetImageLoader` through `LittlePressWidgetSurface(imageLoader = loader)`.
Predecoded images take precedence. The optional Coil adapter
provides `CoilWidgetImageLoader(context)` for HTTP and HTTPS (configurable via
`allowedSchemes`). Use
`ai.littlepress:coil:<version>` at your SDK release
version, or build the adapter in this workspace. Reuse one loader per
process so it owns a single disk cache. Its `allowsUrl` policy applies to both
the initial request and redirects. It downsamples to the target dimensions up
to 2048 px per side and uses 32 MiB of memory cache and 64 MiB of disk cache.
Coil, OkHttp, and Okio are Apache-2.0 dependencies isolated in the adapter.

### Saving files (`saveFile`)

An answer's download button (`LPDownload_Default`, canonical `lp.download`) saves the value at its
`data` path as a CSV or JSON file. The renderer writes the bytes itself (CSV with a UTF-8 BOM and
CRLF records, formula-like strings prefixed with `'`; JSON indented two spaces; at most 1 MiB) and
sanitises the file name; the shared cases are
[`download-export.json`](../surface/contracts/fixtures/renderer/download-export.json). The Host
stores the file through a `LittlePressFileSaver`:

```kotlin
fun interface LittlePressFileSaver {
    suspend fun saveFile(name: String, mime: String, bytes: ByteArray): LittlePressSaveResult
}
enum class LittlePressSaveResult { Saved, Cancelled } // throw when saving failed
```

On Android, `rememberAndroidFileSaver()` (from the Android variant of `ai.littlepress:compose`) opens the
system "Create document" picker (`ActivityResultContracts.CreateDocument`) and writes the bytes
through `ContentResolver.openOutputStream`; backing out of the picker is `Cancelled`. It needs no
storage permission. Call it inside an Activity's composition:

```kotlin
LittlePressWidgetSurface(stream = stream, saveFile = rememberAndroidFileSaver())
```

Without `saveFile` (the default, and on JVM desktop) the download button is not drawn. The button is
disabled while `/runtimeState/answerState` is `"streaming"` and ignores taps while a save is under
way. A saved file is announced politely ("Saved scores.csv"); a cancelled save shows nothing; a
refused export (`too_large`, `invalid_data`) or a thrown error shows a message under the button,
announced politely and cleared by the next tap. Messages are Chinese when the surface `locale` /
`language` starts with `zh`. If the Activity is recreated while the picker is open, that save is
dropped. The demo app passes the Android saver on the LP-MDX page and in Playground generation.
`StaticA2uiSurface` reads the saver from `StaticRenderContext.saveFile`; the Compose preview worker
(`playground/compose-preview`) sets one that never saves, so read-only previews show the button.

### Static previews

`StaticSurfaceDecoder.decode(json)` decodes a complete `SurfaceArtifact`.
Render it with `StaticA2uiSurface(surface, modifier, context, onContentHeight)`.
`StaticRenderContext` supplies diagnostics, predecoded images, extra icon
vectors, and custom renderers. `StaticComponentRenderer.Render` receives
resolved props and expanded children. Built-in names take precedence over
extensions. The preview performs read-only rendering and looks up images
by exact key in the supplied map.

The decoder applies these limits:

- JSON nesting up to 48 levels and component depth up to 32 levels.
- No component cycles or array writes that leave gaps.
- Expanded nodes up to `20,000 + inputValues`.
- Resolved values up to `32,768 + 4 * inputValues` and resolved text up to
  `262,144 + 4 * inputChars`. Text is measured in UTF-16 code units and
  excludes object keys.

`inputValues` counts containers and scalar values in the folded definitions
and data model. In `ui-foundation/android`, run `bash scripts/build-preview-sdk.sh`
to build the JVM SDK for the [Compose preview worker](../../playground/README.md#native-previews)
and `node scripts/generate-preview-catalog.mjs --check` to check catalog freshness.
The local Maven repository is `build/preview-maven` under group
`ai.littlepress`. See [Verification](#verification) for the test and
multiplatform compile commands.

### Status tones and motion

- Dark surfaces use light foregrounds for status icons, destructive buttons,
  field errors, and required indicators. Chips retain light backgrounds with
  dark ink. See the [renderer visual contract](../../docs/architecture/renderer-visual-contract.md).
- Widget groups fade in over 320 ms with 6 dp of upward travel. The 80 ms
  stagger starts at 160 ms and is capped at four groups. The renderer respects
  the Android animation scale and skips the effect in read-only previews, on
  input updates, and when a control receives focus.

To embed a widget in an Android View, use
`ComposeView(context).apply { setContent { LittlePressWidgetSurface(bundleJson = bundleJson) } }`.
See the demo app's `MainActivity.kt` for a complete Host.

## Optional Aegis Admission and Container

Add `ai.littlepress:aegis` at the same version as `compose` to host Aegis on Android.

Build the optional Aegis module to the local preview repository:

```bash
./gradlew :sdk-export:publishKotlinMultiplatformPublicationToPreviewRepository \
  :sdk-export:publishAndroidPublicationToPreviewRepository \
  :sdk-aegis-android:publishReleasePublicationToPreviewRepository --no-daemon
```

### Admission (`AegisAdmission`)

Call `AegisAdmission.prepareAegisArtifact(rawJson, policy, reader, cancellation)` with raw authenticated JSON bytes, an `AegisPolicy` listing allowed `AegisRuntimeReference` values (ID, version, and manifest SHA-256), declared/registered actions, allowed client effects, and a scoped source reader. The `assetKey` identifies an asset within the current delivery only; never treat it as an arbitrary filesystem path.

`prepareAegisArtifact` returns `CompletionStage<AegisPreparationResult>`:

- `Ready`: verified artifact and source text for `AegisView`.
- `Fallback`: rejected due to disabled feature, unsupported version, or policy mismatch (source is never read).
- `Failed`: stable error code and issue paths without echoing source or business values.

Use `AegisCancellation.cancel()` to stop waiting and `AegisCancellation.onCancel(callback)` to wire transport cancellation.

### Sandboxed Container (`AegisView`)

Create `AegisView(context, options)` on the main thread (or embed in Compose with `AndroidView`). `AegisView.controller` exposes `retry()`, `pause()`, `resume()`, and `dispose()`. Call `pause()`/`resume()` with Activity lifecycle transitions and `dispose()` when removed.

- **Integrity and isolation**: The container verifies `manifest.json` against the host's pinned SHA-256 and checks each runtime file's name, media type, length, and SHA-256 on a background thread before creating a WebView. The WebView serves only verified `bootstrap.html` and `bootstrap.js` (and, for `aegis-quickjs-ui` after `2.0.0`, `display.js` and `worker.js`, which the bootstrap loads beside itself instead of receiving their text in the launch message; it checks `display.js` against a Subresource Integrity hash built into `bootstrap.js`, and `worker.js` carries the page's `Content-Security-Policy` header) from a unique per-mount `https://lp-...invalid` origin; all other requests return 404, with no network, file, content, navigation, popup, or permission fallbacks. Native messaging uses `WebViewCompat.addWebMessageListener` (`LittlePressAegisNative`) and `JavaScriptReplyProxy`.
- **Caching and prewarming**: Verified runtime assets are cached in-process by manifest SHA-256, and display/worker source strings are pre-encoded once on a background thread. Hosts can call `AegisPrewarm.prepare(context, runtimeReference, runtimeReader)` on the main thread before a program appears to warm one standby WebView loading only the verified bootstrap page (with no program or host data), and `AegisPrewarm.release()` when leaving a conversation or on `onTrimMemory`.
- **State and outputs**: `AegisStateBinding` stores host `revision` and `inputs` with atomic revision and business-ID checks. Output commits serialize in arrival order with a 29-second deadline (including queue time, returning `output_timeout`) and a cap of 32 pending proposals (`output_capacity`). Never block the Android main thread in `commit`, `decode`, or `authorize`.
- **Action timeouts and deduplication**: `AegisAction.timeoutMs` must be between 1 and 60,000 ms (covering decoding, both authorizations, `describe`, and `handle`, pausing only while confirmation UI is open). Expiration before `handle` returns `rejected` / `authorization_timeout`; expiration after `handle` starts returns `unknown` / `action_timeout`. Per-mount `invocation_id` deduplication caches outcomes and rejects conflicting parameters (`invocation_conflict`).
- **Action confirmation**: Every `AegisAction` must explicitly set `consequence` (`AegisConsequence.Confirm` or `AegisConsequence.None`; see [action confirmation design](../../docs/architecture/surface-pipeline.md#consequential-actions)). `Confirm` actions must provide `describe(decoded)` covering every top-level key in the program's JSON arguments via `fields`, `programText`, or `notShown`. By default, `AegisView` renders a native confirmation overlay (or dialog if the view is too short, roughly < 160 dp at 100% font scale) outside the WebView with a 500 ms anti-tapjacking delay, obscured-touch filtering, initial focus on the title, and a 25-second timeout (`confirmation_expired`). Hosts may supply `AegisViewOptions.confirmAction` to draw custom native confirmation UI while enforcing the same security rules (real native clicks only, `FLAG_WINDOW_IS_OBSCURED` / `FLAG_WINDOW_IS_PARTIALLY_OBSCURED` touch filtering, plain text rendering, and immediate dismissal on cancellation).
- **External links (`openUrl`)**: Requires both artifact and host policy allowlisting plus exact origin matching in `allowedOpenUrlOrigins` (with at least a `/` path). Requests before first frame return `effect_rejected`. Links share the single confirmation slot and SDK confirmation UI; confirmed links invoke `openUrl(url)` and return `{status: "link_activated"}` on `true`.
- **Request limits and pause behavior**: Each execution run allows up to 4,096 executable RPC request IDs across `set_output`, `invoke`, and `client_effect`; collisions or overflow fail the run with `failed:request_conflict`. While paused, new `set_output` and `client_effect` requests return transport error `paused` and new `invoke` calls return `rejected` / `paused`.

### Second Program Runtime (`aegis-quickjs-ui`)

`AegisView` runs both `aegis-quickjs-2d` (1.0.0) and `aegis-quickjs-ui` (2.0.0, 2.1.0, 2.2.0 and 2.3.0; the demo's cinematic 3D examples use 2.2.0 and its three.js board `pump-station` 2.3.0). Differences for `aegis-quickjs-ui`:

- **On-demand modules**: Manifests declare optional `modules` (`scene3d.js` for 3D scenes, and in `2.3.0` `three-stage.js`, read only for a `<ThreeScene>` with `sceneScripts` on). Modules load only when requested via `lp-module-request`, are verified for length and SHA-256, and cached per process. Module load failures notify `onModuleFailure(AegisModuleFailure(module, code))` (`asset_read_failed`, `asset_timeout`, `asset_too_large`, `asset_length_mismatch`, `asset_hash_mismatch`, `asset_encoding`, `module_unavailable`) without failing the running program.
- **Scene scripts** (`2.3.0`): `AegisViewOptions(sceneScripts = true)` lets a program's `<ThreeScene>` draw with three.js; `createAnswerAegisRenderer(sceneScripts = true)` does so for a whole Answer. It is off by default, because the scene's `draw` function runs in the WebView's own JavaScript engine, in a Worker of the program page, and not in QuickJS ([what it can reach](../aegis/runtime/README.md#scene-scripts)). Without it the scene shows a short note and the rest of the program works. `AegisViewStore` starts a kept program again when the option changes.
- **Reports and auto-height**: `lp.report(name, data)` delivers untrusted text/JSON (up to 2,048 bytes; exceeding fails with `failed:invalid_message`) to `onReport`. `autoHeight` (default `true`) resizes the WebView up to `maxContentHeightDp` (minimum 1; placeholder 240 dp until first height report), freezing height changes while confirmation UI is visible. A height reported before the first frame that would shrink the area waits up to 250 ms for the next report, so the area does not fold to the page's empty height and open again. A height held this way reaches `onContentSize` after the `ready` status, or not at all when the next report replaces it. A view whose container measures it before laying it out (a Compose `LazyColumn` item composed ahead of the scroll, whose program starts only once it is shown) measures and places its WebView itself until then, so the page lays out at its real width and the item scrolls into view at its content height.
- **Drawing and 3D gestures**: A gesture that starts on a visible, pointer-hittable draggable `<canvas>` or draggable root `<svg>` stays with that surface until release or cancellation. On a mounted interactive `<Scene3D orbit>` or `<ThreeScene>` canvas (not while loading or when 3D/WebGL is unavailable) the first movement decides: a sideways drag or a second finger (pinch) stays with the scene, and a vertical drag scrolls the surrounding list, so a column of 3D programs still scrolls. The observer marks scene regions with a fifth value, 1. Up to 16 regions are registered in priority order—draggable `<canvas>`, then `<Scene3D orbit>` and `<ThreeScene>`, then root `<svg>` (document order within each type)—and any region beyond the cap falls back to ordinary scrolling without error. Swipes starting elsewhere (including click-only canvases, SVG child shapes, static charts, hidden or `pointer-events: none` surfaces, and `<Scene3D>` without `orbit` even when the container has pointer listeners) scroll the surrounding page.
- **Appearance and live updates**: `AegisEnvironment` accepts `AegisAppearance` (fields and ranges in [UI runtime design](../../docs/architecture/surface-pipeline.md#ui-runtime-and-budgets)), fixing WebView `textZoom` to 100 when supplied (convert `sp` via `AegisAppearance.spToCssPx`). Call `view.controller.updateEnvironment(next)` on the main thread to update appearance in place without restarting the program.
- **Offscreen retention (`AegisOffscreen` and `AegisViewStore`)**: Because Android WebViews share a renderer process, `AegisOffscreen` keeps at most `AegisOffscreen.keep` (default 1; with 3, a list of 3D programs ran out of WebView tile memory on a Pixel 5) offscreen programs of either runtime (`aegis-quickjs-ui` and `aegis-quickjs-2d`) alive for up to `AegisOffscreen.keepMs` (default 5 minutes), releasing older instances (and releasing all offscreen instances when backgrounded or under memory pressure) unless an action or output commit is in flight. Released views report `released`, preserve their last height and a snapshot while restarting from the Host's state on re-entry; a snapshot that comes out a single colour (a 2D canvas or 3D content may not draw in software) is dropped and the area stays empty at the same height. An `AegisView` reports `loading` when it is made but starts its program only once it is placed and shown (attached, laid out at a width, `isShown`, and within its window's visible area; a view laid out at height 0, as by a Host that opens the area on `ready`, starts when its top edge lies within the visible rect of its nearest parent with a height, both edges included, so a last answer at the bottom edge of a list scrolled to its end starts and one past the end of a half-height panel or a dialog waits), so items a lazy list composes ahead take no WebView or pool page. One a list drops again before it is shown is neither suspended nor released: it keeps its placeholder and height and starts once shown. `controller.start()` starts a waiting program out of sight (a background tab, a pager page), as `start()` does on iOS, and `retry()` starts one over at any time. A released view restarts the same way, once shown again. iOS differs: a program starts when its `AegisSurface` appears (`onAppear`), which a non-lazy `ScrollView { VStack }` sends for every item at once; see the [iOS README](../ios/README.md#aegis-quickjs-ui-features). A released or disposed program's WebView returns to a page pool (`AegisPrewarm.poolSize`, default 2), like a RecyclerView holder: the next program reuses it under a new single-use origin and nonce with a fresh load of the verified bootstrap, so it skips WebView creation and the bootstrap load and keeps nothing of the previous program. For recycling lists (`LazyColumn`, `RecyclerView`), retain one `AegisViewStore` per screen, call `store.clear()` on disposal, and keep `RecyclerView.setItemViewCacheSize` <= 8 (each store retains up to 8 released views and remembers heights beyond that).
- **Conformance**: Shared host conformance cases live in `ui-foundation/surface/contracts/fixtures/aegis-ui-host-conformance.json` (synced via `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py` and verified by `AegisUiHostConformanceTest`).

## The Demo App: Chat, Aegis and Examples

The app has three sections in the side menu (the button at the top left), as the iOS demo does: Chat, Aegis and Examples. Settings are one sheet for all three, at the bottom of the menu. A section keeps its conversation, running program, scroll position and open example while another one is on screen; what it holds lives in `DemoNavigator` (`DemoApp.kt`), not in its screen. The app itself is black, white and grey (`shellColorScheme` in `DemoAppearance.kt`); Settings → Appearance chooses light or dark, the text size, and the theme that answers, programs and examples draw with.

**Chat** sends each question to the model saved in the settings (`ChatModelFields`, the same model on-device Aegis uses) and draws the LP-MDX answer as it streams, compiled on this phone by the Rust core (`LocalAnswerSession`, script blocks checked by `WebAegisScriptChecker`) or, with Settings → Chat answers are compiled → LittlePress service, by `POST /v1/answers/compile` on `server/api` (`http://10.0.2.2:8080` from the emulator). Earlier turns go back to the model as context. Until a model is saved, Chat and Aegis offer packaged programs to try and a Connect button. Settings → Developer → Show generation details adds each answer's revision, length and state under it. Chat has no voice input on Android.

**Examples** needs no model. `ui-foundation/demo-assets/examples/index.json` holds its programs, the groups of saved widgets and their titles in English and Chinese for both demos; `ExampleCatalogTest` fails when a preset has no group or a program no thumbnail. An example's "…" menu starts it over and, for a widget, shows the prompt that made it and simulates a lost action response. Open one directly by kind and id:

```bash
adb shell am start -n ai.littlepress.demo/.MainActivity --es example program/orbits   # or widget/…, answer/…, report/…
```

## Aegis Live Voice Assistant (Demo App)

The demo app includes the same Aegis live voice assistant as Web Playground. While you type, the program is part of the conversation, whole, after the turn that last opened or changed it (`conversationItems` in `live/AegisConversation.kt`); an earlier turn it belonged to says it moved below. In a call on an upright phone the program fills the screen above one or two caption lines and the voice bar, and hanging up returns to the conversation. When the screen is at least 720 dp wide and wider than tall, the program stands to the right of the conversation. One `AegisLiveSurfaceHost.container` moves between these places, so none of them restarts the program. While another section is on screen it waits, paused, in `AegisLiveSurfaceHost.parking`, an unseen view on the same window, because `AegisOffscreen` may release a program that has left its window. Leaving the section ends a call and frees the microphone. A typed request to set a value of the program on screen arrives as a `set` event and goes through `applySetUiValue`, like the voice model's `set_ui_value`, once that program runs (a refused value adds a note to the conversation); a request to change the program arrives as a new version and mounts like any new program. With a Playground service, Settings → Thinking (model default, off, low, high) is sent with each new session and on change (`LiveClient.setThinking`) and kept in the `aegis_live_settings` preferences; measured times with and without thinking are in the [Playground README](../../playground/README.md#aegis-assistant-changing-a-screen). Your messages appear in bubbles on the right and the assistant's replies as plain text, with what it said aloud in a call marked "Spoken". The round button in the empty field starts a call. Open the section from the side menu or directly via:

```bash
adb shell am start -n ai.littlepress.demo/.MainActivity --ez aegisLive true
```

- **On this phone (default)**: Settings → Aegis builds programs → On this phone runs conversations with no service (`ui-foundation/android/demo-app/src/main/java/ai/littlepress/demo/live/LocalLiveBackend.kt`, as the iOS demo's `LocalLiveBackend.swift`). Enter any OpenAI-compatible model under Model (`ChatModelFields`; kept in the app's private `chat_model` preferences, one key per base URL). The model is the voice front desk with the `ask_agent` and `set_ui_value` tools; each screen is written with the authoring guide and `live-program-rules.md`, checked on the phone by the Aegis checker in a hidden WebView (`generation/answer-core/android/aegis-check`) with its starting values, and repaired once with the checker's problems. Settings → Draw 3D with three.js (off by default, kept in `aegis_live_settings`) uses the three.js guide instead, says with a new request when 3D is wanted (`live-scene-rule.md`) and mounts such a program with `sceneScripts`; it goes to the service as `scene_scripts`. Here and with the service, a program runs on the packaged runtime version it was checked on. An answer may have 32,000 tokens, as with the service; a model that refuses this limit writes with its own, and an answer that was cut off fails with that reason. Limits: no knowledge base or web search, a change rewrites the whole program, and one screen is built at a time. Run `generation/answer-core/scripts/build-android.sh` before the first Gradle build; it builds the Rust core and the browser checker the demo packages.
- **Playground service**: Start the generation service, which writes the screens, and `playground/service`, which holds the conversation, with the same `LITTLEPRESS_TOKEN`, `LITTLEPRESS_MODEL_BASE_URL`, `LITTLEPRESS_MODEL`, and any required `LITTLEPRESS_MODEL_API_KEY` in both environments (commands below). DeepSeek voice also needs `DEEPSEEK_API_KEY` for `playground/service`. Emulators connect to `http://10.0.2.2:8200` by default; physical devices over USB can run `adb reverse tcp:8200 tcp:8200` and configure `http://localhost:8200` in settings. Debug builds permit cleartext HTTP for any host (for LAN testing); release builds restrict cleartext HTTP to `10.0.2.2`, `localhost`, and `127.0.0.1`.

```bash
export LITTLEPRESS_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
LITTLEPRESS_AEGIS_PROGRAMS_ENABLED=true uv run --directory server/api python -m littlepress_api.server  # 127.0.0.1:8080
LITTLEPRESS_PLAYGROUND_API_BASE_URL=http://127.0.0.1:8080 \
  uv run --directory playground/service python -m littlepress_playground --port 8200  # in a second terminal, same environment
```

- **Playground token**: All service requests require `LITTLEPRESS_TOKEN` (sent as `Authorization: Bearer`; OpenAI call offers also send `X-Aegis-Call-Ticket`). Tokens entered in settings or passed via intent extras are stored per origin (`scheme://host:port`) and never sent to other origins:

```bash
adb shell am start -n ai.littlepress.demo/.MainActivity --ez aegisLive true \
  --es aegisLiveOrigin http://localhost:8200 --es aegisLiveToken "$LITTLEPRESS_TOKEN"
```

- **Physical device over LAN (debug builds only)**: Bind only `playground/service` to `0.0.0.0`; the generation service stays on loopback:

```bash
LITTLEPRESS_HOST=0.0.0.0 LITTLEPRESS_PLAYGROUND_API_BASE_URL=http://127.0.0.1:8080 \
  uv run --directory playground/service python -m littlepress_playground --port 8200
```

  Enter `http://<host-lan-ip>:8200` and `$LITTLEPRESS_TOKEN` in app settings. Only use cleartext LAN HTTP on a trusted network.
- Voice is one setting for both places (kept as `provider` in `aegis_live_settings`):
  - Phone speech: Android's `SpeechRecognizer` fed each recorded utterance (`EXTRA_AUDIO_SOURCE`, Android 13 or later; on-device recognition when the phone has it) and `TextToSpeech`, resampled to 24 kHz. With the service, `PhoneSpeechDesk` hears and speaks on the phone and the service's DeepSeek desk replies.
  - DeepSeek: on the phone, its `/v1/tools/asr` and `/v1/tools/tts` with the key saved for `https://api.deepseek.com/v1` under Model; with the service, through the service.
  - OpenAI Realtime and Gemini Live: service only. On the phone the first voice that runs there is used, and the choice comes back with the service.

  Phone speech and DeepSeek speak and listen in separate turns. See the [Aegis Live setup](../../playground/README.md#generation-and-testing)
  for provider keys.
- **Emulator microphone**: Start the emulator with `-allow-host-audio` to route the host microphone. `LiveMicKeepAlive` works around CoreAudio record-reinit issues between calls on emulators (inactive on physical devices and released immediately when backgrounded or leaving the screen).
- A new theme, text size or light/dark redraws the running program with the resolved
  `environment.appearance` while it keeps its current state.

## Demo App Features and Bundled Assets

- **Widget presets**: Exported deterministically from Playground's catalog without invoking models:

```bash
uv run --directory playground/service python scripts/export_widget_presets.py \
  --output "$PWD/ui-foundation/android/demo-app/src/main/assets/presets"
```

  The 11 sample photos for image presets are packaged directly from `website/public/samples/images/` and keyed by `https://littlepress.ai/samples/images/...` for offline rendering.
- **LP-MDX and Report samples**: Offline recordings of the Web Playground LP-MDX samples (`playground/web/src/playground/answer/answerSamples.ts`) play through `LittlePressSurfaceStream` every 150 ms. In **Layered sketch**, draw with a pointer or touch and undo a stroke on the selected layer. The demo also opens English and Chinese copies of the top two Report presets (`field-ops-1`, `marketing-profit-conflict`) with `LittlePressReportPage`. Regenerate both Android and iOS sample bundles from the repository root with:

```bash
uv run --directory generation --frozen --with-editable ../integrations/python \
  python ../playground/scripts/export-demo-samples.py
```

- **Generate with Playground** (Settings → Developer): Connects to a local `playground/service` instance (using the Playground origin and token) to live-generate a Widget or Report on-device, declaring `LittlePressRendererCapabilities.all` and persisting in-flight state across configuration changes via `StudioModel`.
- **Aegis demos**: Includes the Kyoto city walk (`ui-foundation/aegis/spec/runtime/aegis-quickjs-2d/1.0.0/`), the `aegis-quickjs-ui` examples each on their own page and together in Settings → Developer → Program scroll test (supporting side-loaded `.js` programs in `/sdcard/Android/data/ai.littlepress.demo/files/aegis-ui/`), and the Neon Breaker and Snake Garden mini games.
- **Brand icons**: Launcher and in-app icons are generated from `docs/brand/vi/logo.svg` via `scripts/brand/generate-brand-assets.py` (see [brand assets](../../docs/brand/README.md)).

## Adding a Compose component

Put renderer components in `sdk-renderer-compose/commonMain` and Android-only
previews in `androidMain`. Keep Android APIs out of `commonMain` and use
`expect`/`actual` for necessary platform hooks. Keep parsing and binding
resolution in `sdk-runtime`.

Use a PascalCase noun for a composable that returns `Unit` and put
`modifier: Modifier = Modifier` first among optional parameters. Accept state
and callbacks from the caller and use appearance tokens for styling. Use the
shared Lucide geometry for icons and check new dependencies with
`scripts/ci/check-android-package-age.py`.

Check light and dark modes, 200% font scaling, 48 dp targets (or the Host
minimum), TalkBack labels, focus order, and missing data on an emulator or device.

## Verification

Run from `ui-foundation/android`:

```bash
bash scripts/build-widget-sample.sh \
  :sdk-export:testAndroidHostTest :sdk-runtime:jvmTest \
  :sdk-renderer-compose:jvmTest :demo-app:assembleDebug

# Instrumentation tests on a connected emulator or device
./gradlew :demo-app:connectedDebugAndroidTest --no-daemon

# CMP compatibility gate: shared code must not import Android-only APIs
./gradlew :sdk-export:compileKotlinIosSimulatorArm64 \
  :sdk-runtime:compileKotlinIosSimulatorArm64 \
  :sdk-renderer-compose:compileKotlinIosSimulatorArm64 --no-daemon
```

Additional targeted instrumentation suites:

- **Playground generation end-to-end (`StudioReportTest`)**: Start Playground with `LITTLEPRESS_PLAYGROUND_GENERATION_ENGINE=offline`, then run:

```bash
./gradlew :demo-app:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=ai.littlepress.demo.StudioReportTest \
  -Pandroid.testInstrumentationRunnerArguments.studioTestOrigin=http://10.0.2.2:<port> \
  -Pandroid.testInstrumentationRunnerArguments.studioTestToken=<token>
```

- **TalkBack action-query check (`WidgetActionTalkBackTest`)**: Run on an isolated emulator with TalkBack installed by passing `-e talkbackAcceptance true` to `am instrument`.
- **Aegis performance benchmark**: See `demo-app/src/androidTest/java/ai/littlepress/demo/AegisPerformanceBenchmark.kt`.

Unit tests do not replace device checks: verify real text input, host callbacks, preset switching, light/dark themes, and 200% font scale on an emulator or physical device.
