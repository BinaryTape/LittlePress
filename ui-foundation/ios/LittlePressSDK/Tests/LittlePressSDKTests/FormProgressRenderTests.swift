#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared LP-MDX form with `progress` (`form-progress.json`) drawn in a window: what VoiceOver
/// reaches for the progress line and the submit button, partly and fully filled and while the
/// answer streams. With `TEST_RUNNER_LP_SCREENSHOT_DIR=<dir>` the two light screenshots are written
/// there as PNGs.
@available(iOS 18.0, *)
@MainActor final class FormProgressRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    // SwiftUI builds its accessibility tree only while an assistive technology is on.
    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.6) {
        controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }

    private func signup(_ fixture: [String: Any], _ name: String) throws -> [String: Any] {
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        return try XCTUnwrap(cases.first { $0["name"] as? String == name }?["signup"] as? [String: Any])
    }

    /// Draws the form and returns its accessibility elements and a picture of it.
    private func draw(_ signup: [String: Any], answerState: String = "done", disable: String? = nil) throws -> ([NSObject], UIImage) {
        var fixture = try FormProgressConformanceTests.fixture()
        if let disable {
            var messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
            var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
            create["components"] = try XCTUnwrap(create["components"] as? [[String: Any]]).map { component in
                var component = component
                if component["id"] as? String == disable { component["disabled"] = true }
                return component
            }
            messages[0]["createSurface"] = create
            fixture["messages"] = messages
        }
        let widget = try WidgetSurfaceDecoder.decode(FormProgressConformanceTests.artifact(fixture, signup: signup, answerState: answerState))
        let view = StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                     actionSession: WidgetActionSession(), onInputChange: { _ in }, interactive: true,
                                     answerStreaming: answerState == "streaming")
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { context in controller.view.layer.render(in: context.cgContext) }
        return (TestAccessibility.elements(controller.view), image)
    }

    private func save(_ image: UIImage, _ name: String) throws {
        guard let directory = ProcessInfo.processInfo.environment["LP_SCREENSHOT_DIR"], let png = image.pngData() else { return }
        try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
    }

    private func submit(_ elements: [NSObject]) throws -> NSObject {
        try XCTUnwrap(elements.first { $0.accessibilityLabel == "Register" && $0.accessibilityTraits.contains(.button) },
                      "\(elements.map { $0.accessibilityLabel ?? "" })")
    }

    func testPartlyFilledTheSubmitIsAWorkingButtonThatSaysWhatIsLeft() throws {
        let fixture = try FormProgressConformanceTests.fixture()
        let (elements, image) = try draw(try signup(fixture, "two of five"))
        // VoiceOver reads the sentence, not the fraction drawn.
        XCTAssertTrue(elements.contains { $0.accessibilityLabel == "2 of 5 required fields done" }, "\(elements.map { $0.accessibilityLabel ?? "" })")
        let button = try submit(elements)
        XCTAssertFalse(button.accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(button.accessibilityHint, "3 required fields left")
        XCTAssertTrue(elements.contains { $0.accessibilityLabel == "I accept the terms, required" })
        // Untouched fields show no error before a submit is refused.
        XCTAssertFalse(elements.contains { ($0.accessibilityHint ?? "").contains("required.") })
        try save(image, "ios-partial")
    }

    /// A required control its author disabled is not counted, so VoiceOver does not call it required.
    func testAControlItsAuthorDisabledIsNotReadAsRequired() throws {
        let (elements, _) = try draw([:], disable: "b1.y2")
        let labels = elements.compactMap(\.accessibilityLabel)
        XCTAssertTrue(labels.contains("I accept the terms") && !labels.contains("I accept the terms, required"), "\(labels)")
        XCTAssertTrue(labels.contains("0 of 4 required fields done"), "\(labels)")
    }

    func testCompleteTheSubmitIsTheOrdinaryButton() throws {
        let fixture = try FormProgressConformanceTests.fixture()
        let (elements, image) = try draw(try signup(fixture, "complete"))
        XCTAssertTrue(elements.contains { $0.accessibilityLabel == "5 of 5 required fields done" })
        let button = try submit(elements)
        XCTAssertFalse(button.accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(button.accessibilityHint ?? "", "")
        try save(image, "ios-complete")
    }

    func testAFieldItsBoxShowsCountsWhileItShows() throws {
        let (elements, _) = try draw(["invoice": true])
        XCTAssertTrue(elements.contains { $0.accessibilityLabel == "0 of 6 required fields done" })
        XCTAssertEqual(try submit(elements).accessibilityHint, "6 required fields left")
    }

    func testWhileTheAnswerStreamsTheSubmitIsTrulyUnavailable() throws {
        let fixture = try FormProgressConformanceTests.fixture()
        let (elements, _) = try draw(try signup(fixture, "complete"), answerState: "streaming")
        let button = try submit(elements)
        XCTAssertTrue(button.accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(button.accessibilityHint ?? "", "")
        // Held only while the answer streams, a required field is still read as required.
        XCTAssertTrue(elements.contains { $0.accessibilityLabel == "I accept the terms, required" }, "\(elements.compactMap(\.accessibilityLabel))")
    }
}
#endif
