import LittlePressSwiftUI
import SwiftUI

/// What the studio is asked for.
enum StudioKind: String, CaseIterable, Identifiable {
    case widget, report
    var id: String { rawValue }
}

/// A Widget or a Report generated on the spot by the studio running on a computer.
@available(iOS 18.0, *)
struct StudioReportScreen: View {
    @State private var kind = StudioKind.widget
    @State private var widget: String?
    @State private var widgetQuestion = ""
    /// Which generation the shown Widget comes from: a new one is a new surface.
    @State private var widgetRun: UUID?
    @State private var address = ""
    @State private var token = ""
    @State private var question = ""
    @State private var material = ""
    @State private var report: ReportSample?
    @State private var failure: String?
    @State private var run: UUID?
    @FocusState private var editing: Bool

    var body: some View {
        Group {
            if let widget {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if run != nil {
                            // Still being built: what is drawn so far.
                            ProgressView(cityWalkText("Generating Widget…", "正在生成 Widget…"))
                                .accessibilityIdentifier("studio-widget-partial")
                        }
                        Text(widgetQuestion)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        // Another generation is another surface; within one, each partial bundle
                        // updates the same surface (the SDK keeps its identity while it streams).
                        LittlePressWidgetSurface(bundleJson: widget).id(widgetRun)
                    }
                    .padding(16)
                }
                .accessibilityIdentifier("studio-widget")
                .toolbar {
                    if run != nil {
                        Button(cityWalkText("Stop", "停止")) { self.widget = nil; run = nil }
                            .accessibilityIdentifier("studio-stop")
                    } else {
                        Button(cityWalkText("New question", "新问题")) { self.widget = nil }
                            .accessibilityIdentifier("studio-new-widget")
                    }
                }
            } else if let report {
                LittlePressReportPage(title: report.title, question: report.question, issues: report.issues,
                                      sections: report.sections, surface: LittlePressWidgetSurface(bundleJson: report.bodyJson))
                    .toolbar {
                        Button(cityWalkText("New report", "新报告")) { self.report = nil }
                    }
            } else {
                Form {
                    Section(cityWalkText("Playground connection", "连接 Playground")) {
                        TextField(cityWalkText("Service address", "服务地址"), text: $address,
                                  prompt: Text("http://mac.local:8200"))
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("studio-address")
                            .onChange(of: address) { _, _ in token = "" }
                        SecureField(cityWalkText("Playground token", "Playground 口令"), text: $token)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("studio-token")
                    }
                    .disabled(run != nil)
                    Section(cityWalkText("Ask for", "生成")) {
                        Picker(cityWalkText("Ask for", "生成"), selection: $kind) {
                            Text("Widget").tag(StudioKind.widget)
                            Text(cityWalkText("Report", "报告")).tag(StudioKind.report)
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("studio-kind")
                        TextField(kind == .widget ? cityWalkText("Question", "问题")
                                                  : cityWalkText("What should the report answer?", "报告要回答什么问题？"),
                                  text: $question, axis: .vertical)
                            .accessibilityIdentifier("studio-question")
                        TextField(cityWalkText("Source material (optional)", "参考材料（选填）"), text: $material, axis: .vertical)
                            .accessibilityIdentifier("studio-material")
                    }
                    .disabled(run != nil)
                    Section {
                        if run != nil {
                            ProgressView(kind == .widget ? cityWalkText("Generating Widget…", "正在生成 Widget…")
                                                         : cityWalkText("Generating report…", "正在生成报告…"))
                            Button(cityWalkText("Stop waiting", "停止等待")) { run = nil }
                        } else {
                            Button(kind == .widget ? cityWalkText("Generate Widget", "生成 Widget")
                                                   : cityWalkText("Generate report", "生成报告")) {
                                editing = false
                                failure = nil
                                run = UUID()
                            }
                            .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                                      StudioReportClient.normalizedToken(token) == nil ||
                                      question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .accessibilityIdentifier("studio-generate")
                        }
                        if let failure { Text(failure).accessibilityIdentifier("studio-error") }
                    }
                }
                .focused($editing)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .navigationTitle(cityWalkText("Generate with Playground", "Playground 现场生成"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: run) {
            guard let id = run else { return }
            defer { if run == id { run = nil } }
            let asked = kind
            guard let url = StudioReportClient.endpoint(address, path: asked == .widget ? StudioReportClient.widgetPath
                                                                                       : StudioReportClient.reportPath) else {
                failure = cityWalkText("Enter the Playground service address with http:// or https:// and no path.",
                                       "请输入以 http:// 或 https:// 开头的 Playground 服务地址，不带页面路径。")
                return
            }
            let askedQuestion = question.trimmingCharacters(in: .whitespacesAndNewlines)
            let askedMaterial = material.trimmingCharacters(in: .whitespacesAndNewlines)
            do {
                if asked == .widget {
                    widgetRun = id
                    let result = try await StudioReportClient.generateWidget(at: url, token: token,
                        question: askedQuestion, material: askedMaterial) { partial in
                        if !Task.isCancelled, run == id { widgetQuestion = askedQuestion; widget = partial }
                    }
                    if !Task.isCancelled, run == id { widgetQuestion = askedQuestion; widget = result }
                } else {
                    let result = try await StudioReportClient.generate(at: url, token: token,
                        question: askedQuestion, material: askedMaterial)
                    if !Task.isCancelled, run == id { report = result }
                }
            } catch {
                // A Widget that failed half way is not shown as if it were the answer.
                if !Task.isCancelled, run == id { failure = error.localizedDescription; if asked == .widget { widget = nil } }
            }
        }
    }
}
