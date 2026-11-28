import Foundation

/// Whether an action has a consequence the user must confirm. Answer five questions: does it spend
/// money, change permissions or settings, read or write private data, send anything outside this
/// app, or do something that cannot be undone? Any "yes" means `.confirm`.
/// See docs/architecture/surface-pipeline.md.
public enum AegisConsequence: Sendable {
    case none
    case confirm
}

/// What the out-of-frame confirmation shows. Every string is Host text shown as plain text. Each
/// top-level key of the program's raw JSON arguments must appear as the `arg` of a field, a
/// `programText` entry or a `notShown` entry, or the call is refused.
public struct AegisConfirmation {
    /// A value the Host looked up or computed for an argument that affects the result.
    public struct Field {
        public let arg: String
        public let label: String
        public let value: String
        public init(arg: String, label: String, value: String) {
            self.arg = arg
            self.label = label
            self.value = value
        }
    }

    /// Free text that comes from the program, e.g. a message body; shown quoted as program content.
    public struct ProgramText {
        public let arg: String
        public let label: String
        public let text: String
        public init(arg: String, label: String, text: String) {
            self.arg = arg
            self.label = label
            self.text = text
        }
    }

    /// An argument that is not shown, with the reason it does not affect the result.
    public struct NotShown {
        public let arg: String
        public let reason: String
        public init(arg: String, reason: String) {
            self.arg = arg
            self.reason = reason
        }
    }

    /// The action in the Host's own words, e.g. "Place order".
    public let title: String
    public let fields: [Field]
    public let programText: [ProgramText]
    public let notShown: [NotShown]

    public init(title: String, fields: [Field], programText: [ProgramText] = [], notShown: [NotShown] = []) {
        self.title = title
        self.fields = fields
        self.programText = programText
        self.notShown = notShown
    }
}

/// The checked text the SDK panel shows; argument names and reasons are not displayed.
struct AegisShownConfirmation: Equatable {
    struct Line: Equatable {
        let label: String
        let text: String
    }

    let title: String
    let fields: [Line]
    let programText: [Line]
}

enum AegisConfirmationCheck {
    static let textLimit = 2_000
    static let totalLimit = 8_000

    enum Result: Equatable {
        case shown(AegisShownConfirmation)
        case refused(String)
    }

    /// The Host's description, checked against the program's raw top-level argument keys. Lengths
    /// are UTF-16 units, as on the Web.
    static func check(_ description: AegisConfirmation, keys: [String]) -> Result {
        func present(_ text: String) -> Bool {
            text.unicodeScalars.contains { !AegisAdmission.isJavaScriptTrimWhitespace($0) }
        }
        guard present(description.title) else { return .refused("confirmation_incomplete") }
        var shown = Set<String>()
        var hidden = Set<String>()
        var fields: [AegisShownConfirmation.Line] = []
        var programText: [AegisShownConfirmation.Line] = []
        var total = description.title.utf16.count
        for field in description.fields {
            guard present(field.label) else { return .refused("confirmation_incomplete") }
            guard field.value.utf16.count <= textLimit else { return .refused("confirmation_too_long") }
            total += field.label.utf16.count + field.value.utf16.count
            shown.insert(field.arg)
            fields.append(.init(label: field.label, text: field.value))
        }
        for entry in description.programText {
            guard present(entry.label) else { return .refused("confirmation_incomplete") }
            guard entry.text.utf16.count <= textLimit else { return .refused("confirmation_too_long") }
            total += entry.label.utf16.count + entry.text.utf16.count
            shown.insert(entry.arg)
            programText.append(.init(label: entry.label, text: entry.text))
        }
        for entry in description.notShown {
            guard present(entry.reason) else { return .refused("confirmation_incomplete") }
            hidden.insert(entry.arg)
        }
        guard total <= totalLimit else { return .refused("confirmation_too_long") }
        let named = Set(keys)
        // Every argument accounted for exactly once as shown or not shown, and nothing invented.
        guard keys.allSatisfy({ shown.contains($0) != hidden.contains($0) }),
              shown.union(hidden).isSubset(of: named) else { return .refused("confirmation_incomplete") }
        return .shown(AegisShownConfirmation(title: description.title, fields: fields, programText: programText))
    }
}

/// What a Host that draws its own confirmation shows, built from the checked `describe` result.
/// Every string is plain text; `programText` comes from the program and must look quoted.
public struct AegisConfirmationRequest: Identifiable {
    public struct Field {
        public let label: String
        public let value: String
    }

    public struct ProgramText {
        public let label: String
        public let text: String
    }

    public let id = UUID()
    /// The registered action name, e.g. "order.submit".
    public let action: String
    public let title: String
    public let fields: [Field]
    public let programText: [ProgramText]

    init(action: String, shown: AegisShownConfirmation) {
        self.action = action
        title = shown.title
        fields = shown.fields.map { Field(label: $0.label, value: $0.text) }
        programText = shown.programText.map { ProgramText(label: $0.label, text: $0.text) }
    }
}
