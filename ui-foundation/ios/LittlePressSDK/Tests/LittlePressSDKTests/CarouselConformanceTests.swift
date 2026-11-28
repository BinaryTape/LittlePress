#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared carousel answer (`carousel.json`, synced from `ui-foundation/surface/contracts/fixtures/renderer`)
/// drawn with the real SwiftUI renderer on the iOS Simulator. Web and Compose test the same
/// fixture; its `expect` holds the numbers and words every renderer shares.
///
/// `TestAccessibility.elements` cannot see inside a SwiftUI `ScrollView` (UIKit's public
/// accessibility API reports no children there), so what an item holds is checked through the
/// row's `UIScrollView` and the carousel's own label and value, which sit outside it.
@available(iOS 18.0, *)
@MainActor final class CarouselConformanceTests: XCTestCase {
    nonisolated static let width: CGFloat = 390

    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "carousel.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
    private func expect() throws -> [String: Any] { try XCTUnwrap(try fixture()["expect"] as? [String: Any]) }

    /// The fixture's messages as an artifact, after `edit` changes its components.
    private func artifact(_ edit: (inout [[String: Any]]) -> Void = { _ in }) throws -> Data {
        var messages = try XCTUnwrap(try fixture()["messages"] as? [[String: Any]])
        var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
        var components = try XCTUnwrap(create["components"] as? [[String: Any]])
        edit(&components)
        create["components"] = components
        messages[0]["createSurface"] = create
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(), "catalog": ["id": create["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages,
        ] as [String: Any])
    }

    @MainActor private final class Harness {
        let controller: UIHostingController<AnyView>
        let window: UIWindow
        var sent: [WidgetAction] = []
        init(bundle: Data, streaming: Bool = false, width: CGFloat = CarouselConformanceTests.width) throws {
            let widget = try WidgetSurfaceDecoder.decode(bundle)
            var record: (WidgetAction) -> Void = { _ in }
            let view = StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                         onAction: { record($0) }, onInputChange: { _ in }, interactive: true, answerStreaming: streaming)
            // A window without a screen never ends an animation: the Host turns motion off, so the
            // buttons scroll at once.
            controller = UIHostingController(rootView: AnyView(view.littlePressAppearance(reducedMotion: true)
                .frame(width: width).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
            let fitted = controller.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
            let frame = CGRect(x: 0, y: 0, width: width, height: fitted.height + 120)
            window = UIWindow(frame: frame)
            window.rootViewController = controller
            window.isHidden = false
            controller.view.frame = window.bounds
            record = { [unowned self] in self.sent.append($0) }
            settle(1.2) // The interactive entrance animation.
        }
        func settle(_ seconds: Double = 0.5) {
            controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(seconds))
            controller.view.layoutIfNeeded()
        }
        func close() { window.isHidden = true }
        func elements() -> [NSObject] { TestAccessibility.elements(controller.view) }
        /// Every accessibility container and element, so a carousel's and an item's own labels show.
        func labelled() -> [NSObject] {
            var found: [NSObject] = []
            func walk(_ object: NSObject, _ depth: Int) {
                guard depth < 64 else { return }
                if object.accessibilityLabel != nil { found.append(object) }
                if object.isAccessibilityElement { return }
                if let elements = object.accessibilityElements as? [NSObject] { elements.forEach { walk($0, depth + 1) }; return }
                let count = object.accessibilityElementCount()
                if count != NSNotFound, count > 0 {
                    for index in 0..<count { if let element = object.accessibilityElement(at: index) as? NSObject { walk(element, depth + 1) } }
                    return
                }
                (object as? UIView)?.subviews.forEach { walk($0, depth + 1) }
            }
            walk(controller.view, 0)
            return found
        }
        func named(_ label: String) -> [NSObject] { elements().filter { $0.accessibilityLabel == label } }
        /// The carousel labelled `label`: its value says which item is first in view.
        func carousel(_ label: String) -> NSObject? { labelled().first { $0.accessibilityLabel == label && !$0.isAccessibilityElement } }
        /// Each carousel's row, top to bottom.
        func rows() -> [UIScrollView] {
            func find(_ view: UIView) -> [UIScrollView] { (view as? UIScrollView).map { [$0] } ?? view.subviews.flatMap(find) }
            return find(controller.view).sorted { $0.convert($0.bounds, to: nil).minY < $1.convert($1.bounds, to: nil).minY }
        }
    }

