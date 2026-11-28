import Foundation
import SwiftUI

// A formula the server typeset (`LPMath_Default.geometry`, a span's `math.geometry`), drawn the way
// the Web renderer (`renderer-web/src/answer/math.tsx`) and Compose (`AnswerMath.kt`) draw it: a box
// in em with its baseline at `height`, and `paths`, `|`-separated elements:
//   f M x y L x y C x1 y1 x2 y2 x y Z   a filled path, absolute em, origin top left, y down
//   g <glyph id> x y [scale]            the glyph outline the surface's glyph dictionary holds for
//                                       the id, origin at (x, y)
// Everything is parsed and re-checked here, as strictly as Web does; anything malformed draws
// nothing and the caller shows the TeX source instead. Unlike the generated Lucide table, which
// `LucideIcons.parse` replays as trusted, these outlines come from the server.

/// Room kept above and below a formula for ink past its box (CJK glyphs, overshoot), in its em.
let answerMathInkAllowance: CGFloat = 0.12
/// Formulas are drawn this much larger than the text around them, as KaTeX and Web do.
let answerMathScale: CGFloat = 1.21

/// A formula ready to draw. `ink` bounds every point its outlines pass through (control points
/// included), in em from the box's top left, so a view can keep room for ink past the box.
struct AnswerFormula {
    struct Element {
        /// The outline in its own coordinates (a glyph's em), moved to (x, y) and scaled.
        let path: Path
        let x: CGFloat
        let y: CGFloat
        let scale: CGFloat
    }

    let tex: String
    let width: CGFloat
    let height: CGFloat
    let depth: CGFloat
    let elements: [Element]
    let ink: CGRect

    init(tex: String, width: CGFloat, height: CGFloat, depth: CGFloat, elements: [Element]) {
        self.tex = tex; self.width = width; self.height = height; self.depth = depth; self.elements = elements
        var ink = CGRect(x: 0, y: 0, width: width, height: height + depth)
        for element in elements {
            let bounds = element.path.boundingRect
            guard !bounds.isNull else { continue }
            ink = ink.union(CGRect(x: element.x + bounds.minX * element.scale, y: element.y + bounds.minY * element.scale,
                                   width: bounds.width * element.scale, height: bounds.height * element.scale))
        }
        self.ink = ink
    }

    /// Every element as one path at `em` points per em, the box's top left at `origin`. Elements
    /// are filled one by one, as Web draws one SVG path each, so overlapping outlines never cancel.
    func paths(em: CGFloat, origin: CGPoint = .zero) -> [Path] {
        elements.map { element in
            let scale = element.scale * em
            return element.path.applying(CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                                                           tx: origin.x + element.x * em, ty: origin.y + element.y * em))
        }
    }

    /// The rectangle drawn, in em from the box's top left: the box with `answerMathInkAllowance`
    /// above and below, grown to every point of ink outside it.
    var drawn: CGRect {
        let box = CGRect(x: 0, y: -answerMathInkAllowance, width: width, height: height + depth + 2 * answerMathInkAllowance)
        return box.union(ink)
    }

    /// The underline of a formula that is (part of) a link, in em from the box's top left.
    var underline: CGRect {
        CGRect(x: 0, y: height + answerMathLinkUnderline(depth), width: width, height: answerMathLinkUnderlineThickness)
    }

    /// `drawn`, and the underline when the formula is underlined.
    func drawn(underlined: Bool) -> CGRect { underlined ? drawn.union(underline) : drawn }
}

/// A formula that is (part of) a link is underlined like the link's words, so the link does not rely
/// on colour alone: a bar as thick as a text underline (1/15 of the text size), below the formula's
/// depth or the text's descent, whichever is lower, with a small gap. All in the formula's em, as on
/// Web (`MATH_LINK_UNDERLINE_*`) and Compose.
let answerMathLinkUnderlineDescent: CGFloat = 0.2 / answerMathScale
let answerMathLinkUnderlineGap: CGFloat = 0.06
let answerMathLinkUnderlineThickness: CGFloat = 1 / 15 / answerMathScale

