# iOS 16/17 Baseline Audit

> **Evaluation, not shipped work.** The iOS deployment targets are unchanged. This
> page records what lowering the rendering targets from iOS 18 would take. It
> was assessed on `main` at `ce979509` (2026-12-02) by source search only: no
> build, test, or simulator run against iOS 16 or 17 has been done. API
> availability below follows Apple's SDK annotations and must be confirmed by
> compiling with lowered annotations.

## Current baseline

[`Package.swift`](../../ui-foundation/ios/LittlePressSDK/Package.swift) declares
`platforms: [.iOS(.v15), .macOS(.v14)]`. The floor differs per product:

| Target | Effective iOS floor | `@available(iOS 18.0, *)` sites |
| --- | --- | --- |
| `LittlePressContracts` (`Sources/LittlePressSurfaceSpec`, 13 files) | iOS 15 | 0 |
| `LittlePressAegis` (13 files) | admission iOS 15, `AegisController` / `AegisSurface` iOS 18 | 22 |
| `LittlePressSwiftUI` (57 files) | iOS 18 | 125, plus 2 at iOS 17 and 1 at iOS 16 |
| `DemoApp` | iOS 18 | n/a |

The 147 iOS 18 annotations are blanket gates, not each a use of an iOS 18 API.

## APIs that set the floor

Found with `grep -rE` over `ui-foundation/ios/LittlePressSDK/Sources`. Counts
are files / occurrences.

### iOS 18 only

| API | Files | Where | Replacement for iOS 16 and 17 |
| --- | --- | --- | --- |
| `onScrollGeometryChange(for:of:action:)` | 2 / 2 | `StaticCarousel.swift`, `Atlas/StructuredComponents.swift` | iOS 17: `scrollPosition(id:)` for the carousel page index; for a raw offset, a `GeometryReader` in the content reporting `frame(in: .named(...))` through a `PreferenceKey`. iOS 16: the `PreferenceKey` route only. Keep the iOS 18 path behind `if #available`. |
| `Text.LayoutKey` with `overlayPreferenceValue` | 1 / 2 | `AnswerMath.swift` (link hit-areas over inline formulas) | No equivalent below 18. Fall back to making the whole text one link target, or split text and formula into separate views. This is a visible behaviour downgrade and needs an accessibility check. |

`onGeometryChange(for:of:action:)` (3 files: `StaticCarousel.swift`,
`AnswerBlocks.swift`, `AnswerTableCode.swift`) was introduced with the iOS 18
SDK but is back-deployed to iOS 16; it needs no replacement.

### iOS 17

| API | Files | Where | Replacement for iOS 16 |
| --- | --- | --- | --- |
| Two-parameter `onChange(of:) { old, new in }` | 12 files / 27 sites (`LittlePressSwiftUI` 22, `LittlePressAegis` 5) | e.g. `StaticCarousel.swift`, `AnswerBlocks.swift`, `StaticSurfaceView.swift`, `LittlePressMapKitAdapter.swift`, `LittlePressAegis/AegisConfirmationPanel.swift` | A small `onChangeCompat(of:)` modifier that calls the iOS 17 form or the one-parameter iOS 14 form (keeping the old value in `@State` where it is read). Mechanical. |
| `containerRelativeFrame(_:alignment:_:)` | 2 / 2 | `StaticCarousel.swift`, `AnswerTableCode.swift` | Width from an enclosing `GeometryReader` (or the existing `onGeometryChange` value) passed down. |
| `scrollTargetBehavior(.viewAligned)` + `scrollTargetLayout()` | 1 / 2 | `StaticCarousel.swift` | Paging on iOS 16 needs a `UIScrollView` bridge (`UIViewRepresentable`) or a drag-gesture snap; plain free scrolling is the cheap fallback. |
| `scrollPosition(id:anchor:)` | 1 / 1 | `StaticCarousel.swift:179` | Sets an iOS 17 floor for the carousel unless gated. For iOS 16, track the page index with a `PreferenceKey` fed by a `GeometryReader` in the content, or drop programmatic position tracking. |
| `scrollIndicatorsFlash(onAppear:)` | 1 / 1 | `LittlePressAegis/AegisConfirmationPanel.swift` | Omit below 17 (cosmetic). |
| SwiftUI `Map(position:) { Annotation(...) }`, `MapCameraPosition` | 1 | `LittlePressMapKitAdapter.swift` | `MKMapView` through `UIViewRepresentable`, or the iOS 14 `Map(coordinateRegion:annotationItems:)` with reduced styling. |
| `LittlePressAppearance` view extension | 1 / 2 gates | `Appearance/LittlePressAppearance.swift` (already `@available(iOS 17.0, macOS 14.0, *)`) | Inspect what it uses before lowering. |

