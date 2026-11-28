#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@MainActor private final class AppearanceSwitch: ObservableObject {
    @Published var appearance: Appearance
    var problems: [[AppearanceProblem]] = []
    var hostSaw: ResolvedAppearance?
    init(_ appearance: Appearance) { self.appearance = appearance }
}

/// Records what a Host screen inside the appearance reads from the environment.
@available(iOS 18.0, *)
private struct HostProbe: View {
    let model: AppearanceSwitch
    @Environment(\.littlePressAppearance) private var appearance
    var body: some View {
        Color.clear.frame(height: 1).onChange(of: appearance, initial: true) { _, value in model.hostSaw = value }
    }
}

/// An outer appearance the test switches, and an inner one that is applied only once `showInner` is set.
@MainActor private final class NestedSwitch: ObservableObject {
    @Published var outer: Appearance
    @Published var showInner = false
    let inner: Appearance
    let innerHandles: Bool
    var outerProblems: [[AppearanceProblem]] = []
    var innerProblems: [[AppearanceProblem]] = []
    var innerSaw: ResolvedAppearance?
    init(outer: Appearance, inner: Appearance, innerHandles: Bool) { self.outer = outer; self.inner = inner; self.innerHandles = innerHandles }
}

/// Records what a Host screen inside the inner appearance reads from the environment.
@available(iOS 18.0, *)
private struct InnerProbe: View {
    let model: NestedSwitch
    @Environment(\.littlePressAppearance) private var appearance
    var body: some View {
        Color.clear.frame(height: 1).onChange(of: appearance, initial: true) { _, value in model.innerSaw = value }
    }
}

@available(iOS 18.0, *)
private struct NestedHost: View {
    @ObservedObject var model: NestedSwitch
    var body: some View {
        VStack(spacing: 0) {
            if model.showInner {
                InnerProbe(model: model)
                    .littlePressAppearance(model.inner, onProblems: model.innerHandles ? { [model] in model.innerProblems.append($0) } : nil)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .littlePressAppearance(model.outer) { [model] in model.outerProblems.append($0) }
    }
}

@available(iOS 18.0, *)
private struct AppearanceHost: View {
    @ObservedObject var model: AppearanceSwitch
    let bundle: String
    var body: some View {
        VStack(spacing: 0) {
            HostProbe(model: model)
            LittlePressWidgetSurface(bundleJson: bundle, themeMode: .bundle)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .littlePressAppearance(model.appearance) { [model] in model.problems.append($0) }
    }
}

/// A Widget drawn inside `.littlePressAppearance` in a window: it paints the theme's colours, the
/// Host's own screen reads the same resolved appearance, and switching keeps the Widget's state.
@available(iOS 18.0, *)
@MainActor final class AppearanceRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    /// A stack with a heading, a button and two tabs, each tab holding one line of text.
    private static let bundle = bundle([
        ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["title", "tabs", "go"]],
        ["id": "title", "component": "LPText_Default", "role": "heading", "text": "Today"],
        ["id": "tabs", "component": "LPTabs_Default", "labels": ["First", "Second"], "initialIndex": 0, "children": ["panel_a", "panel_b"]],
        ["id": "panel_a", "component": "LPText_Default", "text": "Panel A"],
        ["id": "panel_b", "component": "LPText_Default", "text": "Panel B"],
        ["id": "go", "component": "LPButton_Default", "label": "Continue"],
    ])

    /// One `accent` button whose label is solid blocks, so the middle of the button is label colour.
    private static let accentLabel = "\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}"
    private static let accentBundle = bundle([
        ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["go"]],
        ["id": "go", "component": "LPButton_Default", "label": accentLabel, "intent": "accent"],
    ])

    private static func bundle(_ components: [[String: Any]]) -> String {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let create: [String: Any] = ["surfaceId": "appearance", "catalogId": "catalog", "components": components, "dataModel": [:] as [String: Any]]
        let data = try! JSONSerialization.data(withJSONObject: [
            "surface_id": "appearance", "catalog": ["id": "catalog"], "protocol": pin,
            "messages": [["version": "v1.0", "createSurface": create]],
        ] as [String: Any])
        return String(decoding: data, as: UTF8.self)
    }

