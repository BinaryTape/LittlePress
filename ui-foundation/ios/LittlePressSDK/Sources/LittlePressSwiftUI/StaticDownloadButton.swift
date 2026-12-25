#if canImport(UIKit)
import SwiftUI
import UIKit
import LittlePressContracts

/// What `LPDownload_Default` says after a save, in English or Chinese (the surface's language).
/// It never includes data values; the file name is fine.
struct DownloadCopy {
    let saved: (String) -> String
    let tooLarge: String
    let invalidData: String
    let saveFailed: String

    init(chinese: Bool) {
        if chinese {
            saved = { "已保存 \($0)" }
            tooLarge = "文件超过 1 MB，无法保存。"
            invalidData = "这份数据无法保存为文件。"
            saveFailed = "文件没有保存成功，请重试。"
        } else {
            saved = { "Saved \($0)" }
            tooLarge = "This file is larger than 1 MB, so it can't be saved."
            invalidData = "This data can't be saved as a file."
            saveFailed = "The file couldn't be saved. Try again."
        }
    }

    func message(for error: DownloadExportError) -> String {
        error == .tooLarge ? tooLarge : invalidData
    }
}

/// `LPDownload_Default`: a button drawn like an `LPButton_Default` with intent `ink` and a leading
/// `download` icon. A tap writes the bound `/data/` value as CSV or JSON and hands the file to the
/// Host's `saveFile`, or else to the share sheet. It is inert while the answer streams and while a
/// save is under way. A read-only preview draws it disabled; an interactive surface with no way to
/// save draws nothing.
@available(iOS 18.0, *)
@MainActor struct StaticDownloadButton: View {
    let node: StaticNode
    let context: StaticRenderContext
    @Environment(\.lpFillWidth) private var fillWidth
    @State private var saving = false
    @State private var error: String?
    /// The UIKit view under the button: where the share sheet is presented from (its popover
    /// points at the button on iPad).
    @State private var anchor = DownloadAnchor()
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 16
    @ScaledMetric(relativeTo: .caption) private var errorSize: CGFloat = 12

    private var format: DownloadFormat? { DownloadFormat(rawValue: node.props["format"] as? String ?? "") }
    private var label: String { staticDisplayText(node.props["label"]) ?? "Download" }
    private var copy: DownloadCopy { DownloadCopy(chinese: staticIsChineseLanguage(staticSurfaceLanguage(context.rendererHints))) }
    private var usesShareSheet: Bool { context.saveFile == nil && context.platformSavesFiles }
    /// An interactive surface shows the button only when a file can go somewhere.
    private var shown: Bool { format != nil && (!context.interactive || context.saveFile != nil || context.platformSavesFiles) }
    private var enabled: Bool { context.interactive && !context.answerStreaming && !saving }

