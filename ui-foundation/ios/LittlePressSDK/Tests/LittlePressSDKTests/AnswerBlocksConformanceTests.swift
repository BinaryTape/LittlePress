import XCTest
import SwiftUI
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@MainActor private final class PendingLinkHost: WidgetActionHandler {
    var finish: CheckedContinuation<Void, Never>?
    func canHandle(_ action: WidgetAction) throws -> Bool { true }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        await withCheckedContinuation { finish = $0 }
        return .failed(code: "declined", message: "Declined.", retryable: false)
    }
}

/// The shared whole-answer cases from `ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: what each
/// rich-text block draws and with which marks, the list markers, and the link bindings. The Web
/// renderer and Compose (`AnswerBlocksConformanceTest.kt`) assert the same cases.
@MainActor final class AnswerBlocksConformanceTests: XCTestCase {
    private let codeBackground = Color.gray
    private let linkColor = Color.red

    func testTheRootHoldsTheBlocksInOrder() throws {
        let (root, expect) = try decoded()
        XCTAssertEqual(root.children.map(\.sourceId), expect["rootChildren"] as? [String])
    }

    func testRichTextDrawsTheSpansWithTheirMarks() throws {
        let (root, expect) = try decoded()
        for (id, value) in try XCTUnwrap(expect["richText"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(root, id), "No block \(id)")
            XCTAssertEqual(answerBlockComponents[foundationAliases[node.component] ?? node.component], "rich-text", id)
            XCTAssertEqual(node.props["role"] as? String, value["role"] as? String, id)
            XCTAssertEqual((node.props["headingLevel"] as? NSNumber)?.intValue, (value["headingLevel"] as? NSNumber)?.intValue, id)
            let drawn = answerAttributedString(node.props["content"] as? [Any], size: 15, weight: .regular,
                                               codeBackground: codeBackground, linkColor: linkColor) { node.actions[$0] != nil }
            XCTAssertEqual(String(drawn.characters), value["text"] as? String, id)
            var offset = 0
            for span in try XCTUnwrap(value["spans"] as? [[String: Any]]) {
                let text = try XCTUnwrap(span["text"] as? String)
                let marks = Set((span["marks"] as? [String]) ?? [])
                let start = drawn.index(drawn.startIndex, offsetByCharacters: offset)
                let end = drawn.index(start, offsetByCharacters: text.count)
                let run = drawn[start..<end]
                let label = "\(id) '\(text)'"
                XCTAssertEqual(run.runs.allSatisfy { $0.strikethroughStyle != nil }, marks.contains("strikethrough"), "\(label) strikethrough")
                XCTAssertEqual(run.runs.allSatisfy { $0.backgroundColor == codeBackground }, marks.contains("code"), "\(label) code")
                if span["action"] != nil {
                    XCTAssertTrue(run.runs.allSatisfy { $0.foregroundColor == linkColor && $0.link != nil }, "\(label) link")
                } else {
                    XCTAssertEqual(run.runs.allSatisfy { $0.underlineStyle != nil }, marks.contains("underline"), "\(label) underline")
                    XCTAssertTrue(run.runs.allSatisfy { $0.link == nil }, "\(label) no link")
                }
                offset += text.count
            }
        }
    }

    func testListsDrawTheMarkersForTheirDepth() throws {
        let (root, expect) = try decoded()
        for (id, value) in try XCTUnwrap(expect["lists"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(root, id), "No list \(id)")
            let ordered = try XCTUnwrap(value["ordered"] as? Bool)
            let start = (node.props["start"] as? NSNumber)?.intValue ?? 1
            // The fixture counts depth from 1 at the outermost list.
            let depth = try XCTUnwrap(value["depth"] as? Int) - 1
            XCTAssertEqual(node.children.indices.map { answerListMarker(ordered: ordered, number: start + $0, depth: depth) },
                           value["markers"] as? [String], id)
            if let checked = value["checked"] as? [Bool] {
                XCTAssertEqual(node.children.map { $0.props["checked"] as? Bool }, checked, id)
            }
        }
    }

