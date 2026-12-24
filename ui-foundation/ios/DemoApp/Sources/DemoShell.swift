import SwiftUI

/// The parts Chat, Aegis and Examples share.

/// An empty section: `content` rests just above the composer, where a thumb reaches it, and scrolls
/// when the screen is shorter than it is.
@available(iOS 18.0, *)
struct EmptySection<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        GeometryReader { screen in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Spacer(minLength: 0)
                    content
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .frame(maxWidth: Shell.readingWidth, minHeight: screen.size.height, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
        }
    }
}

/// The heading of an empty section.
struct SectionHeading: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.title2.weight(.semibold))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Rows of words to send as they are, each one tap away.
struct SuggestionRows: View {
    let suggestions: [String]
    let onChoose: (String) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(suggestions.enumerated()), id: \.offset) { index, suggestion in
                if index > 0 { HairLine() }
                Button { onChoose(suggestion) } label: {
                    HStack(spacing: 12) {
                        Text(suggestion).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Shell.quiet)
                    }
                    .padding(.vertical, 14)
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("suggestion-\(index)")
            }
        }
    }
}

struct HairLine: View {
    var body: some View { Rectangle().fill(Shell.line).frame(height: 1).accessibilityHidden(true) }
}

/// What the person said, on the right in a grey bubble.
struct UserBubble: View {
    let text: String

    var body: some View {
        Text(text)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Shell.strongFill, in: RoundedRectangle(cornerRadius: 20))
            .textSelection(.enabled)
            .padding(.leading, 48)
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct ProblemCard: View {
    let message: String

    var body: some View {
        Text(message)
            .font(.subheadline)
            .foregroundStyle(Shell.problem)
            .fixedSize(horizontal: false, vertical: true)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Shell.problemFill, in: RoundedRectangle(cornerRadius: 14))
    }
}

/// The field at the bottom of Chat and Aegis: a grey pill with round buttons in it, which the section
/// draws because what they do changes (send, stop, call). Return sends, on a keyboard and on the
/// screen; Shift+Return on a keyboard starts a line.
@available(iOS 18.0, *)
struct Composer<Buttons: View>: View {
    @Binding var text: String
    let placeholder: String
    let label: String
    let fieldID: String
    let onSend: () -> Void
    @ViewBuilder var buttons: Buttons
    @State private var newline = false

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(1...5)
                .submitLabel(.send)
                .padding(.vertical, 11)
                .frame(minHeight: 44)
                .accessibilityLabel(label)
                .accessibilityIdentifier(fieldID)
                .onKeyPress(.return, phases: .down) { press in
                    guard !press.modifiers.contains(.shift) else {
                        newline = true
                        return .ignored
                    }
                    onSend()
                    return .handled
                }
                .onChange(of: text) { before, after in
                    if newline {
                        newline = false
                    } else if isBareNewlineInsertion(before, after) {
                        text = before
                        onSend()
                    }
                }
            buttons
        }
        .padding(.leading, 18)
        .padding([.trailing, .vertical], 4)
        .background(Shell.fill, in: RoundedRectangle(cornerRadius: 26))
    }
}

/// True when `after` is `before` with one line break put in, which is what the screen's Return key
/// does to a field that wraps. A pasted text with several lines is not.
func isBareNewlineInsertion(_ before: String, _ after: String) -> Bool {
    guard after.count == before.count + 1 else { return false }
    let same = zip(before, after).prefix { $0 == $1 }.count
    var rest = Array(after)
    return rest.remove(at: same) == "\n" && rest == Array(before)
}

/// The composer's round button, in the ink colour, or plain for the second one.
struct ComposerButton: View {
    let icon: String
    let label: String
    var plain = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(plain ? Shell.ink : enabled ? Shell.page : Shell.quiet)
                .frame(width: 44, height: 44)
                .background(plain ? Color.clear : enabled ? Shell.ink : Shell.strongFill, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// In the composer's place until a model is connected: what connecting one gives, and the button.
struct ConnectModelBar: View {
    let onConnect: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(cityWalkText("Connect a model to ask your own", "连上模型，就能自己提问"))
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onConnect) {
                Text(cityWalkText("Connect", "连接模型"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Shell.page)
                    .padding(.horizontal, 18)
                    .frame(minHeight: 44)
                    .background(Shell.ink, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-setup")
        }
        .padding(.leading, 18)
        .padding([.trailing, .vertical], 4)
        .background(Shell.fill, in: RoundedRectangle(cornerRadius: 26))
    }
}

@available(iOS 18.0, *)
extension View {
    /// The bar at the bottom of Chat and Aegis, over the page colour.
    func composerPlace() -> some View {
        frame(maxWidth: Shell.readingWidth)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(Shell.page)
    }
}
