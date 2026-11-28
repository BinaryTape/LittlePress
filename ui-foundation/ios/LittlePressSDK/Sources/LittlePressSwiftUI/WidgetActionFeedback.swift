#if canImport(UIKit)
import SwiftUI
import LittlePressSurfaceSpec

@available(iOS 18.0, *)
private func feedbackText(_ en: String, _ zh: String) -> String { Locale.current.language.languageCode?.identifier == "zh" ? zh : en }

@available(iOS 18.0, *)
extension WidgetActionSession.Execution {
    /// What the feedback line says about this execution, in the user's language.
    var feedbackMessage: String {
        if querying { return feedbackText("Checking the original operation…", "正在查询原操作的结果……") }
        if pending { return feedbackText("Working…", "正在处理……") }
        switch outcome {
        case .succeeded(let message), .failed(_, let message, _): return message
        case .cancelled: return feedbackText("Cancelled.", "已取消。")
        default: return feedbackText("The result is unknown.", "结果尚未确认。")
        }
    }
}

@available(iOS 18.0, *)
@MainActor struct WidgetActionFeedback: View {
    let record: WidgetActionSession.Execution
    @ObservedObject var session: WidgetActionSession
    @AccessibilityFocusState private var resultFocused: Bool
    @AccessibilityFocusState private var queryAccessibilityFocused: Bool
    @FocusState private var queryFocused: Bool
    @FocusState private var resultKeyboardFocused: Bool
    @State private var queryOwnedKeyboard = false
    @State private var queryOwnedAccessibility = false
    private func text(_ en: String, _ zh: String) -> String { feedbackText(en, zh) }
    private var message: String { record.feedbackMessage }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(message).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                .focusable()
                .focused($resultKeyboardFocused)
                .accessibilityFocused($resultFocused)
                .accessibilityIdentifier("action-result-\(record.nodeId)")
            if record.outcome == .unknown, record.queryable {
                Button {
                    if !record.querying {
                        queryOwnedKeyboard = queryFocused
                        queryOwnedAccessibility = queryAccessibilityFocused
                        session.recover(record.id)
                    }
                } label: {
                    Text(text("Check result", "查询结果"))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityValue(record.querying ? text("Checking", "正在查询") : "")
                .focused($queryFocused)
                .accessibilityFocused($queryAccessibilityFocused)
                .accessibilityIdentifier("action-query-\(record.nodeId)")
            }
        }
        .onChange(of: queryFocused) { _, focused in
            if !focused && record.querying && session.records[record.id]?.outcome == .unknown { queryOwnedKeyboard = false }
        }
        .onChange(of: queryAccessibilityFocused) { _, focused in
            if !focused && record.querying && session.records[record.id]?.outcome == .unknown { queryOwnedAccessibility = false }
        }
        .onAppear { AccessibilityNotification.Announcement(message).post() }
        .onChange(of: message) { _, next in
            AccessibilityNotification.Announcement(next).post()
        }
        .onChange(of: record.outcome) { _, next in
            if next != .unknown {
                if queryOwnedKeyboard { resultKeyboardFocused = true; queryOwnedKeyboard = false }
                if queryOwnedAccessibility { resultFocused = true; queryOwnedAccessibility = false }
            }
        }
    }
}
#endif