    private func harness(_ bundle: Data, streaming: Bool = false, width: CGFloat = CarouselConformanceTests.width) throws -> Harness {
        let harness = try Harness(bundle: bundle, streaming: streaming, width: width)
        addTeardownBlock { @MainActor in harness.close() }
        return harness
    }

    func testTheSharedNumbersAndWordsAreTheOnesTheCarouselUses() throws {
        let expect = try expect()
        let gaps = try XCTUnwrap(expect["gaps"] as? [String: NSNumber]).mapValues { CGFloat($0.doubleValue) }
        XCTAssertEqual(StaticCarousel.gaps, gaps)
        XCTAssertEqual(StaticCarousel.minItemWidth, CGFloat(try XCTUnwrap(expect["minItemWidth"] as? NSNumber).doubleValue))
        XCTAssertEqual(StaticCarousel.peek, CGFloat(try XCTUnwrap(expect["peek"] as? NSNumber).doubleValue), accuracy: 1e-9)
        let copy = try XCTUnwrap(expect["copy"] as? [String: String])
        XCTAssertEqual(StaticCarousel.roleDescription, copy["carousel"])
        XCTAssertEqual(StaticCarousel.previous, copy["previous"])
        XCTAssertEqual(StaticCarousel.next, copy["next"])
        XCTAssertEqual(StaticCarousel.itemLabel(2, of: 5), copy["item"]?.replacingOccurrences(of: "{index}", with: "2").replacingOccurrences(of: "{count}", with: "5"))
        XCTAssertEqual(StaticImagePreview.open, copy["preview"])
        XCTAssertEqual(StaticImagePreview.close, copy["close"])
        XCTAssertEqual(StaticImagePreview.action, copy["action"])
        // Every shared layout case comes out as on Web and Compose, a 160 and a 120 wide row among them:
        // a card first takes the minimum width, or the whole row when it is narrower.
        for entry in try XCTUnwrap(expect["layouts"] as? [[String: Any]]) {
            func n(_ key: String) -> CGFloat { CGFloat((entry[key] as? NSNumber)?.doubleValue ?? .nan) }
            let layout = StaticCarousel.layout(width: n("width"), gap: n("gap"), visibleItems: Int(n("visibleItems")), count: Int(n("count")))
            let name = "\(n("width")) \(n("visibleItems"))/\(n("count"))"
            XCTAssertEqual(layout.perView, Int(n("perView")), name)
            XCTAssertEqual(layout.itemWidth, n("itemWidth"), accuracy: 0.01, name)
            XCTAssertEqual(layout.peeking, entry["peeking"] as? Bool, name)
        }
        XCTAssertEqual(StaticCarousel.layout(width: 160, gap: 10, visibleItems: 1, count: 3).itemWidth, 160)
        XCTAssertEqual(StaticCarousel.layout(width: 120, gap: 10, visibleItems: 1, count: 3).itemWidth, 120)
        // A tappable image is named by its alt text, else its caption, else the default.
        XCTAssertEqual(StaticImagePreview.name(alt: "The lobby", caption: "Lobby"), "The lobby")
        XCTAssertEqual(StaticImagePreview.name(alt: " ", caption: "Lobby"), "Lobby")
        XCTAssertEqual(StaticImagePreview.name(alt: "", caption: nil), StaticImagePreview.action)
        // Three side by side that all fit: nothing peeks, so nothing scrolls.
        let fit = StaticCarousel.layout(width: 720, gap: 10, visibleItems: 3, count: 3)
        XCTAssertEqual(fit.perView, 3)
        XCTAssertFalse(fit.peeking)
        // At the end of a row of two or three in view, the first of the last ones counts.
        XCTAssertEqual(StaticCarousel.index(offset: 300, maxOffset: 300, step: 314, count: 3, perView: 2), 1)
        XCTAssertEqual(StaticCarousel.index(offset: 420, maxOffset: 420, step: 220, count: 5, perView: 3), 2)
        XCTAssertEqual(StaticImagePreview.text(alt: "A room", caption: "Tap the photo"), "Tap the photo")
        XCTAssertEqual(StaticImagePreview.text(alt: "A room", caption: "  "), "A room")
    }

