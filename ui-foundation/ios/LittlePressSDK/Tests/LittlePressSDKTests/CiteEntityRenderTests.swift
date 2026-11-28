#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class CiteEntityRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    private final class RecordingActionHandler: WidgetActionHandler {
        let acceptOpenUrl: Bool
        let acceptEntityDetail: Bool
        let acceptOpenSource: Bool
        var actions: [WidgetAction] = []

        init(acceptOpenUrl: Bool = true, acceptEntityDetail: Bool = false, acceptOpenSource: Bool = false) {
            self.acceptOpenUrl = acceptOpenUrl
            self.acceptEntityDetail = acceptEntityDetail
            self.acceptOpenSource = acceptOpenSource
        }

        func canHandle(_ action: WidgetAction) throws -> Bool {
            switch action.name {
            case "openUrl": return acceptOpenUrl
            case "openEntityDetail": return acceptEntityDetail
            case "openSource": return acceptOpenSource
            default: return false
            }
        }

        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            actions.append(invocation.action)
            return .succeeded(message: "Handled")
        }
    }

    private final class CountingImageLoader: WidgetImageLoader {
        var urls: [URL] = []
        func loadImage(url: URL, pixelSize: CGSize) async -> UIImage? {
            urls.append(url)
            return nil
        }
    }

    override func setUp() {
        super.setUp()
        TestAccessibility.automation(true)
        UIView.setAnimationsEnabled(false)
    }

    override func tearDown() {
        UIView.setAnimationsEnabled(true)
        TestAccessibility.automation(false)
        super.tearDown()
    }

    private func solidUIImage(_ color: UIColor, size: CGSize = CGSize(width: 28, height: 28)) -> UIImage {
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { ctx in
            color.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    private func makeArtifactData(answerState: String = "done", blockStreaming: Bool = false) throws -> Data {
        let sourcesPath: [String: Any] = ["path": "/answer/sources"]
        let entitiesPath: [String: Any] = ["path": "/answer/entities"]
        var paragraph: [String: Any] = [
            "id": "p1",
            "component": "LPRichText_Default",
            "role": "body",
            "content": [
                ["text": "Revenue grew 18% led by "],
                ["text": "Acme Corp", "entity": ["entityId": "e1", "entities": entitiesPath]],
                ["text": " and "],
                ["text": "Northwind Lab", "entity": ["entityId": "e2", "entities": entitiesPath]],
                ["text": ". "],
                ["text": "SEC Filing", "cite": ["sourceId": "s1", "index": 1, "sources": sourcesPath]],
                ["text": " "],
                ["text": "Market Brief", "cite": ["sourceId": "s2", "index": 2, "sources": sourcesPath]],
            ],
        ]
        if blockStreaming { paragraph["streaming"] = true }
        let create: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": "answer.cite-entity",
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root",
                        "component": "LPStack_Default",
                        "axis": "vertical",
                        "gap": "md",
                        "children": ["heading", "p1", "sources"],
                    ],
                    [
                        "id": "heading",
                        "component": "LPRichText_Default",
                        "role": "heading",
                        "content": [["text": "Q3 Revenue Summary"]],
                    ],
                    paragraph,
                    [
                        "id": "sources",
                        "component": "SourcesPanel_Default",
                        "items": sourcesPath,
                        "itemAction": ["functionCall": ["call": "openUrl", "args": [:]]],
                    ],
                ],
                "dataModel": [
                    "runtimeState": ["answerState": answerState],
                    "answer": [
                        "sources": [
                            [
                                "id": "s1",
                                "index": 1,
                                "title": "Form 10-Q Quarterly Report",
                                "url": "https://sec.example.com/10q-q3",
                                "site": "SEC Filing",
                                "faviconUrl": "https://cdn.example.com/sec-favicon.png",
                                "excerpt": "Consolidated revenue increased 18% year over year.",
                            ],
                            [
                                "id": "s2",
                                "index": 2,
                                "title": "Enterprise Cloud Benchmarks",
                                "url": "https://brief.example.com/cloud-q3",
                                "site": "Market Brief",
                            ],
                            [
                                "id": "s3",
                                "index": 3,
                                "title": "Internal Filing Memo",
                                "url": "DOC-2026-041",
                            ],
                        ],
                        "entities": [
                            "e1": [
                                "id": "e1",
                                "name": "Acme Corp",
                                "category": "Company",
                                "subtitle": "NYSE: ACME",
                                "imageUrl": "https://cdn.example.com/acme-logo.png",
                                "url": "https://acme.example.com/profile",
                                "fields": [
                                    ["label": "Revenue", "value": "$4.2B"],
                                    ["label": "Growth", "value": "+18% YoY"],
                                ],
                            ],
                            "e2": [
                                "id": "e2",
                                "name": "Northwind Lab",
                                "category": "Research Group",
                                "subtitle": "Internal Division",
                            ],
                        ],
                    ],
                ],
            ],
        ]
        let artifactObject: [String: Any] = [
            "surface_id": "answer.cite-entity",
            "revision": 1,
            "catalog": ["id": "https://littlepress.ai/catalogs/base"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": [create],
        ]
        return try JSONSerialization.data(withJSONObject: artifactObject)
    }

    private func mountSurface(
        _ payload: Data,
        handler: RecordingActionHandler? = nil,
        images: [String: UIImage] = [:],
        imageLoader: (any WidgetImageLoader)? = nil,
        interactive: Bool = true
    ) throws -> (window: UIWindow, controller: UIHostingController<AnyView>, session: WidgetActionSession, hasScene: Bool) {
        let widget = try WidgetSurfaceDecoder.decode(payload)
        let session = WidgetActionSession()
        let surfaceView = StaticSurfaceView(
            surface: widget.surface,
            extensions: [:],
            images: images,
            isDarkTheme: false,
            surfaceId: widget.surfaceId,
            actionSession: session,
            actionHandler: handler,
            onInputChange: { _ in },
            interactive: interactive,
            imageLoader: imageLoader,
            answerStreaming: widget.answerState == "streaming"
        )
        let rootView = AnyView(
            surfaceView
                .littlePressAppearance(reducedMotion: true)
                .padding(20)
                .frame(width: Self.width)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.white)
        )
        let controller = UIHostingController(rootView: rootView)
        let bounds = CGRect(x: 0, y: 0, width: Self.width, height: 700)
        let window: UIWindow
        let hasScene: Bool
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            window = UIWindow(windowScene: scene)
            window.frame = bounds
            window.backgroundColor = .white
            window.rootViewController = controller
            window.makeKeyAndVisible()
            hasScene = true
        } else {
            window = UIWindow(frame: bounds)
            window.backgroundColor = .white
            window.rootViewController = controller
            window.isHidden = false
            hasScene = false
        }
        controller.view.frame = window.bounds
        settle(controller, 0.7)
        return (window, controller, session, hasScene)
    }

    private func attachPresentedIfSceneless(_ presentedVC: UIViewController, hasScene: Bool) -> UIWindow? {
        guard !hasScene, presentedVC.view.window == nil else { return nil }
        let hostWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 290, height: 340))
        hostWindow.backgroundColor = .white
        presentedVC.view.frame = hostWindow.bounds
        hostWindow.addSubview(presentedVC.view)
        hostWindow.isHidden = false
        settle(presentedVC, 0.35)
        let compressed = presentedVC.view.systemLayoutSizeFitting(
            CGSize(width: 290, height: UIView.layoutFittingCompressedSize.height),
            withHorizontalFittingPriority: .required,
            verticalFittingPriority: .fittingSizeLevel
        )
        let preferred = presentedVC.preferredContentSize
        let resolvedHeight = (preferred.height > 20 ? preferred.height : (compressed.height > 20 ? compressed.height : 220)) + 16
        let size = CGSize(
            width: max(220, min(320, preferred.width > 20 ? preferred.width : 290)),
            height: max(108, min(380, resolvedHeight))
        )
        hostWindow.frame = CGRect(origin: .zero, size: size)
        presentedVC.view.frame = hostWindow.bounds
        settle(presentedVC, 0.25)
        return hostWindow
    }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.35) {
        controller.view.setNeedsLayout()
        controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }

    @discardableResult
    private func waitUntil(timeout: TimeInterval = 3.0, step: TimeInterval = 0.05, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.main.run(until: Date().addingTimeInterval(step))
        }
        return condition()
    }

    private func allAccessibilityElements(in root: UIView) -> [NSObject] {
        var seen = Set<ObjectIdentifier>()
        var found: [NSObject] = []
        func collect(_ view: UIView) {
            for element in TestAccessibility.elements(view) {
                let id = ObjectIdentifier(element)
                if seen.insert(id).inserted { found.append(element) }
            }
            for subview in view.subviews { collect(subview) }
        }
        collect(root)
        return found
    }

    private func customAction(named substring: String, in root: UIView) -> UIAccessibilityCustomAction? {
        for element in allAccessibilityElements(in: root) {
            for action in element.accessibilityCustomActions ?? [] {
                if action.name.contains(substring) { return action }
            }
        }
        return nil
    }

    private func element(labeled substring: String, in root: UIView) -> NSObject? {
        allAccessibilityElements(in: root).first { element in
            (element.accessibilityLabel ?? "").contains(substring)
        }
    }

    private func renderComposite(window: UIWindow, presentedView: UIView?, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        return UIGraphicsImageRenderer(bounds: CGRect(origin: .zero, size: size), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            window.layer.render(in: ctx.cgContext)
            if let presentedView, presentedView.bounds.width > 0, presentedView.bounds.height > 0 {
                let rect = CGRect(
                    x: 24,
                    y: min(176, max(24, size.height - presentedView.bounds.height - 16)),
                    width: presentedView.bounds.width,
                    height: presentedView.bounds.height
                )
                ctx.cgContext.saveGState()
                ctx.cgContext.setShadow(offset: CGSize(width: 0, height: 6), blur: 16, color: UIColor.black.withAlphaComponent(0.18).cgColor)
                UIColor.white.setFill()
                UIBezierPath(roundedRect: rect, cornerRadius: 12).fill()
                ctx.cgContext.restoreGState()
                ctx.cgContext.saveGState()
                UIBezierPath(roundedRect: rect, cornerRadius: 12).addClip()
                ctx.cgContext.translateBy(x: rect.minX, y: rect.minY)
                presentedView.layer.render(in: ctx.cgContext)
                ctx.cgContext.restoreGState()
                UIColor(white: 0.82, alpha: 1).setStroke()
                let border = UIBezierPath(roundedRect: rect, cornerRadius: 12)
                border.lineWidth = 1
                border.stroke()
            }
        }
    }

    func testCitePopoverOpenAndSourcesPanelDispatchToHost() throws {
        let payload = try makeArtifactData()
        let handler = RecordingActionHandler(acceptOpenUrl: true, acceptEntityDetail: false)
        let images: [String: UIImage] = [
            "https://cdn.example.com/sec-favicon.png": solidUIImage(.systemBlue),
            "https://cdn.example.com/acme-logo.png": solidUIImage(.systemGreen),
        ]
        let (window, controller, session, hasScene) = try mountSurface(payload, handler: handler, images: images)
        _ = (window, session)

        // Activate cite pill s1 via its VoiceOver action
        let citeAction = try XCTUnwrap(customAction(named: "SEC Filing: Form 10-Q Quarterly Report", in: controller.view))
        _ = citeAction.actionHandler?(citeAction) ?? citeAction.target?.perform(citeAction.selector, with: citeAction)
        XCTAssertTrue(waitUntil { controller.presentedViewController != nil }, "Expected cite popover to present")
        let presented = try XCTUnwrap(controller.presentedViewController)
        let popoverHost = attachPresentedIfSceneless(presented, hasScene: hasScene)
        settle(presented, 0.35)
        let popoverRoot: UIView = popoverHost ?? presented.view
        _ = waitUntil(timeout: 3.0) { !allAccessibilityElements(in: popoverRoot).isEmpty }

        let popoverLabels = allAccessibilityElements(in: popoverRoot).compactMap(\.accessibilityLabel)
        XCTAssertTrue(popoverLabels.contains { $0.contains("Consolidated revenue increased 18%") }, "Expected cite excerpt in popover (hasScene=\(hasScene), presented=\(type(of: presented)), bounds=\(presented.view.bounds), subviews=\(presented.view.subviews.count)): \(popoverLabels)")
        XCTAssertTrue(popoverLabels.contains { $0 == "Open" }, "Expected Open button in cite popover: \(popoverLabels)")

        let screenshotDir = ProcessInfo.processInfo.environment["TEST_RUNNER_LP_CITE_SCREENSHOT_DIR"]
            ?? ProcessInfo.processInfo.environment["LP_CITE_SCREENSHOT_DIR"]
        if let dir = screenshotDir, !dir.isEmpty {
            let outURL = URL(fileURLWithPath: dir).appendingPathComponent("ios-cite-entity.png")
            try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let shot = renderComposite(window: window, presentedView: presented.view, size: CGSize(width: Self.width, height: 540))
            try XCTUnwrap(shot.pngData()).write(to: outURL)
        }

        // Tap Open inside cite popover -> routes to Host openUrl
        let openButton = try XCTUnwrap(element(labeled: "Open", in: popoverRoot))
        XCTAssertTrue(openButton.accessibilityActivate())
        XCTAssertTrue(waitUntil { handler.actions.count == 1 }, "Expected Host openUrl dispatch from cite popover")
        XCTAssertEqual(handler.actions.last?.name, "openUrl")
        XCTAssertEqual(handler.actions.last?.kind, .functionCall)
        XCTAssertEqual(handler.actions.last?.payload["url"] as? String, "https://sec.example.com/10q-q3")

        // Close popover
        let closeButton = try XCTUnwrap(element(labeled: "Close", in: popoverRoot))
        XCTAssertTrue(closeButton.accessibilityActivate())
        if let popoverHost {
            presented.view.removeFromSuperview()
            popoverHost.isHidden = true
        }
        if hasScene {
            XCTAssertTrue(waitUntil { controller.presentedViewController == nil }, "Expected cite popover to dismiss")
        } else {
            settle(controller, 0.25)
        }

        // Tap SourcesPanel row 2 -> routes to Host openUrl
        let sourceRow = try XCTUnwrap(element(labeled: "Enterprise Cloud Benchmarks", in: controller.view))
        XCTAssertTrue(sourceRow.accessibilityActivate())
        XCTAssertTrue(waitUntil { handler.actions.count == 2 }, "Expected Host openUrl dispatch from SourcesPanel")
        XCTAssertEqual(handler.actions.last?.name, "openUrl")
        XCTAssertEqual(handler.actions.last?.payload["url"] as? String, "https://brief.example.com/cloud-q3")

        // Legacy reference number row (DOC-2026-041) stays readable and non-clickable
        if let legacyRow = element(labeled: "DOC-2026-041", in: controller.view) {
            _ = legacyRow.accessibilityActivate()
            settle(controller, 0.2)
        }
        XCTAssertEqual(handler.actions.count, 2, "Reference number row must not dispatch openUrl")
    }

    func testTableCellsRenderInteractiveCiteAndEntityPopovers() throws {
        let sourcesPath: [String: Any] = ["path": "/answer/sources"]
        let entitiesPath: [String: Any] = ["path": "/answer/entities"]
        let formulaLink: [String: Any] = [
            "functionCall": ["call": "openUrl", "args": ["url": "https://example.test/formula"]],
        ]
        let linkedFormula: [String: Any] = [
            "text": "$n$",
            "action": formulaLink,
            "math": ["tex": "n", "geometry": [
                "width": 0.6, "height": 0.431, "depth": 0,
                "paths": "g Math-Italic.6e 0.0 0.43",
                "glyphs": ["path": "/answer/glyphs"],
            ]],
        ]
        let create: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": "answer.table-cite",
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root",
                        "component": "LPStack_Default",
                        "axis": "vertical",
                        "gap": "md",
                        "children": ["t1"],
                    ],
                    [
                        "id": "t1",
                        "component": "LPTable_Default",
                        "columns": [["align": "start"], ["align": "start"]],
                        "header": [[["content": [["text": "Company"]]], ["content": [["text": "Source"]]]]],
                        "rows": [[
                            ["content": [["text": "Acme Corp", "entity": ["entityId": "e1", "entities": entitiesPath]]]],
                            ["content": [
                                ["text": "Formula ", "action": formulaLink],
                                linkedFormula,
                                ["text": " "],
                                ["text": "[1]", "cite": ["sourceId": "s1", "index": 1, "sources": sourcesPath]],
                            ]],
                        ]],
                    ],
                ],
                "dataModel": [
                    "runtimeState": ["answerState": "done"],
                    "answer": [
                        "glyphs": ["Math-Italic.6e": "f M 0 0 L 0.5 0 L 0.2 -0.4 Z"],
                        "sources": [[
                            "id": "s1",
                            "index": 1,
                            "title": "Form 10-Q",
                            "url": "https://sec.example.com/10q",
                            "site": "SEC",
                            "excerpt": "Table citation excerpt.",
                        ]],
                        "entities": [
                            "e1": [
                                "id": "e1",
                                "name": "Acme Corp",
                                "category": "Company",
                                "subtitle": "NYSE: ACME",
                            ],
                        ],
                    ],
                ],
            ],
        ]
        let artifactObject: [String: Any] = [
            "surface_id": "answer.table-cite",
            "revision": 1,
            "catalog": ["id": "https://littlepress.ai/catalogs/base"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": [create],
        ]
        let payload = try JSONSerialization.data(withJSONObject: artifactObject)
        let handler = RecordingActionHandler(acceptOpenUrl: true, acceptEntityDetail: false)
        let (window, controller, session, hasScene) = try mountSurface(payload, handler: handler)
        _ = (window, session)
        let cell = try XCTUnwrap(allAccessibilityElements(in: controller.view).first { element in
            element.accessibilityCustomActions?.contains { $0.name == "SEC: Form 10-Q" } == true
        })
        XCTAssertEqual(cell.accessibilityCustomActions?.map(\.name), ["Formula n", "SEC: Form 10-Q"])
        let citeAction = try XCTUnwrap(customAction(named: "SEC: Form 10-Q", in: controller.view))
        _ = citeAction.actionHandler?(citeAction) ?? citeAction.target?.perform(citeAction.selector, with: citeAction)
        XCTAssertTrue(waitUntil { controller.presentedViewController != nil }, "Expected cite popover from table cell")
        let presented = try XCTUnwrap(controller.presentedViewController)
        let host = attachPresentedIfSceneless(presented, hasScene: hasScene)
        settle(presented, 0.35)
        let root: UIView = host ?? presented.view
        _ = waitUntil(timeout: 3.0) { !allAccessibilityElements(in: root).isEmpty }
        let labels = allAccessibilityElements(in: root).compactMap(\.accessibilityLabel)
        XCTAssertTrue(labels.contains { $0.contains("Table citation excerpt.") }, "Expected table cite excerpt: \(labels)")
        if let host {
            presented.view.removeFromSuperview()
            host.isHidden = true
        }
        window.isHidden = true
    }

    func testEntityHostTakeoverAndBuiltInCardWithAndWithoutUrl() throws {
        let payload = try makeArtifactData()

        // 1. Host accepts openEntityDetail
        let hostHandler = RecordingActionHandler(acceptOpenUrl: true, acceptEntityDetail: true)
        let (w1, c1, s1, _) = try mountSurface(payload, handler: hostHandler)
        _ = (w1, s1)
        let e1HostAction = try XCTUnwrap(customAction(named: "Acme Corp", in: c1.view))
        _ = e1HostAction.actionHandler?(e1HostAction) ?? e1HostAction.target?.perform(e1HostAction.selector, with: e1HostAction)
        XCTAssertTrue(waitUntil { hostHandler.actions.count == 1 }, "Expected openEntityDetail sent to Host")
        XCTAssertEqual(hostHandler.actions.last?.name, "openEntityDetail")
        XCTAssertEqual(hostHandler.actions.last?.kind, .event)
        XCTAssertEqual(hostHandler.actions.last?.payload["entityId"] as? String, "e1")
        XCTAssertNil(c1.presentedViewController, "Built-in entity popover must not open when Host handles openEntityDetail")

        // 2. Host declines openEntityDetail -> built-in entity card for e1 (with url -> shows Open)
        let fallbackHandler = RecordingActionHandler(acceptOpenUrl: true, acceptEntityDetail: false)
        let (w2, c2, s2, hasScene2) = try mountSurface(payload, handler: fallbackHandler)
        _ = (w2, s2)
        let e1Action = try XCTUnwrap(customAction(named: "Acme Corp", in: c2.view))
        _ = e1Action.actionHandler?(e1Action) ?? e1Action.target?.perform(e1Action.selector, with: e1Action)
        XCTAssertTrue(waitUntil { c2.presentedViewController != nil }, "Expected built-in entity card for e1")
        let p1 = try XCTUnwrap(c2.presentedViewController)
        let h1 = attachPresentedIfSceneless(p1, hasScene: hasScene2)
        settle(p1, 0.3)
        let e1Labels = allAccessibilityElements(in: p1.view).compactMap(\.accessibilityLabel)
        XCTAssertTrue(e1Labels.contains { $0 == "Company" }, "Expected category in e1 card: \(e1Labels)")
        XCTAssertTrue(e1Labels.contains { $0 == "NYSE: ACME" }, "Expected subtitle in e1 card")
        XCTAssertTrue(e1Labels.contains { $0 == "$4.2B" }, "Expected field value in e1 card")
        let openE1 = try XCTUnwrap(element(labeled: "Open", in: p1.view))
        XCTAssertTrue(openE1.accessibilityActivate())
        XCTAssertTrue(waitUntil { fallbackHandler.actions.count == 1 })
        XCTAssertEqual(fallbackHandler.actions.last?.payload["url"] as? String, "https://acme.example.com/profile")

        let closeE1 = try XCTUnwrap(element(labeled: "Close", in: p1.view))
        XCTAssertTrue(closeE1.accessibilityActivate())
        if let h1 {
            p1.view.removeFromSuperview()
            h1.isHidden = true
        }
        w2.isHidden = true

        // 3. Built-in entity card for e2 (without url -> must NOT show Open)
        let (w3, c3, s3, hasScene3) = try mountSurface(payload, handler: fallbackHandler)
        _ = (w3, s3)
        let e2Action = try XCTUnwrap(customAction(named: "Northwind Lab", in: c3.view))
        _ = e2Action.actionHandler?(e2Action) ?? e2Action.target?.perform(e2Action.selector, with: e2Action)
        XCTAssertTrue(waitUntil { c3.presentedViewController != nil }, "Expected built-in entity card for e2")
        let p2 = try XCTUnwrap(c3.presentedViewController)
        let h2 = attachPresentedIfSceneless(p2, hasScene: hasScene3)
        settle(p2, 0.3)
        let e2Labels = allAccessibilityElements(in: p2.view).compactMap(\.accessibilityLabel)
        XCTAssertTrue(e2Labels.contains { $0 == "Research Group" }, "Expected e2 category: \(e2Labels)")
        XCTAssertFalse(e2Labels.contains { $0 == "Open" }, "Entity without url must not show Open button: \(e2Labels)")
        if let h2 {
            p2.view.removeFromSuperview()
            h2.isHidden = true
        }
        w3.isHidden = true
    }

    func testStreamingLockAndReplayDoNotActivateOrFetch() throws {
        let payload = try makeArtifactData(answerState: "streaming", blockStreaming: true)
        let handler = RecordingActionHandler(acceptOpenUrl: true, acceptEntityDetail: true)
        let (w1, c1, s1, _) = try mountSurface(payload, handler: handler, interactive: true)
        _ = (w1, s1)
        XCTAssertNil(customAction(named: "SEC Filing", in: c1.view), "Cite action must be inert while streaming")
        XCTAssertNil(customAction(named: "Acme Corp", in: c1.view), "Entity action must be inert while streaming")
        if let row = element(labeled: "Form 10-Q Quarterly Report", in: c1.view) {
            _ = row.accessibilityActivate()
            settle(c1, 0.2)
        }
        XCTAssertTrue(handler.actions.isEmpty, "SourcesPanel must be inert while streaming")

        // Non-interactive replay must not invoke imageLoader
        let loader = CountingImageLoader()
        let (w2, c2, s2, _) = try mountSurface(payload, handler: nil, imageLoader: loader, interactive: false)
        _ = (w2, c2, s2)
        XCTAssertTrue(loader.urls.isEmpty, "Replay must never invoke imageLoader: \(loader.urls)")
    }

    func testCodeAndFileCitationsRenderPreviewAndRouteOpenSource() throws {
        let sourcesPath: [String: Any] = ["path": "/answer/sources"]
        let create: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": "answer.code-file-cite",
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root",
                        "component": "LPStack_Default",
                        "axis": "vertical",
                        "gap": "md",
                        "children": ["p1", "sources"],
                    ],
                    [
                        "id": "p1",
                        "component": "LPRichText_Default",
                        "role": "body",
                        "content": [
                            ["text": "Token expiry is checked in "],
                            ["text": "[1]", "cite": ["sourceId": "c1", "index": 1, "sources": sourcesPath]],
                            ["text": " and "],
                            ["text": "[2]", "cite": ["sourceId": "c2", "index": 2, "sources": sourcesPath]],
                            ["text": " per "],
                            ["text": "[3]", "cite": ["sourceId": "f1", "index": 3, "sources": sourcesPath]],
                            ["text": "."],
                        ],
                    ],
                    [
                        "id": "sources",
                        "component": "SourcesPanel_Default",
                        "items": sourcesPath,
                        "itemAction": [
                            "functionCall": ["call": "openUrl", "args": ["url": ["path": "url"]]],
                        ],
                    ],
                ],
                "dataModel": [
                    "runtimeState": ["answerState": "done"],
                    "answer": [
                        "sources": [
                            [
                                "id": "c1",
                                "kind": "code",
                                "index": 1,
                                "title": "JWT expiry guard",
                                "path": "src/auth/jwt.ts",
                                "lineStart": 42,
                                "lineEnd": 43,
                                "previewStartLine": 41,
                                "preview": "export function verifyExp(exp: number) {\n  const now = Date.now();\n  return now < exp * 1000;\n}\n",
                            ],
                            [
                                "id": "c2",
                                "kind": "code",
                                "index": 2,
                                "title": "Remote helper",
                                "path": "pkg/net.go",
                                "lineStart": 90,
                                "previewStartLine": 10,
                                "preview": "func dial() error {\n  return nil\n}",
                                "url": "https://git.example/pkg/net.go#L90",
                            ],
                            [
                                "id": "f1",
                                "kind": "file",
                                "index": 3,
                                "title": "Q4 Launch Plan",
                                "fileName": "Q4-plan.pdf",
                                "path": "docs/plans/Q4-plan.pdf",
                                "excerpt": "Rollout begins in November.",
                            ],
                        ],
                    ],
                ],
            ],
        ]
        let artifactObject: [String: Any] = [
            "surface_id": "answer.code-file-cite",
            "revision": 1,
            "catalog": ["id": "https://littlepress.ai/catalogs/base"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": [create],
        ]
        let payload = try JSONSerialization.data(withJSONObject: artifactObject)

        // 1. Host accepts openSource -> c1 popover renders code preview + Open -> openSource {id: c1} ONLY; f1 row -> openSource {id: f1}
        let acceptHandler = RecordingActionHandler(acceptOpenUrl: true, acceptOpenSource: true)
        let (w1, c1, s1, hasScene1) = try mountSurface(payload, handler: acceptHandler)
        _ = (w1, s1)
        let c1Action = try XCTUnwrap(customAction(named: "src/auth/jwt.ts:42-43: JWT expiry guard", in: c1.view))
        _ = c1Action.actionHandler?(c1Action) ?? c1Action.target?.perform(c1Action.selector, with: c1Action)
        XCTAssertTrue(waitUntil { c1.presentedViewController != nil }, "Expected code cite popover")
        let p1 = try XCTUnwrap(c1.presentedViewController)
        let h1 = attachPresentedIfSceneless(p1, hasScene: hasScene1)
        settle(p1, 0.35)
        let p1Root: UIView = h1 ?? p1.view
        _ = waitUntil(timeout: 3.0) { !allAccessibilityElements(in: p1Root).isEmpty }
        let p1Labels = allAccessibilityElements(in: p1Root).compactMap(\.accessibilityLabel)
        XCTAssertTrue(p1Labels.contains { $0.contains("const now = Date.now();") }, "Expected code preview line: \(p1Labels)")
        XCTAssertTrue(p1Labels.contains { $0 == "Open" }, "Expected Open when Host accepts openSource: \(p1Labels)")

        let screenshotDir = ProcessInfo.processInfo.environment["TEST_RUNNER_LP_CITE_SCREENSHOT_DIR"]
            ?? ProcessInfo.processInfo.environment["LP_CITE_SCREENSHOT_DIR"]
        if let dir = screenshotDir, !dir.isEmpty {
            let outURL = URL(fileURLWithPath: dir).appendingPathComponent("ios-code-file-cite.png")
            try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let shot = renderComposite(window: w1, presentedView: p1.view, size: CGSize(width: Self.width, height: 560))
            try XCTUnwrap(shot.pngData()).write(to: outURL)
        }

        let openBtn = try XCTUnwrap(element(labeled: "Open", in: p1Root))
        XCTAssertTrue(openBtn.accessibilityActivate())
        XCTAssertTrue(waitUntil { acceptHandler.actions.count == 1 })
        XCTAssertEqual(acceptHandler.actions.last?.name, "openSource")
        XCTAssertEqual(acceptHandler.actions.last?.kind, .event)
        XCTAssertEqual(Array(acceptHandler.actions.last?.payload.keys ?? [:].keys), ["id"])
        XCTAssertEqual(acceptHandler.actions.last?.payload["id"] as? String, "c1")

        let closeBtn = try XCTUnwrap(element(labeled: "Close", in: p1Root))
        XCTAssertTrue(closeBtn.accessibilityActivate())
        if let h1 {
            p1.view.removeFromSuperview()
            h1.isHidden = true
        }
        settle(c1, 0.25)

        let fileRow = try XCTUnwrap(element(labeled: "Q4 Launch Plan", in: c1.view))
        XCTAssertTrue(fileRow.accessibilityActivate())
        XCTAssertTrue(waitUntil { acceptHandler.actions.count == 2 })
        XCTAssertEqual(acceptHandler.actions.last?.name, "openSource")
        XCTAssertEqual(acceptHandler.actions.last?.payload["id"] as? String, "f1")
        w1.isHidden = true

        // 2. Host declines openSource -> c1 omits Open; c2 (with url) still shows Open -> openUrl
        let declineHandler = RecordingActionHandler(acceptOpenUrl: true, acceptOpenSource: false)
        let (w2, c2, s2, hasScene2) = try mountSurface(payload, handler: declineHandler)
        _ = (w2, s2)
        let c1DeclineAction = try XCTUnwrap(customAction(named: "src/auth/jwt.ts:42-43: JWT expiry guard", in: c2.view))
        _ = c1DeclineAction.actionHandler?(c1DeclineAction) ?? c1DeclineAction.target?.perform(c1DeclineAction.selector, with: c1DeclineAction)
        XCTAssertTrue(waitUntil { c2.presentedViewController != nil })
        let p2 = try XCTUnwrap(c2.presentedViewController)
        let h2 = attachPresentedIfSceneless(p2, hasScene: hasScene2)
        settle(p2, 0.35)
        let p2Root: UIView = h2 ?? p2.view
        let p2Labels = allAccessibilityElements(in: p2Root).compactMap(\.accessibilityLabel)
        XCTAssertFalse(p2Labels.contains { $0 == "Open" }, "c1 without url must omit Open when Host declines openSource: \(p2Labels)")
        if let h2 {
            p2.view.removeFromSuperview()
            h2.isHidden = true
        }
        w2.isHidden = true
    }
}
#endif

