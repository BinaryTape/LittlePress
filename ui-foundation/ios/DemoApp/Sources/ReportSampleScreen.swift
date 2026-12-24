import LittlePressSwiftUI
import SwiftUI

/// One saved report. The SDK lays out the page and handles section navigation.
@available(iOS 18.0, *)
struct ReportSampleScreen: View {
    let pager: ExamplePager
    private let loaded: Result<ReportSample, Error>

    init(id: String, pager: ExamplePager, samples: PlaygroundSamples = PlaygroundSamples()) {
        self.pager = pager
        loaded = Result { try samples.report(id) }
    }

    var body: some View {
        Group {
            switch loaded {
            case .success(let report):
                LittlePressReportPage(title: report.title, question: report.question, issues: report.issues,
                                      sections: report.sections, surface: LittlePressWidgetSurface(bundleJson: report.bodyJson))
                    .accessibilityIdentifier("report-sample-scroll")
            case .failure(let error):
                ExamplePage { ProblemCard(message: error.localizedDescription) }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { pager }
    }
}