    private func host<V: View>(_ view: V) -> (UIWindow, UIHostingController<V>) {
        let controller = UIHostingController(rootView: view)
        // No status bar inset: the Widget starts at the top of the window.
        controller.safeAreaRegions = []
        // Green behind everything, so a sample proves the surface painted its own colour.
        controller.view.backgroundColor = UIColor(red: 0, green: 0.5, blue: 0, alpha: 1)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: 700))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        settle(controller)
        return (window, controller)
    }
    private func host(_ model: AppearanceSwitch) -> (UIWindow, UIHostingController<AppearanceHost>) {
        host(AppearanceHost(model: model, bundle: Self.bundle))
    }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.6) {
        controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }

    /// The colour drawn at `point` (in points), as `#RRGGBB`.
    private func pixel(_ controller: UIViewController, at point: CGPoint) -> String {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(bounds: controller.view.bounds, format: format).image { controller.view.layer.render(in: $0.cgContext) }
        var bytes = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &bytes, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let cg = image.cgImage!
        context.draw(cg, in: CGRect(x: -point.x, y: point.y - CGFloat(cg.height) + 1, width: CGFloat(cg.width), height: CGFloat(cg.height)))
        return String(format: "#%02X%02X%02X", bytes[0], bytes[1], bytes[2])
    }

    private func labels(_ controller: UIViewController) -> [String] {
        TestAccessibility.elements(controller.view).compactMap(\.accessibilityLabel)
    }

    /// The surface's padding, left of every component and below the 1pt probe: only the surface
    /// background is drawn there.
    private let padding = CGPoint(x: 4, y: 8)

    func testWithoutAnAppearanceTheWidgetKeepsTheNeutralSurface() {
        let (window, controller) = host(VStack(spacing: 0) {
            Color.clear.frame(height: 1)
            LittlePressWidgetSurface(bundleJson: Self.bundle, themeMode: .light)
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
        defer { window.isHidden = true }
        XCTAssertEqual(pixel(controller, at: padding), "#FFFFFF")
        XCTAssertEqual(pixel(controller, at: CGPoint(x: 4, y: 690)), "#008000", "below the Widget is the window's own background")
    }

    func testAThemedWidgetDrawsTheThemesColoursAndTheHostReadsTheSameAppearance() throws {
        let model = AppearanceSwitch(Appearance(theme: ThemePresets.companion, colorMode: .light, reducedMotion: true))
        let (window, controller) = host(model)
        defer { window.isHidden = true }
        XCTAssertEqual(pixel(controller, at: padding), "#F4F1EC", "companion's light surface")
        let seen = try XCTUnwrap(model.hostSaw)
        XCTAssertEqual(seen.themeId, "companion")
        XCTAssertEqual(seen.color["surface"], "#F4F1EC")
        XCTAssertTrue(model.problems.isEmpty)

        model.appearance.colorMode = .dark
        settle(controller)
        XCTAssertEqual(pixel(controller, at: padding), "#211E1B", "companion's dark surface, redrawn in place")
        XCTAssertEqual(model.hostSaw?.dark, true)
    }

    func testSwitchingTheAppearanceKeepsTheOpenTab() throws {
        let model = AppearanceSwitch(Appearance(reducedMotion: true))
        let (window, controller) = host(model)
        defer { window.isHidden = true }
        XCTAssertTrue(labels(controller).contains("Panel A"))
        let second = try XCTUnwrap(TestAccessibility.elements(controller.view).first { $0.accessibilityLabel == "Second" })
        XCTAssertTrue(second.accessibilityActivate())
        settle(controller)
        XCTAssertTrue(labels(controller).contains("Panel B"), "the second tab is open")

        // Companion draws segmented tabs, a larger text scale and its own colours: the tab stays open.
        model.appearance = Appearance(theme: ThemePresets.companion, colorMode: .dark, textScale: 1.5, reducedMotion: true)
        settle(controller)
        XCTAssertEqual(pixel(controller, at: padding), "#211E1B")
        XCTAssertTrue(labels(controller).contains("Panel B"), "switching the appearance keeps the open tab")
        XCTAssertFalse(labels(controller).contains("Panel A"))
    }

    func testARefusedThemeIsReportedAndTheThemeInUseStays() throws {
        let model = AppearanceSwitch(Appearance(theme: ThemePresets.companion, colorMode: .light, reducedMotion: true))
        let (window, controller) = host(model)
        defer { window.isHidden = true }
        // Light text on the light page fails the contrast check.
        model.appearance.theme = ThemePresets.editorial.withColors(light: ["text": "#F4F1EC"])
        settle(controller)
        XCTAssertEqual(pixel(controller, at: padding), "#F4F1EC", "companion stays")
        XCTAssertEqual(model.hostSaw?.themeId, "companion")
        let reported = try XCTUnwrap(model.problems.last)
        XCTAssertTrue(reported.contains { $0.code == "contrast" && $0.path.hasPrefix("theme.light.color.text") }, "\(reported)")
    }

    /// Packaged presets drawn read-only with no appearance and with three Host appearances. Larger text
    /// makes the surface taller and nothing is drawn as a placeholder. With
    /// `TEST_RUNNER_LP_SCREENSHOT_DIR=<dir>` each drawing is written there as a PNG.
    func testThemedPresetsDraw() throws {
        let folder = try XCTUnwrap(Bundle.module.url(forResource: "presets", withExtension: nil, subdirectory: "Fixtures"))
        let directory = ProcessInfo.processInfo.environment["LP_SCREENSHOT_DIR"]
        let appearances: [(String, Appearance?)] = [
            ("none", nil),
            ("companion-light", Appearance(theme: ThemePresets.companion, colorMode: .light)),
            ("companion-dark-2x", Appearance(theme: ThemePresets.companion, colorMode: .dark, textScale: 2)),
            ("editorial-bold-high", Appearance(theme: ThemePresets.editorial, colorMode: .light, contrast: .high, boldText: true)),
        ]
        // Fields and tabs: the two places a theme changes the shape of a control.
        for preset in ["workshop-registration", "support-multi-issue"] {
            let surface = try WidgetSurfaceDecoder.decode(Data(contentsOf: folder.appendingPathComponent("\(preset).json"))).surface
            var heights: [String: CGFloat] = [:]
            for (name, appearance) in appearances {
                let view = Group {
                    if let appearance { StaticSurfaceView(surface: surface).littlePressAppearance(appearance) } else { StaticSurfaceView(surface: surface) }
                }
                let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)))
                controller.safeAreaRegions = []
                let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
                let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height))
                window.rootViewController = controller
                window.isHidden = false
                controller.view.frame = window.bounds
                settle(controller, 0.3)
                defer { window.isHidden = true }
                heights[name] = fitted.height
                let unavailable = labels(controller).filter { $0.contains("unavailable") || $0.hasPrefix("Unsupported component") }
                XCTAssertEqual(unavailable, [String](), "\(preset) \(name)")
                if let directory {
                    let image = UIGraphicsImageRenderer(bounds: controller.view.bounds).image { controller.view.layer.render(in: $0.cgContext) }
                    try image.pngData()?.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(preset)-\(name).png"))
                }
            }
            XCTAssertGreaterThan(heights["companion-dark-2x"]!, heights["companion-light"]!, "\(preset): text scale 2 is taller")
        }
    }

    func testAnAccentButtonDrawsItsLabelInTheThemesOnAccent() throws {
        // Companion's light onAccent is white; its page colour, which the default button's label uses, is #F4F1EC.
        let model = AppearanceSwitch(Appearance(theme: ThemePresets.companion, colorMode: .light, reducedMotion: true))
        let (window, controller) = host(AppearanceHost(model: model, bundle: Self.accentBundle))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(TestAccessibility.elements(controller.view).first { ($0.accessibilityLabel ?? "").contains(Self.accentLabel) })
        let frame = controller.view.convert(button.accessibilityFrame, from: nil)
        XCTAssertEqual(pixel(controller, at: CGPoint(x: frame.midX.rounded(.down), y: frame.midY.rounded(.down))), "#FFFFFF",
                       "the label is onAccent, not the page colour")
    }

    func testAnInnerAppearanceKeepsTheThemeTheOuterOneDrawsWithAndReportsNothing() throws {
        let model = NestedSwitch(outer: Appearance(theme: ThemePresets.companion, colorMode: .light, reducedMotion: true),
                                 inner: Appearance(textScale: 1.2), innerHandles: true)
        let (window, controller) = host(NestedHost(model: model))
        defer { window.isHidden = true }
        XCTAssertTrue(model.outerProblems.isEmpty)
        // The Host switches the outer appearance to a theme the check refuses while the inner one first appears.
        model.outer.theme = ThemePresets.companion.withColors(light: ["text": "#F4F1EC"])
        model.showInner = true
        settle(controller)
        let seen = try XCTUnwrap(model.innerSaw)
        XCTAssertEqual(seen.themeId, "companion", "the inner appearance draws with the theme the outer one kept")
        XCTAssertEqual(seen.textScale, 1.2, accuracy: 1e-9)
        XCTAssertEqual(model.innerProblems.count, 0, "\(model.innerProblems)")
        XCTAssertEqual(model.outerProblems.count, 1, "reported once, by the appearance that set it")
        let reported = try XCTUnwrap(model.outerProblems.first)
        XCTAssertTrue(reported.contains { $0.code == "contrast" && $0.path.hasPrefix("theme.light.color.text") }, "\(reported)")
    }

    func testAnInnerAppearanceWithoutOnProblemsReportsToTheOuterOne() throws {
        let model = NestedSwitch(outer: Appearance(theme: ThemePresets.companion, colorMode: .light, reducedMotion: true),
                                 inner: Appearance(theme: ThemePresets.editorial.withColors(light: ["accent": "#FFFFFF"])), innerHandles: false)
        model.showInner = true
        let (window, _) = host(NestedHost(model: model))
        defer { window.isHidden = true }
        XCTAssertEqual(model.outerProblems.count, 1, "the inner appearance's refused theme reaches the outer onProblems, as on Web")
        let reported = try XCTUnwrap(model.outerProblems.first)
        XCTAssertTrue(reported.contains { $0.code == "contrast" && $0.path.hasPrefix("theme.light.color.accent") }, "\(reported)")
    }

    func testTheSurfacePaletteComesFromTheTheme() {
        let resolved = resolveAppearance(Appearance(theme: ThemePresets.companion)).resolved
        let colors = StaticPreviewColors(dark: false, appearance: resolved)
        XCTAssertEqual(colors.surface, Color(littlePressHex: "#F4F1EC"))
        XCTAssertEqual(colors.mutedSurface, Color(littlePressHex: "#ECE7DF"))
        XCTAssertEqual(colors.accent, Color(littlePressHex: "#A94C2A"))
        XCTAssertEqual(colors.actionBackground, Color(littlePressHex: "#2A2522"), "Web's default button is ink on the page colour")
        XCTAssertEqual(colors.actionText, Color(littlePressHex: "#F4F1EC"))
        XCTAssertEqual(colors.onAccent, Color(littlePressHex: "#FFFFFF"), "an accent fill carries the theme's onAccent")
        XCTAssertEqual(StaticPreviewColors(dark: false).onAccent, StaticPreviewColors(dark: false).actionText,
                       "without an appearance the neutral palette is unchanged")
        XCTAssertEqual(colors.chip("accent").background, Color(littlePressHex: resolved.color["accentContainer"]!))
        XCTAssertEqual(colors.seriesColor(4), colors.seriesColor(0))
        // Neutral's secondary text is translucent black (#000000BB): drawn with that alpha, as Web does.
        let neutral = StaticPreviewColors(dark: false, appearance: resolveAppearance(Appearance(theme: ThemePresets.neutral)).resolved)
        XCTAssertEqual(neutral.secondaryText, Color(littlePressHex: "#000000BB"))
        XCTAssertNil(StaticPreviewColors(dark: false).seriesColor(0), "without an appearance Atlas keeps its own series")
    }
}
#endif