    /// The same cases as Web's `carouselLayout` and `carouselIndex`.
    func testItemsKeepTheNextOnePeekingAndNeverShrinkUnderTheMinimum() {
        XCTAssertEqual(StaticCarousel.layout(width: 720, gap: 10, visibleItems: 2, count: 3), .init(perView: 2, itemWidth: (720 * 0.9 - 20) / 2, peeking: true))
        XCTAssertEqual(StaticCarousel.layout(width: 343, gap: 10, visibleItems: 2, count: 3), .init(perView: 1, itemWidth: 343 * 0.9 - 10, peeking: true))
        XCTAssertEqual(StaticCarousel.layout(width: 600, gap: 10, visibleItems: 3, count: 2), .init(perView: 2, itemWidth: 295, peeking: false))
        XCTAssertEqual(StaticCarousel.layout(width: 600, gap: 10, visibleItems: 1, count: 1), .init(perView: 1, itemWidth: 600, peeking: false))
        for width in [200, 320, 480, 720, 1024] as [CGFloat] {
            for visible in 1...3 {
                let layout = StaticCarousel.layout(width: width, gap: 10, visibleItems: visible, count: 5)
                XCTAssertTrue(layout.perView == 1 || layout.itemWidth >= StaticCarousel.minItemWidth, "\(width) \(visible)")
            }
        }
        XCTAssertEqual(StaticCarousel.index(offset: 0, maxOffset: 300, step: 314, count: 3, perView: 2), 0)
        XCTAssertEqual(StaticCarousel.index(offset: 150, maxOffset: 300, step: 314, count: 3, perView: 2), 0)
        XCTAssertEqual(StaticCarousel.index(offset: 170, maxOffset: 600, step: 314, count: 3, perView: 1), 1)
        XCTAssertEqual(StaticCarousel.index(offset: 600, maxOffset: 600, step: 314, count: 3, perView: 1), 2)
        XCTAssertEqual(StaticCarousel.index(offset: 300, maxOffset: 300, step: 314, count: 3, perView: 2), 1)
        XCTAssertEqual(StaticCarousel.gap(nil), 10)
        XCTAssertEqual(StaticCarousel.gap("lg"), 24)
        XCTAssertEqual(StaticCarousel.visibleItems(NSNumber(value: 3)), 3)
        XCTAssertEqual(StaticCarousel.visibleItems(NSNumber(value: 7)), 1)
    }