    func testEachLinkIsItsOwnBindingKeyedByItsSpanPath() throws {
        let (root, expect) = try decoded()
        for link in try XCTUnwrap(expect["links"] as? [[String: Any]]) {
            let node = try XCTUnwrap(find(root, link["component"] as? String))
            let span = try XCTUnwrap(link["span"] as? Int)
            let binding = try XCTUnwrap(node.actions["content/\(span)"], "\(node.sourceId): no binding for content/\(span)")
            XCTAssertEqual(binding.name, "openUrl")
            XCTAssertEqual(binding.payload["url"] as? String, link["url"] as? String)
            // The SwiftUI link URL leads back to that same binding.
            XCTAssertEqual(answerSpanLinkURL("content/\(span)").flatMap(answerSpanPath), "content/\(span)")
        }
        XCTAssertEqual(Set(try XCTUnwrap(find(root, "b11")).actions.keys), ["content/1", "content/3"])
    }

    func testTablesKeepTheirCellsSpansAndAlignment() throws {
        let (root, expect) = try decoded()
        for (id, value) in try XCTUnwrap(expect["tables"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(root, id))
            XCTAssertEqual(answerTableCodeComponents[foundationAliases[node.component] ?? node.component], "table", id)
            let columns = try XCTUnwrap(node.props["columns"] as? [[String: Any]])
            XCTAssertEqual(columns.count, value["columns"] as? Int, id)
            XCTAssertEqual(columns.map { $0["align"] as? String }, (value["align"] as? [String])?.map { Optional($0) }, id)
            let rows = answerTableRows(node.props)
            func texts(_ section: String) -> [[String]] {
                rows.filter { $0.section == section }.map { row in
                    row.cells.map { String(answerAttributedString($0["content"] as? [Any], size: 14, weight: .regular, codeBackground: codeBackground, linkColor: linkColor).characters) }
                }
            }
            XCTAssertEqual(texts("header"), value["header"] as? [[String]], id)
            XCTAssertEqual(texts("rows"), value["rows"] as? [[String]], id)
            // `colSpans` lists the body rows.
            XCTAssertEqual(rows.filter { $0.section == "rows" }.map { $0.cells.map(answerCellSpan) }, value["colSpans"] as? [[Int]], id)
            if let rowSpans = value["rowSpans"] as? [[Int]] {
                XCTAssertEqual(rows.filter { $0.section == "rows" }.map { $0.cells.map(answerCellRowSpan) }, rowSpans, id)
            }
            // Section rows head a group of body rows; the last `footerRows` are the footer.
            XCTAssertEqual(answerTableSectionRows(node.props), value["sectionRows"] as? [Int] ?? [], id)
            XCTAssertEqual(answerTableFooterRows(node.props), value["footerRows"] as? Int ?? 0, id)
            let kinds = answerTableRowKinds(node.props)
            let sections = Set(value["sectionRows"] as? [Int] ?? [])
            let footer = value["footerRows"] as? Int ?? 0
            let header = (value["header"] as? [Any])?.count ?? 0
            let body = (value["rows"] as? [Any])?.count ?? 0
            XCTAssertEqual(kinds, Array(repeating: .header, count: header) + (0..<body).map {
                $0 >= body - footer ? .footer : sections.contains($0) ? .section : .body
            }, id)
            if let placed = value["placed"] as? [[Int]] {
                XCTAssertEqual(answerTablePlacement(node.props).map { [$0.row, $0.column, $0.rowSpan, $0.colSpan] }, placed, id)
            }
        }
    }

