import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

public let maxMapPlaces = 50

public struct MapPlace: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let lat: Double
    public let lng: Double
    public let address: String?
    public let day: String?
    public let dayNumber: Int?
    public let order: Int?
    public let url: String?

    public init(
        id: String,
        name: String,
        lat: Double,
        lng: Double,
        address: String? = nil,
        day: String? = nil,
        dayNumber: Int? = nil,
        order: Int? = nil,
        url: String? = nil
    ) {
        self.id = id
        self.name = name
        self.lat = lat
        self.lng = lng
        self.address = address
        self.day = day
        self.dayNumber = dayNumber
        self.order = order
        self.url = url
    }
}

public struct MapPlaceGroup: Identifiable, Equatable, Sendable {
    public var id: String { key }
    public let key: String
    public let label: String?
    public let places: [MapPlace]

    public init(key: String, label: String?, places: [MapPlace]) {
        self.key = key
        self.label = label
        self.places = places
    }
}

/// Host-supplied link URL validation delegated to shared `AnswerHostValues`.
public func isSafeMapURL(_ raw: String?) -> Bool {
    validLinkUrl(raw) != nil
}

private func isBoolNumber(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber else { return false }
    return CFGetTypeID(number) == CFBooleanGetTypeID()
}

private func finiteDouble(_ value: Any?) -> Double? {
    guard !isBoolNumber(value), let number = value as? NSNumber else { return nil }
    let d = number.doubleValue
    return d.isFinite ? d : nil
}

private func exactInt(_ value: Any?) -> Int? {
    guard !isBoolNumber(value), let number = value as? NSNumber else { return nil }
    let d = number.doubleValue
    guard d.isFinite else { return nil }
    return Int(exactly: d)
}

public func parseMapPlaces(_ raw: Any?) -> [MapPlace] {
    guard let list = raw as? [Any], !list.isEmpty, list.count <= maxMapPlaces else { return [] }
    var seenNfcIds: Set<String> = []
    var places: [MapPlace] = []
    places.reserveCapacity(list.count)

    for item in list {
        guard let dict = item as? [String: Any] else { return [] }
        guard let id = validStableId(dict["id"] as? String, maxLen: 120) else { return [] }
        guard seenNfcIds.insert(nfcKey(id)).inserted else { return [] }

        guard let rawName = validDisplayText(dict["name"] as? String, maxLen: 200) else { return [] }
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)

        guard let lat = finiteDouble(dict["lat"]), (-90.0...90.0).contains(lat),
              let lng = finiteDouble(dict["lng"]), (-180.0...180.0).contains(lng) else {
            return []
        }

        let address = validDisplayText(dict["address"] as? String, maxLen: 300)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let dayNumber = exactInt(dict["day"]).flatMap { (1...365).contains($0) ? $0 : nil }
        let dayLabel: String? = dayNumber == nil
            ? validDisplayText(dict["day"] as? String, maxLen: 80)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            : nil

        let order = exactInt(dict["order"]).flatMap { (1...1000).contains($0) ? $0 : nil }
        let url = validLinkUrl(dict["url"] as? String)

        places.append(MapPlace(
            id: id,
            name: name,
            lat: lat,
            lng: lng,
            address: address,
            day: dayLabel,
            dayNumber: dayNumber,
            order: order,
            url: url
        ))
    }
    return places
}

private func sortMapPlaces(_ entries: [(place: MapPlace, index: Int)]) -> [MapPlace] {
    entries.sorted { lhs, rhs in
        switch (lhs.place.order, rhs.place.order) {
        case let (a?, b?) where a != b: return a < b
        case (_?, nil): return true
        case (nil, _?): return false
        default: return lhs.index < rhs.index
        }
    }.map(\.place)
}