    func testEachCarouselIsLabelledSaysWhereItIsAndHoldsEveryItemInOneRow() throws {
        let harness = try harness(try artifact())
        let carousels = try XCTUnwrap(try expect()["carousels"] as? [[String: Any]])
        let rows = harness.rows()
        XCTAssertEqual(rows.count, carousels.count)
        let surface = try WidgetSurfaceDecoder.decode(try artifact()).surface
        for (carousel, row) in zip(carousels, rows) {
            let label = try XCTUnwrap(carousel["label"] as? String)
            let labels = try XCTUnwrap(carousel["itemLabels"] as? [String])
            let element = try XCTUnwrap(harness.carousel(label), label)
            XCTAssertEqual(element.accessibilityValue, labels.first)
            XCTAssertEqual(element.accessibilityHint, StaticCarousel.roleDescription)
            let node = try XCTUnwrap(find(surface.root, try XCTUnwrap(carousel["id"] as? String)))
            let items = StaticCarousel.items(node)
            XCTAssertEqual(items.count, carousel["items"] as? Int)
            XCTAssertEqual(items.indices.map { StaticCarousel.itemLabel($0 + 1, of: items.count) }, labels)
            // A phone-wide column (390 less the surface's 16 on each side) fits one item and the
            // edge of the next, with every item laid out in the row.
            let gap = StaticCarousel.gap(node.props["gap"])
            let layout = StaticCarousel.layout(width: row.bounds.width, gap: gap, visibleItems: StaticCarousel.visibleItems(node.props["visibleItems"]), count: items.count)
            XCTAssertEqual(row.bounds.width, 358, accuracy: 0.5)
            XCTAssertEqual(layout.perView, 1, label)
            XCTAssertTrue(layout.peeking, label)
            XCTAssertEqual(row.contentSize.width, layout.itemWidth * CGFloat(items.count) + gap * CGFloat(items.count - 1), accuracy: 1, label)
        }
    }

    private func find(_ node: StaticNode, _ id: String) -> StaticNode? {
        if node.sourceId == id { return node }
        for child in node.children { if let found = find(child, id) { return found } }
        return nil
    }

    func testAHiddenChildIsNotAnItem() throws {
        let bundle = try artifact { components in
            if let index = components.firstIndex(where: { $0["id"] as? String == "b4.v2" }) { components[index]["visible"] = false }
        }
        let node = try XCTUnwrap(find(try WidgetSurfaceDecoder.decode(bundle).surface.root, "b4"))
        XCTAssertEqual(StaticCarousel.items(node).map(\.sourceId), ["b4.v1", "b4.v3", "b4.v4"])
        let harness = try harness(bundle)
        XCTAssertEqual(harness.carousel("Guest photos")?.accessibilityValue, "Item 1 of 3")
    }

    func testTheArrowsMoveOneItemAndStopAtTheEnds() throws {
        // Only the cards' carousel keeps its arrows, so each arrow name is one button.
        let harness = try harness(try artifact { components in
            if let index = components.firstIndex(where: { $0["id"] as? String == "b4" }) { components[index]["showArrows"] = false }
        })
        func previous() throws -> NSObject { try XCTUnwrap(harness.named(StaticCarousel.previous).first) }
        func next() throws -> NSObject { try XCTUnwrap(harness.named(StaticCarousel.next).first) }
        let carousel = "Hotels near Kyoto Station"
        XCTAssertEqual(harness.named(StaticCarousel.previous).count, 1)
        XCTAssertTrue(try previous().accessibilityTraits.contains(.button))
        XCTAssertGreaterThanOrEqual(try previous().accessibilityFrame.height, 44)
        XCTAssertTrue(try previous().accessibilityTraits.contains(.notEnabled), "nothing before the first item")
        XCTAssertFalse(try next().accessibilityTraits.contains(.notEnabled))
        let row = try XCTUnwrap(harness.rows().first)
        let step = (row.contentSize.width + 10) / 3
        XCTAssertTrue(try next().accessibilityActivate())
        harness.settle()
        XCTAssertEqual(row.contentOffset.x, step, accuracy: 1, "the row moved on by one item")
        XCTAssertEqual(harness.carousel(carousel)?.accessibilityValue, "Item 2 of 3")
        XCTAssertFalse(try previous().accessibilityTraits.contains(.notEnabled))
        XCTAssertFalse(try next().accessibilityTraits.contains(.notEnabled))
        XCTAssertTrue(try next().accessibilityActivate())
        harness.settle()
        XCTAssertEqual(harness.carousel(carousel)?.accessibilityValue, "Item 3 of 3")
        XCTAssertTrue(try next().accessibilityTraits.contains(.notEnabled), "the last card reached: the end")
        XCTAssertTrue(try previous().accessibilityActivate())
        harness.settle()
        XCTAssertEqual(harness.carousel(carousel)?.accessibilityValue, "Item 2 of 3")
        // A swipe moves the count the same way.
        row.setContentOffset(.zero, animated: false)
        harness.settle()
        XCTAssertEqual(harness.carousel(carousel)?.accessibilityValue, "Item 1 of 3")
        XCTAssertTrue(try previous().accessibilityTraits.contains(.notEnabled))
    }

