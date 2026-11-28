import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

typealias Record = [String: Any]

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor func accessible<Content: View>(_ content: Content, node: StaticNode) -> AnyView {
    if let metadata = node.props["accessibility"] as? Record,
       let label = metadata["label"] as? String, !label.isEmpty {
        // Label the group while preserving descendants, including chart values.
        return AnyView(content.accessibilityElement(children: .contain).accessibilityLabel(label))
    }
    return AnyView(content)
}
#endif

func atlasText(_ props: Record, _ key: String) -> String? {
    if let value = props[key] as? String { return value }
    if let value = props[key] as? NSNumber {
        if CFGetTypeID(value) == CFBooleanGetTypeID() { return value.boolValue ? "true" : "false" }
        return plainNumber(value.doubleValue)
    }
    return nil
}
func number(_ props: Record, _ key: String) -> Double? {
    if let value = props[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() { return nil }
    let value = (props[key] as? NSNumber)?.doubleValue ?? (props[key] as? String).flatMap(Double.init)
    return value.flatMap { $0.isFinite ? $0 : nil }
}
func label(_ props: Record) -> String {
    atlasText(props, "label") ?? atlasText(props, "title") ?? atlasText(props, "name") ?? ""
}

func records(_ node: StaticNode, keys: [String]) -> [Record] {
    for key in keys {
        if let values = node.props[key] as? [Record], !values.isEmpty { return values }
    }
    return []
}

#if canImport(UIKit)
/// Web `.lp-kicker`: the overline above a title, 12/500 uppercase in accent.
@available(iOS 18.0, *)
struct Kicker: View {
    let props: Record
    let colors: StaticPreviewColors
    var body: some View {
        if let kicker = atlasText(props, "kicker") {
            Text(kicker.uppercased()).font(.system(size: 12, weight: .medium)).foregroundStyle(colors.accent)
        }
    }
}

@available(iOS 18.0, *)
struct Heading: View {
    let props: Record
    let colors: StaticPreviewColors
    var headingFirst = false
    var body: some View {
        Kicker(props: props, colors: colors)
        if let title = headingText(title: atlasText(props, "title"), heading: atlasText(props, "heading"),
                                   headline: atlasText(props, "headline"), headingFirst: headingFirst) {
            // Web `.lp-heading`: 18/500 in ink.
            Text(title).font(.system(size: 18, weight: .medium)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        }
    }
}

@available(iOS 18.0, *)
struct Caption: View {
    let props: Record
    let colors: StaticPreviewColors
    var body: some View {
        if let caption = atlasText(props, "caption") { Text(caption).font(.caption).foregroundStyle(colors.secondaryText) }
    }
}

/// Web `.lp-series-unit`: one unit for every value, in the caption role, heading the values from the
/// right. It is never glued onto a number, and it is no longer a loose line under the caption.
@available(iOS 18.0, *)
struct UnitLine: View {
    let props: Record
    let colors: StaticPreviewColors
    var body: some View {
        if let unit = atlasText(props, "unit") {
            Text(unit).font(.system(size: 12, weight: .medium)).foregroundStyle(colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}
#endif
