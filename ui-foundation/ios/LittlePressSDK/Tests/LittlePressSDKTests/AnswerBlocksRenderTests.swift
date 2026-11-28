#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@MainActor private final class LinkHost: WidgetActionHandler {
    var urls: [String] = []
    func canHandle(_ action: WidgetAction) throws -> Bool { action.name == "openUrl" }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        urls.append(invocation.action.payload["url"] as? String ?? "")
        return .succeeded(message: "Opened.")
    }
}

/// The shared whole answer drawn in a window at the default and an accessibility text size; with
/// `TEST_RUNNER_LP_SCREENSHOT_DIR=<dir>` both are written there as PNGs.
@available(iOS 18.0, *)
@MainActor final class AnswerBlocksRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    // SwiftUI builds its accessibility tree only while an assistive technology is on.
    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.4) {
        controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }

    private func artifact(_ messages: [[String: Any]]) throws -> Data {
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(), "catalog": ["id": create["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages,
        ] as [String: Any])
    }

    /// VoiceOver reads a paragraph as one element; each of its links is a separate action on it, so a
    /// VoiceOver user can open either link of `b11` on its own.
    func testEachLinkInAParagraphIsItsOwnVoiceOverAction() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let widget = try WidgetSurfaceDecoder.decode(artifact(try XCTUnwrap(fixture["messages"] as? [[String: Any]])))
        let host = LinkHost()
        let view = StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                     actionSession: WidgetActionSession(), actionHandler: host, onInputChange: { _ in }, interactive: true)
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        let elements = TestAccessibility.elements(controller.view)
        let paragraph = try XCTUnwrap(elements.first { $0.accessibilityLabel?.hasPrefix("看不懂可以先看") == true })
        let actions = paragraph.accessibilityCustomActions ?? []
        XCTAssertEqual(actions.map(\.name), ["账单说明", "帮助中心"])
        let help = try XCTUnwrap(actions.last)
        if let handler = help.actionHandler { XCTAssertTrue(handler(help)) } else { _ = (help.target as? NSObject)?.perform(help.selector, with: help) }
        settle(controller, 0.5)
        XCTAssertEqual(host.urls, ["https://example.com/help"])
    }

    /// VoiceOver reads a typeset formula as its TeX: the block formula is one image element named by
    /// it, and an inline formula's image reads its TeX inside the paragraph.
    func testVoiceOverReadsTypesetFormulasAsTheirTex() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let expect = try XCTUnwrap(fixture["expect"] as? [String: Any])
        let block = try XCTUnwrap((expect["math"] as? [String: [String: Any]])?["b8"]?["accessibilityLabel"] as? String)
        let inline = try XCTUnwrap((expect["inlineMath"] as? [String: [String]])?["b12"])
        let view = StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(artifact(try XCTUnwrap(fixture["messages"] as? [[String: Any]]))))
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        let elements = TestAccessibility.elements(controller.view)
        let formula = try XCTUnwrap(elements.first { $0.accessibilityLabel == block }, elements.compactMap(\.accessibilityLabel).description)
        XCTAssertTrue(formula.accessibilityTraits.contains(.image))
        let paragraph = try XCTUnwrap(elements.first { $0.accessibilityLabel?.hasPrefix("月利率") == true })
        for tex in inline { XCTAssertTrue(paragraph.accessibilityLabel?.contains(tex) == true, "\(tex) in \(paragraph.accessibilityLabel ?? "")") }
        XCTAssertFalse(paragraph.accessibilityLabel?.contains("$") == true)
    }

    /// Hosts `components` with the shared fixture's glyph dictionary at `width` and returns what
    /// VoiceOver reaches; the window stays up while `body` runs.
    private func hosted(_ components: [[String: Any]], width: CGFloat, interactive: LinkHost? = nil,
                        _ body: ([NSObject]) throws -> Void) throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let create = try XCTUnwrap((fixture["messages"] as? [[String: Any]])?.first?["createSurface"] as? [String: Any])
        let root: [String: Any] = ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": components.map { $0["id"]! }]
        let bundle = try artifact([["version": "v1.0", "createSurface": ["surfaceId": "math", "catalogId": "base", "components": [root] + components,
                                                                         "dataModel": create["dataModel"]!]]])
        let view: AnyView
        if let host = interactive {
            let widget = try WidgetSurfaceDecoder.decode(bundle)
            view = AnyView(StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                             actionSession: WidgetActionSession(), actionHandler: host, onInputChange: { _ in }, interactive: true))
        } else {
            view = AnyView(StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(bundle)))
        }
        let controller = UIHostingController(rootView: AnyView(view.frame(width: width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        hostedView = controller.view
        try body(TestAccessibility.elements(controller.view))
    }

    private var hostedView: UIView?

    private func scrollViews(_ view: UIView) -> [UIScrollView] {
        ((view as? UIScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }

    private func formula(_ tex: String, width: Double, action: [String: Any]? = nil) -> [String: Any] {
        let count = max(1, Int(width / 0.6))
        let paths = (0..<count).map { "g Math-Italic.6e \(Double($0) * 0.6) 0.43" }.joined(separator: "|")
        var span: [String: Any] = ["text": "$\(tex)$", "math": ["tex": tex, "geometry": [
            "width": width, "height": 0.431, "depth": 0, "paths": paths, "glyphs": ["path": "/answer/glyphs"]]]]
        if let action { span["action"] = action }
        return span
    }

    /// A paragraph whose second formula is wider than the line, so that formula gets a line of its
    /// own: VoiceOver still reads the paragraph once, each formula's TeX once and in order.
    func testAParagraphSplitAroundAWideFormulaReadsEachFormulaOnceInOrder() throws {
        let wideTex = "\\alpha\\beta\\gamma\\delta\\epsilon"
        let paragraph: [String: Any] = ["id": "p", "component": "LPRichText_Default", "role": "body", "content": [
            ["text": "先看 "], formula("n", width: 0.6), ["text": "，再看 "], formula(wideTex, width: 30), ["text": " 结尾。"],
        ]]
        try hosted([paragraph], width: 300) { elements in
            let labels = elements.compactMap(\.accessibilityLabel)
            XCTAssertEqual(labels.filter { $0.contains("先看") }, ["先看 n，再看 \(wideTex) 结尾。"], labels.description)
            XCTAssertEqual(labels.filter { $0.contains(wideTex) }.count, 1, labels.description)
            XCTAssertFalse(labels.contains { $0.contains("\u{FFFC}") }, labels.description)
        }
    }

    /// `[$n$](url)` and `[公式 $n$](url)`: the formula is part of the link VoiceOver offers, named
    /// with its TeX, and the link opens.
    func testAFormulaInALinkIsALinkNamedByItsTex() throws {
        let url: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.test/reference"]]]
        for (content, name) in [([["text": "见 "], formula("n", width: 0.6, action: url)], "n"),
                                ([["text": "公式 ", "action": url], formula("n", width: 0.6, action: url), ["text": "。"]], "公式 n")] as [([[String: Any]], String)] {
            let host = LinkHost()
            try hosted([["id": "p", "component": "LPRichText_Default", "role": "body", "content": content]], width: 300, interactive: host) { elements in
                let paragraph = try XCTUnwrap(elements.first { $0.accessibilityCustomActions?.isEmpty == false }, elements.compactMap(\.accessibilityLabel).description)
                let actions = paragraph.accessibilityCustomActions ?? []
                XCTAssertEqual(actions.map(\.name), [name])
                let action = try XCTUnwrap(actions.first)
                if let handler = action.actionHandler { XCTAssertTrue(handler(action)) } else { _ = (action.target as? NSObject)?.perform(action.selector, with: action) }
                RunLoop.main.run(until: Date().addingTimeInterval(0.5))
                XCTAssertEqual(host.urls, ["https://example.test/reference"])
            }
        }
    }

    /// A table cell draws its formula and its column is as wide as the formula is drawn, not as its TeX.
    func testATableCellDrawsItsFormulaAtItsDrawnWidth() throws {
        let table: [String: Any] = ["id": "t", "component": "LPTable_Default", "columns": [["align": "start"], ["align": "start"]],
                                    "rows": [[["content": [formula("w", width: 6)]],
                                              ["content": [["text": "Note"]]]]]]
        try hosted([table], width: 360) { elements in
            let cell = try XCTUnwrap(elements.first { $0.accessibilityLabel == "w" }, elements.compactMap(\.accessibilityLabel).description)
            XCTAssertGreaterThanOrEqual(cell.accessibilityFrame.width, 6 * 14 * answerMathScale)
            XCTAssertFalse(elements.contains { $0.accessibilityLabel == "$w$" })
        }
    }

    /// A formula wider than its cell, in the middle of three columns at 300 pt: the column stops at
    /// its cap and the formula scrolls inside the cell, to its last term. (The cell's label is its TeX,
    /// as `testATableCellDrawsItsFormulaAtItsDrawnWidth` checks where the table does not scroll.)
    func testAFormulaWiderThanItsCellScrollsInsideItToItsEnd() throws {
        let table: [String: Any] = ["id": "t", "component": "LPTable_Default", "columns": [["align": "start"], ["align": "start"], ["align": "start"]],
                                    "rows": [[["content": [["text": "和"]]], ["content": [formula("s", width: 40)]], ["content": [["text": "21 项"]]]]]]
        try hosted([table], width: 300) { _ in
            let view = try XCTUnwrap(hostedView)
            let formulaWidth = 40 * 14 * answerMathScale
            // The formula's own scroll view: narrower than the cell's capped column, holding the whole formula.
            let scroll = try XCTUnwrap(scrollViews(view).first { $0.contentSize.width >= formulaWidth - 1 && $0.bounds.width <= 280 - 24 + 0.5 },
                                       scrollViews(view).map { "\($0.bounds.width)/\($0.contentSize.width)" }.description)
            let end = scroll.contentSize.width - scroll.bounds.width
            scroll.setContentOffset(CGPoint(x: end, y: 0), animated: false)
            settle(UIViewController(), 0.2)
            XCTAssertEqual(scroll.contentOffset.x, end, accuracy: 0.5)
            XCTAssertGreaterThan(end, 0)
        }
    }

    /// The answer API's own artifact: `y_1^2+…+y_21^2` (47.7 em) in the middle column of a 3-column
    /// table with a header, at 300 pt. The formula scrolls inside its cell, to its last term.
    func testACompiledWideFormulaScrollsInsideItsCellToItsEnd() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-wide-table-formula.json", withExtension: nil, subdirectory: "Fixtures"))
        let view = StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(Data(contentsOf: url)))
        let controller = UIHostingController(rootView: AnyView(view.frame(width: 300).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: 300, height: CGFloat.greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        let scrolls = scrollViews(controller.view)
        let formulaWidth = 47.663 * 14 * answerMathScale
        let table = try XCTUnwrap(scrolls.max { $0.bounds.width < $1.bounds.width }, "\(scrolls)")
        // The formula's own scroll view, inside the table's: no wider than its capped column less padding.
        let formula = try XCTUnwrap(scrolls.first { $0 !== table && $0.contentSize.width >= formulaWidth - 1 },
                                    scrolls.map { "\($0.bounds.size)/\($0.contentSize)" }.description)
        XCTAssertLessThanOrEqual(formula.bounds.width, 280 - 24 + 0.5)
        XCTAssertTrue(formula.isDescendant(of: table))
        let end = formula.contentSize.width - formula.bounds.width
        XCTAssertGreaterThan(end, 0)
        formula.setContentOffset(CGPoint(x: end, y: 0), animated: false)
        settle(controller, 0.2)
        XCTAssertEqual(formula.contentOffset.x, end, accuracy: 0.5)

        // "Kyoto", the row's other cell, sits on the formula's baseline and inside the table.
        formula.setContentOffset(.zero, animated: false)
        settle(controller, 0.2)
        let surface = try StaticSurfaceDecoder.decode(Data(contentsOf: url))
        let cell = try XCTUnwrap(((find(surface.root, "b1")?.props["rows"] as? [Any])?.first as? [Any])?[1] as? [String: Any])
        let math = try XCTUnwrap(((cell["content"] as? [Any])?.first as? [String: Any])?["math"] as? [String: Any])
        let parsed = try XCTUnwrap(answerFormula(tex: math["tex"] as? String, geometry: math["geometry"], glyphs: surface.mathGlyphs))
        let em = 14 * answerMathScale
        let frame = formula.convert(formula.bounds, to: nil)
        let formulaBaseline = frame.minY + (parsed.height - parsed.drawn.minY) * em
        let tableFrame = table.convert(table.bounds, to: nil)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(bounds: controller.view.bounds, format: format).image { controller.view.layer.render(in: $0.cgContext) }
        let cg = try XCTUnwrap(image.cgImage)
        let width = cg.width, height = cg.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let context = try XCTUnwrap(CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
        func dark(_ x: Int, _ y: Int) -> Bool {
            let i = (y * width + x) * 4
            return 0.2126 * Double(pixels[i]) + 0.7152 * Double(pixels[i + 1]) + 0.0722 * Double(pixels[i + 2]) < 128
        }
        // The first column's text, below the header row (the formula's scroll view starts there).
        let xs = Int((tableFrame.minX + 6) * 3)..<Int(frame.minX * 3)
        let ys = Int((frame.minY - 4) * 3)..<min(height, Int((tableFrame.maxY + 20) * 3))
        let inked = ys.filter { y in xs.contains { dark($0, y) } }
        let bottom = try XCTUnwrap(inked.last, "Kyoto is drawn")
        // The K's stem: the leftmost inked column; its last inked row ends on the baseline.
        let stem = try XCTUnwrap(xs.first { x in ys.contains { dark(x, $0) } })
        let stemBottom = try XCTUnwrap(ys.last { dark(stem, $0) })
        XCTAssertEqual(CGFloat(stemBottom + 1) / 3, formulaBaseline, accuracy: 0.5, "Kyoto's baseline on the formula's")
        XCTAssertLessThanOrEqual(CGFloat(bottom + 1) / 3, tableFrame.maxY - 1, "Kyoto, descender included, inside the table")
    }

    /// The cells of a row share their first baseline, also when a cell's line holds a formula that
    /// makes it taller: a bar whose top edge is the formula's baseline lines up with the bottom of
    /// the capital H in the next cell, within half a point.
    func testTheCellsOfARowShareTheirFirstBaseline() throws {
        let bar: [String: Any] = ["text": "$b$", "math": ["tex": "b", "geometry": [
            "width": 6, "height": 1.4, "depth": 0.6, "paths": "f M 0 1.4 L 6 1.4 L 6 1.5 L 0 1.5 Z", "glyphs": ["path": "/answer/glyphs"]]]]
        let table: [String: Any] = ["id": "t", "component": "LPTable_Default", "columns": [["align": "start"], ["align": "start"]],
                                    "rows": [[["content": [["text": "H"]]], ["content": [bar]]]]]
        try hosted([table], width: 360) { _ in
            let view = try XCTUnwrap(hostedView)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let image = UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { view.layer.render(in: $0.cgContext) }
            let cg = try XCTUnwrap(image.cgImage)
            let width = cg.width, height = cg.height
            var pixels = [UInt8](repeating: 0, count: width * height * 4)
            let context = try XCTUnwrap(CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
            // Rows from the top whose pixels in [x0, x1) points hold ink (darker than mid grey).
            func inkRows(_ x0: CGFloat, _ x1: CGFloat) -> [Int] {
                (0..<height).filter { y in
                    (Int(x0 * 3)..<min(width, Int(x1 * 3))).contains { x in
                        let i = (y * width + x) * 4
                        return 0.2126 * Double(pixels[i]) + 0.7152 * Double(pixels[i + 1]) + 0.0722 * Double(pixels[i + 2]) < 128
                    }
                }
            }
            let letter = inkRows(16, 60), formula = inkRows(100, 360)
            let bottom = try XCTUnwrap(letter.last), top = try XCTUnwrap(formula.first)
            // The H's last ink row ends on the baseline; the bar's first ink row starts on it.
            XCTAssertEqual(CGFloat(bottom + 1) / 3, CGFloat(top) / 3, accuracy: 0.5, "H bottom \(bottom + 1) px, bar top \(top) px")
        }
    }

    /// A link the device cannot open shows a failure on that link only; it can be tried again, and
    /// the failure goes once the link opens.
    func testALinkTheDeviceCannotOpenShowsAFailureOnThatLinkOnly() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let widget = try WidgetSurfaceDecoder.decode(artifact(try XCTUnwrap(fixture["messages"] as? [[String: Any]])))
        let b11 = try XCTUnwrap(find(widget.surface.root, "b11"))
        let session = WidgetActionSession()
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: widget.surfaceId, interactive: true, actionSession: session)
        let cannot: (URL, @escaping @MainActor @Sendable (Bool) -> Void) -> Void = { _, done in done(false) }
        XCTAssertTrue(context.activateLink(b11, actionKey: "content/1", open: cannot))
        let record = try XCTUnwrap(session.records.values.first)
        XCTAssertEqual(record.scope, b11.id)
        guard case .failed(let code, _, true) = record.outcome else { return XCTFail("\(String(describing: record.outcome))") }
        XCTAssertEqual(code, "link_unavailable")
        XCTAssertFalse(context.actionBlocked(b11, actionKey: "content/1"))
        XCTAssertFalse(context.actionBlocked(b11, actionKey: "content/3"))
        // The other link fails too; then the first opens after all: only its own failure goes.
        context.activateLink(b11, actionKey: "content/3", open: cannot)
        context.activateLink(b11, actionKey: "content/1") { _, done in done(true) }
        XCTAssertEqual(session.records.values.map(\.nodeId), [context.actionIdentity(b11, actionKey: "content/3")])
    }

    private func find(_ node: StaticNode, _ sourceId: String) -> StaticNode? {
        if node.sourceId == sourceId { return node }
        for child in node.children { if let found = find(child, sourceId) { return found } }
        return nil
    }

    func testTheSharedAnswerDraws() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let bundle = try artifact(try XCTUnwrap(fixture["messages"] as? [[String: Any]]))
        let directory = ProcessInfo.processInfo.environment["LP_SCREENSHOT_DIR"]
        for (name, size) in [("swiftui-390", DynamicTypeSize.large), ("swiftui-390-accessibility2", .accessibility2)] {
            // The read-only preview draws the same blocks without the interactive entrance, which a
            // test window without a screen never runs to the end.
            let view = StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(bundle))
            let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
                .environment(\.dynamicTypeSize, size)))
            let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 40))
            window.rootViewController = controller
            window.isHidden = false
            controller.view.frame = window.bounds
            settle(controller, 0.6)
            defer { window.isHidden = true }
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { context in controller.view.layer.render(in: context.cgContext) }
            XCTAssertGreaterThan(image.size.height, 600, name)
            if let directory, let png = image.pngData() {
                try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
            }
        }
    }
}
#endif