/// Where a linked formula's underline starts below its baseline, in its em.
func answerMathLinkUnderline(_ depth: CGFloat) -> CGFloat { max(depth, answerMathLinkUnderlineDescent) + answerMathLinkUnderlineGap }

private let answerMathNumber = try! NSRegularExpression(pattern: "^-?[0-9]+(?:\\.[0-9]+)?$")
private let answerMathGlyphId = try! NSRegularExpression(pattern: "^[A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]{1,6}$")

private func matches(_ expression: NSRegularExpression, _ token: Substring) -> Bool {
    let string = String(token)
    return expression.firstMatch(in: string, range: NSRange(string.startIndex..., in: string)) != nil
}

/// The path of one `f` element, or nil when it is not exactly M/L/C/Z with numbers (Web's `fillPath`).
func answerMathFill(_ element: Substring) -> Path? {
    let tokens = element.split(separator: " ", omittingEmptySubsequences: false)
    guard tokens.first == "f", tokens.count >= 4 else { return nil }
    var path = Path()
    var index = 1
    while index < tokens.count {
        let arity: Int
        switch tokens[index] {
        case "M", "L": arity = 2
        case "C": arity = 6
        case "Z": arity = 0
        default: return nil
        }
        var values: [CGFloat] = []
        for k in 0..<arity {
            guard index + 1 + k < tokens.count, matches(answerMathNumber, tokens[index + 1 + k]),
                  let value = Double(tokens[index + 1 + k]) else { return nil }
            values.append(CGFloat(value))
        }
        switch tokens[index] {
        case "M": path.move(to: CGPoint(x: values[0], y: values[1]))
        case "L": path.addLine(to: CGPoint(x: values[0], y: values[1]))
        case "C": path.addCurve(to: CGPoint(x: values[4], y: values[5]), control1: CGPoint(x: values[0], y: values[1]),
                                control2: CGPoint(x: values[2], y: values[3]))
        default: path.closeSubpath()
        }
        index += arity + 1
    }
    return path
}

/// Parsed glyph outlines by id, shared by every formula and answer: an answer names each glyph many
/// times and each outline is parsed once. An entry remembers its source text, so an id whose
/// outline changed (another typesetter version) is parsed again rather than drawn stale.
enum AnswerMathOutlines {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: (source: String, path: Path?)] = [:]
    nonisolated(unsafe) private(set) static var parsed = 0
    private static let maxCached = 4096

    static func outline(id: String, source: String) -> Path? {
        lock.lock()
        if let entry = cache[id], entry.source == source { lock.unlock(); return entry.path }
        lock.unlock()
        let path = answerMathFill(source[...])
        lock.lock()
        parsed += 1
        if cache.count >= maxCached { cache.removeAll() }
        cache[id] = (source, path)
        lock.unlock()
        return path
    }
}

private func finite(_ value: Any?, _ low: Double, _ high: Double) -> CGFloat? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    return double.isFinite && double >= low && double <= high ? CGFloat(double) : nil
}

/// The formula ready to draw, or nil when the TeX is empty, or the geometry or a glyph it names is
/// missing or malformed. `glyphs` are the surface's dictionaries by pointer (`StaticSurface.mathGlyphs`).
func answerFormula(tex: String?, geometry: Any?, glyphs: [String: [String: Any]]) -> AnswerFormula? {
    guard let tex, !tex.isEmpty, let geometry = geometry as? [String: Any],
          let paths = geometry["paths"] as? String, !paths.isEmpty,
          let width = finite(geometry["width"], 0, 200), let height = finite(geometry["height"], -50, 50),
          let depth = finite(geometry["depth"], -50, 50), height + depth > 0 else { return nil }
    let dictionary = ((geometry["glyphs"] as? [String: Any])?["path"] as? String).flatMap { glyphs[$0] }
    var elements: [AnswerFormula.Element] = []
    for element in paths.split(separator: "|", omittingEmptySubsequences: false) {
        if element.hasPrefix("f ") {
            guard let path = answerMathFill(element) else { return nil }
            elements.append(.init(path: path, x: 0, y: 0, scale: 1))
            continue
        }
        let parts = element.split(separator: " ", omittingEmptySubsequences: false)
        guard (4...5).contains(parts.count), parts[0] == "g", matches(answerMathGlyphId, parts[1]),
              parts[2...].allSatisfy({ matches(answerMathNumber, $0) }),
              let source = dictionary?[String(parts[1])] as? String,
              let path = AnswerMathOutlines.outline(id: String(parts[1]), source: source),
              let x = Double(parts[2]), let y = Double(parts[3]) else { return nil }
        let scale = parts.count == 5 ? Double(parts[4]) ?? 1 : 1
        elements.append(.init(path: path, x: CGFloat(x), y: CGFloat(y), scale: CGFloat(scale)))
    }
    return AnswerFormula(tex: tex, width: width, height: height, depth: depth, elements: elements)
}

