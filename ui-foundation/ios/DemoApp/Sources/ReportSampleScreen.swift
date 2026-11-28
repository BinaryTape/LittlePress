import LittlePressSwiftUI
import SwiftUI

/// The demo chooses a saved report. The SDK lays out the page and handles section navigation.
@available(iOS 18.0, *)
struct ReportSampleScreen: View {
    @StateObject private var model = ReportSampleModel()

    var body: some View {
        Group {
            if let report = model.report {
                LittlePressReportPage(title: report.title, question: report.question, issues: report.issues,
                                      sections: report.sections, surface: LittlePressWidgetSurface(bundleJson: report.bodyJson)) {
                    picker
                }
                .id(report.id)
                .accessibilityIdentifier("report-sample-scroll")
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if let listError = model.listError {
                            ContentUnavailableView(cityWalkText("Reports unavailable", "报告样例暂不可用"),
                                                   systemImage: "exclamationmark.triangle", description: Text(listError))
                        } else {
                            picker
                            if let reportError = model.reportError {
                                ContentUnavailableView(cityWalkText("Report unavailable", "这份报告暂不可用"),
                                                       systemImage: "exclamationmark.triangle", description: Text(reportError))
                            }
                        }
                    }
                    .padding(16)
                }
            }
        }
        .navigationTitle(cityWalkText("Report", "报告样例"))
        .navigationBarTitleDisplayMode(.inline)
        .task { model.load() }
    }

    private var picker: some View {
        Picker(cityWalkText("Report", "报告"),
               selection: Binding(get: { model.selected }, set: { if $0 != model.selected { model.select($0) } })) {
            ForEach(model.entries) { Text($0.title.text).tag(Optional($0.id)) }
        }
        .pickerStyle(.menu)
        .accessibilityIdentifier("report-sample-picker")
    }
}

/// What the Report page holds: the reports and the chosen one. A report that cannot be read
/// leaves the list usable; choosing another clears the error.
@MainActor final class ReportSampleModel: ObservableObject {
    @Published private(set) var entries: [ReportSampleEntry] = []
    @Published private(set) var selected: String?
    @Published private(set) var report: ReportSample?
    /// The list itself could not be read, so there is nothing to choose.
    @Published private(set) var listError: String?
    /// The chosen report could not be read.
    @Published private(set) var reportError: String?
    private let samples: PlaygroundSamples

    init(samples: PlaygroundSamples = PlaygroundSamples()) { self.samples = samples }

    /// Reads the list once and opens its first report.
    func load() {
        guard entries.isEmpty, listError == nil else { return }
        do {
            entries = try samples.reportSamples()
            select(entries.first?.id)
        } catch {
            listError = error.localizedDescription
        }
    }

    func select(_ id: String?) {
        selected = id
        report = nil
        reportError = nil
        guard let id else { return }
        do {
            report = try samples.report(id)
        } catch {
            reportError = error.localizedDescription
        }
    }
}
