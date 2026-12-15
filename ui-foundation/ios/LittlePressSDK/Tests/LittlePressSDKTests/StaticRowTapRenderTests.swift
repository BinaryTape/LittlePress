#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressContracts
@testable import LittlePressSwiftUI

/// Records every invocation; each one finishes only when the test says so.
@MainActor private final class RecordingHost: WidgetActionHandler {
    var invocations: [WidgetActionInvocation] = []
    var outcome: ActionOutcome?
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func canHandle(_ action: WidgetAction) throws -> Bool { true }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        invocations.append(invocation)
        if let outcome { return outcome }
        await withCheckedContinuation { waiting.append($0) }
        return .succeeded(message: "Done.")
    }
    func finishAll() { waiting.forEach { $0.resume() }; waiting.removeAll() }
}

/// One interactive Widget kept on screen, so the action session can change what it draws.
@available(iOS 18.0, *)
@MainActor private final class RowTapHarness {
    let session = WidgetActionSession()
    let host = RecordingHost()
    private let controller: UIHostingController<AnyView>
    private let window: UIWindow
    static let width: CGFloat = 390

    init(_ bundle: Data, preview: Bool = false) throws {
        let view: AnyView
        if preview {
            view = AnyView(StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(bundle)))
        } else {
            let widget = try WidgetSurfaceDecoder.decode(bundle)
            view = AnyView(StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                             actionSession: session, actionHandler: host, onInputChange: { _ in }, interactive: true))
        }
        // Pinned to the top, so a message appearing under a row does not move the rows above it.
        controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        // Tall enough for a failure message to appear under a row without resizing the window.
        let size = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: size.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        settle(1) // The interactive entrance animation.
        waitUntilDrawn()
    }
    /// Waits for the last text of the fixture and for every element to stop moving: SwiftUI may put
    /// the lower rows in the accessibility tree later than the upper ones.
    private func waitUntilDrawn() {
        func drawn() -> [String] { elements().map { "\($0.accessibilityLabel ?? "-") \($0.accessibilityFrame)" } }
        var before = drawn()
        runMainLoop {
            settle(0.1)
            let now = drawn()
            defer { before = now }
            return now == before && now.filter { $0.contains("Free cancellation") }.count == 2
                && now.contains { $0.hasPrefix("A card outside any list") }
        }
    }
    func close() { host.finishAll(); window.isHidden = true }

    func settle(_ seconds: Double = 0.4) {
        controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }
    /// Settles, then keeps waiting until `condition` holds.
    func settle(until condition: () -> Bool) {
        settle()
        runMainLoop { controller.view.layoutIfNeeded(); return condition() }
    }
    func shows(_ label: String) -> Bool { elements().contains { $0.accessibilityLabel == label } }
    /// What VoiceOver reaches, in order.
    func elements() -> [NSObject] { TestAccessibility.elements(controller.view) }
    func element(_ label: String, file: StaticString = #filePath, line: UInt = #line) throws -> NSObject {
        let matches = elements().filter { $0.accessibilityLabel == label }
        XCTAssertEqual(matches.count, 1, "one element named \(label)", file: file, line: line)
        return try XCTUnwrap(matches.first, "No element named \(label) in \(elements().map { $0.accessibilityLabel ?? "-" })", file: file, line: line)
    }
    func image() -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2; format.opaque = true
        // A test window has no scene, so draw the layers directly rather than through the render server.
        return UIGraphicsImageRenderer(bounds: controller.view.bounds, format: format).image { context in
            controller.view.layer.render(in: context.cgContext)
        }
    }
    func views(of type: AnyClass) -> [UIView] {
        var found: [UIView] = []
        func walk(_ view: UIView) { if view.isKind(of: type) { found.append(view) }; view.subviews.forEach(walk) }
        walk(controller.view)
        return found
    }
}

