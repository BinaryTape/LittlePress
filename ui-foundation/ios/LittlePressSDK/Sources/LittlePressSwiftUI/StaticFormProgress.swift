import Foundation
import LittlePressSurfaceSpec

/// One form's validation over its current values, the Web renderer's `validateForm`
/// (`renderer-web/src/controls/formProgress.ts`) and Compose's `staticValidateForm`: the progress
/// line, the submit button's muted state and hint, and the submit itself all read it.
///
/// A control counts when it is drawn and can be edited: one hidden by its own or an ancestor's
/// `visible` is not drawn, and a disabled one is never checked. The shared case table is
/// `ui-foundation/surface/contracts/fixtures/renderer/form-progress.json`, copied into the test bundle by
/// `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
/// Whether a control is marked and announced as required. A control its author disabled is never
/// checked or counted, so it is not required either; one held only for a while (the answer
/// streams, the Host disabled the form) keeps its mark, since it will be counted.
func staticRequiredShown(_ props: [String: Any]) -> Bool {
    props["required"] as? Bool == true && props["disabled"] as? Bool != true
}

struct StaticFormFieldCheck {
    let node: StaticNode
    let required: Bool
    let error: StaticFieldValidationError?
}

struct StaticFormValidation {
    let fields: [StaticFormFieldCheck]
    /// Required controls that are counted (N).
    var requiredTotal: Int { fields.filter(\.required).count }
    /// Of those, the ones whose value passes (X).
    var requiredDone: Int { fields.filter { $0.required && $0.error == nil }.count }
    /// The first counted control, required or not, whose value fails: a submit stops on it.
    var firstInvalid: StaticNode? { fields.first { $0.error != nil }?.node }
}

private func staticIsHidden(_ props: [String: Any]) -> Bool {
    guard let visible = props["visible"] as? NSNumber, CFGetTypeID(visible) == CFBooleanGetTypeID() else { return false }
    return !visible.boolValue
}

func staticValidateForm(_ form: StaticNode) -> StaticFormValidation {
    var fields: [StaticFormFieldCheck] = []
    func visit(_ node: StaticNode) {
        if staticIsHidden(node.props) { return }
        let name = foundationAliases[node.component] ?? node.component
        if staticFieldComponents.contains(name) {
            if node.props["disabled"] as? Bool == true { return }
            fields.append(StaticFormFieldCheck(
                node: node,
                required: node.props["required"] as? Bool == true && name != "lp.slider",
                error: staticFieldValidationError(component: node.component, props: node.props)))
            return
        }
        node.children.forEach(visit)
    }
    form.children.forEach(visit)
    return StaticFormValidation(fields: fields)
}

/// The submit button: `unavailable` is truly disabled (the answer streams, the Host disabled the
/// form, or a submit is running); `incomplete` is a working button drawn muted while required
/// fields are left; `ready` otherwise.
enum StaticFormSubmitState: String {
    case unavailable, incomplete, ready
}

func staticFormSubmitState(available: Bool, validation: StaticFormValidation) -> StaticFormSubmitState {
    if !available { return .unavailable }
    return validation.requiredDone < validation.requiredTotal ? .incomplete : .ready
}

/// What the progress line counts. Its announcement follows changes to this pair only, so a
/// keystroke that leaves X and N alone says nothing.
struct StaticFormProgressCount: Equatable {
    let done: Int
    let total: Int
}

/// The progress line as drawn (`shown`) and as read and announced (`spoken`).
struct StaticFormProgressCopy: Equatable {
    let shown: String
    let spoken: String
}

func staticFormProgressCopy(done: Int, total: Int, locale: String?) -> StaticFormProgressCopy {
    staticIsChineseLanguage(locale)
        ? StaticFormProgressCopy(shown: "必填 \(done)/\(total)", spoken: "必填项已完成 \(done) 项，共 \(total) 项")
        : StaticFormProgressCopy(shown: "Required \(done)/\(total)", spoken: "\(done) of \(total) required fields done")
}

/// The submit button's hint while required fields are missing.
func staticRequiredFieldsLeft(_ left: Int, locale: String?) -> String {
    if staticIsChineseLanguage(locale) { return "还有 \(left) 项必填" }
    return left == 1 ? "1 required field left" : "\(left) required fields left"
}