import XCTest
@testable import LittlePressSwiftUI

final class CiteSourceLineNumberTests: XCTestCase {
    func testCodeCitationLineNumbersAcceptIntegralJsonNumbersAndRejectWrapAroundAndInvalidTypes() throws {
        let okData = Data(
            #"{"id":"exp","kind":"code","index":1.0,"title":"Exp int","path":"src/num.ts","lineStart":1.2e1,"lineEnd":1.4e1,"previewStartLine":1.1e1,"preview":"const a = 1;\n"}"#.utf8
        )
        let okObj = try XCTUnwrap(JSONSerialization.jsonObject(with: okData) as? [String: Any])
        let parsed = try XCTUnwrap(parseCiteSourceItem(okObj))
        XCTAssertEqual(parsed.lineStart, 12)
        XCTAssertEqual(parsed.lineEnd, 14)
        XCTAssertEqual(parsed.previewStartLine, 11)

        for rawLineStart in [#""12""#, "true", "12.5", "0", "1000001", "18446744073709551628"] {
            let badData = Data(
                #"{"id":"bad","kind":"code","index":1,"title":"Bad","path":"src/bad.ts","lineStart":\#(rawLineStart)}"#.utf8
            )
            let badObj = try XCTUnwrap(JSONSerialization.jsonObject(with: badData) as? [String: Any])
            XCTAssertNil(parseCiteSourceItem(badObj), "Expected rejection for lineStart=\(rawLineStart)")
        }
    }
}