/// RGBA pixels of one region of an image, in points.
private struct Pixels: Equatable {
    let bytes: [UInt8]
    init(_ image: UIImage, _ rect: CGRect) {
        let scale = image.scale
        let pixelRect = CGRect(x: rect.minX * scale, y: rect.minY * scale, width: rect.width * scale, height: rect.height * scale).integral
        let cropped = image.cgImage!.cropping(to: pixelRect)!
        var bytes = [UInt8](repeating: 0, count: cropped.width * cropped.height * 4)
        let context = CGContext(data: &bytes, width: cropped.width, height: cropped.height, bitsPerComponent: 8, bytesPerRow: cropped.width * 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(cropped, in: CGRect(x: 0, y: 0, width: cropped.width, height: cropped.height))
        self.bytes = bytes
    }
    /// How far the region is from `background`, summed over every channel of every pixel.
    func ink(against background: [UInt8]) -> Double {
        var total = 0.0
        for index in stride(from: 0, to: bytes.count, by: 4) {
            for channel in 0..<3 { total += abs(Double(background[channel]) - Double(bytes[index + channel])) }
        }
        return total
    }
}

/// R7 drawn with the real SwiftUI renderer on the iOS Simulator
/// (`xcodebuild test -scheme LittlePress-Package`). The decisions are in `StaticRowTapTests`.
@available(iOS 18.0, *)
@MainActor final class StaticRowTapRenderTests: XCTestCase {
    private let firstFlight = "07:40 → 10:15, Nonstop · 2h 35m, $1,295, per person"
    private let secondFlight = "12:05 → 14:40, 1 stop · 4h 10m, $980, per person"
    private let firstHotel = "Hanami Machiya Inn, Free cancellation"

    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func harness(tapping: Set<String>, preview: Bool = false) throws -> RowTapHarness {
        let harness = try RowTapHarness(RowTapFixture.bundle(tapping: tapping), preview: preview)
        addTeardownBlock { @MainActor in harness.close() }
        return harness
    }
    private func pngData(tapping: Set<String>, preview: Bool) throws -> Data {
        try harness(tapping: tapping, preview: preview).image().pngData()!
    }
    private func summary(_ elements: [NSObject]) -> [String] {
        elements.map { "\($0.accessibilityLabel ?? "-") \($0.accessibilityTraits.rawValue)" }
    }

    func testATapActionOutsideTheRootOfAComposedRowChangesNothing() throws {
        for preview in [false, true] {
            XCTAssertEqual(try pngData(tapping: RowTapFixture.ignored, preview: preview), try pngData(tapping: [], preview: preview),
                           preview ? "preview" : "widget")
        }
        XCTAssertEqual(summary(try harness(tapping: RowTapFixture.ignored).elements()), summary(try harness(tapping: []).elements()))
        // A preview drops every action, so a tappable row draws as a row without one there too.
        XCTAssertEqual(try pngData(tapping: ["flight_row", "hotel_card"], preview: true), try pngData(tapping: [], preview: true))
    }