    var body: some View {
        if shown {
            VStack(alignment: .leading, spacing: 6) {
                // The button is read first and its error after it. Without an explicit order, iOS 27
                // reads the error first: the button's accessibility frame (its touch target) reaches
                // below its drawn edge, over the error.
                button.accessibilitySortPriority(1)
                if let error {
                    Text(error)
                        .font(AppearanceText(context.appearance, scaled: errorSize, base: 12).role(.labelSmall, weight: 500).font)
                        .foregroundStyle(context.colors.tone("danger"))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .contain)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var button: some View {
        let font = AppearanceText(context.appearance, scaled: buttonSize, base: 14).role(.labelLarge, weight: 500).font
        return Button(action: start) {
            HStack(spacing: 7) {
                if let icon = LucideIcon("download", size: iconSize) { icon.accessibilityHidden(true) }
                Text(label).font(font).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 11).padding(.horizontal, 17)
            .frame(minHeight: CGFloat(minTouchFor(44, context.appearance)))
            .frame(maxWidth: fillWidth ? .infinity : nil)
            .foregroundStyle(context.colors.actionText)
            .background(context.colors.actionBackground)
            .clipShape(RoundedRectangle(cornerRadius: 7))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Dimmed like a locked `lp.button`; a read-only preview keeps full contrast.
        .opacity(context.interactive && !enabled ? 0.55 : 1)
        .disabled(!enabled)
        .accessibilityLabel(label)
        .accessibilityValue(context.interactive ? "" : "Read only preview")
        .background { if usesShareSheet { DownloadAnchorView(anchor: anchor).accessibilityHidden(true) } }
    }

    private func start() {
        guard enabled, let format else { return }
        let copy = self.copy
        error = nil
        let name = DownloadExport.filename(node.props["filename"] as? String ?? "", format: format)
        let bytes: Data
        do {
            bytes = try DownloadExport.export(node.props["data"], format: format, columns: node.props["columns"])
        } catch {
            fail(copy.message(for: error as? DownloadExportError ?? .invalidData))
            return
        }
        let save: LittlePressFileSaver
        if let host = context.saveFile {
            save = host
        } else if context.platformSavesFiles {
            let anchor = self.anchor
            save = { name, _, bytes in try await DownloadShareSheet.share(name: name, bytes: bytes, from: anchor.view) }
        } else { return }
        saving = true
        Task { @MainActor in
            do {
                let result = try await save(name, format.mime, bytes)
                saving = false
                if result == .saved { announce(copy.saved(name)) }
            } catch {
                saving = false
                fail(copy.saveFailed)
            }
        }
    }

    private func fail(_ message: String) {
        error = message
        announce(message)
    }

    private func announce(_ message: String) {
        AccessibilityNotification.Announcement(message).post()
    }
}

/// Holds the UIKit view under a download button, for presenting the share sheet.
@MainActor final class DownloadAnchor {
    weak var view: UIView?
}

private struct DownloadAnchorView: UIViewRepresentable {
    let anchor: DownloadAnchor

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        anchor.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { anchor.view = view }
}

/// The default way to save a file when the Host passes no `saveFile`: the system share sheet with
/// the file (Save to Files, AirDrop, Mail and the like). The file is written under its sanitised
/// name to a new directory in the temporary directory and removed when the sheet closes.
@MainActor enum DownloadShareSheet {
    enum Failure: Error { case noWindow }

    /// The share sheet exists on iOS, iPadOS and Mac Catalyst.
    static var isAvailable: Bool {
        #if os(iOS)
        true
        #else
        false
        #endif
    }

    static func share(name: String, bytes: Data, from anchor: UIView?) async throws -> LittlePressSaveResult {
        #if os(iOS)
        try await withTemporaryFile(name: name, bytes: bytes) { file in
            try await present(file, from: anchor)
        }
        #else
        throw Failure.noWindow
        #endif
    }

    /// Runs `body` with `bytes` written to `<tmp>/LittlePressDownload-<uuid>/<name>`, then removes
    /// that directory whatever `body` did.
    static func withTemporaryFile<T>(name: String, bytes: Data, _ body: (URL) async throws -> T) async throws -> T {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory.appendingPathComponent("LittlePressDownload-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: directory) }
        let file = directory.appendingPathComponent(name, isDirectory: false)
        try bytes.write(to: file, options: .withoutOverwriting)
        return try await body(file)
    }

    #if os(iOS)
    /// Presents a `UIActivityViewController` for `file` from the topmost controller of the anchor's
    /// window: completed means saved, dismissed means cancelled, an activity error is a failure.
    private static func present(_ file: URL, from anchor: UIView?) async throws -> LittlePressSaveResult {
        guard let anchor, var presenter = anchor.window?.rootViewController else { throw Failure.noWindow }
        while let next = presenter.presentedViewController, !next.isBeingDismissed { presenter = next }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = anchor
        sheet.popoverPresentationController?.sourceRect = anchor.bounds
        let finished = DownloadAnchorOnce()
        return try await withCheckedThrowingContinuation { continuation in
            sheet.completionWithItemsHandler = { _, completed, _, error in
                guard finished.claim() else { return }
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: completed ? .saved : .cancelled) }
            }
            presenter.present(sheet, animated: true)
        }
    }
    #endif
}

/// Lets the share sheet's completion resume its caller only once.
private final class DownloadAnchorOnce: @unchecked Sendable {
    private var done = false
    private let lock = NSLock()
    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}
#endif
