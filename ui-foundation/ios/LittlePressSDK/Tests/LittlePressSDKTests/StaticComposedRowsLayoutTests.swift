#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// Draws composed rows with the real SwiftUI renderer and measures them (iOS Simulator only:
/// `xcodebuild test -scheme LittlePressSDK-Package`). The decisions themselves are covered on
/// macOS by `StaticComposedRowsTests`.
@available(iOS 18.0, *)
@MainActor final class StaticComposedRowsLayoutTests: XCTestCase {
    private let width: CGFloat = 390
    private let longTitle = "Aurora ANC Over-Ear Headphones with a carrying case, two cables and a very long product name"

    private func bundle(_ components: [[String: Any]], _ data: [String: Any] = [:], hints: [String: Any] = [:]) throws -> Data {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        var create: [String: Any] = ["surfaceId": "test", "catalogId": "catalog", "components": components, "dataModel": ["data": data]]
        if !hints.isEmpty { create["metadata"] = ["extensions": ["littlepress": hints]] }
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": create]]
        return try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages])
    }
    private func surface(_ components: [[String: Any]], _ data: [String: Any] = [:], hints: [String: Any] = [:]) throws -> StaticSurface {
        try StaticSurfaceDecoder.decode(bundle(components, data, hints: hints))
    }
    /// The drawn height at `width`; the surface adds 16pt of padding above and below.
    private func height(_ surface: StaticSurface) -> CGFloat {
        let host = UIHostingController(rootView: StaticSurfaceView(surface: surface))
        return host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height - 32
    }
    /// Every drawn accessibility element, with its frame, at `width` (the surface pads 16pt, or
    /// 24pt with a card frame, 0 with none).
    /// `typeSize`: the Dynamic Type size to draw at.
    private func drawn(_ surface: StaticSurface, width: CGFloat, typeSize: DynamicTypeSize = .large) -> [(label: String?, frame: CGRect)] {
        drawn(AnyView(StaticSurfaceView(surface: surface)), width: width, typeSize: typeSize)
    }
    /// The same for an interactive Widget, once its entrance has finished.
    private func drawnWidget(_ bundle: Data, width: CGFloat) throws -> [(label: String?, frame: CGRect)] {
        let widget = try WidgetSurfaceDecoder.decode(bundle)
        return drawn(AnyView(StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                               actionSession: WidgetActionSession(), onInputChange: { _ in }, interactive: true)),
                     width: width, settle: 1)
    }
    private func drawn(_ view: AnyView, width: CGFloat, typeSize: DynamicTypeSize = .large, settle: Double = 0.2) -> [(label: String?, frame: CGRect)] {
        TestAccessibility.automation(true)
        defer { TestAccessibility.automation(false) }
        let host = UIHostingController(rootView: AnyView(view.environment(\.dynamicTypeSize, typeSize).frame(width: width).fixedSize(horizontal: false, vertical: true)))
        let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(settle))
        return TestAccessibility.elements(host.view).map { ($0.accessibilityLabel, $0.accessibilityFrame) }
    }
    private func frame(_ label: String, in elements: [(label: String?, frame: CGRect)], file: StaticString = #filePath, line: UInt = #line) throws -> CGRect {
        try XCTUnwrap(elements.first { $0.label == label }?.frame, "No \(label) in \(elements.map(\.label))", file: file, line: line)
    }
    private func textWidth(_ text: String, _ size: CGFloat, _ weight: UIFont.Weight) -> CGFloat {
        (text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: weight)]).width
    }

    /// The same row once as the template of a repeating stack (a composed row) and once as an
    /// ordinary static child.
    private func composedAndPlain(_ row: [String: Any], _ parts: [[String: Any]], item: [String: Any]) throws -> (StaticSurface, StaticSurface) {
        let composed = try surface([
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "row", "path": "/data/items"]],
            row,
        ] + parts, ["items": [item]])
        // Outside a template the item-relative bindings become absolute.
        func absolute(_ value: Any) -> Any {
            if let object = value as? [String: Any] {
                if object.count == 1, let path = object["path"] as? String { return ["path": "/data/items/0/\(path)"] }
                return object.mapValues(absolute)
            }
            return value
        }
        let plain = try surface([["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["row"]], row]
                                + parts.map { $0.mapValues(absolute) }, ["items": [item]])
        return (composed, plain)
    }

    func testAThumbnailIsA56PointSquareOnlyInAComposedRow() throws {
        let row: [String: Any] = ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "children": ["thumb", "name"]]
        let parts: [[String: Any]] = [
            ["id": "thumb", "component": "LPImage_Default", "source": ["path": "image"], "alt": "Headphones", "ratio": "square", "caption": "Not drawn"],
            ["id": "name", "component": "LPText_Default", "text": ["path": "name"]],
        ]
        let (composed, plain) = try composedAndPlain(row, parts, item: ["name": "Aurora", "image": "https://example.com/a.webp"])
        XCTAssertEqual(height(composed), 56, accuracy: 0.5, "no bitmap: a 56pt placeholder square, no caption")
        // Outside a composed row the image keeps its full-width square and caption.
        XCTAssertGreaterThan(height(plain), 200)
    }

    func testALongTitleWrapsBesideAStatInsteadOfPushingItOffOrSwitchingToAColumn() throws {
        let row: [String: Any] = ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "justify": "between", "wrap": false, "children": ["title", "price"]]
        let parts: [[String: Any]] = [
            ["id": "title", "component": "LPText_Default", "text": ["path": "name"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "label": "per night"],
        ]
        let (composed, plain) = try composedAndPlain(row, parts, item: ["name": longTitle, "price": "$1,295"])
        let statOnly = height(try surface([["id": "root", "component": "LPStat_Default", "value": "$1,295", "label": "per night"]]))
        let titleOnly = height(try surface([["id": "root", "component": "LPText_Default", "text": longTitle]]))
        // The ordinary row still switches to a column at this width: title above the stat.
        XCTAssertGreaterThanOrEqual(height(plain), titleOnly + statOnly)
        // The composed row keeps the stat beside the title: the title wraps in the remaining width,
        // so the row is the taller of the two, never their sum.
        let composedHeight = height(composed)
        XCTAssertLessThan(composedHeight, titleOnly + statOnly)
        XCTAssertGreaterThan(composedHeight, titleOnly, "the title wraps into more lines beside the stat")
        // With a short title the row is exactly one stat tall: its value stays on one line.
        let (short, _) = try composedAndPlain(row, parts, item: ["name": "Hanami", "price": "$1,295"])
        XCTAssertEqual(height(short), statOnly, accuracy: 0.5)
    }

    func testARowOfTextPartsWrapsToTheNextLineInsteadOfShrinking() throws {
        // "📍 Gion  ⭐ 4.6" nested in the text column of a composed row, beside nothing fixed.
        func rowHeight(_ area: String, _ rating: String) throws -> CGFloat {
            height(try surface([
                ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "row", "path": "/data/items"]],
                ["id": "row", "component": "LPStack_Default", "axis": "vertical", "children": ["meta"]],
                ["id": "meta", "component": "LPStack_Default", "axis": "horizontal", "gap": "sm", "wrap": false, "children": ["area", "rating"]],
                ["id": "area", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": ["path": "area"]],
                ["id": "rating", "component": "LPMetaRow_Default", "leadingIcon": "star", "text": ["path": "rating"]],
            ], ["items": [["area": area, "rating": rating]]]))
        }
        let line = height(try surface([["id": "root", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": "Gion"]]))
        let rating = "4.6 · 1,204 reviews · Superb"
        // Together narrower than the row: one line, though the rating is wider than half of it
        // (an equal split would have wrapped it onto a second line).
        XCTAssertEqual(try rowHeight("Gion", rating), line, accuracy: 0.5)
        // Too wide together: the rating moves to a second line, 10pt (`sm`) below, and neither
        // part is squeezed into more lines.
        XCTAssertEqual(try rowHeight("Higashiyama, a short walk from Gion-Shijo", rating), line * 2 + 10, accuracy: 0.5)
    }

    func testALongWordInTheTextColumnKeepsItsWidthAndThePriceColumnWrapsInstead() throws {
        // The live hotel card at 390: thumbnail, a text column whose area is one long word, and a
        // price-and-button column, in a card on a card-framed surface (310pt for the row).
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "card", "path": "/data/items"]],
            ["id": "card", "component": "LPCard_Default", "children": ["row"]],
            ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "center", "justify": "between", "wrap": false,
             "children": ["thumb", "info", "side"]],
            ["id": "thumb", "component": "LPImage_Default", "source": ["path": "image"], "alt": ["path": "name"]],
            ["id": "info", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "children": ["name", "area"]],
            ["id": "name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "area", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": ["path": "area"]],
            ["id": "side", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "children": ["price", "view"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "unit": "USD", "label": "per night"],
            ["id": "view", "component": "LPButton_Default", "label": "View", "intent": "ghost"],
        ]
        let item = ["name": "Kamo Riverside House", "area": "Kawaramachi", "price": "$241", "image": "https://example.com/kamo.webp"]
        let elements = drawn(try surface(components, ["items": [item]], hints: ["frame": "card"]), width: 390)
        let area = try frame("KAWARAMACHI", in: elements)
        XCTAssertGreaterThanOrEqual(area.width, textWidth("KAWARAMACHI", 13, .medium) - 0.5, "at least as wide as its longest word")
        let oneLine = try frame("GION", in: drawn(try surface([["id": "root", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": "Gion"]]), width: 390))
        XCTAssertEqual(area.height, oneLine.height, accuracy: 0.5, "one line: no break inside the word")
        // Thumbnail, text and price do not fit on one line at their minimum, so the price column
        // moved under them instead of squeezing the word.
        XCTAssertGreaterThanOrEqual(try frame("$241 USD, per night", in: elements).minY, area.maxY)
    }

    /// The hotel preset (the live "Four stays to compare"): thumbnail, a text column whose
    /// first line is the title beside the nightly price (a wrapping row), and a View button; no
    /// surface frame, so the compact card spans the whole width.
    private var hotelComponents: [[String: Any]] {
        [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "children": ["componentId": "card", "path": "/data/items"]],
            ["id": "card", "component": "LPCard_Default", "padding": "compact", "children": ["row"]],
            ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "center", "justify": "start", "wrap": false,
             "children": ["image", "column", "view"]],
            ["id": "image", "component": "LPImage_Default", "source": ["path": "image"], "alt": ["path": "name"], "ratio": "square"],
            ["id": "column", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "children": ["head", "meta", "terms"]],
            ["id": "head", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "start", "justify": "between", "wrap": true,
             "children": ["title", "price"]],
            ["id": "title", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "label": "Nightly", "unit": "USD"],
            ["id": "meta", "component": "LPStack_Default", "axis": "horizontal", "gap": "sm", "align": "center", "wrap": true, "children": ["area", "rating"]],
            ["id": "area", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": ["path": "area"]],
            ["id": "rating", "component": "LPMetaRow_Default", "leadingIcon": "star", "text": ["path": "rating"]],
            ["id": "terms", "component": "LPText_Default", "role": "caption", "text": ["path": "terms"]],
            ["id": "view", "component": "LPButton_Default", "label": "View", "intent": "ghost"],
        ]
    }
    private let glasshouse: [String: Any] = ["name": "Glasshouse Central", "price": 126, "area": "Station District", "rating": "4.5 / 5",
                                             "terms": "Free cancellation until the day before arrival", "image": "https://example.com/glass.webp"]

    func testAHotelTitleBesideItsPriceKeepsItsWordsAtANarrowWidth() throws {
        // The hotel preset 320pt wide.
        let elements = drawn(try surface(hotelComponents, ["items": [glasshouse]], hints: ["frame": "none"]), width: 320)
        let title = try frame("Glasshouse Central", in: elements)
        XCTAssertGreaterThanOrEqual(title.width, textWidth("Glasshouse", 18, .medium) - 0.5, "\"Glasshouse\" is not broken")
        // The title wraps between its words and the price moves to the next line under it.
        XCTAssertGreaterThanOrEqual(try frame("126 USD, Nightly", in: elements).minY, title.maxY)
    }

    func testATitleRowStatIsOneLineAtTheTitlesSizeBesideTheTitle() throws {
        // R8: a name and its nightly price that fit on one line at 390 share it: the price is as
        // tall as the name and ends the row, value at the heading size, unit at body size, then
        // the label at caption size 6pt on.
        let row: [String: Any] = ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "start",
                                  "justify": "between", "wrap": true, "children": ["name", "price"]]
        let parts: [[String: Any]] = [
            ["id": "name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "unit": "USD", "label": "Nightly"],
        ]
        let (composed, plain) = try composedAndPlain(row, parts, item: ["name": "Glasshouse Central", "price": 126])
        let elements = drawn(composed, width: width)
        let name = try frame("Glasshouse Central", in: elements)
        let price = try frame("126 USD, Nightly", in: elements)
        XCTAssertEqual(price.minY, name.minY, accuracy: 0.5, "on the name's line")
        XCTAssertEqual(price.height, name.height, accuracy: 0.5, "one line, as tall as the name")
        XCTAssertEqual(price.maxX, width - 16, accuracy: 0.5, "at the end of the row (`justify: between`)")
        let line = ceil(textWidth("126", 18, .medium) + textWidth(" USD", 15, .regular)) + 6 + ceil(textWidth("Nightly", 13, .regular))
        XCTAssertEqual(price.width, line, accuracy: 1.5)
        // The same row outside a composed row keeps the display number over its label.
        let plainPrice = try frame("126 USD, Nightly", in: drawn(plain, width: width))
        XCTAssertGreaterThan(plainPrice.height, name.height * 2)

        // In the hotel preset at 390 the name and the price do not fit side by side: the price
        // moves under the name, still on one line of the name's height.
        let hotel = drawn(try surface(hotelComponents, ["items": [glasshouse]], hints: ["frame": "none"]), width: width)
        let hotelName = try frame("Glasshouse Central", in: hotel)
        let hotelPrice = try frame("126 USD, Nightly", in: hotel)
        XCTAssertGreaterThanOrEqual(hotelPrice.minY, hotelName.maxY)
        XCTAssertEqual(hotelPrice.height, hotelName.height, accuracy: 0.5)
        XCTAssertEqual(hotelPrice.width, line, accuracy: 1.5)
    }

    func testAStatUnitThatIsASignFollowsTheValueWithoutASpace() throws {
        // "45%", never "45 %"; every other unit after one space. Beside a title and on its own.
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["list", "done", "weight"]],
            ["id": "list", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "row", "path": "/data/items"]],
            ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "wrap": true, "children": ["name", "share"]],
            ["id": "name", "component": "LPText_Default", "role": "title", "text": ["path": "name"]],
            ["id": "share", "component": "LPStat_Default", "value": ["path": "share"], "unit": "%", "label": "of tickets"],
            ["id": "done", "component": "LPStat_Default", "value": "45", "unit": "%", "label": "Done"],
            ["id": "weight", "component": "LPStat_Default", "value": "240", "unit": "g", "label": "Weight"],
        ]
        let labels = drawn(try surface(components, ["items": [["name": "Billing", "share": 38]]]), width: width).compactMap(\.label)
        XCTAssertEqual(labels, ["Billing", "38%, of tickets", "45%, Done", "240 g, Weight"])
    }

    func testATitleRowStatIsStillOneElementReadAfterTheName() throws {
        // R8 changes only the look: VoiceOver reads the name, then the stat as one element
        // (value, unit, label), exactly as it reads the same stat anywhere else.
        let labels = drawn(try surface(hotelComponents, ["items": [glasshouse]], hints: ["frame": "none"]), width: width).compactMap(\.label)
        XCTAssertEqual(labels.filter { $0.contains("126") || $0.contains("Nightly") }, ["126 USD, Nightly"], "one element: \(labels)")
        // The thumbnail's alt text is the name too; the stat follows the drawn name.
        let name = try XCTUnwrap(labels.lastIndex(of: "Glasshouse Central"))
        XCTAssertEqual(labels[name + 1], "126 USD, Nightly")
        // R7: a tappable row is one button named by its content, name first, then the stat.
        var tappable = hotelComponents.filter { $0["id"] as? String != "view" }
        tappable[1]["tapAction"] = ["event": ["name": "stay.view", "context": ["id": ["path": "id"]]]]
        tappable[2]["children"] = ["image", "column"]
        var item = glasshouse
        item["id"] = "stay_glass"
        let row = try drawnWidget(try bundle(tappable, ["items": [item]], hints: ["frame": "none"]), width: width).compactMap(\.label)
        XCTAssertTrue(row.contains { $0.contains("Glasshouse Central, 126 USD, Nightly, STATION DISTRICT") }, "\(row)")
    }

    func testATitleRowStatWrapsAtTheLargestTextSizeAndIsNeverClipped() throws {
        // At the largest accessibility size the price no longer fits on a line of the hotel card
        // at 390: it wraps (its label under its value) inside the card, and is not drawn past the
        // card's edge, cut to one line or scaled down. Nor is anything else in the card.
        let hotel = try surface(hotelComponents, ["items": [glasshouse]], hints: ["frame": "none"])
        let oneLine = try frame("126 USD, Nightly", in: drawn(hotel, width: 2400, typeSize: .accessibility5))
        let elements = drawn(hotel, width: width, typeSize: .accessibility5)
        let price = try frame("126 USD, Nightly", in: elements)
        // The card's compact padding is 12pt on each side.
        for element in elements where element.frame.width > 0 {
            XCTAssertGreaterThanOrEqual(element.frame.minX, 12 - 0.5, "\(element.label ?? "?") is clipped: \(element.frame)")
            XCTAssertLessThanOrEqual(element.frame.maxX, width - 12 + 0.5, "\(element.label ?? "?") is clipped: \(element.frame)")
        }
        XCTAssertLessThan(price.width, oneLine.width, "narrower than its one line")
        XCTAssertGreaterThanOrEqual(price.height, oneLine.height * 1.5, "wrapped onto a second line, not cut to one: \(price) vs \(oneLine)")
        XCTAssertGreaterThanOrEqual(price.minY, try frame("Glasshouse Central", in: elements).maxY, "under the name")

        // A title row that does not wrap (R2 split) holds a fixed-width stat; a title-row stat
        // still wraps rather than run past the row.
        let row: [String: Any] = ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "justify": "between", "wrap": false,
                                  "children": ["name", "price"]]
        let parts: [[String: Any]] = [
            ["id": "name", "component": "LPText_Default", "role": "title", "text": ["path": "name"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "unit": "USD", "label": "per night, taxes included"],
        ]
        let (split, _) = try composedAndPlain(row, parts, item: ["name": "Glasshouse Central", "price": 126])
        let splitOneLine = try frame("126 USD, per night, taxes included", in: drawn(split, width: 2400, typeSize: .accessibility5))
        let splitElements = drawn(split, width: width, typeSize: .accessibility5)
        let splitPrice = try frame("126 USD, per night, taxes included", in: splitElements)
        for element in splitElements where element.frame.width > 0 {
            XCTAssertLessThanOrEqual(element.frame.maxX, width - 16 + 0.5, "\(element.label ?? "?") is clipped: \(element.frame)")
        }
        XCTAssertGreaterThanOrEqual(splitPrice.height, splitOneLine.height * 1.5, "wrapped: \(splitPrice) vs \(splitOneLine)")
    }

    func testAWordWiderThanTheWholeRowBreaksInsideTheCard() throws {
        // A 40-character order code and a long German compound are wider than a 320pt card: the text
        // column is capped at the row's width, so only those words break; nothing leaves the card.
        let code = "LPX7Q2M9K4R8T1V6W3Y5Z0A2B4C6D8E1F3G5H7J9"
        let compound = "Rindfleischetikettierungsueberwachung"
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "md", "children": ["componentId": "row", "path": "/data/items"]],
            ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "center", "justify": "between", "wrap": false,
             "children": ["thumb", "info", "side"]],
            ["id": "thumb", "component": "LPImage_Default", "source": ["path": "image"], "alt": ["path": "name"]],
            ["id": "info", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "children": ["name", "meta", "terms"]],
            ["id": "name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "meta", "component": "LPStack_Default", "axis": "horizontal", "gap": "sm", "align": "center", "wrap": false, "children": ["area", "rating"]],
            ["id": "area", "component": "LPMetaRow_Default", "leadingIcon": "map-pin", "text": ["path": "area"]],
            ["id": "rating", "component": "LPMetaRow_Default", "leadingIcon": "star", "text": ["path": "rating"]],
            ["id": "terms", "component": "LPText_Default", "role": "caption", "text": ["path": "terms"]],
            ["id": "side", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "align": "end", "children": ["price"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "unit": "USD", "label": "per night"],
        ]
        let items: [[String: Any]] = [
            ["name": "Kamo Riverside House", "area": "Kawaramachi", "rating": "4.5", "terms": "Non-refundable", "price": 241, "image": "https://example.com/k.webp"],
            ["name": code, "area": compound, "rating": "4.3", "terms": "Pay at hotel", "price": 168, "image": "https://example.com/o.webp"],
        ]
        let width: CGFloat = 320
        let elements = drawn(try surface(components, ["items": items], hints: ["frame": "none"]), width: width)
        for element in elements where element.frame.width > 0 {
            XCTAssertLessThanOrEqual(element.frame.maxX, width + 0.5, "\(element.label ?? "?") sticks out of the card: \(element.frame)")
        }
        // The words wider than the row break onto more lines; an ordinary word stays whole on one line.
        let oneLine = try frame("KAWARAMACHI", in: elements).height
        XCTAssertGreaterThan(try frame(compound.uppercased(), in: elements).height, oneLine * 1.5, "the compound breaks")
        let codeFrame = try frame(code, in: elements)
        XCTAssertLessThanOrEqual(codeFrame.width, width + 0.5)
        XCTAssertGreaterThan(codeFrame.height, textHeight(18, .medium) * 1.5, "the order code breaks")
    }
    private func textHeight(_ size: CGFloat, _ weight: UIFont.Weight) -> CGFloat {
        UIFont.systemFont(ofSize: size, weight: weight).lineHeight
    }

    func testStackRowsAreDividedUnlessTheSurfaceSaysNone() throws {
        func list(_ template: String, dividers: String?) throws -> CGFloat {
            var create: [String: Any] = ["surfaceId": "test", "catalogId": "catalog", "dataModel": ["data": ["items": [["n": "A"], ["n": "B"], ["n": "C"]]]],
                                         "components": [
                                            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "none", "children": ["componentId": "row", "path": "/data/items"]],
                                            template == "card"
                                                ? ["id": "row", "component": "LPCard_Default", "children": ["text"]]
                                                : ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "children": ["text"]],
                                            ["id": "text", "component": "LPText_Default", "text": ["path": "n"]],
                                         ]]
            if let dividers { create["metadata"] = ["extensions": ["littlepress": ["itemDividers": dividers]]] }
            let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
            let bundle = try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin,
                                                                     "messages": [["version": "v1.0", "createSurface": create]]])
            return height(try StaticSurfaceDecoder.decode(bundle))
        }
        // Two 1pt dividers between three stack rows (gap none), for every hint but `none`.
        let undivided = try list("stack", dividers: "none")
        for hint in [nil, "inset", "full"] {
            XCTAssertEqual(try list("stack", dividers: hint), undivided + 2, accuracy: 0.5, hint ?? "absent")
        }
        XCTAssertEqual(try list("card", dividers: "full"), try list("card", dividers: "none"), accuracy: 0.5, "cards are framed already")
    }
}
#endif
