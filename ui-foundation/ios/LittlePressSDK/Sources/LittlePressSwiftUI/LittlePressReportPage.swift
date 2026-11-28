#if canImport(UIKit)
import SwiftUI

/// A table-of-contents entry. The target is the ID of a heading in the report's body surface.
public struct LittlePressReportSection: Identifiable, Hashable, Sendable {
    public let id: String
    public let title: String
    public let componentId: String

    public init(id: String, title: String, componentId: String) {
        self.id = id
        self.title = title
        self.componentId = componentId
    }
}

/// A scrollable report with its question, issues, section links and rendered body.
/// Pass the same configured surface you would use on its own, including any Host action handler.
/// Use the optional header for controls that scroll with the document, such as a report picker.
@available(iOS 18.0, *)
@MainActor public struct LittlePressReportPage<Header: View>: View {
    private let title: String
    private let question: String?
    private let issues: [String]
    private let sections: [LittlePressReportSection]
    private let surface: LittlePressWidgetSurface
    private let header: Header
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    private var chinese: Bool { locale.language.languageCode?.identifier == "zh" }

    public init(title: String, question: String? = nil, issues: [String] = [],
                sections: [LittlePressReportSection], surface: LittlePressWidgetSurface,
                @ViewBuilder header: () -> Header = { EmptyView() }) {
        self.title = title
        self.question = question
        self.issues = issues
        self.sections = sections
        self.surface = surface
        self.header = header()
    }

    public var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    document(in: proxy)
                }
                .padding(16)
            }
        }
    }

    private func document(in proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(title)
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("report-title")
            if let question, !question.isEmpty {
                // The question the report answers, as the web page shows it beside the report.
                VStack(alignment: .leading, spacing: 2) {
                    Text(chinese ? "问题" : "Question")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(question)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("report-question")
            }
            if !issues.isEmpty { issueList }
            if !sections.isEmpty { contents(in: proxy) }
            surface
                .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }

    /// What the reader must check before trusting the report, near the title as the web page shows it.
    private var issueList: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(chinese ? "需要核实" : "Needs checking")
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(issues.enumerated()), id: \.offset) { _, issue in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("•").accessibilityHidden(true)
                    Text(issue).fixedSize(horizontal: false, vertical: true)
                }
                .font(.subheadline)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.orange.opacity(0.35)))
    }

    private func contents(in proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(sections.enumerated()), id: \.element.id) { index, section in
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut) {
                        proxy.scrollTo(section.componentId, anchor: .top)
                    }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(index + 1).").monospacedDigit().foregroundStyle(.secondary)
                        Text(section.title)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                    // One element per entry: "2. Channel profitability…", not a number and a title.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(index + 1). \(section.title)")
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("report-section-\(section.id)")
            }
        }
        .padding(.vertical, 4)
        .overlay(alignment: .top) { Divider() }
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(chinese ? "章节" : "Sections")
    }
}
#endif