    func testInAWideAnswerTheValueAndTheAnnouncementNameTheFirstCardInView() throws {
        var said: [String] = []
        let before = StaticCarouselAnnouncer.announce
        StaticCarouselAnnouncer.announce = { said.append($0) }
        addTeardownBlock { @MainActor in StaticCarouselAnnouncer.announce = before }
        let harness = try harness(try artifact { components in
            if let index = components.firstIndex(where: { $0["id"] as? String == "b4" }) { components[index]["showArrows"] = false }
        }, width: 760)
        let carousel = "Hotels near Kyoto Station"
        let next = try XCTUnwrap(harness.named(StaticCarousel.next).first)
        // Two cards side by side: one step reaches the end, where cards 2 and 3 are in view.
        XCTAssertTrue(next.accessibilityActivate())
        harness.settle()
        XCTAssertEqual(harness.carousel(carousel)?.accessibilityValue, "Item 2 of 3")
        XCTAssertEqual(said, ["Item 2 of 3"])
        XCTAssertTrue(try XCTUnwrap(harness.named(StaticCarousel.next).first).accessibilityTraits.contains(.notEnabled))
        // Already at the end, nothing moves and nothing more is said.
        _ = try XCTUnwrap(harness.named(StaticCarousel.next).first).accessibilityActivate()
        harness.settle()
        XCTAssertEqual(said, ["Item 2 of 3"])
    }

    func testWhenEveryCardFitsThereIsNoCountAndNoArrows() throws {
        let harness = try harness(try artifact { components in
            if let index = components.firstIndex(where: { $0["id"] as? String == "b2" }) { components[index]["visibleItems"] = 3 }
        }, width: 760)
        let element = try XCTUnwrap(harness.carousel("Hotels near Kyoto Station"))
        XCTAssertEqual(element.accessibilityValue ?? "", "", "nothing scrolls, so no item is first in view")
        XCTAssertEqual(element.accessibilityHint, StaticCarousel.roleDescription)
        // Only the photo carousel, which still scrolls, has arrows and a scrolling row.
        XCTAssertEqual(harness.named(StaticCarousel.previous).count, 1)
        XCTAssertEqual(harness.named(StaticCarousel.next).count, 1)
        XCTAssertEqual(harness.rows().count, 1)
        // The three cards sit side by side inside the carousel, each named by its place.
        let items = (1...3).compactMap { place in harness.labelled().first { $0.accessibilityLabel == "Item \(place) of 3" } }
        XCTAssertEqual(items.count, 3, "\(harness.labelled().map { $0.accessibilityLabel ?? "-" })")
        let frames = items.map(\.accessibilityFrame)
        XCTAssertEqual(Set(frames.map { $0.minY.rounded() }).count, 1, "one row: \(frames)")
        XCTAssertLessThanOrEqual(frames[2].maxX, element.accessibilityFrame.maxX + 1, "the third card is in view")
        XCTAssertTrue(harness.elements().contains { $0.accessibilityLabel == "Gion Corner Hotel" })
    }

    func testAnImageWithAHostEventAndNoAltTextOrCaptionIsStillNamed() throws {
        let harness = try harness(try artifact { components in
            if let index = components.firstIndex(where: { $0["id"] as? String == "b6" }) { components[index]["alt"] = "" }
        })
        let photos = harness.elements().filter { $0.accessibilityTraits.contains(.image) && $0.accessibilityTraits.contains(.button) }
        XCTAssertTrue(photos.contains { $0.accessibilityLabel == StaticImagePreview.action }, "\(photos.map { $0.accessibilityLabel ?? "-" })")
    }

    // The viewer actually closing (button and escape gesture) and focus going back to the photo
    // need a connected scene, which these tests lack: the demo app's `ImagePreviewDismissTests` checks it.

