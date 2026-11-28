import Foundation

// Text and state reading for the structured Atlas components, free of SwiftUI so the contract
// tests compile it directly (like SeriesChartModel.swift). Web and Compose apply the same rules.

/// The state a StepFlow step is drawn with. The renderers draw `done`, `current`, `pending` and
/// `error`; any other value keeps the plain marker. Until 2026-09-23 the component description
/// called a step not yet started `upcoming` while every renderer read `pending`, so a hand-written
/// surface may still carry `upcoming`: it is read as `pending`.
func stepFlowState(_ raw: String?) -> String? {
    raw == "upcoming" ? "pending" : raw
}

/// A metric strip value as drawn: a number the way a chart prints it ("1,284", `displayNumber`),
/// text as written, "—" when there is none. Web `metricValue`, Compose `metricValue`.
func metricValueText(_ item: [String: Any]) -> String {
    chartValueText(item).flatMap { $0.isEmpty ? nil : $0 } ?? "—"
}

/// The heading text. Charts follow Web: `title` wins over `heading`. The metric strip keeps
/// `heading` first, because Web reads only `heading` there.
func headingText(title: String?, heading: String?, headline: String?, headingFirst: Bool = false) -> String? {
    headingFirst ? heading ?? title ?? headline : title ?? heading ?? headline
}