    func testATappableRowIsOneButtonNamedByItsOwnContent() throws {
        let plain = try harness(tapping: [])
        // Without a tapAction each part of the row is its own element.
        XCTAssertTrue(plain.elements().contains { $0.accessibilityLabel == "07:40 → 10:15" })
        XCTAssertFalse(plain.elements().contains { $0.accessibilityTraits.contains(.button) })

        let tappable = try harness(tapping: ["flight_row", "hotel_card"])
        for label in [firstFlight, secondFlight, firstHotel, "Casa Limone, Free cancellation"] {
            let row = try tappable.element(label)
            XCTAssertTrue(row.accessibilityTraits.contains(.button), label)
            XCTAssertFalse(row.accessibilityTraits.contains(.notEnabled), label)
            XCTAssertFalse(row.accessibilityTraits.contains(.header), "the hotel name's heading does not make the row a heading")
        }
        // The parts are not reachable on their own: the row is the only element in its area.
        for label in [firstFlight, firstHotel] {
            let frame = try tappable.element(label).accessibilityFrame
            XCTAssertEqual(tappable.elements().filter { $0.accessibilityFrame.intersects(frame.insetBy(dx: 1, dy: 1)) }.map(\.accessibilityLabel), [label])
        }
        XCTAssertEqual(tappable.elements().filter { $0.accessibilityTraits.contains(.button) }.count, 4, "nothing else became a button")
        // The row ends in a chevron: the trailing 16pt of the row hold only it, vertically centred.
        let image = tappable.image()
        let background = Array(Pixels(image, CGRect(x: 1, y: 1, width: 1, height: 1)).bytes.prefix(3))
        for label in [firstFlight, firstHotel] {
            let frame = try tappable.element(label).accessibilityFrame
            // A card keeps its chevron inside its 12pt padding.
            let trailing = frame.maxX - (label == firstHotel ? 12 : 0) - 16
            let chevron = CGRect(x: trailing, y: frame.midY - 8, width: 16, height: 16)
            XCTAssertGreaterThan(Pixels(image, chevron).ink(against: background), 0, label)
            let above = CGRect(x: trailing, y: frame.minY + 2, width: 16, height: chevron.minY - frame.minY - 2)
            let below = CGRect(x: trailing, y: chevron.maxY, width: 16, height: frame.maxY - 2 - chevron.maxY)
            XCTAssertEqual(Pixels(image, above).ink(against: background), 0, label)
            XCTAssertEqual(Pixels(image, below).ink(against: background), 0, label)
        }
    }