    func testWhileTheAnswerStreamsArrowsPreviewsAndTapsWait() throws {
        let harness = try harness(try artifact(), streaming: true)
        for name in [StaticCarousel.previous, StaticCarousel.next] {
            XCTAssertFalse(harness.named(name).isEmpty)
            XCTAssertTrue(harness.named(name).allSatisfy { $0.accessibilityTraits.contains(.notEnabled) }, name)
        }
        // The two photos outside the carousels: one opens the viewer, one sends a Host event.
        let photos = harness.elements().filter { $0.accessibilityTraits.contains(.image) && $0.accessibilityTraits.contains(.button) }
        XCTAssertEqual(photos.count, 2)
        XCTAssertTrue(photos.allSatisfy { $0.accessibilityTraits.contains(.notEnabled) })
        for photo in photos { _ = photo.accessibilityActivate() }
        harness.settle()
        XCTAssertTrue(harness.sent.isEmpty)
        XCTAssertNil(harness.controller.presentedViewController)
    }

    func testAnImageWithAHostEventSendsItAndAPreviewImageOpensTheViewer() throws {
        let expect = try expect()
        // In a test window UIKit completes the viewer's presentation only without animation.
        UIView.setAnimationsEnabled(false)
        addTeardownBlock { @MainActor in UIView.setAnimationsEnabled(true) }
        let harness = try harness(try artifact())
        let photos = harness.elements().filter { $0.accessibilityTraits.contains(.image) && $0.accessibilityTraits.contains(.button) }
        let previews = photos.filter { $0.accessibilityHint == StaticImagePreview.open }
        XCTAssertEqual(previews.count, 1, "the standalone photo; the others are inside the carousels' rows")
        XCTAssertTrue(try XCTUnwrap(expect["previewImages"] as? [String]).contains("b5"))
        let host = try XCTUnwrap(expect["hostEventImage"] as? [String: Any])
        let tap = try XCTUnwrap(photos.first { $0.accessibilityHint?.isEmpty ?? true })
        XCTAssertEqual(tap.accessibilityLabel, "The hotel lobby at night")
        XCTAssertTrue(tap.accessibilityActivate())
        harness.settle()
        XCTAssertEqual(harness.sent.map(\.name), [try XCTUnwrap(host["event"] as? String)])
        XCTAssertEqual(harness.sent.first?.componentId, host["id"] as? String)
        XCTAssertEqual(harness.sent.first?.payload as? [String: String], host["context"] as? [String: String])
        XCTAssertNil(harness.controller.presentedViewController, "a Host event opens no viewer")

        // The standalone photo opens the viewer, which says its caption and closes from its button.
        let standalone = try XCTUnwrap(previews.last)
        XCTAssertEqual(standalone.accessibilityLabel, "A bright room with a double bed")
        XCTAssertTrue(standalone.accessibilityActivate())
        harness.settle(1.2)
        let viewer = try XCTUnwrap(harness.controller.presentedViewController, "the viewer is presented")
        let inside = TestAccessibility.elements(viewer.view)
        XCTAssertTrue(inside.contains { $0.accessibilityLabel == "Tap the photo to see it larger." }, "\(inside.map { $0.accessibilityLabel ?? "-" })")
        let close = try XCTUnwrap(inside.first { $0.accessibilityLabel == StaticImagePreview.close })
        XCTAssertTrue(close.accessibilityTraits.contains(.button))
        XCTAssertGreaterThanOrEqual(close.accessibilityFrame.width, 44)
        // The close button and the VoiceOver escape gesture both run the viewer's close. A test
        // window has no scene, and UIKit completes no dismissal there (not even a direct
        // `dismiss`), so the viewer going away is not observable in this test.
        XCTAssertTrue(close.accessibilityActivate())
        XCTAssertTrue(TestAccessibility.elements(viewer.view).contains { $0.accessibilityPerformEscape() }, "an element takes the escape gesture")
        viewer.dismiss(animated: false)
        XCTAssertTrue(harness.sent.count == 1, "opening a preview sends the Host nothing")
    }