public func groupMapPlaces(_ places: [MapPlace], chinese: Bool) -> [MapPlaceGroup] {
    let hasDay = places.contains { $0.dayNumber != nil || $0.day != nil }
    if !hasDay {
        return [MapPlaceGroup(
            key: "all",
            label: nil,
            places: sortMapPlaces(places.enumerated().map { ($0.element, $0.offset) })
        )]
    }
    var keys: [String] = []
    var labels: [String: String] = [:]
    var buckets: [String: [(place: MapPlace, index: Int)]] = [:]
    var ungrouped: [(place: MapPlace, index: Int)] = []

    for (index, place) in places.enumerated() {
        if let dayNum = place.dayNumber {
            let key = "day:\(dayNum)"
            if buckets[key] == nil {
                keys.append(key)
                labels[key] = chinese ? "第 \(dayNum) 天" : "Day \(dayNum)"
                buckets[key] = []
            }
            buckets[key]?.append((place, index))
        } else if let dayStr = place.day {
            let key = "label:\(dayStr)"
            if buckets[key] == nil {
                keys.append(key)
                labels[key] = dayStr
                buckets[key] = []
            }
            buckets[key]?.append((place, index))
        } else {
            ungrouped.append((place, index))
        }
    }

    var groups = keys.map { key in
        MapPlaceGroup(key: key, label: labels[key], places: sortMapPlaces(buckets[key] ?? []))
    }
    if !ungrouped.isEmpty {
        groups.append(MapPlaceGroup(
            key: "other",
            label: chinese ? "其他地点" : "Other places",
            places: sortMapPlaces(ungrouped)
        ))
    }
    return groups
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor public struct MapAdapterContext {
    public let componentId: String
    public let title: String?
    public let places: [MapPlace]
    public let groups: [MapPlaceGroup]
    public let connectRoute: Bool
    public let selectedPlaceId: String?
    public let onSelectPlace: (String?) -> Void
    public let onOpenUrl: (MapPlace) -> Void
    public let onFail: (String?) -> Void
}

@available(iOS 18.0, *)
public typealias StaticMapBuilder = @MainActor (MapAdapterContext) -> AnyView

@available(iOS 18.0, *)
@MainActor struct AnswerMapView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @State private var selectedPlaceId: String?
    @State private var adapterFailed = false

    private var places: [MapPlace] { parseMapPlaces(node.props["places"]) }
    private var chinese: Bool { staticSurfaceLanguage(context.rendererHints)?.lowercased().hasPrefix("zh") == true }
    private var isStreaming: Bool { node.answerStreaming || context.answerStreaming }
    private var title: String? {
        (node.props["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
    }
    private var caption: String? {
        (node.props["caption"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
    }
    private var connectRoute: Bool { (node.props["connectRoute"] as? Bool) == true }

    private func openPlace(_ place: MapPlace) {
        guard !isStreaming, context.interactive, let url = place.url else { return }
        context.openDynamicURL(node, actionKey: "places/\(place.id)/open", urlString: url)
    }

    var body: some View {
        let validPlaces = places
        if validPlaces.isEmpty {
            EmptyView()
        } else {
            let groups = groupMapPlaces(validPlaces, chinese: chinese)
            let canMountAdapter = !isStreaming && !adapterFailed && context.mapBuilder != nil
            let headingStyle = AppearanceText(context.appearance, scaled: headingSize, base: 18).role(.titleSmall, weight: 600)
            let bodyStyle = AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium, weight: 600)
            let captionStyle = AppearanceText(context.appearance, scaled: captionSize, base: 12).role(.labelSmall)
            let cardRadius = CGFloat(radiusFor(.surfaceLarge, 8, context.appearance))

            VStack(alignment: .leading, spacing: 10) {
                if let title {
                    Text(title)
                        .font(headingStyle.font)
                        .foregroundStyle(context.colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if canMountAdapter, let builder = context.mapBuilder {
                    builder(MapAdapterContext(
                        componentId: node.id,
                        title: title,
                        places: validPlaces,
                        groups: groups,
                        connectRoute: connectRoute,
                        selectedPlaceId: selectedPlaceId,
                        onSelectPlace: { selectedPlaceId = $0 },
                        onOpenUrl: { openPlace($0) },
                        onFail: { _ in adapterFailed = true }
                    ))
                    .clipShape(RoundedRectangle(cornerRadius: max(cardRadius - 2, 6)))
                    .overlay {
                        RoundedRectangle(cornerRadius: max(cardRadius - 2, 6))
                            .stroke(context.colors.border, lineWidth: 1)
                    }
                }

                VStack(alignment: .leading, spacing: 12) {
                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 6) {
                            if let label = group.label {
                                Text(label)
                                    .font(.system(size: captionStyle.size, weight: .semibold))
                                    .foregroundStyle(context.colors.secondaryText)
                            }
                            ForEach(Array(group.places.enumerated()), id: \.element.id) { index, place in
                                let isSelected = selectedPlaceId == place.id
                                let badgeNumber = place.order ?? (index + 1)
                                HStack(alignment: .center, spacing: 8) {
                                    Button {
                                        guard !isStreaming, context.interactive else { return }
                                        selectedPlaceId = selectedPlaceId == place.id ? nil : place.id
                                    } label: {
                                        HStack(alignment: .top, spacing: 10) {
                                            Text("\(badgeNumber)")
                                                .font(.system(size: 12, weight: .semibold))
                                                .foregroundStyle(isSelected ? context.colors.actionText : context.colors.primaryText)
                                                .frame(width: 22, height: 22)
                                                .background(isSelected ? context.colors.accent : context.colors.mutedSurface, in: Circle())
                                                .padding(.top, 1)
                                                .accessibilityHidden(true)

                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(place.name)
                                                    .font(bodyStyle.font)
                                                    .foregroundStyle(context.colors.primaryText)
                                                    .fixedSize(horizontal: false, vertical: true)
                                                if let address = place.address {
                                                    Text(address)
                                                        .font(captionStyle.font)
                                                        .foregroundStyle(context.colors.secondaryText)
                                                        .fixedSize(horizontal: false, vertical: true)
                                                }
                                            }
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(isStreaming || !context.interactive)
                                    .accessibilityLabel(place.name)
                                    .accessibilityAddTraits(isSelected ? .isSelected : [])

                                    if place.url != nil {
                                        let openText = chinese ? "打开" : "Open"
                                        Button {
                                            openPlace(place)
                                        } label: {
                                            HStack(spacing: 4) {
                                                Text(openText)
                                                    .font(.system(size: 12, weight: .semibold))
                                                if let icon = LucideIcon("external-link", size: 12) {
                                                    icon
                                                }
                                            }
                                            .foregroundStyle(context.colors.accent)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 6)
                                            .frame(minHeight: 32)
                                            .background(context.colors.mutedSurface, in: Capsule())
                                            .overlay { Capsule().stroke(context.colors.border, lineWidth: 1) }
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(isStreaming || !context.interactive)
                                        .opacity(isStreaming ? 0.55 : 1)
                                        .accessibilityLabel("\(openText) \(place.name)")
                                    }
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 9)
                                .background(
                                    isSelected ? context.colors.mutedSurface : context.colors.surface,
                                    in: RoundedRectangle(cornerRadius: 8)
                                )
                                .overlay {
                                    RoundedRectangle(cornerRadius: 8)
                                        .stroke(isSelected ? context.colors.accent : context.colors.border, lineWidth: isSelected ? 1.5 : 1)
                                }
                            }
                        }
                    }
                }

                if let caption {
                    Text(caption)
                        .font(captionStyle.font)
                        .foregroundStyle(context.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(context.colors.surface, in: RoundedRectangle(cornerRadius: cardRadius))
            .overlay {
                RoundedRectangle(cornerRadius: cardRadius)
                    .stroke(context.colors.border, lineWidth: 1)
            }
            .onChange(of: validPlaces.map(\.id)) { _, ids in
                if let current = selectedPlaceId, !ids.contains(current) {
                    selectedPlaceId = nil
                }
            }
            .onChange(of: context.isOffline) { _, _ in
                adapterFailed = false
            }
        }
    }
}
#endif
