#if canImport(UIKit)
import SwiftUI

/// The control shapes a theme picks (`controls` in appearance.json), drawn as Web draws them under
/// `data-tabs`, `data-tabs-full` and `data-fields` (semantic-widget-shell.css) and as Compose's
/// `StaticControlShapes.kt` does. Without an appearance, or with neutral's underline tabs and standard
/// fields, the default controls in `StaticSurfaceView` draw.
extension ResolvedAppearance {
    /// A control colour (`controlColor` is always complete in a resolved appearance).
    func control(_ name: String) -> Color { controlColor[name].flatMap { Color(littlePressHex: $0) } ?? .clear }

    /// The theme asks for a tab shape other than the default underline tabs.
    var themedTabs: Bool { controls.tabs == "segmented" || controls.tabsFullWidth }

    /// The theme asks for filled fields (Web `data-fields="filled"`).
    var filledFields: Bool { controls.fields == "filled" }

    /// A filled field's height: the theme's control size grown with the text, never under the touch minimum.
    var filledControlHeight: CGFloat { CGFloat(max(size["control"]! * textZoom(self), minTouchFor(44, self))) }
}

extension View {
    /// A theme's CSS-style shadow layers behind a shape. SwiftUI's shadow has no spread, so a layer
    /// without blur (neutral's 1pt outline ring) is drawn as a ring `spread` wide around the shape.
    func themeShadow<S: InsettableShape>(_ layers: [ShadowLayer], shape: S) -> some View {
        background {
            ZStack {
                ForEach(Array(layers.enumerated()), id: \.offset) { _, layer in
                    let color = Color(littlePressHex: layer.color) ?? .clear
                    if layer.blur == 0 {
                        shape.inset(by: -CGFloat(layer.spread) / 2).stroke(color, lineWidth: CGFloat(max(0, layer.spread)))
                            .offset(x: layer.x, y: layer.y)
                    } else {
                        shape.inset(by: -CGFloat(layer.spread)).fill(color).blur(radius: layer.blur / 2).offset(x: layer.x, y: layer.y)
                    }
                }
            }
            .accessibilityHidden(true)
        }
    }
}

/// One tab's look as a button: selected state for VoiceOver, and the read-only hint in a preview.
@available(iOS 18.0, *)
private struct TabButton<Label: View>: View {
    let selected: Bool
    let hint: String
    let select: () -> Void
    @ViewBuilder let label: Label
    var body: some View {
        Button(action: select) { label.contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityHint(hint)
    }
}

/// Segmented tabs: a track in `tabSurface` with one raised segment in `tabActiveSurface` and the
/// `controlTab` shadow. The track is the touch height (44pt, or the Host's larger minimum); with
/// `tabsFullWidth` the segments share the full width, otherwise the track scrolls when it is too wide.
@available(iOS 18.0, *)
struct SegmentedTabRow: View {
    let appearance: ResolvedAppearance
    let labels: [String]
    let selected: Int
    let labelSize: CGFloat
    let hint: String
    let select: (Int) -> Void