    func testActivatingARowSendsItsItemAndOnlyThatRowRuns() throws {
        let harness = try harness(tapping: ["flight_row"])
        let idle = harness.image()
        let idleFrame = try harness.element(secondFlight).accessibilityFrame
        // The first hotel card's name, below the flights (the card is not tappable here).
        func hotelFrame() throws -> CGRect { try XCTUnwrap(harness.elements().first { $0.accessibilityLabel == "Hanami Machiya Inn" }).accessibilityFrame }
        let hotelBefore = try hotelFrame()
        XCTAssertTrue(try harness.element(secondFlight).accessibilityActivate())
        harness.settle { !harness.host.invocations.isEmpty && harness.elements().contains { $0.accessibilityValue == "Working…" } }
        let invocation = try XCTUnwrap(harness.host.invocations.first)
        XCTAssertEqual(harness.host.invocations.count, 1)
        XCTAssertEqual(invocation.action.componentId, "flight_row")
        XCTAssertEqual(invocation.action.name, "flight_row.open")
        XCTAssertEqual(invocation.action.payload as? [String: String], ["id": "f-2"])
        XCTAssertEqual(invocation.action.metadata as? [String: String], ["handler": "host", "risk": "low"])

        // Only the tapped row is under way; it cannot be activated again until it finishes.
        let action = invocation.action
        XCTAssertTrue(harness.session.running(#"flight_row@{"id":"f-2"}"#, action))
        XCTAssertFalse(harness.session.running(#"flight_row@{"id":"f-1"}"#, action))
        XCTAssertTrue(try harness.element(secondFlight).accessibilityTraits.contains(.notEnabled))
        XCTAssertFalse(try harness.element(firstFlight).accessibilityTraits.contains(.notEnabled))
        _ = try harness.element(secondFlight).accessibilityActivate()
        harness.settle()
        XCTAssertEqual(harness.host.invocations.count, 1)

        // Running: the row is drawn at 60% and its chevron is a spinner. The other row is unchanged.
        let running = harness.image()
        let frame = try harness.element(secondFlight).accessibilityFrame
        XCTAssertEqual(frame, idleFrame, "the spinner does not move the row")
        // No "Working…" line is drawn under the row, so nothing below it moves; VoiceOver still
        // hears it as the row's value.
        XCTAssertFalse(harness.elements().contains { $0.accessibilityLabel == "Working…" })
        XCTAssertEqual(try harness.element(secondFlight).accessibilityValue, "Working…")
        XCTAssertEqual(try harness.element(firstFlight).accessibilityValue ?? "", "")
        XCTAssertEqual(try hotelFrame(), hotelBefore, "the rows below stay where they were")
        let below = CGRect(x: 0, y: frame.maxY, width: RowTapHarness.width, height: hotelBefore.minY - frame.maxY)
        XCTAssertEqual(Pixels(running, below), Pixels(idle, below), "nothing is drawn between the row and the next list")
        let background = Array(Pixels(idle, CGRect(x: 1, y: 1, width: 1, height: 1)).bytes.prefix(3))
        let content = CGRect(x: frame.minX, y: frame.minY, width: frame.width - 40, height: frame.height)
        let ratio = Pixels(running, content).ink(against: background) / Pixels(idle, content).ink(against: background)
        XCTAssertEqual(ratio, StaticComposedRows.runningOpacity, accuracy: 0.03)
        XCTAssertFalse(harness.views(of: UIActivityIndicatorView.self).isEmpty, "a spinner")
        let other = try harness.element(firstFlight).accessibilityFrame
        XCTAssertEqual(Pixels(running, other), Pixels(idle, other))

        harness.host.finishAll()
        harness.settle { harness.shows("Done.") }
        XCTAssertFalse(harness.session.running(#"flight_row@{"id":"f-2"}"#, action))
        XCTAssertTrue(harness.elements().contains { $0.accessibilityLabel == "Done." }, "the outcome is drawn as before")
        XCTAssertEqual(try harness.element(secondFlight).accessibilityValue ?? "", "")
        XCTAssertTrue(harness.views(of: UIActivityIndicatorView.self).isEmpty, "the chevron is back")
        XCTAssertFalse(try harness.element(secondFlight).accessibilityTraits.contains(.notEnabled))
    }

    func testABlockedRowIsNotActivatableAndKeepsItsLook() throws {
        let harness = try harness(tapping: ["hotel_card"])
        harness.host.outcome = .failed(code: "sold_out", message: "Sold out.", retryable: false)
        let idle = harness.image()
        let frame = try harness.element(firstHotel).accessibilityFrame
        let nextFrame = try harness.element("Casa Limone, Free cancellation").accessibilityFrame
        XCTAssertTrue(try harness.element(firstHotel).accessibilityActivate())
        harness.settle { harness.shows("Sold out.") }
        XCTAssertEqual(harness.host.invocations.count, 1)
        let action = harness.host.invocations[0].action
        XCTAssertEqual(action.payload as? [String: String], ["id": "h-1"])
        let identity = #"hotel_card@{"id":"h-1"}"#
        XCTAssertTrue(harness.session.blocked(identity, action))
        XCTAssertFalse(harness.session.running(identity, action))

        let row = try harness.element(firstHotel)
        XCTAssertTrue(row.accessibilityTraits.contains(.notEnabled))
        _ = row.accessibilityActivate()
        harness.settle()
        XCTAssertEqual(harness.host.invocations.count, 1, "not activatable while blocked")
        // Not dimmed and the chevron stays: the card is drawn exactly as before; the failure
        // message is shown under it.
        XCTAssertEqual(try harness.element(firstHotel).accessibilityFrame, frame)
        XCTAssertEqual(Pixels(harness.image(), frame), Pixels(idle, frame))
        XCTAssertTrue(harness.views(of: UIActivityIndicatorView.self).isEmpty)
        XCTAssertTrue(harness.elements().contains { $0.accessibilityLabel == "Sold out." })
        XCTAssertGreaterThan(try harness.element("Casa Limone, Free cancellation").accessibilityFrame.minY, nextFrame.minY,
                             "the failure message is drawn under the card and takes its room")
        // The other card is still a working button.
        XCTAssertFalse(try harness.element("Casa Limone, Free cancellation").accessibilityTraits.contains(.notEnabled))
    }
}
#endif
