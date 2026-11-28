import XCTest
import SwiftUI
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// Typeset formulas (`AnswerMath.swift`): the geometry is checked as strictly as Web's `math.tsx`,
/// a glyph outline is parsed once, a formula that cannot be drawn falls back to its TeX source,
/// and the TeX is what VoiceOver reads. The fixture is the shared `answer-blocks.json`.
@MainActor final class AnswerMathTests: XCTestCase {
    private func fixture() throws -> (surface: StaticSurface, expect: [String: Any]) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let messages = try XCTUnwrap(json["messages"] as? [[String: Any]])
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let data = try JSONSerialization.data(withJSONObject: ["surface_id": create["surfaceId"]!, "catalog": ["id": create["catalogId"]!], "protocol": pin, "messages": messages] as [String: Any])
        return (try StaticSurfaceDecoder.decode(data), try XCTUnwrap(json["expect"] as? [String: Any]))
    }

    private func find(_ node: StaticNode, _ id: String) -> StaticNode? {
        node.sourceId == id ? node : node.children.lazy.compactMap { self.find($0, id) }.first
    }

    private func geometry(_ paths: String, width: Double = 2, height: Double = 0.8, depth: Double = 0.2) -> [String: Any] {
        ["width": width, "height": height, "depth": depth, "paths": paths, "glyphs": ["path": "/answer/glyphs"]]
    }

    func testAFilledPathIsReadInEmAndAGlyphIsPlacedAndScaled() throws {
        let glyphs = try fixture().surface.mathGlyphs
        let formula = try XCTUnwrap(answerFormula(tex: "x", geometry: geometry("f M 0 0 L 1 0 C 1 0.5 0.5 1 0 1 Z|g Math-Italic.6e 0.5 0.75 0.7"), glyphs: glyphs))
        XCTAssertEqual(formula.elements.count, 2)
        XCTAssertEqual(formula.elements[0].path.boundingRect, CGRect(x: 0, y: 0, width: 1, height: 1))
        let glyph = formula.elements[1]
        XCTAssertEqual([glyph.x, glyph.y, glyph.scale], [0.5, 0.75, 0.7])
        let outline = try XCTUnwrap(answerMathFill(try XCTUnwrap(glyphs["/answer/glyphs"]?["Math-Italic.6e"] as? String)[...]))
        XCTAssertEqual(glyph.path.boundingRect, outline.boundingRect)
        // Placed at 10 points per em with the box's top left at (5, 7): moved and scaled.
        let placed = formula.paths(em: 10, origin: CGPoint(x: 5, y: 7))[1].boundingRect
        XCTAssertEqual(placed.minX, 5 + 5 + outline.boundingRect.minX * 7, accuracy: 1e-6)
        XCTAssertEqual(placed.height, outline.boundingRect.height * 7, accuracy: 1e-6)
        XCTAssertEqual(try XCTUnwrap(answerFormula(tex: "n", geometry: geometry("g Math-Italic.6e 0 0.43"), glyphs: glyphs)).elements[0].scale, 1)
    }

    func testEachGlyphOutlineIsParsedOnce() throws {
        let glyphs = try fixture().surface.mathGlyphs
        let before = AnswerMathOutlines.parsed
        let paths = (0..<20).map { "g Main-Regular.31 \(Double($0) * 0.5) 0.7" }.joined(separator: "|")
        for _ in 0..<3 { XCTAssertNotNil(answerFormula(tex: "1", geometry: geometry(paths), glyphs: glyphs)) }
        XCTAssertLessThanOrEqual(AnswerMathOutlines.parsed - before, 1)
    }

    func testAnythingMalformedOrMissingDrawsNothing() throws {
        let glyphs = try fixture().surface.mathGlyphs
        let good = "g Math-Italic.6e 0 0.43"
        let cases: [(String, Any?)] = [
            ("no geometry", nil),
            ("a quadratic command", geometry("f M 0 0 L 1 0 Q 1 1 0 1 Z")),
            ("markup", geometry("<path d=\"M0 0\"/>")),
            ("a number in exponent form", geometry("f M 1e2 0 L 1 0 L 1 1 Z")),
            ("a missing coordinate", geometry("f M 0 0 L 1 Z")),
            ("an unknown glyph id", geometry("g Math-Italic.7a 0 0.43")),
            ("a malformed glyph id", geometry("g ../etc 0 0.43")),
            ("extra arguments", geometry("g Math-Italic.6e 0 0.43 1 2")),
            ("no paths", geometry("")),
            ("a box wider than 200 em", geometry(good, width: 201)),
            ("no height", geometry(good, height: 0, depth: 0)),
            ("NaN width", geometry(good, width: .nan)),
            ("width as a string", geometry(good).merging(["width": "2"]) { $1 }),
            ("width as a boolean", geometry(good).merging(["width": true]) { $1 }),
        ]
        for (label, value) in cases { XCTAssertNil(answerFormula(tex: "n", geometry: value, glyphs: glyphs), label) }
        XCTAssertNil(answerFormula(tex: "n", geometry: geometry(good), glyphs: [:]), "no glyph dictionary")
        XCTAssertNil(answerFormula(tex: "", geometry: geometry(good), glyphs: glyphs), "no TeX")
    }

    func testTheFixtureFormulasAreDrawnAndReadAsTheirTex() throws {
        let (surface, expect) = try fixture()
        for (id, value) in try XCTUnwrap(expect["math"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(surface.root, id))
            let formula = try XCTUnwrap(answerFormula(tex: node.props["tex"] as? String, geometry: node.props["geometry"], glyphs: surface.mathGlyphs), id)
            XCTAssertEqual(formula.tex, value["accessibilityLabel"] as? String)
        }
        for (id, value) in try XCTUnwrap(expect["inlineMath"] as? [String: [String]]) {
            let content = try XCTUnwrap(find(surface.root, id)).props["content"] as? [Any]
            let formulas = answerInlineFormulas(content, glyphs: surface.mathGlyphs)
            XCTAssertEqual(formulas.keys.sorted().map { formulas[$0]!.tex }, value)
            XCTAssertTrue(answerInlineFormulas(content, glyphs: [:]).isEmpty, "without the dictionary the spans show their source")
        }
    }

    func testAnInlineImageStandsOnTheBaselineAndHoldsAllItsInk() throws {
        let glyphs = try fixture().surface.mathGlyphs
        // Ink 0.3 em past the box at every side.
        let formula = try XCTUnwrap(answerFormula(tex: "x", geometry: geometry("f M -0.3 -0.3 L 2.3 -0.3 L 2.3 1.3 L -0.3 1.3 Z"), glyphs: glyphs))
        // Path bounds are single precision.
        for (value, want) in zip([formula.ink.minX, formula.ink.minY, formula.ink.maxX, formula.ink.maxY], [-0.3, -0.3, 2.3, 1.3]) {
            XCTAssertEqual(value, want, accuracy: 1e-6)
        }
        XCTAssertEqual(formula.drawn, formula.ink)
        // A formula inside its box keeps the ink allowance above and below.
        let small = try XCTUnwrap(answerFormula(tex: "n", geometry: geometry("g Math-Italic.6e 0 0.43", width: 0.6, height: 0.431, depth: 0), glyphs: glyphs))
        XCTAssertEqual(small.drawn.minY, -answerMathInkAllowance, accuracy: 1e-9)
        XCTAssertEqual(small.drawn.maxY, 0.431 + answerMathInkAllowance, accuracy: 1e-9)
        // Without leading the image holds all of it: its bottom moves below the baseline by the depth
        // and the room under it, and the formula's baseline is that far above the image's bottom.
        let tight = AnswerFormulaSlot(small, em: 18.15, leading: 0)
        XCTAssertEqual(tight.baselineOffset, -answerMathInkAllowance * 18.15, accuracy: 1e-9)
        XCTAssertEqual(tight.size.height - tight.baseline, answerMathInkAllowance * 18.15, accuracy: 1e-9)
        XCTAssertEqual(tight.size.height, ((0.431 + 2 * answerMathInkAllowance) * 18.15).rounded(.up))
        XCTAssertEqual(AnswerFormulaSlot(formula, em: 10, leading: 0).baselineOffset, -(1.3 - 0.8) * 10, accuracy: 1e-5)
        // The line's leading holds half of it above and below: the line grows only by the rest.
        let loose = AnswerFormulaSlot(formula, em: 10, leading: 4)
        XCTAssertEqual(loose.baselineOffset, -(5 - 2), accuracy: 1e-5)
        XCTAssertEqual(loose.size.height - loose.baseline, 3, accuracy: 1e-5)
        XCTAssertEqual(loose.size.height, ((1.1 * 10 - 2) + 3).rounded(.up))
        XCTAssertEqual(AnswerFormulaSlot(small, em: 18.15, leading: 18).baselineOffset, 0)
        // The ink is placed on the formula's baseline in the image, reaching past its top into the leading.
        let ink = loose.paths(formula, em: 10)[0].boundingRect
        XCTAssertEqual(ink.maxY, loose.baseline + 5, accuracy: 1e-4)
        XCTAssertLessThan(ink.minY, 0)
    }

    func testAFormulaWiderThanTheLineGetsALineOfItsOwn() {
        XCTAssertEqual(answerSegments(count: 5, wide: [1]), [0..<1, 1..<2, 2..<5])
        XCTAssertEqual(answerSegments(count: 3, wide: [0, 2]), [0..<1, 1..<2, 2..<3])
        XCTAssertEqual(answerSegments(count: 2, wide: []), [0..<2])
    }

    /// Ink in the colour given: the same canvas in the light and dark text colours.
    func testTheCanvasFillsWithTheTextColour() throws {
        guard #available(iOS 16.0, *) else { throw XCTSkip("ImageRenderer requires iOS 16") }
        let glyphs = try fixture().surface.mathGlyphs
        let formula = try XCTUnwrap(answerFormula(tex: "x", geometry: geometry("f M 0 0 L 2 0 L 2 1 L 0 1 Z", height: 0.8, depth: 0.2), glyphs: glyphs))
        for (red, green, blue) in [(0x17, 0x17, 0x17), (0xF2, 0xF2, 0xF3)] {
            let colour = Color(red: Double(red) / 255, green: Double(green) / 255, blue: Double(blue) / 255)
            let renderer = ImageRenderer(content: AnswerFormulaCanvas(formula: formula, em: 20, color: colour))
            renderer.scale = 1
            let image = try XCTUnwrap(renderer.cgImage)
            var pixel = [UInt8](repeating: 0, count: 4)
            let context = try XCTUnwrap(CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            // The middle of the box, past the ink allowance at the top.
            context.draw(image, in: CGRect(x: -CGFloat(image.width) / 2, y: -CGFloat(image.height) / 2, width: CGFloat(image.width), height: CGFloat(image.height)))
            XCTAssertEqual(pixel.map(Int.init), [red, green, blue, 255])
        }
    }

    /// `[$n$](url)` names its link by the TeX; `[公式 $n$](url)` is one link with the words and the TeX.
    func testAFormulaInALinkIsPartOfTheLinkAndNamedByItsTex() throws {
        let glyphs = try fixture().surface.mathGlyphs
        let url: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.test/reference"]]]
        let other: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.test/other"]]]
        func math(_ action: [String: Any]?) -> [String: Any] {
            var span: [String: Any] = ["text": "$n$", "math": ["tex": "n", "geometry": geometry("g Math-Italic.6e 0 0.43", width: 0.6, height: 0.431, depth: 0)]]
            if let action { span["action"] = action }
            return span
        }
        func links(_ content: [Any]) -> [String] {
            answerRunnableLinks(content, formulas: answerInlineFormulas(content, glyphs: glyphs)) { path in
                (content[Int(path.split(separator: "/")[1])!] as? [String: Any])?["action"] != nil
            }.map { "\($0.path) \($0.text)" }
        }
        XCTAssertEqual(links([["text": "see "], math(url)]), ["content/1 n"])
        XCTAssertEqual(links([["text": "公式 ", "action": url], math(url), ["text": "。"]]), ["content/0 公式 n"])
        XCTAssertEqual(links([["text": "a", "action": other], math(url)]), ["content/0 a", "content/1 n"])
        // Without the glyph dictionary the formula is its source, and the link is named by it.
        XCTAssertEqual(answerRunnableLinks([math(url)]) { _ in true }.map(\.text), ["$n$"])
    }

    /// A tap on a drawn formula runs the link it is part of; a formula outside a link takes no tap.
    func testATapOnAFormulaInALinkRunsIt() throws {
        guard #available(macOS 15.0, iOS 18.0, *) else { throw XCTSkip("Text layouts need macOS 15 or iOS 18") }
        let glyphs = try fixture().surface.mathGlyphs
        let formula = try XCTUnwrap(answerFormula(tex: "n", geometry: geometry("g Math-Italic.6e 0 0.43"), glyphs: glyphs))
        var opened: [Int] = []
        let ink = AnswerFormulaInk(formulas: [1: formula, 3: formula], em: 18, leading: 4, color: { $0 == 1 ? .red : .black },
                                   tap: { index in index == 1 ? { opened.append(index) } : nil })
        XCTAssertNil(ink.inks[3]?.tap)
        ink.inks[1]?.tap?()
        XCTAssertEqual(opened, [1])
        XCTAssertEqual(ink.inks[1]?.color, .red)
        XCTAssertEqual(ink.overflow, 3)
    }

    /// A formula in a link is underlined below its ink and the text's descent, as wide as the formula,
    /// and its slot keeps room for the underline; a formula outside a link is not underlined.
    func testAFormulaInALinkIsUnderlinedBelowItsInk() throws {
        let glyphs = try fixture().surface.mathGlyphs
        let em: CGFloat = 18.15
        for (label, depth) in [("short", 0.0), ("subscript", 0.259)] {
            let formula = try XCTUnwrap(answerFormula(tex: "n", geometry: geometry("g Math-Italic.6e 0 0.43", width: 0.6, height: 0.431, depth: depth), glyphs: glyphs))
            let bar = formula.underline
            XCTAssertEqual(bar.width, formula.width, label)
            XCTAssertGreaterThanOrEqual(bar.minY - formula.height, max(depth, answerMathLinkUnderlineDescent) + answerMathLinkUnderlineGap - 1e-9, label)
            XCTAssertGreaterThan(bar.minY, formula.ink.maxY, label)
            XCTAssertEqual(bar.height * em, 15 / 15, accuracy: 1e-9, "as thick as a text underline at 15 pt")
            let slot = AnswerFormulaSlot(formula, em: em, leading: 4.5, underlined: true)
            let placed = slot.underline(formula, em: em)
            // Below the baseline, within the room the slot keeps (the leading holds up to half of it).
            XCTAssertGreaterThan(placed.minY, slot.baseline, label)
            XCTAssertLessThanOrEqual(placed.maxY, slot.size.height + 4.5 / 2 + 1e-9, label)
            XCTAssertGreaterThanOrEqual(-slot.baselineOffset, AnswerFormulaSlot(formula, em: em, leading: 4.5).baselineOffset * -1, label)
        }
        // Over-wide: the bar spans the whole formula, the content a wide formula scrolls.
        let wide = try XCTUnwrap(answerFormula(tex: "w", geometry: geometry("g Math-Italic.6e 0 0.43", width: 40, height: 0.431, depth: 0.2), glyphs: glyphs))
        XCTAssertEqual(wide.underline.width, 40)
        XCTAssertGreaterThanOrEqual(wide.drawn(underlined: true).maxY, wide.underline.maxY)
    }

    /// The canvas a wide linked formula scrolls draws the underline in the formula's colour.
    func testAnUnderlinedCanvasDrawsItsUnderline() throws {
        guard #available(iOS 16.0, *) else { throw XCTSkip("ImageRenderer requires iOS 16") }
        let glyphs = try fixture().surface.mathGlyphs
        let formula = try XCTUnwrap(answerFormula(tex: "x", geometry: geometry("f M 0 0 L 4 0 L 4 0.2 L 0 0.2 Z", width: 4, height: 0.8, depth: 0.2), glyphs: glyphs))
        for underlined in [true, false] {
            let renderer = ImageRenderer(content: AnswerFormulaCanvas(formula: formula, em: 40, color: .black, underlined: underlined))
            renderer.scale = 1
            let image = try XCTUnwrap(renderer.cgImage)
            var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let context = try XCTUnwrap(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            // The underline row, from the canvas's top: allowance above the box, then the box to the bar.
            let row = Int(((answerMathInkAllowance + formula.underline.midY) * 40).rounded(.down))
            let alpha = (0..<image.width).map { Int(pixels[(row * image.width + $0) * 4 + 3]) }
            if underlined { XCTAssertGreaterThan(alpha.filter { $0 > 200 }.count, Int(Double(image.width) * 0.9)) }
            else { XCTAssertTrue(row >= image.height || alpha.allSatisfy { $0 == 0 }) }
        }
    }
}
