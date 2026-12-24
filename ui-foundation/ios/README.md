# iOS SDK and SwiftUI Demo App

## Install with Swift Package Manager

In Xcode, add `https://github.com/BinaryTape/LittlePress.git` as a package
dependency. Select a version in [LittlePress Releases](https://github.com/BinaryTape/LittlePress/releases).
Choose `LittlePressContracts` for decoding, `LittlePressSwiftUI` for native
rendering, or `LittlePressAegis` for Aegis support.

In a Swift package manifest, use `.package(url: "https://github.com/BinaryTape/LittlePress.git", exact: "1.0.0")`
and add the desired products with the package identity `littlepress`.

## SDK overview

Foundation owns the iOS decoding layer and native SwiftUI renderer (iOS 18+, see [Surface Pipeline](../../docs/architecture/surface-pipeline.md)). `LittlePressSwiftUI` provides read-only snapshot rendering (`StaticSurfaceView`), interactive widgets (`LittlePressWidgetSurface`), and full-page reports (`LittlePressReportPage`).

## Package Structure and Public API

- `LittlePressContracts`: Foundation-only decoding and state layer (iOS 15 / macOS 14). Provides `StaticSurfaceDecoder.decode(Data)`, A2UI state folding, local calculations (`CalculationSession`), `WidgetAction`, and `AegisArtifactDecoder` / `AegisRuntimeDecoder`.
- `LittlePressSwiftUI`: Native SwiftUI renderer (iOS 18+ where `canImport(UIKit)`). Ships all 41 Foundation primitives and all 29 Atlas compositions built in (70 built-in canonical names, covering all 67 Atlas catalog definitions across Web, Compose, and SwiftUI; see [native chart contract](../../docs/architecture/renderer-visual-contract.md#native-charts)).
  - `StaticSurfaceView(surface:extensions:images:)` and `diagnostics(surface:extensions:images:)` cover Foundation primitives and built-in Atlas compositions by default (diagnostics capped at 40 entries). `LittlePressWidgetSurface` rejects host extensions colliding with any built-in name; `StaticSurfaceView` ignores colliding extensions and renders the built-in component. `hostComponents([name: renderer])` turns renderers for declared Host components (`host:<org>.<name>`) into an extension; each renderer receives `HostComponentProps` with resolved props and one `HostComponentAction` per declared action ([Host components](../../docs/architecture/host-components.md#native-renderers)).
  - `StaticRenderContext.render(_:)` lets host-registered extensions recursively compose Foundation primitives. `StaticRenderContext.colors` and `StaticRenderContext.appearance` expose the active palette (host appearance when set, otherwise the neutral preview palette). Dark surfaces use light tone foregrounds for status icons, destructive buttons, field errors, and required markers, while chips keep light backgrounds with dark text (see [renderer visual contract](../../docs/architecture/renderer-visual-contract.md)).
- `LittlePressWidgetSurface(bundleJson:...)`: Interactive widget entrypoint. Draft inputs stay in surface state, form submissions validate locally before dispatching to `actionHandler`, and invalid submissions move focus (including VoiceOver) to the first failing field (switching hidden tabs if needed) and scroll the enclosing `UIScrollView` clear of keyboards and bottom bars. Inputs select matching keyboards (email, URL, phone, numeric, date/time) and advance focus on Return (`Next` / `Done`).
  - `WidgetAction` (`LittlePressContracts`) separates `payload` (only fields bound by `payload_bindings`, ready for closed `payload_schema` validation), `metadata` (`handler`, `risk`, `loadingBehavior`, `invokesModel`), and `itemId` (list row identifier). LittlePress never injects tool call IDs into `payload`; declare business IDs in `payload_schema` or correlate via `request_id`.
- `LittlePressWidgetSurface(stream:)`: Whole-answer streaming entrypoint backed by `LittlePressSurfaceStream` (`ObservableObject`). Feed the initial compiled `SurfaceArtifact` to `snapshot(_:)` and subsequent `SurfaceUpdate` payloads to `update(_:)`. Both return `.applied`, `.ignored`, or `.needsSnapshot(reason:)`. See the [Answer integration guide](../../playground/web/content/docs/en/answer/index.mdx).
- `LittlePressReportPage`: Full scrollable report page combining title, question, verification issues, section table of contents, and body (rendered by `LittlePressWidgetSurface`).
- `LittlePressAegis`: Optional SwiftPM product for Aegis artifact admission (`AegisAdmission`, iOS 15+ / macOS 14+) and sandboxed `WKWebView` execution (`AegisController` and `AegisSurface`, iOS 18+). Standard `LittlePressSwiftUI` does not depend on `LittlePressAegis`.
- [`LittlePressKingfisher`](LittlePressKingfisher/) is an optional sibling SwiftPM package for HTTP and HTTPS image
  loading (configurable via `allowedSchemes`). It requires iOS 18+, Xcode 26+, and Swift 6.2+. Reuse one
  `KingfisherWidgetImageLoader()` across the app and pass it to
  `LittlePressWidgetSurface(imageLoader: loader)`. Predecoded `images` take
  precedence. Supply offline images as `[String: UIImage]` keyed by full URL.
  The optional `allowsURL` policy checks initial URLs and redirects.
  The loader downsamples to at most 2048 px per side and uses 32 MiB of memory
  cache and 64 MiB of disk cache. Its cache settings are local to the loader.
- `DemoApp`: XcodeGen iOS 18+ host app with Chat (answers compiled on the device or by a LittlePress service), Aegis (Aegis Live) and Examples sections, bundling all 46 Widget presets, LP-MDX recordings, report presets, live Playground generation, Aegis examples, and Aegis Live voice sessions.

The SwiftPM package declares iOS 15 / macOS 14 (`swift-tools-version: 5.10`) so host apps that only decode specs do not raise their deployment target. SwiftUI views carry `@available(iOS 18.0, *)`.

The repository root exposes the three core products through Swift Package
Manager. The demo and Kingfisher image adapter use the nested
`LittlePress` package from `LittlePressSDK/` for local development. When integrating the core
SDK, choose one package location so SwiftPM sees a single copy of its modules.

### UIKit Embedding and Deployment Targets

UIKit hosts can wrap `LittlePressWidgetSurface` in `UIHostingController` (see `DemoApp`'s `SceneDelegate.swift`). Hosts supporting iOS 15–17 can use `LittlePressContracts` for decoding, while SwiftUI rendering requires iOS 18+.

## Host Appearance

Configure theme and accessibility display preferences with `.littlePressAppearance(...)` (requires iOS 17 / macOS 14; rendered surfaces require iOS 18+). Surface messages do not carry themes (see [Host Appearance](../../playground/web/content/docs/en/host-appearance.mdx)):

```swift
import LittlePressSwiftUI

RootView()
    .littlePressAppearance(
        theme: ThemePresets.companion,   // Preset, try Theme(json: stored), or ThemePresets.neutral.withColors(light: ["accent": "#A94C2A"])
        colorMode: .system,              // .light, .dark, .system, or nil to inherit
        textScale: 1.5,                  // Multiplies Dynamic Type, clamped to 0.85-3
        minTouchTarget: 64,              // pt, minimum 44
        onProblems: { problems in report(problems) }   // appearance_rejected
    )

struct HostScreen: View {
    @Environment(\.littlePressAppearance) private var look
}
```

- **Nesting and live updates**: Inner modifiers inherit unspecified values (including an outer scope's active fallback theme when an outer theme was rejected) and report problems only at the layer that introduced them. Changing appearance redraws in place without resetting form drafts, selections, or active tabs.
- **Validation**: Invalid themes (missing colors, insufficient contrast) are rejected without applying, preserving the previous valid theme and notifying `onProblems` (validated against `ui-foundation/surface/contracts/fixtures/renderer/appearance.json` by `AppearanceConformanceTests`). Unknown fields are ignored while reporting `unknown`. Use `checkTheme(_:)` or `checkTheme(json:)` to validate upfront.
- **System settings**: Honors `colorScheme`, increased contrast (`colorSchemeContrast == .increased`), bold text (`legibilityWeight == .bold`), reduced motion, and Dynamic Type multiplied by `textScale` along the shared nonlinear curve. At effective scale >= 1.5, horizontal stacks wrap onto multiple lines.
- **Theme coverage**: Colors (base palette, `accentContainer`, `onAccent`, `series1`-`series4`), typography scale, surface/pill radii, section-heading spacing (`blockGap + space.xs`), segmented and full-width underline tabs, filled fields/checkboxes/radios, `minTouchTarget`, and reduced motion match Compose and Web. Current gaps: filled sliders still use the system slider tinted with `controlColor.active`; Atlas compositions apply theme colors and status pill radii but do not yet apply custom `textScale`/bold text overrides; custom `font` family names fall back to the system font.
- **Generated presets**: `ThemePresets` (`neutral`, `editorial`, `minimal`, `system`, `m3`, `companion`) is generated in `Sources/LittlePressSwiftUI/Appearance/ThemePresets.generated.swift` by `ui-foundation/android/scripts/generate-native-themes.mjs` (verified in CI with `--check`).
- **Sharing appearance with Aegis**: `look.aegisAppearanceJSON(cssPx:)` and `look.aegisAppearanceJSONData(cssPx:)` export the `aegis-quickjs-ui` `environment.appearance` payload without coupling `LittlePressSwiftUI` to `LittlePressAegis`. Pass `{ UIFontMetrics(forTextStyle: .body).scaledValue(for: $0) }` if program text should scale with Dynamic Type.

## Widget Action Outcomes

`LittlePressWidgetSurface` takes one `actionHandler: WidgetActionHandler`:

- `canHandle(_:)` synchronously decides ownership.
- `execute(_:) async throws` receives `WidgetActionInvocation` and returns `ActionOutcome.succeeded(message:)`, `.failed(code:message:retryable:)`, `.cancelled`, or `.unknown`.
- Optional `canQuery(_:)` (default `false`) and `query(_:) async throws` check the outcome of an earlier `Unknown` invocation without re-dispatching.

Methods execute on `MainActor` and must not block the UI thread. Exceptions or invalid results surface as `.unknown`. Buttons, list rows, and forms share pending, terminal, and query feedback placed according to `loadingBehavior` (`none`, `container`, `surface`, or trigger). Duplicate execution is blocked while pending or `.unknown`; explicit failures allow retries only when `retryable` is `true`. Replacing the bundle identity creates a new state instance; cross-restart recovery remains the host's responsibility.

## Saving Files (`saveFile`)

`LPDownload_Default` draws a button that writes a bound `/data/` value as CSV or JSON. Pass `saveFile` to `LittlePressWidgetSurface` (both `bundleJson:` and `stream:` initializers) to decide where the file goes:

```swift
LittlePressWidgetSurface(stream: stream, saveFile: { name, mime, bytes in
    try await documentStore.save(bytes, named: name, type: mime)   // Host-owned storage
    return .saved                                                   // or .cancelled
})
```

- **Arguments**: `name` is already sanitised and ends in `.csv` or `.json`; `mime` is `text/csv;charset=utf-8` or `application/json`; `bytes` is the whole file (at most 1 MiB). The closure runs on `MainActor`.
- **Results**: `.saved` announces "Saved {name}" to VoiceOver; `.cancelled` returns the button to idle without a message; a thrown error shows "The file couldn't be saved. Try again." under the button (Chinese copy when the surface locale starts with `zh`).
- **Default**: without `saveFile`, iOS and Mac Catalyst present `UIActivityViewController` with the file, written to a new directory under `FileManager.default.temporaryDirectory` and deleted when the sheet closes. Completing an activity counts as saved; dismissing the sheet counts as cancelled.
- **Behaviour**: the button is disabled while `/runtimeState/answerState` is `"streaming"` and while a save is in progress. Data that is not a list of rows, or a file over 1 MiB, shows an error and never reaches `saveFile`. `StaticSurfaceView` previews draw the button read-only.
- **Contract**: bytes and file names match `ui-foundation/surface/contracts/fixtures/renderer/download-export.json`, checked by `DownloadExportTests`.

## Capabilities and Local Calculations

Pass `LittlePressRendererCapabilities.all` in `render_target.capabilities`.
Hosts calling `StaticSurfaceView` directly pass `staticCalculationFieldCheck`
to `WidgetSurfaceDecoder.decode(_:fieldCheck:)` or
`StaticSurfaceDecoder.prepare(_:preserveInteractions:fieldCheck:)`.
`LittlePressWidgetSurface` supplies it automatically. The SDK expects artifacts
to use capabilities the Host advertised.

See the [Widget calculation guide](../../playground/web/content/docs/en/calculations.mdx)
for the supported functions, field validation, and limits.

## Static Decoder Resource Budgets and Preview Limits

`StaticSurfaceDecoder` imposes no fixed byte, definition-count, array-length, or string-length cap, while enforcing:

- JSON nesting depth <= 48 (checked prior to parsing).
- No component cycles and component tree depth <= 32.
- No negative or sparse JSON Pointer array writes in `updateDataModel` or input updates.
- Expanded nodes <= `20,000 + inputValues`; resolved JSON values <= `32,768 + 4 * inputValues`; resolved text <= `262,144 + 4 * inputChars` (UTF-16 code units, excluding object keys). Exceeding any budget rejects with an error naming the offending component.

Static preview rendering (`StaticSurfaceView`) renders all 70 built-in canonical component names (41 Foundation primitives + 29 Atlas compositions) with disabled native form controls, host-supplied `[String: UIImage]`, and bundled Lucide icon geometry (`LucideIconGeometry.generated.swift`). It never performs network requests, executes actions, or writes state. In Playground's Mac Catalyst preview worker, full-page renders cap height at 4000 pt and emit `viewport_overset` when truncated.

## Optional Aegis Admission and Container (`LittlePressAegis`)

### Admission (iOS 15+ / macOS 14+)

`AegisArtifactDecoder.decode(_:)` validates raw JSON `Data` against the 64 KiB byte cap, 32-level depth cap, UTF-8 validity, and generated schema. To load program source, call `AegisAdmission.prepare(artifactBytes:policy:readSource:)` with a trusted `AegisHostPolicy` (pinned runtime IDs, versions, manifest SHA-256 hashes, allowed `surfaceActions`, `registeredActions`, and `clientEffects`) and an async `SourceReader` scoped strictly to the current delivery (default limits: 1 MiB source, 10 s timeout; policy may only lower them).

Results are `.ready(artifact:sourceText:)`, `.fallback(reason:text:)`, or `.failed(code:issues:text:)`. Policy rejections never invoke `readSource`. Run the unit suite with:

```bash
swift test --package-path ui-foundation/ios/LittlePressSDK --filter LittlePressAegisTests
```

### Sandboxed Container (iOS 18+)

`LittlePressAegis` provides `AegisController` and SwiftUI `AegisSurface` configured via `AegisConfiguration`. It supports both `aegis-quickjs-2d` (1.0.0, assets in `ui-foundation/aegis/spec/runtime/aegis-quickjs-2d/1.0.0/`, 5 MiB total asset cap) and `aegis-quickjs-ui` (2.0.0, assets in `ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.0.0/`, 8 MiB total asset cap, 5 MiB per file).

- **Integrity and isolation**: After admission, the container verifies the runtime manifest SHA-256 and each file's size and SHA-256 (within a 10-second timeout) before creating a `WKWebView` using a unique scheme, `runtime` host, and non-persistent data store. Only verified `bootstrap.html` and `bootstrap.js` are served, plus `display.js` and `worker.js` for `aegis-quickjs-ui` after `2.0.0`: the bootstrap loads those beside itself (checking `display.js` against a Subresource Integrity hash built into `bootstrap.js`; `worker.js` carries the page's `Content-Security-Policy` header) instead of receiving their text in the launch message. There is no network fallback. Verified runtime bytes are cached in-process by manifest SHA-256.
- **Prewarming**: Call `AegisPrewarm.prepare(runtime:readRuntime:)` on the main thread when a program is likely to appear and `AegisPrewarm.release()` on exit. One standby `WKWebView` loads only the verified bootstrap page (no program or host data) during main-thread idle time, waits for layout before starting a claimed program, and is discarded on memory warnings or process termination.
- **Bridge and state**: Native messaging uses `WKScriptMessageHandlerWithReply` and fixed `callAsyncJavaScript` calls, checking main frame, origin, nonce, instance, session, generation, and generated schema. Output commits (`setOutput`) serialize in arrival order with a monotonic 29-second deadline. Each run enforces up to 256 deduplicated invocations, 32 concurrent invocations, and 4,096 executable RPC request IDs (`set_output`, `invoke`, `client_effect`).
- **Action registration and confirmation**: `try AegisActionRegistration(consequence:timeoutMs:decode:authorize:describe:handle:)` requires an explicit `consequence` (`.confirm` or `.none`; see [action confirmation design](../../docs/architecture/surface-pipeline.md#consequential-actions)) and `timeoutMs` in 1-60,000 (default 10,000). `.confirm` actions must supply `describe(decoded)` covering every top-level key in the JSON arguments (`fields`, `programText`, or `notShown`), capped at 2,000 UTF-16 units per field and 8,000 total. By default, `AegisSurface` displays a native SwiftUI overlay outside `WKWebView` (or a system sheet when the surface is too short) with a 500 ms anti-tapjacking delay, VoiceOver focus on the header, and a 25-second timeout (`confirmation_expired`). Hosts may pass `confirmAction` to `AegisConfiguration` to render custom native confirmation UI under the same rules.
- **External links (`openURL`)**: Requires exact origin allowlisting in `allowedOpenURLOrigins`. Requests before first frame return `effect_rejected`. Confirmed links invoke `openURL(url)` and return `{status: "link_activated"}` on `true` (or `effect_not_activated` on `false` / 29 s timeout).
- **Lifecycle and scaling**: `pause()` / `resume()` combine with the owning `UIWindowScene`'s active state. Root font size scales from Dynamic Type via a container-owned script (keeping `WKWebView.pageZoom == 1` and `touch-action: manipulation` so rapid button taps never double-tap zoom).

### `aegis-quickjs-ui` Features

`AegisConfiguration` adds optional parameters for `aegis-quickjs-ui` (all defaulted):

| Parameter | Purpose |
| --- | --- |
| `onReport` | Receives `lp.report(name, data)` notifications (compact UTF-8 JSON up to 2,048 bytes; exceeding fails with `failed:invalid_message`). |
| `onModuleFailure` | Reports on-demand module load/verification errors (`module_unavailable`, `asset_read_failed`, `asset_timeout`, `asset_too_large`, `asset_length_mismatch`, `asset_hash_mismatch`, `asset_encoding`) without failing the program. |
| `onStatus` | Status stream (`loading`, `ready`, `suspended`, `released`, `fallback`, `failed` / `failed:<code>`, `disposed`). |
| `autoHeight` | Resizes `AegisSurface` to the program's reported `contentHeight` (default `true`; frozen while confirmation UI is open). |
| `maxContentHeight` | Upper bound for `autoHeight` in points (minimum 1, default 4000). |
| `appearance` | Optional `AegisAppearance` for host colors, typography, radii, spacing, and touch targets (see [UI runtime design](../../docs/architecture/surface-pipeline.md#ui-runtime-and-budgets)). Update live via `controller.updateAppearance(_:)`. |

- **On-demand modules**: `readRuntime` serves manifest-listed modules (`scene3d.js`, and in `2.3.0` `three-stage.js`, read only for a `<ThreeScene>` with `sceneScripts` on) only when requested by the page, verified for length, UTF-8, and SHA-256.
- **Scene scripts** (`2.3.0`): `AegisConfiguration(sceneScripts: true)` lets a program's `<ThreeScene>` draw with three.js; `createAnswerAegisBuilder(sceneScripts: true)` does so for a whole Answer. It is off by default, because the scene's `draw` function runs in WebKit's own JavaScript engine, in a Worker of the program page, and not in QuickJS ([what it can reach](../aegis/runtime/README.md#scene-scripts)). Without it the scene shows a short note and the rest of the program works. `AegisViewStore` starts a kept program again when the option changes.
- **Drawing and 3D gestures**: A gesture that starts on a visible, pointer-hittable draggable `<canvas>` or draggable root `<svg>` stays with that surface until release or cancellation. On a mounted interactive `<Scene3D orbit>` or `<ThreeScene>` canvas (not while loading or when 3D/WebGL is unavailable) the first movement decides: a sideways drag or a second finger (pinch) stays with the scene, and a vertical drag scrolls the surrounding list, so a column of 3D programs still scrolls. The observer marks scene regions with a fifth value, 1. Up to 16 regions are registered in priority order—draggable `<canvas>`, then `<Scene3D orbit>` and `<ThreeScene>`, then root `<svg>` (document order within each type)—and any region beyond the cap falls back to ordinary scrolling without error. Swipes starting elsewhere (including click-only canvases, SVG child shapes, static charts, hidden or `pointer-events: none` surfaces, and `<Scene3D>` without `orbit` even when the container has pointer listeners) scroll the surrounding page.
- **Offscreen retention (`AegisOffscreen` and `AegisViewStore`)**: `AegisOffscreen` keeps up to `AegisOffscreen.keep` (default 1) offscreen programs of either runtime (`aegis-quickjs-ui` and `aegis-quickjs-2d`) alive for up to `AegisOffscreen.keepMs` (default 5 minutes), releasing older instances (and all offscreen instances on backgrounding or memory warnings) once in-flight actions/outputs finish. A released program keeps its height and last-frame snapshot (dropped when it is a single colour) and restarts from the Host's state when its surface returns. A program starts when its `AegisSurface` appears (`onAppear`), not when its controller is created; a non-lazy `ScrollView { VStack }` sends `onAppear` for every item at once, so use `LazyVStack` or `List` to start programs as they scroll in. Android differs: an `AegisView` starts only once it is within its window's visible area, and `controller.start()` starts one out of sight; see the [Android README](../android/README.md#second-program-runtime-aegis-quickjs-ui). For recycling lists (`LazyVStack`, `List`, `UICollectionView`), hold one `AegisViewStore` per screen, call `store.clear()` on exit, and render via `AegisSurface(store:key:configuration:)`. Each store caches up to 8 released controllers (remembering heights beyond that) and updates `appearance` in place without restarting.
- **Conformance**: Shared host conformance cases live in `ui-foundation/surface/contracts/fixtures/aegis-ui-host-conformance.json` (synced by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`).

## SwiftUI Report Page (`LittlePressReportPage`)

`LittlePressReportPage` (iOS 18+) renders a report's title, question, verification issues, section directory, and body in one scrollable view:

```swift
import LittlePressSwiftUI
import SwiftUI

@available(iOS 18.0, *)
struct RevenueReport: View {
    let bodyJson: String

    var body: some View {
        LittlePressReportPage(
            title: "Weekly Revenue",
            question: "How much revenue settled this week?",
            sections: [.init(id: "revenue-status", title: "Revenue Overview", componentId: "title_02")],
            surface: LittlePressWidgetSurface(bundleJson: bodyJson)
        )
    }
}
```

Each section `id` is unique within the report and `componentId` targets the heading component in the body. Tapping a section scrolls to that heading (jumping immediately when Reduce Motion is enabled). Empty question, issue, or section blocks hide automatically. Use `.id(reportID)` when switching documents to reset scroll position.

## Demo App Features

The app has three sections in the side menu (the leading toolbar button), as the Android demo does: **Chat** (opens first), **Aegis** and **Examples**. Settings are one sheet for all three, at the bottom of the menu. A section keeps its conversation, running program, scroll position and open example while another one is on screen; where the app is lives in `DemoNavigator` (`DemoApp/Sources/DemoRootView.swift`). The app itself is black, white and grey (`Shell` in `DemoAppearance.swift`); Settings → Appearance chooses light or dark, the text size, and the theme that answers, programs and examples draw with.

- **Chat** (`DemoApp/Sources/ChatScreen.swift`): a conversation with an OpenAI-compatible model the app calls with the user's own key; earlier turns go back to the model as context and each reply is an LP-MDX answer drawn as it streams, and the microphone dictates a message with iOS speech recognition (on the device when the language supports it). Settings → Chat answers are compiled chooses who compiles it: **On this phone** (default) uses the separate `LittlePressLocalAnswers` package and its optional `LittlePressAegisCheck` checker, so script blocks such as 3D scenes run with no LittlePress server ([answer-core](../../generation/answer-core/README.md#on-device-answers-on-ios)); **LittlePress service** sends the text to `POST /v1/answers/compile` of a server such as `uv run --directory server/api python -m littlepress_api.server` (`http://127.0.0.1:8080`, token in `~/.littlepress/token`). Model key and service token are kept in the Keychain per address, and changing an address never carries the old one's secret along (`AddressAndSecret`). Until a model is saved, Chat and Aegis offer packaged programs to try and a Connect button. Settings → Developer → Show generation details adds each answer's revision, length and state under it, and the last value entered under a saved widget.
- **Examples** (`ExamplesScreen.swift`, `ExampleDetail.swift`) needs no model. `ui-foundation/demo-assets/examples/index.json` holds its programs, the groups of saved widgets and their titles in English and Chinese for both demos; `ExampleIndexTests` fails when a preset has no group or a program no thumbnail. An example's "…" menu starts it over and, for a widget, shows the prompt that made it and simulates a lost action response. Only a drag from the screen's edge goes back here, so a sideways drag inside a program is the program's (iOS 26 and later would otherwise go back from anywhere on the page). Open one directly by kind and id:

```bash
SIMCTL_CHILD_LP_EXAMPLE=program/orbits xcrun simctl launch <udid> ai.littlepress.demo   # or widget/…, answer/…, report/…
```

- **Saved widgets**: All 46 presets exported from Playground, with the 11 sample photos referenced directly from `website/public/samples/images/` and injected via `images` for offline display.
- **LP-MDX and Report samples**: Offline recordings of the Web Playground LP-MDX samples (`playground/web/src/playground/answer/answerSamples.ts`) play through `LittlePressSurfaceStream` every 150 ms when they open. In **Layered sketch**, draw with a pointer or touch and undo a stroke on the selected layer. The demo also opens English and Chinese copies of the top two Report presets (`field-ops-1`, `marketing-profit-conflict`). Regenerate sample bundles from the repository root with:

```bash
uv run --directory generation --frozen --with-editable ../integrations/python \
  python ../playground/scripts/export-demo-samples.py
```

- **Generate with Playground** (Settings → Developer): Connects to a local or LAN `playground/service` instance (for example `http://127.0.0.1:8200` on Simulator or `http://<mac>.local:8200` on a physical iPhone; see [Playground Service README](../../playground/README.md#playground-token)) using `LITTLEPRESS_TOKEN` to live-generate a Widget (declaring `LittlePressRendererCapabilities.all`) or Report.
- **Aegis demos**: Includes the Kyoto city walk (`aegis-quickjs-2d`), thirteen `aegis-quickjs-ui` interface examples (`surface`, `bounce`, `budget`, `projectile`, `orbits` on 2.0.0, and on 2.2.0 the cinematic 3D scenes `world-obeys`, `galaxy-forge`, `shape-shifter`, `sunset-flock`, `data-city`, `glass-nave` and the drawn 3D game `seed-hill`, and on 2.3.0 `pump-station`, a monitoring board whose scene is drawn with three.js), Neon Breaker and Snake Garden mini games.
- **Aegis Live**, the Aegis section. While you type, the program is part of the conversation, whole, after the turn that last opened or changed it (`conversationItems` in `Sources/Live/AegisConversation.swift`); an earlier turn it belonged to says it moved below. In a call on an upright phone the program fills the screen above one or two caption lines and the voice bar, and hanging up returns to the conversation. When the screen is at least 720 pt wide and wider than tall, the program stands to the right of the conversation. One `AegisController` moves between these places, so none of them restarts the program; it is paused while another section is on screen, and leaving the section ends a call and frees the microphone. The section can use a Playground service (connects to `/api/aegis/live` with per-origin Keychain token storage and supports both OpenAI Realtime via the Playground WebSocket relay `/api/aegis/live/openai/ws` Gemini Live using `URLSessionWebSocketTask` and `AVAudioEngine`, and DeepSeek (`Sources/Live/DeepSeekVoice.swift`: no realtime model, so each utterance, found after about 0.8 s of quiet, goes to the service's `/deepseek/hear`, `/reply` and `/speech`, which hold `DEEPSEEK_API_KEY`; the microphone is ignored while the desk thinks or talks); the chosen voice model is kept in `UserDefaults`; a typed request to set a value of the program on screen arrives as a `set` event and goes through `applySetUiValue`, like the voice model's `set_ui_value`, once that program runs; Settings → Thinking sets how much the model thinks before writing a screen, kept in `UserDefaults`).
- **Aegis on this iPhone** (the default; Settings → Aegis builds programs → On this phone): `Sources/Live/LocalLiveBackend.swift` does the service's part on the phone with the model saved in Settings. The front desk is that model with the `ask_agent` and `set_ui_value` tools, run by a `DeepSeekVoice` session. Settings → Voice is one choice for the phone and the service alike (`AegisLiveController.voiceOrder`). On the phone it is iPhone speech (`.device`: iOS speech recognition and synthesis) or DeepSeek (`.deepseek`: DeepSeek's `/v1/tools/asr` and `/v1/tools/tts` called from the phone with the DeepSeek key saved under Model, voice `stella`). OpenAI Realtime and Gemini Live need the service, which sets them up; with the service, iPhone speech hears and speaks on the phone while the service's DeepSeek front desk replies (`PhoneSpeechDesk`, so the service needs `DEEPSEEK_API_KEY`). Both sections use this one model (`ChatModelFields`), and neither the model, the service nor the voice changes until Save. `ask_agent` writes a program with the Aegis UI authoring guide and `live-program-rules.md`, which ship in `LittlePressAegisCheck`, checks it with `WebAegisScriptChecker.checkProgram` from its starting values, and repairs it once with the checker's problems. Settings → Draw 3D with three.js (off by default, kept in `UserDefaults`) uses the three.js guide instead, says with a new request when 3D is wanted (`live-scene-rule.md`) and mounts such a program with `sceneScripts`; it goes to the service as `scene_scripts`. Here and with the service, a program runs on the packaged runtime version it was checked on. An answer may have 32,000 tokens, as with the service; a model that refuses this limit writes with its own, and an answer that was cut off fails with that reason. Limits: no knowledge base or web search, a change rewrites the whole program, one screen at a time.
- **Entrance fade**: Interactive widgets animate in top-to-bottom by group (320 ms, 6 pt upward travel, 80 ms stagger starting at 160 ms, max 4 staggers), respecting Reduce Motion and disabled in static PNG previews.
- **Brand icons**: Generated from `docs/brand/vi/logo.svg` via `scripts/brand/generate-brand-assets.py` (see [brand assets](../../docs/brand/README.md)).

## Build and Verification

Run from the repository root:

```bash
# macOS SwiftPM tests (decoder, calculations, appearance, Atlas contracts, Aegis admission)
CLANG_MODULE_CACHE_PATH="$PWD/ui-foundation/ios/build/module-cache" \
SWIFTPM_MODULECACHE_OVERRIDE="$PWD/ui-foundation/ios/build/module-cache" \
swift test --package-path ui-foundation/ios/LittlePressSDK --scratch-path ui-foundation/ios/build/swift-tests

# Compile Mac Catalyst preview SDK libraries on Apple Silicon with Xcode
./ui-foundation/ios/build-preview-sdk.sh

# Generate DemoApp Xcode project via XcodeGen and compile for iOS Simulator
./ui-foundation/ios/scripts/verify-ios-demo.sh
```

`build-preview-sdk.sh` outputs `libLittlePressContracts.a`, `libLittlePressSwiftUI.a` (including built-in Atlas compositions), `.swiftmodule` files, `module.json`, and `SHA256SUMS` under `ui-foundation/ios/build/preview-sdk` for `arm64-apple-ios18.0-macabi`.

Run DemoApp simulator tests after generating the Xcode project:

```bash
xcodebuild test -project ui-foundation/ios/DemoApp/LittlePressDemo.xcodeproj -scheme LittlePressDemo \
  -destination 'platform=iOS Simulator,id=<udid>'
```

Key test targets include `DemoShellUITests`, `ExampleIndexTests`, `PlaygroundSampleTests`, `PlaygroundSampleUITests`, `StudioReportClientTests`, `StudioReportUITests` (set `TEST_RUNNER_STUDIO_TEST_ORIGIN=http://127.0.0.1:<port>` against an offline Playground instance), `AegisUiExampleHostTests`, `AegisUiExamplesUITests`, `AegisLiveTests`, `ActionFeedbackUITests`, `GameUITests`, `PresetCatalogUITests`, `FormInteractionUITests`, and `AccessibilityTreeUITests`.

Note on Simulator keyboards: if Simulator attaches a virtual hardware keyboard while `AutomaticMinimizationEnabled` is `true`, software keyboards stay offscreen during `FormInteractionUITests`. Disable it and reboot the simulator to verify software-keyboard layout behavior:

```bash
xcrun simctl spawn <udid> defaults write com.apple.keyboard.preferences AutomaticMinimizationEnabled -bool false
```

Known gaps on iOS: real-device audio routing, full VoiceOver gesture walkthroughs, touch dragging on 3D scenes, and CJK IME flows require physical-device verification beyond Simulator tests.
