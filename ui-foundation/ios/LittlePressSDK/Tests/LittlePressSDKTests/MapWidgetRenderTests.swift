#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
#if canImport(MapKit)
import MapKit
#endif
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class MapWidgetRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    private final class RecordingActionHandler: WidgetActionHandler {
        var actions: [WidgetAction] = []

        func canHandle(_ action: WidgetAction) throws -> Bool {
            action.name == "openUrl"
        }

        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            actions.append(invocation.action)
            return .succeeded(message: "Opened")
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

    private func fixturePlaces() -> [[String: Any]] {
        [
            [
                "id": "kyoto-station",
                "name": "Kyoto Station",
                "lat": 34.9858,
                "lng": 135.7588,
                "address": "Higashishiokoji Kamadonocho, Shimogyo Ward, Kyoto",
                "day": 1,
                "order": 1,
                "url": "https://example.com/places/kyoto-station",
            ],
            [
                "id": "fushimi-inari",
                "name": "Fushimi Inari Taisha",
                "lat": 34.9671,
                "lng": 135.7727,
                "address": "68 Fukakusa Yabunouchicho, Fushimi Ward, Kyoto",
                "day": 1,
                "order": 2,
                "url": "https://example.com/places/fushimi-inari",
            ],
            [
                "id": "kiyomizu-dera",
                "name": "Kiyomizu-dera",
                "lat": 34.9949,
                "lng": 135.785,
                "address": "1-294 Kiyomizu, Higashiyama Ward, Kyoto",
                "day": 1,
                "order": 3,
            ],
            [
                "id": "arashiyama-grove",
                "name": "Arashiyama Bamboo Grove",
                "lat": 35.0168,
                "lng": 135.6713,
                "address": "Sagaogurayama Tabuchiyamacho, Ukyo Ward, Kyoto",
                "day": 2,
                "order": 1,
                "url": "https://example.com/places/arashiyama",
            ],
            [
                "id": "kinkaku-ji",
                "name": "Kinkaku-ji",
                "lat": 35.0394,
                "lng": 135.7292,
                "address": "1 Kinkakujicho, Kita Ward, Kyoto",
                "day": 2,
                "order": 2,
            ],
        ]
    }

    private func makeBundleJson(places: [[String: Any]], answerState: String = "done") throws -> String {
        let messages: [[String: Any]] = [
            [
                "version": "v1.0",
                "createSurface": [
                    "surfaceId": "map_ios_test",
                    "catalogId": "https://littlepress.dev/catalogs/base/v1",
                    "dataModel": [
                        "runtimeState": ["answerState": answerState],
                        "data": ["places": places],
                    ],
                    "components": [
                        [
                            "id": "root",
                            "component": "LPStack_Default",
                            "axis": "vertical",
                            "gap": "md",
                            "children": ["intro", "trip-map"],
                        ],
                        [
                            "id": "intro",
                            "component": "LPRichText_Default",
                            "role": "heading",
                            "headingLevel": 2,
                            "content": [["text": "Kyoto 2-Day Itinerary"]],
                        ],
                        [
                            "id": "trip-map",
                            "component": "LPMap_Default",
                            "title": "Planned stops",
                            "caption": "Day-grouped stops with Host-supplied links where available.",
                            "connectRoute": true,
                            "places": ["path": "/data/places"],
                        ],
                    ],
                ],
            ],
        ]
        let artifact: [String: Any] = [
            "surface_id": "map_ios_test",
            "revision": 1,
            "catalog": ["id": "https://littlepress.dev/catalogs/base/v1"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": messages,
        ]
        let data = try JSONSerialization.data(withJSONObject: artifact)
        return String(decoding: data, as: UTF8.self)
    }

    private func mountSurface(
        _ bundleJson: String,
        handler: RecordingActionHandler? = nil,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false,
        height: CGFloat = 780,
        settleSeconds: Double = 0.7
    ) -> (window: UIWindow, controller: UIHostingController<AnyView>) {
        let surface = LittlePressWidgetSurface(
            bundleJson: bundleJson,
            themeMode: .light,
            actionHandler: handler,
            mapBuilder: mapBuilder,
            isOffline: isOffline
        )
        let rootView = AnyView(
            surface
                .littlePressAppearance(reducedMotion: true)
                .padding(16)
                .frame(width: Self.width)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.white)
        )
        let controller = UIHostingController(rootView: rootView)
        let bounds = CGRect(x: 0, y: 0, width: Self.width, height: height)
        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            window = UIWindow(windowScene: scene)
            window.frame = bounds
            window.backgroundColor = .white
            window.rootViewController = controller
            window.makeKeyAndVisible()
        } else {
            window = UIWindow(frame: bounds)
            window.backgroundColor = .white
            window.rootViewController = controller
            window.isHidden = false
        }
        controller.view.frame = window.bounds
        settle(controller, settleSeconds)
        return (window, controller)
    }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.4) {
        controller.view.setNeedsLayout()
        controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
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

    private func findElement(in root: UIView, label: String) -> NSObject? {
        allAccessibilityElements(in: root).first { $0.accessibilityLabel == label }
    }

    #if canImport(MapKit)
    private func findMapView(in root: UIView) -> MKMapView? {
        if let map = root as? MKMapView { return map }
        for subview in root.subviews {
            if let found = findMapView(in: subview) { return found }
        }
        return nil
    }

    private func renderMapSnapshot(
        region: MKCoordinateRegion,
        size: CGSize,
        places: [MapPlace],
        selectedId: String?
    ) -> UIImage? {
        let options = MKMapSnapshotter.Options()
        options.region = region
        options.size = size
        options.scale = 2
        options.showsBuildings = true
        let snapshotter = MKMapSnapshotter(options: options)
        var result: MKMapSnapshotter.Snapshot?
        let done = expectation(description: "MKMapSnapshotter")
        snapshotter.start { snapshot, _ in
            result = snapshot
            done.fulfill()
        }
        wait(for: [done], timeout: 10.0)
        guard let snap = result else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            snap.image.draw(at: .zero)
            let cg = ctx.cgContext
            // Draw Day 1 and Day 2 polylines matching LittlePressMapKitAdapter connectRoute.
            let groups = groupMapPlaces(places, chinese: false)
            cg.setStrokeColor(UIColor.label.withAlphaComponent(0.65).cgColor)
            cg.setLineWidth(2.5)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)
            for group in groups where group.places.count >= 2 {
                let pts = group.places.map { snap.point(for: CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lng)) }
                cg.beginPath()
                cg.move(to: pts[0])
                for pt in pts.dropFirst() { cg.addLine(to: pt) }
                cg.strokePath()
            }
            // Draw numbered circle pins matching LittlePressMapKitAdapter Annotation badges.
            for group in groups {
                for (index, place) in group.places.enumerated() {
                    let pt = snap.point(for: CLLocationCoordinate2D(latitude: place.lat, longitude: place.lng))
                    let isSelected = place.id == selectedId
                    let diameter: CGFloat = isSelected ? 28 : 24
                    let circleRect = CGRect(x: pt.x - diameter / 2, y: pt.y - diameter / 2, width: diameter, height: diameter)
                    cg.saveGState()
                    cg.setShadow(offset: CGSize(width: 0, height: 1), blur: 3, color: UIColor.black.withAlphaComponent(0.28).cgColor)
                    (isSelected ? UIColor.systemBlue : UIColor.white).setFill()
                    UIBezierPath(ovalIn: circleRect).fill()
                    cg.restoreGState()
                    (isSelected ? UIColor.white : UIColor.label).setStroke()
                    let strokePath = UIBezierPath(ovalIn: circleRect)
                    strokePath.lineWidth = 2
                    strokePath.stroke()
                    let label = "\(place.order ?? (index + 1))" as NSString
                    let attrs: [NSAttributedString.Key: Any] = [
                        .font: UIFont.systemFont(ofSize: 12, weight: .bold),
                        .foregroundColor: isSelected ? UIColor.white : UIColor.label,
                    ]
                    let textSize = label.size(withAttributes: attrs)
                    label.draw(at: CGPoint(x: pt.x - textSize.width / 2, y: pt.y - textSize.height / 2), withAttributes: attrs)
                }
            }
        }
    }
    #endif

    private func saveSnapshot(
        _ window: UIWindow,
        filename: String,
        mapPlaces: [MapPlace]? = nil,
        selectedPlaceId: String? = nil
    ) throws {
        guard let dir = ProcessInfo.processInfo.environment["LP_MAP_SCREENSHOT_DIR"], !dir.isEmpty else { return }
        let url = URL(fileURLWithPath: dir).appendingPathComponent(filename)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        #if canImport(MapKit)
        var mapOverlay: (frame: CGRect, image: UIImage)?
        if let places = mapPlaces, let mapView = findMapView(in: window), mapView.bounds.width > 10, mapView.bounds.height > 10 {
            let frameInWindow = mapView.convert(mapView.bounds, to: window)
            let region = mapView.region.span.latitudeDelta > 0.001
                ? mapView.region
                : MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 35.003, longitude: 135.728),
                    span: MKCoordinateSpan(latitudeDelta: 0.11, longitudeDelta: 0.17)
                )
            if let snapImg = renderMapSnapshot(region: region, size: frameInWindow.size, places: places, selectedId: selectedPlaceId) {
                mapOverlay = (frameInWindow, snapImg)
            }
        }
        #endif
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(window.bounds)
            window.layer.render(in: ctx.cgContext)
            #if canImport(MapKit)
            if let overlay = mapOverlay {
                ctx.cgContext.saveGState()
                UIBezierPath(roundedRect: overlay.frame, cornerRadius: 6).addClip()
                overlay.image.draw(in: overlay.frame)
                ctx.cgContext.restoreGState()
                UIColor(white: 0.78, alpha: 1).setStroke()
                let border = UIBezierPath(roundedRect: overlay.frame, cornerRadius: 6)
                border.lineWidth = 1
                border.stroke()
            }
            #endif
        }
        guard let png = image.pngData() else { return }
        try png.write(to: url)
    }

    func testDefaultListGroupsByDayRoutesOpenUrlAndCapturesScreenshot() throws {
        let handler = RecordingActionHandler()
        let json = try makeBundleJson(places: fixturePlaces())
        let (window, controller) = mountSurface(json, handler: handler, height: 700)
        defer { window.isHidden = true }

        XCTAssertNotNil(findElement(in: controller.view, label: "Day 1"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Day 2"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Kyoto Station"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Kiyomizu-dera"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Kinkaku-ji"))

        // Open appears ONLY on places with Host url (3 of 5).
        XCTAssertNotNil(findElement(in: controller.view, label: "Open Kyoto Station"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Open Fushimi Inari Taisha"))
        XCTAssertNil(findElement(in: controller.view, label: "Open Kiyomizu-dera"))
        XCTAssertNotNil(findElement(in: controller.view, label: "Open Arashiyama Bamboo Grove"))
        XCTAssertNil(findElement(in: controller.view, label: "Open Kinkaku-ji"))

        // Select Fushimi Inari Taisha and verify selection trait.
        let fushimi = try XCTUnwrap(findElement(in: controller.view, label: "Fushimi Inari Taisha"))
        _ = fushimi.accessibilityActivate()
        settle(controller, 0.3)
        let fushimiAfter = try XCTUnwrap(findElement(in: controller.view, label: "Fushimi Inari Taisha"))
        XCTAssertTrue(fushimiAfter.accessibilityTraits.contains(.selected))

        try saveSnapshot(window, filename: "ios-map-default.png")

        // Open Kyoto Station routes through Host openUrl.
        let openKyoto = try XCTUnwrap(findElement(in: controller.view, label: "Open Kyoto Station"))
        _ = openKyoto.accessibilityActivate()
        settle(controller, 0.3)
        XCTAssertEqual(handler.actions.count, 1)
        XCTAssertEqual(handler.actions.first?.name, "openUrl")
        XCTAssertEqual(handler.actions.first?.payload["url"] as? String, "https://example.com/places/kyoto-station")
    }

    func testOptInMapKitAdapterMountsAndCapturesScreenshot() throws {
        #if canImport(MapKit)
        let handler = RecordingActionHandler()
        let json = try makeBundleJson(places: fixturePlaces())
        let (window, controller) = mountSurface(
            json,
            handler: handler,
            mapBuilder: LittlePressMapKitAdapter.builder(height: 220),
            height: 920,
            settleSeconds: 2.5
        )
        defer { window.isHidden = true }

        // Select Fushimi Inari Taisha so selection highlight matches across map + list.
        let fushimi = try XCTUnwrap(findElement(in: controller.view, label: "Fushimi Inari Taisha"))
        _ = fushimi.accessibilityActivate()
        settle(controller, 1.0)

        try saveSnapshot(
            window,
            filename: "ios-map-mapkit.png",
            mapPlaces: parseMapPlaces(fixturePlaces()),
            selectedPlaceId: "fushimi-inari"
        )
        XCTAssertNotNil(findElement(in: controller.view, label: "Kyoto Station"))
        #endif
    }

    func testStreamingOfflineAndAdapterFailureFallBackToList() throws {
        let doneJson = try makeBundleJson(places: fixturePlaces(), answerState: "done")
        let streamingJson = try makeBundleJson(places: fixturePlaces(), answerState: "streaming")

        // 1. Streaming must NOT mount adapter.
        var streamingMounts = 0
        let (w1, _) = mountSurface(
            streamingJson,
            mapBuilder: { _ in
                streamingMounts += 1
                return AnyView(Text("Should not mount"))
            },
            height: 680,
            settleSeconds: 0.4
        )
        w1.isHidden = true
        XCTAssertEqual(streamingMounts, 0)

        // 2. Host-provided mapBuilder still mounts when isOffline is true; Host owns offline fallback.
        var offlineMounts = 0
        let (w2, c2) = mountSurface(
            doneJson,
            mapBuilder: { _ in
                offlineMounts += 1
                return AnyView(Text("Offline map"))
            },
            isOffline: true,
            height: 680,
            settleSeconds: 0.4
        )
        defer { w2.isHidden = true }
        XCTAssertGreaterThan(offlineMounts, 0)
        XCTAssertNotNil(findElement(in: c2.view, label: "Kyoto Station"))

        // 3. Adapter mounts when done & online, syncs selection, and falls back to list on onFail().
        var latestSelected: String?
        let (w3, c3) = mountSurface(
            doneJson,
            mapBuilder: { ctx in
                latestSelected = ctx.selectedPlaceId
                return AnyView(
                    VStack(spacing: 6) {
                        Text("Adapter mounted")
                        Button("Pick Kinkaku-ji") { ctx.onSelectPlace("kinkaku-ji") }
                        Button("Fail Map") { ctx.onFail("tile-error") }
                    }
                    .padding(8)
                )
            },
            height: 760,
            settleSeconds: 0.4
        )
        defer { w3.isHidden = true }

        XCTAssertNotNil(findElement(in: c3.view, label: "Adapter mounted"))
        let pickBtn = try XCTUnwrap(findElement(in: c3.view, label: "Pick Kinkaku-ji"))
        _ = pickBtn.accessibilityActivate()
        settle(c3, 0.3)
        XCTAssertEqual(latestSelected, "kinkaku-ji")
        XCTAssertTrue(try XCTUnwrap(findElement(in: c3.view, label: "Kinkaku-ji")).accessibilityTraits.contains(.selected))

        let failBtn = try XCTUnwrap(findElement(in: c3.view, label: "Fail Map"))
        _ = failBtn.accessibilityActivate()
        settle(c3, 0.3)
        XCTAssertNil(findElement(in: c3.view, label: "Adapter mounted"))
        XCTAssertNotNil(findElement(in: c3.view, label: "Kyoto Station"))
    }
}
#endif