    /// The carousels as drawn, and the viewer open on the standalone photo. With
    /// `TEST_RUNNER_LP_SCREENSHOT_DIR=<dir>` both are written there as PNGs, and with
    /// `TEST_RUNNER_LP_SAMPLE_IMAGES_DIR=<dir>` (the website's `public/samples/images`) the photos load.
    func testTheSharedCarouselDraws() throws {
        let environment = ProcessInfo.processInfo.environment
        var images: [String: UIImage] = [:]
        if let folder = environment["LP_SAMPLE_IMAGES_DIR"],
           let files = try? FileManager.default.contentsOfDirectory(atPath: folder) {
            for file in files where file.hasSuffix(".webp") {
                images["https://littlepress.ai/samples/images/" + file] = UIImage(contentsOfFile: (folder as NSString).appendingPathComponent(file))
            }
        }
        let widget = try WidgetSurfaceDecoder.decode(try artifact())
        let view = StaticSurfaceView(surface: widget.surface, extensions: [:], images: images, isDarkTheme: false, surfaceId: widget.surfaceId,
                                     onInputChange: { _ in }, interactive: true)
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        controller.view.layoutIfNeeded()
        // Measured again once laid out: the first measure has no row width yet, so it is taller.
        let laidOut = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        window.frame.size.height = laidOut.height
        controller.view.frame = window.bounds
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        controller.view.layoutIfNeeded()
        func png(_ view: UIView) -> Data? {
            UIGraphicsImageRenderer(bounds: view.bounds).image { context in view.layer.render(in: context.cgContext) }.pngData()
        }
        let directory = environment["LP_SCREENSHOT_DIR"].map { URL(fileURLWithPath: $0) }
        XCTAssertGreaterThan(laidOut.height, 900)
        if let directory, let data = png(controller.view) { try data.write(to: directory.appendingPathComponent("ios-carousel.png")) }

        let standalone = try XCTUnwrap(TestAccessibility.elements(controller.view).last { $0.accessibilityHint == StaticImagePreview.open })
        XCTAssertTrue(standalone.accessibilityActivate())
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        XCTAssertNotNil(controller.presentedViewController, "the viewer is presented")
        // A test window does not lay out a presented controller's view, so the viewer it presents
        // (opaque, full screen) is drawn in a phone-sized window of its own.
        let url = "https://littlepress.ai/samples/images/hotel-1.webp"
        let viewer = UIHostingController(rootView: StaticImageViewer(
            alt: "A bright room with a double bed", caption: "Tap the photo to see it larger.",
            url: url, images: images.filter { $0.key == url }, loader: nil, close: {}))
        let viewerWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: 844))
        viewerWindow.rootViewController = viewer
        viewerWindow.isHidden = false
        defer { viewerWindow.isHidden = true }
        viewer.view.frame = viewerWindow.bounds
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        viewer.view.layoutIfNeeded()
        let inside = TestAccessibility.elements(viewer.view).compactMap(\.accessibilityLabel)
        // VoiceOver meets the close button first (top right), then the photo and its caption.
        XCTAssertEqual(inside, [StaticImagePreview.close, "A bright room with a double bed", "Tap the photo to see it larger."])
        if let directory, let data = png(viewer.view) { try data.write(to: directory.appendingPathComponent("ios-preview.png")) }
        controller.presentedViewController?.dismiss(animated: false)
    }

    /// A read-only preview offers no tap: photos are plain images.
    func testAReadOnlyPreviewDrawsPlainImages() throws {
        let view = StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(try artifact()))
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 40))
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        controller.view.frame = window.bounds
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        controller.view.layoutIfNeeded()
        let elements = TestAccessibility.elements(controller.view)
        XCTAssertFalse(elements.contains { $0.accessibilityTraits.contains(.image) && $0.accessibilityTraits.contains(.button) })
    }
}
#endif
