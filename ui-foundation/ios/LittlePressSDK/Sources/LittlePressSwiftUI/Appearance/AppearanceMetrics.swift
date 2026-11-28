import Foundation

/// How a resolved appearance reaches the components: the same rules as Compose's
/// `LittlePressAppearance.kt`, which follows the Web chat widget. Every function returns the
/// renderer's own value when there is no appearance, so a surface without one draws as before.
///
/// Sizes here are before Dynamic Type; the views multiply by the system's factor for the text
/// style they draw in (what `@ScaledMetric` gives).

/// The text roles a theme defines (`type` in appearance.json).
enum TypeRole: String {
    case display, headline, titleLarge, titleSmall, bodyLarge, bodyMedium, bodySmall, labelLarge, labelSmall
}

/// The corner radii a theme defines (`radius` in appearance.json).
enum ThemeRadius: String { case control, surface, surfaceLarge, pill }

/// A size Web keeps fixed in chat widgets (display 24, title 21, captions 13, field labels 14, code):
/// with an appearance it grows only by `textZoom`, as Web's `calc(Npx * var(--lp-text-zoom))` does.
func textSizeFor(_ size: Double, _ appearance: ResolvedAppearance?) -> Double {
    guard let appearance else { return size }
    return size * textZoom(appearance)
}

/// How much body text grows under the text scale; text-sized parts grow by the same ratio (Web `--lp-text-zoom`).
func textZoom(_ appearance: ResolvedAppearance) -> Double {
    let body = appearance.type[TypeRole.bodyMedium.rawValue]!.size
    return TextScaleCurve.scale(body, appearance.textScale) / body
}

/// A role's size: the theme's, through the text scale curve; without an appearance, `fallback`.
func roleSizeFor(_ role: TypeRole, _ fallback: Double, _ appearance: ResolvedAppearance?) -> Double {
    guard let appearance else { return fallback }
    return TextScaleCurve.scale(appearance.type[role.rawValue]!.size, appearance.textScale)
}

/// A role's weight: the theme's, already bolder for bold text; without an appearance, `fallback`.
func roleWeightFor(_ role: TypeRole, _ fallback: Int, _ appearance: ResolvedAppearance?) -> Int {
    appearance?.type[role.rawValue]?.weight ?? fallback
}

/// A role's line height as a multiple of its size; without an appearance, `fallback`.
func roleLineHeightFor(_ role: TypeRole, _ fallback: Double, _ appearance: ResolvedAppearance?) -> Double {
    appearance?.type[role.rawValue]?.lineHeight ?? fallback
}

/// A corner where Web reads a theme radius: media and thumbnails (`radius.surface`), tables and code
/// (`radius.surfaceLarge`), tone badges (`radius.pill`). Without an appearance, `fallback`.
func radiusFor(_ radius: ThemeRadius, _ fallback: Double, _ appearance: ResolvedAppearance?) -> Double {
    appearance?.radius[radius.rawValue] ?? fallback
}

/// A chip's corner: Web's `min(var(--radius-pill), 0.5lh + 6px)`, half a line of its label plus padding
/// and border, so a wrapped label keeps round ends instead of growing into a taller capsule.
func chipRadiusFor(_ fallback: Double, _ appearance: ResolvedAppearance?) -> Double {
    guard let appearance else { return fallback }
    let line = roleSizeFor(.labelSmall, 12, appearance) * roleLineHeightFor(.labelSmall, 1.34, appearance)
    return min(radiusFor(.pill, fallback, appearance), line / 2 + 6)
}

/// Web's `--lp-section-gap`, `blockGap + space.xs`, above a heading that opens a section; without an appearance, `fallback`.
func sectionGapFor(_ fallback: Double, _ appearance: ResolvedAppearance?) -> Double {
    guard let appearance else { return fallback }
    return (appearance.space["blockGap"]! + appearance.space["xs"]!).rounded(.toNearestOrEven)
}

/// A text weight with bold text applied: 300 heavier, at most 800.
func weightFor(_ weight: Int, _ appearance: ResolvedAppearance?) -> Int {
    guard let appearance, appearance.boldText else { return weight }
    return min(boldWeightCap, weight + boldWeightIncrease)
}

/// The smallest tappable size: the platform's 44pt, or more when the Host or theme raised it.
func minTouchFor(_ floor: Double, _ appearance: ResolvedAppearance?) -> Double {
    guard let appearance else { return floor }
    return max(floor, appearance.minTouchTarget)
}

/// A themed tab's label weight, as Web draws it: segmented tabs use the theme's `tabWeight`, and
/// `tabActiveWeight` when selected; full-width underline tabs are 500 either way (Web's `font: 500`
/// under `[data-tabs="underline"][data-tabs-full="true"]`). Bold text does not add to either, as on Web.
func themedTabWeight(_ appearance: ResolvedAppearance, selected: Bool) -> Int {
    guard appearance.controls.tabs == "segmented" else { return 500 }
    return selected ? appearance.controls.tabActiveWeight : appearance.controls.tabWeight
}

/// Chart series `index` (0-based) from the theme's `series1`…`series4`; nil without an appearance.
func seriesColorFor(_ index: Int, _ appearance: ResolvedAppearance?) -> String? {
    appearance?.color["series\(((index % 4) + 4) % 4 + 1)"]
}

/// Web `data-text-scale="large"`: from 1.5 a horizontal stack wraps instead of squeezing. The text as
/// drawn counts: the Host's scale times Dynamic Type's factor for body text.
let largeTextScale = 1.5
func isLargeText(hostScale: Double, dynamicTypeFactor: Double) -> Bool { hostScale * dynamicTypeFactor >= largeTextScale }

/// The colour mode a surface draws in when the Host set an appearance: the surface's own (`dark`),
/// or the appearance's when the surface has none.
func surfaceAppearance(_ settings: Appearance, dark: Bool?, system: SystemAppearance, accepted: Theme?) -> ResolvedAppearance {
    var override = settings
    if let dark { override.colorMode = dark ? .dark : .light }
    return resolveAppearance(override, system: system, platform: .ios, fallbackTheme: accepted).resolved
}