    var body: some View {
        let controls = appearance.controls
        let full = controls.tabsFullWidth
        let pad = CGFloat(controls.tabTrackPadding)
        let segment = RoundedRectangle(cornerRadius: controls.tabSegmentRadius)
        let row = HStack(spacing: controls.tabGap) {
            ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                let isSelected = index == selected
                TabButton(selected: isSelected, hint: hint, select: { select(index) }) {
                    Text(label)
                        .font(.system(size: labelSize, weight: cssFontWeight(themedTabWeight(appearance, selected: isSelected))))
                        .lineLimit(1)
                        .fixedSize(horizontal: !full, vertical: false)
                        .foregroundStyle(appearance.control(isSelected ? "tabActiveText" : "tabText"))
                        .padding(.horizontal, controls.tabPaddingX)
                        .frame(maxWidth: full ? .infinity : nil, minHeight: CGFloat(minTouchFor(44, appearance)) - pad * 2)
                        .background {
                            if isSelected {
                                segment.fill(appearance.control("tabActiveSurface")).themeShadow(appearance.shadowControlTab, shape: segment)
                            }
                        }
                }
            }
        }
        .padding(pad)
        .background(RoundedRectangle(cornerRadius: controls.tabRadius).fill(appearance.control("tabSurface")))
        if full {
            row.frame(maxWidth: .infinity)
        } else {
            ViewThatFits(in: .horizontal) {
                row.frame(maxWidth: .infinity, alignment: .leading)
                ScrollView(.horizontal, showsIndicators: false) { row }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

/// Material 3 secondary tabs (underline with `tabsFullWidth`): the tabs share the width, a 1pt outline
/// runs under all of them and the selected one carries a 2pt `tabIndicator` line. The labels are 500
/// whether selected or not (`themedTabWeight`).
@available(iOS 18.0, *)
struct FullWidthUnderlineTabRow: View {
    let appearance: ResolvedAppearance
    let labels: [String]
    let selected: Int
    let labelSize: CGFloat
    let outline: Color
    let hint: String
    let select: (Int) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                let isSelected = index == selected
                TabButton(selected: isSelected, hint: hint, select: { select(index) }) {
                    Text(label)
                        .font(.system(size: labelSize, weight: cssFontWeight(themedTabWeight(appearance, selected: isSelected))))
                        .lineLimit(1)
                        .foregroundStyle(appearance.control(isSelected ? "tabActiveText" : "tabText"))
                        .padding(.horizontal, appearance.controls.tabPaddingX)
                        .frame(maxWidth: .infinity, minHeight: max(StaticTabMetrics.height, CGFloat(minTouchFor(44, appearance))))
                        .frame(minWidth: StaticTabMetrics.minWidth)
                        .overlay(alignment: .bottom) {
                            Rectangle().fill(isSelected ? appearance.control("tabIndicator") : .clear).frame(height: StaticTabMetrics.indicator)
                        }
                }
            }
        }
        .background(alignment: .bottom) { Rectangle().fill(outline).frame(height: StaticTabMetrics.divider) }
        .frame(maxWidth: .infinity)
    }
}

/// A filled field's check mark (Web `.lp-check-option input` under `data-fields="filled"`): a box with
/// `markRadius` corners, or a circle for a radio; `stroke` around the surface, and once checked an
/// `active` fill with an `onActive` tick, or an `active` dot inside a 4pt surface ring.
struct FilledMark: View {
    let appearance: ResolvedAppearance
    let checked: Bool
    let radio: Bool
    let surface: Color
    static let side: CGFloat = 18

    var body: some View {
        let active = appearance.control("active")
        Canvas { context, size in
            let side = min(size.width, size.height)
            let corner = radio ? side / 2 : min(CGFloat(appearance.controls.markRadius), side / 2)
            let box = CGRect(origin: .zero, size: size)
            context.fill(Path(roundedRect: box, cornerRadius: corner), with: .color(checked ? active : surface))
            context.stroke(Path(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), cornerRadius: max(0, corner - 0.5)),
                           with: .color(checked ? active : appearance.control("stroke")), lineWidth: 1)
            guard checked else { return }
            if radio {
                context.fill(Path(ellipseIn: box.insetBy(dx: 1, dy: 1)), with: .color(surface))
                context.fill(Path(ellipseIn: box.insetBy(dx: 5, dy: 5)), with: .color(active))
            } else {
                // Web's tick: the right and bottom borders of a small box turned 45°.
                var tick = Path()
                tick.move(to: CGPoint(x: size.width * 0.27, y: size.height * 0.52))
                tick.addLine(to: CGPoint(x: size.width * 0.44, y: size.height * 0.68))
                tick.addLine(to: CGPoint(x: size.width * 0.74, y: size.height * 0.34))
                context.stroke(tick, with: .color(appearance.control("onActive")), style: StrokeStyle(lineWidth: 2, lineCap: .square, lineJoin: .miter))
            }
        }
        .frame(width: Self.side, height: Self.side)
        .accessibilityHidden(true)
    }
}

/// A Toggle drawn as a filled check box beside its label, for filled fields. It stays a Toggle, so
/// VoiceOver still reads it as one control that can be switched on and off.
@available(iOS 18.0, *)
struct FilledCheckToggleStyle: ToggleStyle {
    let appearance: ResolvedAppearance
    let surface: Color
    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 10) {
                FilledMark(appearance: appearance, checked: configuration.isOn, radio: false, surface: surface)
                configuration.label.frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
#endif
