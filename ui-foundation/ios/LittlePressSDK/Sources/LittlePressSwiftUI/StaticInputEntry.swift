import Foundation
import LittlePressSurfaceSpec

/// What a user types into an `lp.input-field`, which decides the keyboard it offers.
///
/// `validation` wins over `inputType` because it is what the field accepts: a `text` field
/// validated as `phone-sg` still wants a keyboard with digits. A `password` is a secret
/// whatever it is checked as. Compose (`staticInputEntry`) and Web (`inputEntryHints`) classify
/// the same way.
enum StaticInputEntry: Equatable {
    case text, multiline, password, email, url, phone, number, date, time, dateTime
}

func staticInputEntry(inputType: String?, validation: String?) -> StaticInputEntry {
    if inputType == "textarea" { return .multiline }
    if inputType == "password" { return .password }
    switch validation {
    case "email": return .email
    case "url": return .url
    case let profile? where profile.hasPrefix("phone-"): return .phone
    case "number", "integer": return .number
    case "iso-date": return .date
    default: break
    }
    switch inputType {
    case "email": return .email
    case "url": return .url
    case "tel": return .phone
    case "number": return .number
    case "date": return .date
    case "time": return .time
    case "datetime-local": return .dateTime
    default: return .text
    }
}

/// Platform-neutral keyboard traits, mapped to UIKit in `StaticSurfaceView` so macOS tests
/// can check them.
enum StaticKeyboardKind: Equatable { case standard, emailAddress, url, numbersAndPunctuation }
enum StaticCapitalization: Equatable { case sentences, never, characters }
enum StaticTextContent: Equatable { case emailAddress, url, telephoneNumber }

struct StaticInputTraits: Equatable {
    let keyboard: StaticKeyboardKind
    let content: StaticTextContent?
    let autocorrect: Bool
    let capitalization: StaticCapitalization
}

/// Structured values turn off autocorrect and capitalisation, which would otherwise rewrite
/// `mina@example.com` or a phone number as it is typed.
///
/// Phone numbers, numbers, dates and times use the numbers-and-punctuation keyboard: it has
/// the `+`, `-`, `.` and `:` those values need, and a Return key. The phone and decimal pads
/// have no Return key, so a Widget inside a Host's scroll view could not dismiss them.
func staticInputTraits(_ entry: StaticInputEntry) -> StaticInputTraits {
    switch entry {
    case .text, .multiline:
        return StaticInputTraits(keyboard: .standard, content: nil, autocorrect: true, capitalization: .sentences)
    case .password:
        // No content type: an answer's form is not a sign-in, so saved credentials are not
        // offered for it.
        return StaticInputTraits(keyboard: .standard, content: nil, autocorrect: false, capitalization: .never)
    case .email:
        return StaticInputTraits(keyboard: .emailAddress, content: .emailAddress, autocorrect: false, capitalization: .never)
    case .url:
        return StaticInputTraits(keyboard: .url, content: .url, autocorrect: false, capitalization: .never)
    case .phone:
        return StaticInputTraits(keyboard: .numbersAndPunctuation, content: .telephoneNumber, autocorrect: false, capitalization: .never)
    case .number, .date, .time:
        return StaticInputTraits(keyboard: .numbersAndPunctuation, content: nil, autocorrect: false, capitalization: .never)
    case .dateTime:
        // The ISO form needs the `T` separator, so letters are capitalised.
        return StaticInputTraits(keyboard: .numbersAndPunctuation, content: nil, autocorrect: false, capitalization: .characters)
    }
}

func staticInputTraits(_ props: [String: Any]) -> StaticInputTraits {
    staticInputTraits(staticInputEntry(inputType: props["inputType"] as? String, validation: props["validation"] as? String))
}

/// The name of a password field's show/hide button: what a tap does. Only Chinese is
/// translated; Web and Compose use the same words.
func staticPasswordToggleLabel(shown: Bool, locale: String?) -> String {
    if staticIsChineseLanguage(locale) { return shown ? "隐藏密码" : "显示密码" }
    return shown ? "Hide password" : "Show password"
}

/// What VoiceOver reads as a field's value. A password field never reads its value, shown or
/// not, only whether something is typed in it.
func staticFieldAccessibilityValue(_ value: String, password: Bool) -> String {
    if value.isEmpty { return "Empty" }
    return password ? "Filled" : value
}

/// What VoiceOver calls a form control: its visible label. The visible label marks a
/// required field with a red `*`, which VoiceOver would read as "star", so the spoken name
/// says "required" instead, as Web's `required` attribute makes a browser announce it.
/// Compose builds the same name (`staticFieldAccessibleName`).
func staticFieldAccessibleName(_ label: String?, required: Bool) -> String {
    let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let name = trimmed.isEmpty ? "Field" : (label ?? "Field")
    return required ? "\(name), required" : name
}

/// Glued to the end of a required field's visible label. The no-break space keeps the red `*`
/// on the same line as the label's last word; a plain space let a long label wrap the `*`
/// onto a line of its own. Compose (`requiredMarkedLabel`) joins the same way; Web puts the
/// `*` straight after the text, which does not break either.
let staticRequiredMarkSeparator = "\u{00A0}"

/// Where Return goes from each text field of a form: the next enabled `lp.input-field` in
/// reading order that sits in the same tab panel. A field missing from the result is the last
/// one and finishes editing. A field in another panel is not on screen, so Return never
/// opens a tab; Compose's `moveFocus(Next)` likewise reaches only what is composed.
func staticTextFieldSuccessors(_ form: StaticNode) -> [String: String] {
    var fields: [(id: String, panel: [String])] = []
    func visit(_ node: StaticNode, panel: [String]) {
        let name = foundationAliases[node.component] ?? node.component
        if name == "lp.input-field" {
            if node.props["disabled"] as? Bool != true { fields.append((node.id, panel)) }
            return
        }
        for (index, child) in node.children.enumerated() {
            visit(child, panel: name == "lp.tabs" ? panel + ["\(node.id)#\(index)"] : panel)
        }
    }
    visit(form, panel: [])
    var successors: [String: String] = [:]
    for (position, field) in fields.enumerated() {
        if let next = fields[(position + 1)...].first(where: { $0.panel == field.panel }) {
            successors[field.id] = next.id
        }
    }
    return successors
}