/// The formulas among some spans that can be drawn, by span index.
func answerInlineFormulas(_ content: [Any]?, glyphs: [String: [String: Any]]) -> [Int: AnswerFormula] {
    var formulas: [Int: AnswerFormula] = [:]
    for (index, element) in (content ?? []).enumerated() {
        guard let math = (element as? [String: Any])?["math"] as? [String: Any],
              let formula = answerFormula(tex: math["tex"] as? String, geometry: math["geometry"], glyphs: glyphs) else { continue }
        formulas[index] = formula
    }
    return formulas
}

/// A block formula's ink at `em` points per em, filling a frame the size of `formula.drawn`
/// (the box with the room every point of its ink needs), in `color`.
struct AnswerFormulaCanvas: View {
    let formula: AnswerFormula
    let em: CGFloat
    let color: Color
    /// A formula that is (part of) a link is underlined.
    var underlined = false

    var body: some View {
        let drawn = formula.drawn(underlined: underlined)
        let origin = CGPoint(x: -drawn.minX * em, y: -drawn.minY * em)
        let paths = formula.paths(em: em, origin: origin)
        let underline = formula.underline
        Canvas { context, _ in
            for path in paths { context.fill(path, with: .color(color)) }
            if underlined {
                context.fill(Path(CGRect(x: origin.x + underline.minX * em, y: origin.y + underline.minY * em,
                                         width: underline.width * em, height: underline.height * em)), with: .color(color))
            }
        }
        .frame(width: drawn.width * em, height: drawn.height * em)
    }
}

/// The room an inline formula takes in its line, at `em` points per em: an empty image of `size`
/// moved down by `-baselineOffset` (an image in text stands on the baseline), the formula's
/// baseline `baseline` points below the image's top. The line's `leading` (SwiftUI's line spacing,
/// added between lines) holds up to half of it of the formula's ink above and below, as the
/// leading of a CSS line box does on Web, so a line grows only by what the formula needs past
/// that. The image is a whole number of points tall, the spare room above: text lays an image out
/// at whole points, which would otherwise move the formula against the line's baseline.
struct AnswerFormulaSlot {
    let size: CGSize
    let baselineOffset: CGFloat
    let baseline: CGFloat
    /// The drawn rectangle's left edge, in em from the formula's box.
    private let left: CGFloat

    /// An `underlined` formula (part of a link) keeps room for its underline too.
    init(_ formula: AnswerFormula, em: CGFloat, leading: CGFloat, underlined: Bool = false) {
        let drawn = formula.drawn(underlined: underlined)
        let above = max(0, (formula.height - drawn.minY) * em - leading / 2)
        let below = max(0, (drawn.maxY - formula.height) * em - leading / 2)
        size = CGSize(width: (drawn.width * em).rounded(.up), height: max(1, (above + below).rounded(.up)))
        baselineOffset = -below
        baseline = size.height - below
        left = drawn.minX
    }

    /// The formula's paths in the image's coordinates; they reach past it into the leading.
    func paths(_ formula: AnswerFormula, em: CGFloat) -> [Path] {
        formula.paths(em: em, origin: CGPoint(x: -left * em, y: baseline - formula.height * em))
    }