### iOS 16 (block iOS 15 only)

`Layout` protocol conformances (6 files, e.g. `StaticGridLayout.swift`,
`AnswerTableCode.swift`), `ViewThatFits` (7 files), `Grid`/`GridRow` (7 files),
`AnyLayout` (`Atlas/EditorialCards.swift`), `ImageRenderer` and
`accessibilityActions { }` (`AnswerBlocks.swift`), `Task.sleep(for:)`
(`SurfaceEntrance.swift`, `AnswerTableCode.swift`), `presentationDetents`
(`LittlePressAegis/AegisSurface.swift`), `scrollBounceBehavior` (16.4,
`AegisConfirmationPanel.swift`) and `UnevenRoundedRectangle`
(`Atlas/SeriesChartComponents.swift`). None of these needs work for an iOS 16
floor. iOS 15 is not a sensible rendering target: the layout code is built on
`Layout`.

### Not used

`@Observable`/Observation (all models are `ObservableObject`), `@Entry`,
`Group(subviews:)`/`ForEach(subviews:)`, `MeshGradient`, `TextRenderer`,
`Color.mix(with:)`, `sensoryFeedback`, `onScrollVisibilityChange`,
`onScrollPhaseChange`, `contentMargins`, `scrollClipDisabled`, `onKeyPress`,
`textScale`, `typesettingLanguage`, `NavigationStack`, Swift Charts.

### WebKit (`LittlePressAegis`)

`AegisSurface.swift` and `AegisPrewarm.swift` use `WKURLSchemeHandler`,
`WKScriptMessageHandlerWithReply`, `WKContentWorld`/`callAsyncJavaScript`
(iOS 14), `WKWebView.pageZoom` (iOS 14) and `takeSnapshot(with:)` with
`WKSnapshotConfiguration` (iOS 11). No iOS 17/18-only WebKit API appears. The
Web runtime sources (`ui-foundation/aegis/runtime/src`) use Canvas
`roundRect` (Safari 16) and `ResizeObserver`; they do not use
`OffscreenCanvas` or `structuredClone`. Whether the pinned QuickJS WASM
Worker bundles start, meet their first-frame deadline, and stay within memory
on iOS 16/17 WebKit is unverified and is the main runtime risk.

## Recommended staging

1. **`LittlePressAegis` to iOS 16.** Only `onChange` (5 sites in
   `AegisSurface.swift` and `AegisConfirmationPanel.swift`) and
   `scrollIndicatorsFlash` (1 site) need gating; the rest is lowering 22
   annotations. Estimated 2–3 days plus device verification. The estimate
   rests on 6 gated call sites plus the 22 mechanical annotation edits; the
   `onChange` shim is shared with stage 3.
2. **`LittlePressSwiftUI` to iOS 17.** Gate `onScrollGeometryChange` (2) and
   `Text.LayoutKey` (1) behind `if #available(iOS 18, *)`, lower 125
   annotations. Estimated 3–4 days, mostly the `AnswerMath` link fallback and
   carousel position tracking, plus screenshot comparison.
3. **`LittlePressSwiftUI` to iOS 16.** Add the `onChange` shim (22 sites),
   replace `containerRelativeFrame`, carousel paging and the SwiftUI `Map`.
   Estimated 4–6 days; the carousel and map replacements carry most of the
   visual-regression risk.

`DemoApp` can stay on iOS 18; a separate minimal host app at the lowered target
is cheaper than lowering the demo.

## Test matrix

- Package tests (`xcodebuild test -scheme LittlePress-Package`, as in
  [`scripts/ci/apple.sh`](../../scripts/ci/apple.sh)) on one simulator per
  supported major: an iOS 16 release, an iOS 17 release, and the current iOS. `apple.sh` picks
  the newest iPhone simulator only, so it needs a destination parameter.
- Verify on iOS 16 and iOS 17 simulators in addition to the current iOS; check
  first that the pinned Xcode can install and run those runtimes.
- Renderer screenshot comparison for carousel, map, answer math links and
  tables at each major.
- Aegis on a real iOS 16 device: first frame within 10 s, offscreen release
  and restart, 3D scene fallback, and memory while scrolling a list of programs.