    func testCodeBlocksDrawTheTokensAndCopyTheFullCode() throws {
        let (root, expect) = try decoded()
        for (id, value) in try XCTUnwrap(expect["code"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(root, id))
            XCTAssertEqual(node.props["language"] as? String, value["language"] as? String, id)
            let code = try XCTUnwrap(node.props["code"] as? String)
            let tokens = try XCTUnwrap(node.props["tokens"] as? [Any])
            XCTAssertEqual(tokens.count, value["tokenCount"] as? Int, id)
            XCTAssertEqual(answerCodeRuns(code: code, tokens: tokens).map(\.text).joined(), value["text"] as? String, id)
            XCTAssertEqual(code, value["copyText"] as? String, id)
            // Tokens that do not spell the code are not trusted: the code is drawn as plain text.
            XCTAssertEqual(answerCodeRuns(code: code, tokens: Array(tokens.dropFirst())).map(\.text), [code], id)
        }
        for (id, value) in try XCTUnwrap(expect["math"] as? [String: [String: Any]]) {
            XCTAssertEqual(try XCTUnwrap(find(root, id)).props["tex"] as? String, value["tex"] as? String, id)
        }
    }

    func testALinkAfterASpanningCellIsFoundByItsCellIndex() throws {
        let link: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.com/terms"]]]
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": ["surfaceId": "s", "catalogId": "base", "components": [
            ["id": "root", "component": "LPStack_Default", "children": ["t"]],
            ["id": "t", "component": "LPTable_Default", "columns": [["align": "start"], ["align": "start"], ["align": "start"]],
             "rows": [[["content": [["text": "Wide"]], "colSpan": 2], ["content": [["text": "Terms", "action": link]]]]]],
        ]]]]
        let state = try StaticSurfaceDecoder.decodeState(artifact(messages))
        let table = try XCTUnwrap(find(try StaticSurfaceDecoder.prepare(state, preserveInteractions: true).root, "t"))
        let row = try XCTUnwrap(answerTableRows(table.props).first)
        // The cell sits at index 1 of its row but starts in layout column 2.
        var asked: [String] = []
        _ = answerAttributedString(row.cells[1]["content"] as? [Any], size: 14, weight: .regular, codeBackground: codeBackground,
                                   linkColor: linkColor, pathPrefix: answerCellContentPath(row, 1)) { asked.append($0); return false }
        XCTAssertEqual(asked, ["rows/0/1/content/0"])
        XCTAssertEqual(Set(table.actions.keys), ["rows/0/1/content/0"])
    }

    func testOnlyDefaultOpenableLinksOpenByThemselves() {
        XCTAssertNil(answerLinkURL(["url": "javascript:alert(1)"]))
        XCTAssertNil(answerLinkURL(["url": "vbscript:msgbox(1)"]))
        XCTAssertNil(answerLinkURL(["url": "data:text/html,<script>1</script>"]))
        XCTAssertNil(answerLinkURL(["url": "myapp://tickets/1"]))
        XCTAssertEqual(answerLinkURL(["url": "tel:+12025550123"])?.absoluteString, "tel:+12025550123")
        XCTAssertEqual(answerLinkURL(["url": "http://127.0.0.1:8080/a"])?.absoluteString, "http://127.0.0.1:8080/a")
        XCTAssertEqual(answerLinkURL(["url": " https://example.com/a "])?.absoluteString, "https://example.com/a")
        XCTAssertEqual(answerLinkURL(["url": "mailto:help@example.com"])?.absoluteString, "mailto:help@example.com")
        XCTAssertNil(answerLinkURL(["url": "mailto:"]))
        XCTAssertNil(answerLinkURL(["url": "tel:"]))
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    func testALinkGoesToTheHostThatTakesItAndOtherwiseOpensItself() async throws {
        let (root, _) = try decoded()
        let b11 = try XCTUnwrap(find(root, "b11"))
        let plain = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "surface.answer-blocks",
                                        interactive: true, actionSession: WidgetActionSession())
        // No Host handler: the system opens the URL.
        var opened: [URL] = []
        XCTAssertTrue(plain.activateLink(b11, actionKey: "content/1") { url, done in opened.append(url); done(true) })
        XCTAssertEqual(opened, [URL(string: "https://example.com/bill")!])
        // A Host that takes it gets the action.
        let host = PendingLinkHost()
        let hosted = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "surface.answer-blocks",
                                         interactive: true, actionSession: WidgetActionSession(), actionHandler: host)
        XCTAssertEqual(String(describing: hosted.openLink(b11, actionKey: "content/3")), String(describing: OpenURLAction.Result.handled))
        for _ in 0..<20 { await Task.yield() }
        XCTAssertTrue(hosted.actionRunning(b11, actionKey: "content/3"))
        host.finish?.resume()
    }
    #endif

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    func testAPendingLinkDoesNotBlockTheOtherLinkInTheSameParagraph() async throws {
        let (root, _) = try decoded()
        let b11 = try XCTUnwrap(find(root, "b11"))
        let host = PendingLinkHost()
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "surface.answer-blocks",
                                          interactive: true, actionSession: WidgetActionSession(), actionHandler: host)
        context.dispatchAction(b11, actionKey: "content/1")
        for _ in 0..<20 { await Task.yield() }
        XCTAssertTrue(context.actionRunning(b11, actionKey: "content/1"))
        XCTAssertFalse(context.actionBlocked(b11, actionKey: "content/3"), "帮助中心 must stay available while 账单说明 is pending")
        host.finish?.resume()
        for _ in 0..<20 { await Task.yield() }
        XCTAssertTrue(context.actionBlocked(b11, actionKey: "content/1"))
        XCTAssertFalse(context.actionBlocked(b11, actionKey: "content/3"), "帮助中心 must stay available after 账单说明 failed")
    }
    #endif

    func testTheScatterChartDrawsEveryPointOnTheAxesItNames() throws {
        let (root, expect) = try decoded()
        for (id, value) in try XCTUnwrap(expect["charts"] as? [String: [String: Any]]) {
            let node = try XCTUnwrap(find(root, id), "No block \(id)")
            XCTAssertEqual(node.component, value["component"] as? String, id)
            XCTAssertEqual((node.props["title"] as? String), value["accessibilityLabel"] as? String, "\(id) is named by its title")
            XCTAssertTrue(AtlasStaticExtension.diagnostics(node: node).isEmpty, "\(id) \(AtlasStaticExtension.diagnostics(node: node))")
            let model = try XCTUnwrap(AtlasStaticExtension.scatterModel(node), id)
            XCTAssertEqual(model.series.map(\.label), value["series"] as? [String], id)
            XCTAssertEqual(model.points.count, (value["points"] as? NSNumber)?.intValue, id)
            XCTAssertEqual(model.x.ticks, (value["xTicks"] as? [NSNumber])?.map(\.doubleValue), id)
            XCTAssertEqual(model.y.ticks, (value["yTicks"] as? [NSNumber])?.map(\.doubleValue), id)
            let table = scatterTable(model, xName: try XCTUnwrap(node.props["xAxisLabel"] as? String), unit: node.props["unit"] as? String)
            XCTAssertEqual(table.columns, value["tableColumns"] as? [String], id)
            XCTAssertEqual(table.rows.map { [$0.label] + $0.cells }, value["tableRows"] as? [[String]], id)
            #if canImport(UIKit)
            if #available(iOS 18.0, *) {
                XCTAssertNotNil(AtlasStaticExtension.builders[node.component], "\(id) is drawn, not a fallback")
            }
            #endif
        }
    }

    private func decoded() throws -> (StaticNode, [String: Any]) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
        let state = try StaticSurfaceDecoder.decodeState(artifact(messages))
        return (try StaticSurfaceDecoder.prepare(state, preserveInteractions: true).root, try XCTUnwrap(fixture["expect"] as? [String: Any]))
    }

    private func artifact(_ messages: [[String: Any]]) throws -> Data {
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(),
            "catalog": ["id": create["catalogId"] ?? NSNull()],
            "protocol": pin,
            "messages": messages,
        ] as [String: Any])
    }

    private func find(_ node: StaticNode, _ sourceId: String?) -> StaticNode? {
        if node.sourceId == sourceId { return node }
        for child in node.children { if let found = find(child, sourceId) { return found } }
        return nil
    }
}
