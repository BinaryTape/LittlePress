import Foundation

private func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double {
    // Half up, as Kotlin's `roundToLong` and JavaScript's `Math.round`.
    value.isFinite ? (min(high, max(low, value)) * 100 + 0.5).rounded(.down) / 100 : low
}

public extension ResolvedAppearance {
    /// This appearance as an `aegis-quickjs-ui` program's `environment.appearance`, in the runtime's
    /// wire shape: the same values as Web's `aegisAppearance` and Compose's `aegisAppearanceJson`
    /// (the shared `appearance.json` cases check all three), so a program draws with the cards'
    /// colours, sizes and shapes. Every number is kept inside the runtime's range: a very large text
    /// scale gives the largest control the runtime accepts instead of a program that cannot start.
    ///
    /// The result is plain `JSONSerialization` objects (`[String: Any]` of `String`, `Double`, `Bool`
    /// and nested dictionaries); hand it to the Aegis host, or use `aegisAppearanceJSONData(cssPx:)`.
    ///
    /// - Parameter cssPx: turns a text size, already through the Host's text scale curve, into CSS px.
    ///   A web view on iOS has one CSS px per point, so the default leaves sizes as they are. To add
    ///   Dynamic Type, as the cards get it, pass for example
    ///   `{ UIFontMetrics(forTextStyle: .body).scaledValue(for: $0, compatibleWith: traits) }`.
    func aegisAppearanceJSON(cssPx: (Double) -> Double = { $0 }) -> [String: Any] {
        func colour(_ role: String) -> String { color[role]! }
        func text(_ role: String) -> Double { clamp(cssPx(TextScaleCurve.scale(type[role]!.size, textScale)), 8, 96) }
        let body = type["bodyMedium"]!.size
        // Text-sized parts grow by the ratio body text grows by, as the cards' controls do.
        let grow = TextScaleCurve.scale(body, textScale) / body
        return [
            // The program sits on a card, so its background is the card surface as it shows: painted over
            // the page background (a theme may make the card see-through), never a translucent colour the
            // runtime would put on white.
            "color": [
                "bg": AppearanceColour.over(colour("surface"), colour("background")), "surface": colour("surfaceVariant"),
                "border": colour("outline"), "text": colour("text"), "muted": colour("textVariant"), "accent": colour("accent"),
                "accentText": colour("onAccent"), "positive": colour("positive"), "danger": colour("danger"),
                "warning": colour("warning"), "track": colour("surfaceVariant"),
            ] as [String: Any],
            "text": ["body": text("bodyMedium"), "title": text("titleLarge"), "heading": text("titleSmall"), "caption": text("labelSmall")] as [String: Any],
            "boldText": boldText,
            "minTouchTarget": clamp(minTouchTarget, 16, 128),
            "controlHeight": clamp(size["control"]! * grow, 16, 128),
            "radius": [
                "control": clamp(radius["control"]!, 0, 999), "card": clamp(radius["surfaceLarge"]!, 0, 999), "pill": clamp(radius["pill"]!, 0, 999),
            ] as [String: Any],
            "space": [
                "gap": clamp(space["sm"]!, 0, 64), "cardPadding": clamp(space["md"]!, 0, 64), "cardGap": clamp(space["xs"]!, 0, 64),
            ] as [String: Any],
        ]
    }

    /// `aegisAppearanceJSON(cssPx:)` as UTF-8 JSON bytes, keys sorted.
    func aegisAppearanceJSONData(cssPx: (Double) -> Double = { $0 }) -> Data {
        // Only strings, finite numbers and booleans: serialising cannot fail.
        (try? JSONSerialization.data(withJSONObject: aegisAppearanceJSON(cssPx: cssPx), options: [.sortedKeys])) ?? Data("{}".utf8)
    }
}