    /// The formula's underline in the image's coordinates.
    func underline(_ formula: AnswerFormula, em: CGFloat) -> CGRect {
        let bar = formula.underline
        return CGRect(x: (bar.minX - left) * em, y: baseline + (bar.minY - formula.height) * em, width: bar.width * em, height: bar.height * em)
    }
}

/// Marks the empty image an inline formula takes in `Text`, by its span index.
@available(iOS 18.0, macOS 15.0, *)
struct AnswerFormulaAttribute: TextAttribute {
    let index: Int
}

/// Draws each inline formula's ink where its empty image is laid out in the text it modifies, read
/// from the text's layout (`Text.LayoutKey`), and makes a formula that is (part of) a link open it
/// on a tap. The ink is drawn here rather than in the image so it can reach into the leading (an
/// image clips its drawing), and rather than by a text renderer, which a selectable `Text` on
/// iOS 27 ignores. The text itself reads each formula's TeX (`answerSpokenText`), so this adds no
/// accessibility element.
@available(iOS 18.0, macOS 15.0, *)
struct AnswerFormulaInk: ViewModifier {
    /// Each formula by span index: its paths in its slot's coordinates, its colour, and the action a
    /// tap runs when it is part of a link that can run.
    struct Ink {
        let paths: [Path]
        let color: Color
        let tap: (() -> Void)?
        /// The underline of a formula that is (part of) a link.
        var underline: CGRect? = nil
    }

    let inks: [Int: Ink]
    /// How far ink may reach past the text: half the leading, and a point to spare.
    let overflow: CGFloat

    init(formulas: [Int: AnswerFormula], em: CGFloat, leading: CGFloat, color: (Int) -> Color, tap: (Int) -> (() -> Void)?,
         underlined: (Int) -> Bool = { _ in false }) {
        inks = Dictionary(uniqueKeysWithValues: formulas.map { index, formula in
            let slot = AnswerFormulaSlot(formula, em: em, leading: leading, underlined: underlined(index))
            return (index, Ink(paths: slot.paths(formula, em: em), color: color(index), tap: tap(index),
                               underline: underlined(index) ? slot.underline(formula, em: em) : nil))
        })
        overflow = leading / 2 + 1
    }

    func body(content: Content) -> some View {
        content.overlayPreferenceValue(Text.LayoutKey.self) { layouts in
            GeometryReader { proxy in
                let placed: [(index: Int, rect: CGRect)] = layouts.flatMap { anchored in
                    let origin = proxy[anchored.origin]
                    return anchored.layout.flatMap { line in
                        line.compactMap { run in
                            run[AnswerFormulaAttribute.self].map { ($0.index, run.typographicBounds.rect.offsetBy(dx: origin.x, dy: origin.y)) }
                        }
                    }
                }
                ZStack(alignment: .topLeading) {
                    Canvas { context, _ in
                        for (index, rect) in placed {
                            guard let ink = inks[index] else { continue }
                            var drawn = context
                            drawn.translateBy(x: rect.minX + overflow, y: rect.minY + overflow)
                            for path in ink.paths { drawn.fill(path, with: .color(ink.color)) }
                            if let underline = ink.underline { drawn.fill(Path(underline), with: .color(ink.color)) }
                        }
                    }
                    .frame(width: proxy.size.width + 2 * overflow, height: proxy.size.height + 2 * overflow)
                    .offset(x: -overflow, y: -overflow)
                    .allowsHitTesting(false)
                    ForEach(placed.filter { inks[$0.index]?.tap != nil }, id: \.index) { entry in
                        Color.clear
                            .contentShape(Rectangle())
                            .frame(width: entry.rect.width, height: entry.rect.height)
                            .offset(x: entry.rect.minX, y: entry.rect.minY)
                            .onTapGesture { inks[entry.index]?.tap?() }
                    }
                }
            }
            .accessibilityHidden(true)
        }
    }
}
