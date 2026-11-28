#if canImport(UIKit) && canImport(MapKit)
import MapKit
import SwiftUI

/// Explicit opt-in Apple MapKit sample adapter for `LPMap_Default`.
///
/// The SDK never mounts a map vendor by default. A Host that wants native MapKit pins and routes
/// opts in explicitly by passing `mapBuilder: LittlePressMapKitAdapter.builder()` to
/// `LittlePressWidgetSurface`.
@available(iOS 18.0, *)
public enum LittlePressMapKitAdapter {
    @MainActor
    public static func builder(height: CGFloat = 220) -> StaticMapBuilder {
        { adapterContext in
            AnyView(MapKitSampleView(context: adapterContext, height: height))
        }
    }
}

@available(iOS 18.0, *)
@MainActor
private struct MapKitSampleView: View {
    let context: MapAdapterContext
    let height: CGFloat
    @State private var cameraPosition: MapCameraPosition

    init(context: MapAdapterContext, height: CGFloat) {
        self.context = context
        self.height = height
        _cameraPosition = State(initialValue: .region(Self.fittingRegion(for: context.places)))
    }

    private static func fittingRegion(for places: [MapPlace]) -> MKCoordinateRegion {
        guard let first = places.first else {
            return MKCoordinateRegion(
                center: CLLocationCoordinate2D(latitude: 0, longitude: 0),
                span: MKCoordinateSpan(latitudeDelta: 0.05, longitudeDelta: 0.05)
            )
        }
        var minLat = first.lat
        var maxLat = first.lat
        var minLng = first.lng
        var maxLng = first.lng
        for place in places.dropFirst() {
            minLat = min(minLat, place.lat)
            maxLat = max(maxLat, place.lat)
            minLng = min(minLng, place.lng)
            maxLng = max(maxLng, place.lng)
        }
        let center = CLLocationCoordinate2D(
            latitude: (minLat + maxLat) / 2.0,
            longitude: (minLng + maxLng) / 2.0
        )
        let latDelta = max((maxLat - minLat) * 1.55, 0.025)
        let lngDelta = max((maxLng - minLng) * 1.55, 0.025)
        return MKCoordinateRegion(
            center: center,
            span: MKCoordinateSpan(latitudeDelta: min(latDelta, 160), longitudeDelta: min(lngDelta, 320))
        )
    }

    private func badgeNumber(for place: MapPlace) -> Int {
        if let order = place.order { return order }
        for group in context.groups {
            if let idx = group.places.firstIndex(where: { $0.id == place.id }) {
                return idx + 1
            }
        }
        return 1
    }

    var body: some View {
        Map(position: $cameraPosition) {
            if context.connectRoute {
                ForEach(context.groups) { group in
                    if group.places.count >= 2 {
                        let coords = group.places.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lng) }
                        MapPolyline(coordinates: coords)
                            .stroke(Color.primary.opacity(0.65), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    }
                }
            }
            ForEach(context.places) { place in
                let isSelected = context.selectedPlaceId == place.id
                let number = badgeNumber(for: place)
                Annotation(place.name, coordinate: CLLocationCoordinate2D(latitude: place.lat, longitude: place.lng)) {
                    Button {
                        context.onSelectPlace(isSelected ? nil : place.id)
                    } label: {
                        Text("\(number)")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundStyle(isSelected ? Color.white : Color.primary)
                            .frame(width: isSelected ? 28 : 24, height: isSelected ? 28 : 24)
                            .background(isSelected ? Color.accentColor : Color(.systemBackground), in: Circle())
                            .overlay {
                                Circle().stroke(isSelected ? Color.white : Color.primary, lineWidth: 2)
                            }
                            .shadow(radius: 2, y: 1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Map pin \(place.name)")
                }
            }
        }
        .mapStyle(.standard)
        .frame(height: height)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("LittlePressMapKitAdapter")
        .onAppear {
            cameraPosition = .region(Self.fittingRegion(for: context.places))
        }
        .onChange(of: context.selectedPlaceId) { _, selectedId in
            if let selectedId, let place = context.places.first(where: { $0.id == selectedId }) {
                cameraPosition = .region(MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: place.lat, longitude: place.lng),
                    span: MKCoordinateSpan(latitudeDelta: 0.035, longitudeDelta: 0.035)
                ))
            } else {
                cameraPosition = .region(Self.fittingRegion(for: context.places))
            }
        }
    }
}
#endif
