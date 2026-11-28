#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class PopoverSegmentedRenderTests: XCTestCase {
    private static let width: CGFloat = 390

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

    private func makeArtifactData(surfaceId: String, components: [[String: Any]], data: [String: Any] = [:]) throws -> Data {
        let create: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": components,
                "dataModel": [
                    "data": data,
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        let pin: [String: Any] = [
            "version": "v1.0",
            "schema": "agent_to_renderer",
            "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
            "media_type": "application/a2ui+json",
        ]
        let artifactObject: [String: Any] = [
            "surface_id": surfaceId,
            "revision": 1,
            "catalog": ["id": "https://littlepress.ai/catalogs/base"],
            "protocol": pin,
            "messages": [create],
        ]
        return try JSONSerialization.data(withJSONObject: artifactObject)
    }

    private func mountSurface(
        _ payload: Data,
        onInputChange: @escaping (WidgetInputChange) -> Void = { _ in }
    ) throws -> (window: UIWindow, controller: UIHostingController<AnyView>, hasScene: Bool) {
        let widget = try WidgetSurfaceDecoder.decode(payload)
        let surfaceView = StaticSurfaceView(
            surface: widget.surface,
            extensions: [:],
            images: [:],
            isDarkTheme: false,
            surfaceId: widget.surfaceId,
            onInputChange: onInputChange,
            interactive: true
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
        let bounds = CGRect(x: 0, y: 0, width: Self.width, height: 680)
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
        settle(controller, 0.8)
        return (window, controller, hasScene)
    }

    private func attachPresentedIfSceneless(_ presentedVC: UIViewController, hasScene: Bool) -> UIWindow? {
        guard !hasScene, presentedVC.view.window == nil else { return nil }
        let hostWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 280, height: 420))
        hostWindow.backgroundColor = .white
        presentedVC.view.frame = hostWindow.bounds
        hostWindow.addSubview(presentedVC.view)
        hostWindow.isHidden = false
        settle(presentedVC, 0.4)
        let compressed = presentedVC.view.systemLayoutSizeFitting(
            CGSize(width: 280, height: UIView.layoutFittingCompressedSize.height),
            withHorizontalFittingPriority: .required,
            verticalFittingPriority: .fittingSizeLevel
        )
        let preferred = presentedVC.preferredContentSize
        let resolvedHeight = preferred.height > 20 ? preferred.height : (compressed.height > 20 ? compressed.height : 380)
        let size = CGSize(
            width: max(220, min(320, preferred.width > 20 ? preferred.width : 280)),
            height: max(88, min(420, resolvedHeight))
        )
        hostWindow.frame = CGRect(origin: .zero, size: size)
        presentedVC.view.frame = hostWindow.bounds
        settle(presentedVC, 0.3)
        return hostWindow
    }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.4) {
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

    private func allViews(in root: UIView) -> [UIView] {
        var result: [UIView] = [root]
        for subview in root.subviews {
            result.append(contentsOf: allViews(in: subview))
        }
        return result
    }

    private func allAccessibilityElements(in root: UIView) -> [NSObject] {
        var seen = Set<ObjectIdentifier>()
        var found: [NSObject] = []
        func collect(_ view: UIView) {
            for element in TestAccessibility.elements(view) {
                let id = ObjectIdentifier(element)
                if seen.insert(id).inserted { found.append(element) }
            }
            for subview in view.subviews {
                collect(subview)
            }
        }
        collect(root)
        return found
    }

    private func renderImage(window: UIWindow, presentedView: UIView?, anchorBottomY: CGFloat = 330, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        return UIGraphicsImageRenderer(bounds: CGRect(origin: .zero, size: size), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            window.layer.render(in: ctx.cgContext)
            if let presentedView, presentedView.bounds.width > 0, presentedView.bounds.height > 0 {
                let rect = CGRect(
                    x: 20,
                    y: min(anchorBottomY + 8, max(20, size.height - presentedView.bounds.height - 16)),
                    width: presentedView.bounds.width,
                    height: presentedView.bounds.height
                )
                ctx.cgContext.saveGState()
                ctx.cgContext.setShadow(offset: CGSize(width: 0, height: 6), blur: 16, color: UIColor.black.withAlphaComponent(0.16).cgColor)
                let path = UIBezierPath(roundedRect: rect, cornerRadius: 12)
                UIColor.white.setFill()
                path.fill()
                ctx.cgContext.restoreGState()

                ctx.cgContext.saveGState()
                path.addClip()
                ctx.cgContext.translateBy(x: rect.minX, y: rect.minY)
                presentedView.layer.render(in: ctx.cgContext)
                ctx.cgContext.restoreGState()

                UIColor.separator.setStroke()
                path.lineWidth = 1
                path.stroke()
            }
        }
    }

    func testPopoverAndSegmentedControlsRenderCleanlyOnIOS() throws {
        let components: [[String: Any]] = [
            [
                "id": "root",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
                "children": ["heading", "seg-tabs", "seg-choice", "pop"],
            ],
            [
                "id": "heading",
                "component": "LPRichText_Default",
                "role": "heading",
                "headingLevel": 2,
                "content": [["text": "Plan options"]],
            ],
            [
                "id": "seg-tabs",
                "component": "LPTabs_Default",
                "variant": "segmented",
                "initialIndex": 1,
                "labels": ["Monthly", "Yearly"],
                "children": ["seg-p0", "seg-p1"],
            ],
            [
                "id": "seg-p0",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Pay $29 every month."]],
            ],
            [
                "id": "seg-p1",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Pay $278 once a year and save 20%."]],
            ],
            [
                "id": "seg-choice",
                "component": "LPChoiceGroup_Default",
                "fieldId": "tier",
                "label": "Support tier",
                "valuePath": "/data/tier",
                "multiple": false,
                "variant": "segmented",
                "options": ["path": "/data/tiers"],
            ],
            [
                "id": "pop",
                "component": "LPPopover_Default",
                "placement": "bottom",
                "label": "Fee breakdown",
                "closeLabel": "Dismiss",
                "triggerVariant": "outline",
                "triggerSize": "sm",
                "children": ["pop-trig", "pop-body"],
            ],
            [
                "id": "pop-trig",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "View fee details"]],
            ],
            [
                "id": "pop-body",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Origination fee: 0.5%"]],
            ],
        ]
        var changes: [WidgetInputChange] = []
        let payload = try makeArtifactData(
            surfaceId: "surface.w2-ios",
            components: components,
            data: [
                "tier": "priority",
                "tiers": [
                    ["value": "standard", "label": "Standard"],
                    ["value": "priority", "label": "Priority"],
                ],
            ]
        )
        let (window, controller, hasScene) = try mountSurface(payload) { changes.append($0) }
        defer { window.isHidden = true }

        let initialElements = TestAccessibility.elements(controller.view)
        let labels = initialElements.compactMap(\.accessibilityLabel)
        XCTAssertTrue(labels.contains("Monthly"), "\(labels)")
        XCTAssertTrue(labels.contains("Yearly"), "\(labels)")
        XCTAssertTrue(labels.contains("Pay $278 once a year and save 20%."), "\(labels)")

        // Switch segmented tab to Monthly
        let monthlyTab = try XCTUnwrap(initialElements.first { $0.accessibilityLabel == "Monthly" }, "\(labels)")
        XCTAssertTrue(monthlyTab.accessibilityActivate())
        settle(controller, 0.3)
        let afterTabLabels = TestAccessibility.elements(controller.view).compactMap(\.accessibilityLabel)
        XCTAssertTrue(afterTabLabels.contains("Pay $29 every month."), "\(afterTabLabels)")

        // Select Standard in segmented choice-group
        let standardOption = try XCTUnwrap(
            TestAccessibility.elements(controller.view).first { $0.accessibilityLabel == "Standard" },
            "\(afterTabLabels)"
        )
        XCTAssertTrue(standardOption.accessibilityActivate())
        settle(controller, 0.3)
        XCTAssertTrue(
            changes.contains { $0.valuePath == "/data/tier" && ($0.value as? String) == "standard" },
            "Expected /data/tier=standard input change, got \(changes)"
        )

        // Open popover
        let trigger = try XCTUnwrap(
            TestAccessibility.elements(controller.view).first { $0.accessibilityLabel == "View fee details" },
            "\(afterTabLabels)"
        )
        XCTAssertEqual(trigger.accessibilityValue, "Collapsed")
        XCTAssertTrue(trigger.accessibilityActivate(), "trigger button should activate in interactive surface")
        XCTAssertTrue(
            waitUntil(timeout: 3.0) { controller.presentedViewController != nil },
            "Popover did not present a view controller"
        )
        let presentedVC = try XCTUnwrap(controller.presentedViewController)
        settle(presentedVC, 0.4)
        let auxWindow = attachPresentedIfSceneless(presentedVC, hasScene: hasScene)
        defer {
            if let auxWindow {
                presentedVC.view.removeFromSuperview()
                auxWindow.isHidden = true
            }
        }
        let expandedTrigger = TestAccessibility.elements(controller.view).first { $0.accessibilityLabel == "View fee details" }
        XCTAssertEqual(expandedTrigger?.accessibilityValue, "Expanded")
        let openElements = allAccessibilityElements(in: presentedVC.view)
        let openLabels = openElements.compactMap(\.accessibilityLabel)
        XCTAssertTrue(openLabels.contains("Fee breakdown"), "\(openLabels)")
        XCTAssertTrue(openLabels.contains("Dismiss"), "\(openLabels)")
        XCTAssertTrue(openLabels.contains("Origination fee: 0.5%"), "\(openLabels)")

        let screenshotDir = ProcessInfo.processInfo.environment["TEST_RUNNER_LP_W2_SCREENSHOT_DIR"]
            ?? ProcessInfo.processInfo.environment["LP_W2_SCREENSHOT_DIR"]
        if let outDir = screenshotDir, !outDir.isEmpty {
            let dirUrl = URL(fileURLWithPath: outDir, isDirectory: true)
            try FileManager.default.createDirectory(at: dirUrl, withIntermediateDirectories: true)
            let image = renderImage(window: window, presentedView: presentedVC.view, size: CGSize(width: Self.width, height: 540))
            if let png = image.pngData() {
                try png.write(to: dirUrl.appendingPathComponent("ios-w2-popover-open.png"))
            }
        }

        // Dismiss popover and verify state transitions back to collapsed (and UIKit finishes dismissal when hosted in a scene)
        let closeButton = try XCTUnwrap(openElements.first { $0.accessibilityLabel == "Dismiss" }, "\(openLabels)")
        XCTAssertTrue(closeButton.accessibilityActivate())
        XCTAssertTrue(
            waitUntil(timeout: 3.0) {
                let value = TestAccessibility.elements(controller.view)
                    .first { $0.accessibilityLabel == "View fee details" }?.accessibilityValue
                return value == "Collapsed" && (!hasScene || controller.presentedViewController == nil)
            },
            "Popover did not finish dismissing"
        )
    }

    func testTallPopoverScrollsInternallyAndDismissesCleanlyOnIOS() throws {
        let paragraphIds = (1...12).map { "p-\($0)" }
        var components: [[String: Any]] = [
            [
                "id": "root",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
                "children": ["pop"],
            ],
            [
                "id": "pop",
                "component": "LPPopover_Default",
                "placement": "bottom",
                "label": "Terms",
                "closeLabel": "Close terms",
                "triggerVariant": "solid",
                "triggerIntent": "accent",
                "triggerSize": "sm",
                "children": ["pop-trig", "pop-stack"],
            ],
            [
                "id": "pop-trig",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Read full terms"]],
            ],
            [
                "id": "pop-stack",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "sm",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
                "children": paragraphIds,
            ],
        ]
        for idx in 1...12 {
            components.append([
                "id": "p-\(idx)",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Paragraph \(idx): Long disclosure terms and conditions that require internal scrolling inside the popover container."]],
            ])
        }

        let payload = try makeArtifactData(surfaceId: "surface.w2-ios-tall", components: components)
        let (window, controller, hasScene) = try mountSurface(payload)
        defer { window.isHidden = true }

        let trigger = try XCTUnwrap(
            TestAccessibility.elements(controller.view).first { $0.accessibilityLabel == "Read full terms" }
        )
        XCTAssertEqual(trigger.accessibilityValue, "Collapsed")
        XCTAssertTrue(trigger.accessibilityActivate())
        XCTAssertTrue(waitUntil(timeout: 3.0) { controller.presentedViewController != nil })
        let presentedVC = try XCTUnwrap(controller.presentedViewController)
        settle(presentedVC, 0.5)
        let auxWindow = attachPresentedIfSceneless(presentedVC, hasScene: hasScene)
        defer {
            if let auxWindow {
                presentedVC.view.removeFromSuperview()
                auxWindow.isHidden = true
            }
        }

        let searchRoot = presentedVC.presentationController?.containerView ?? presentedVC.view!
        let viewTreeDump = allViews(in: searchRoot).map { "\(type(of: $0)) frame=\($0.frame)" }.joined(separator: " | ")
        let scrollView = try XCTUnwrap(
            allViews(in: searchRoot).compactMap { $0 as? UIScrollView }.first,
            "Expected a UIScrollView inside the presented popover; vc=\(type(of: presentedVC)) presentedFrame=\(presentedVC.view.frame) views=[\(viewTreeDump)]"
        )
        XCTAssertLessThanOrEqual(scrollView.bounds.height, 330, "Popover scroll area should stay bounded (got \(scrollView.bounds.height))")
        XCTAssertGreaterThan(
            scrollView.contentSize.height,
            scrollView.bounds.height + 100,
            "Expected scrollable tall content (contentSize=\(scrollView.contentSize), bounds=\(scrollView.bounds))"
        )

        // Scroll to bottom and confirm offset moves, visible pixels update, and header Close stays usable
        let beforePng = renderImage(window: auxWindow ?? window, presentedView: nil, size: presentedVC.view.bounds.size).pngData()
        let maxOffsetY = max(0, scrollView.contentSize.height - scrollView.bounds.height)
        scrollView.setContentOffset(CGPoint(x: 0, y: maxOffsetY), animated: false)
        settle(presentedVC, 0.3)
        XCTAssertGreaterThan(scrollView.contentOffset.y, 100, "Expected scrollView to scroll toward bottom")
        let afterPng = renderImage(window: auxWindow ?? window, presentedView: nil, size: presentedVC.view.bounds.size).pngData()
        XCTAssertNotEqual(beforePng, afterPng, "Expected scrolling the popover body to update rendered pixels")
        let scrolledLabels = allAccessibilityElements(in: presentedVC.view).compactMap(\.accessibilityLabel)
        XCTAssertTrue(scrolledLabels.contains("Terms"), "\(scrolledLabels)")

        // Dismiss via close button and verify state transitions back to collapsed (and UIKit finishes dismissal when hosted in a scene)
        let closeBtn = try XCTUnwrap(
            allAccessibilityElements(in: presentedVC.view).first { $0.accessibilityLabel == "Close terms" },
            "\(scrolledLabels)"
        )
        XCTAssertTrue(closeBtn.accessibilityActivate())
        XCTAssertTrue(
            waitUntil(timeout: 3.0) {
                let value = TestAccessibility.elements(controller.view)
                    .first { $0.accessibilityLabel == "Read full terms" }?.accessibilityValue
                return value == "Collapsed" && (!hasScene || controller.presentedViewController == nil)
            },
            "Tall popover did not finish dismissing"
        )
    }

    func testDangerAndSolidPopoverTriggersTintBodyRichTextPixelsOnIOS() throws {
        let components: [[String: Any]] = [
            [
                "id": "root",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
                "children": ["pop-danger", "pop-solid"],
            ],
            [
                "id": "pop-danger",
                "component": "LPPopover_Default",
                "placement": "bottom",
                "label": "Danger",
                "triggerVariant": "outline",
                "triggerIntent": "danger",
                "triggerSize": "lg",
                "children": ["danger-trig", "danger-body"],
            ],
            [
                "id": "danger-trig",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Delete policy"]],
            ],
            [
                "id": "danger-body",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Removes saved records."]],
            ],
            [
                "id": "pop-solid",
                "component": "LPPopover_Default",
                "placement": "bottom",
                "label": "Confirm",
                "triggerVariant": "solid",
                "triggerIntent": "accent",
                "triggerSize": "lg",
                "children": ["solid-trig", "solid-body"],
            ],
            [
                "id": "solid-trig",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Confirm action"]],
            ],
            [
                "id": "solid-body",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [["text": "Applies selected plan."]],
            ],
        ]
        let payload = try makeArtifactData(surfaceId: "surface.w2-ios-colors", components: components)
        let (window, controller, _) = try mountSurface(payload)
        defer { window.isHidden = true }

        let elements = TestAccessibility.elements(controller.view)
        let dangerEl = try XCTUnwrap(elements.first { $0.accessibilityLabel == "Delete policy" })
        let solidEl = try XCTUnwrap(elements.first { $0.accessibilityLabel == "Confirm action" })

        let image = renderImage(window: window, presentedView: nil, size: window.bounds.size)
        guard let cgImage = image.cgImage else { return XCTFail("Failed to render trigger color image") }
        let scale = image.scale

        func sampleCounts(in screenRect: CGRect) -> (red: Int, darkGrey: Int, light: Int, coloredBg: Int) {
            let local = window.convert(screenRect, from: nil).insetBy(dx: 4, dy: 4)
            let crop = CGRect(
                x: max(0, Int(local.minX * scale)),
                y: max(0, Int(local.minY * scale)),
                width: min(cgImage.width - max(0, Int(local.minX * scale)), max(1, Int(local.width * scale))),
                height: min(cgImage.height - max(0, Int(local.minY * scale)), max(1, Int(local.height * scale)))
            )
            guard let cropped = cgImage.cropping(to: crop) else { return (0, 0, 0, 0) }
            let w = cropped.width, h = cropped.height
            var bytes = [UInt8](repeating: 0, count: w * h * 4)
            let ctx = CGContext(
                data: &bytes,
                width: w,
                height: h,
                bitsPerComponent: 8,
                bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            ctx.draw(cropped, in: CGRect(x: 0, y: 0, width: w, height: h))
            var red = 0, darkGrey = 0, light = 0, coloredBg = 0
            for i in stride(from: 0, to: bytes.count, by: 4) {
                let r = Int(bytes[i]), g = Int(bytes[i + 1]), b = Int(bytes[i + 2])
                if r >= 120 && r - g >= 35 && r - b >= 35 { red += 1 }
                if r < 110 && g < 110 && b < 110 && abs(r - g) < 15 && abs(r - b) < 15 { darkGrey += 1 }
                if r >= 220 && g >= 220 && b >= 220 { light += 1 }
                if !(r >= 245 && g >= 245 && b >= 245) { coloredBg += 1 }
            }
            return (red, darkGrey, light, coloredBg)
        }

        let dangerCounts = sampleCounts(in: dangerEl.accessibilityFrame)
        XCTAssertGreaterThan(dangerCounts.red, 20, "Expected red text pixels inside danger trigger: \(dangerCounts)")
        XCTAssertEqual(dangerCounts.darkGrey, 0, "Expected no dark grey fallback text pixels inside danger trigger: \(dangerCounts)")

        let solidCounts = sampleCounts(in: solidEl.accessibilityFrame)
        XCTAssertGreaterThan(solidCounts.light, 20, "Expected light foreground pixels inside solid accent trigger: \(solidCounts)")
        XCTAssertGreaterThan(solidCounts.coloredBg, 50, "Expected accent background pixels inside solid trigger: \(solidCounts)")
    }
}
#endif
