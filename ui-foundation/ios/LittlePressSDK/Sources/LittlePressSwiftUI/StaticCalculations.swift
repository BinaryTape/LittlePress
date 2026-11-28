import Foundation
import LittlePressSurfaceSpec

/// What a person sees of a local calculation (`local-calculation-v1`), with Web's text
/// (`renderer-web/src/controls/calculations.ts`, `fieldMessages.ts`) and Compose's (`StaticCalculations.kt`):
///
/// - An amount that cannot be calculated keeps its place as `—`, named "unavailable".
/// - A field a calculation reads shows its own rule as it is typed. Only that field says why; the
///   amounts depending on it do not repeat it.
/// - A failure no field explains (division by zero, overflow) is said once below the surface.
/// - Integer rules and calculation reasons read the surface `locale` / `language`: Chinese for
///   `zh…`, English otherwise. Other built-in prompts stay English, as on Web.
///
/// The evaluation itself is the runtime's (`CalculationSession`). The shared cases, messages
/// included, are `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`.
func staticSurfaceLanguage(_ hints: [String: Any]) -> String? {
    hints["locale"] as? String ?? hints["language"] as? String
}

func staticIsChineseLanguage(_ locale: String?) -> Bool { locale?.lowercased().hasPrefix("zh") == true }

struct StaticFieldCopy {
    let invalidInteger: String
    let range: (Int64?, Int64?) -> String
    let step: (Int64, Int64) -> String
    let fieldPrefix: (String, String) -> String
    let unavailable: String
    let unavailableLong: String
}

private let chineseCopy = StaticFieldCopy(
    invalidInteger: "请输入整数，不要有空格、小数点或指数写法。",
    range: { minimum, maximum in
        if let minimum, let maximum { return "请输入 \(minimum) 到 \(maximum) 之间的整数。" }
        if let minimum { return "请输入不小于 \(minimum) 的整数。" }
        return "请输入不大于 \(maximum.map(String.init) ?? "undefined") 的整数。"
    },
    step: { step, minimum in "请输入从 \(minimum) 开始、步长为 \(step) 的整数。" },
    fieldPrefix: { label, message in "\(label)：\(message)" },
    unavailable: "不可用",
    unavailableLong: "金额暂不可用。请修改标红的输入。"
)

private let englishCopy = StaticFieldCopy(
    invalidInteger: "Enter a whole number without spaces, decimals or an exponent.",
    range: { minimum, maximum in
        if let minimum, let maximum { return "Enter a whole number from \(minimum) to \(maximum)." }
        if let minimum { return "Enter a whole number of at least \(minimum)." }
        return "Enter a whole number of at most \(maximum.map(String.init) ?? "undefined")."
    },
    step: { step, minimum in "Enter a whole number in steps of \(step), starting at \(minimum)." },
    fieldPrefix: { label, message in "\(label): \(message)" },
    unavailable: "unavailable",
    unavailableLong: "Amounts are unavailable. Fix the highlighted input."
)

/// Only Chinese is translated; any other locale reads English.
func staticFieldCopy(_ locale: String?) -> StaticFieldCopy { staticIsChineseLanguage(locale) ? chineseCopy : englishCopy }

/// Why a calculation failed, for the surface summary or a text that holds the calculation.
func staticCalculationMessage(_ failure: CalculationFailure, locale: String?) -> String {
    if let message = failure.message { return message }
    if staticIsChineseLanguage(locale) {
        switch failure.code {
        case "invalid_integer": return "请输入有效整数，或选择整数选项后重新计算。"
        case "invalid_input": return "请修改输入或选择可用的选项后重新计算。"
        case "division_by_zero": return "除数不能为 0，请修改除数后重新计算。"
        case "calculation_overflow": return "结果超出支持的计算范围，请减小输入后重试。"
        case "unsupported_currency": return "当前币种不支持本地计算。"
        case "calculation_budget": return "计算超过支持的大小，请重新生成内容。"
        default: return "无法计算，请重新生成内容。"
        }
    }
    switch failure.code {
    case "invalid_integer": return "Enter a valid whole number or choose an integer option to calculate this amount."
    case "invalid_input": return "Correct the input or choose an available option to calculate this amount."
    case "division_by_zero": return "The divisor cannot be zero. Change the divisor to calculate this amount."
    case "calculation_overflow": return "This result exceeds the supported calculation range. Reduce the input and try again."
    case "unsupported_currency": return "This currency is not supported for local calculation."
    case "calculation_budget": return "This calculation exceeds the supported size."
    default: return "This amount cannot be calculated. Generate the content again."
    }
}

/// The text a failed local check shows: integer rules in the surface language, others as the rule says.
func staticFieldErrorMessage(_ error: StaticFieldValidationError, props: [String: Any], locale: String?) -> String {
    let copy = staticFieldCopy(locale)
    func bound(_ value: Any?) -> Int64? {
        guard let value else { return nil }
        let number = staticJsNumber(value)
        return staticIsSafeInteger(number) ? Int64(number) : nil
    }
    let step = bound(props["step"]).flatMap { $0 > 0 ? $0 : nil } ?? 1
    switch error.code {
    case "invalid_integer": return copy.invalidInteger
    case "integer_range": return copy.range(bound(props["min"]), bound(props["max"]))
    case "integer_step": return copy.step(step, bound(props["min"]) ?? 0)
    default: return error.message
    }
}

func staticFieldMessageWithLabel(_ label: String?, _ message: String, locale: String?) -> String {
    guard let label, !label.isEmpty else { return message }
    return staticFieldCopy(locale).fieldPrefix(label, message)
}

private let choiceComponents: Set<String> = ["lp.select", "lp.choice-group"]

/// The rule a calculation applies to a control it reads: the control's own local check, then, for
/// a select or a choice group, whether every chosen value is still an enabled option. A refresh can
/// withdraw an option the user chose; a disabled option the value already holds stays valid.
func staticCalculationFieldError(_ node: StaticNode) -> StaticFieldValidationError? {
    let name = foundationAliases[node.component] ?? node.component
    guard staticFieldComponents.contains(name) else { return nil }
    if let error = staticFieldValidationError(component: node.component, props: node.props) { return error }
    guard choiceComponents.contains(name), node.props["disabled"] as? Bool != true else { return nil }
    let value = node.props["value"]
    let chosen: [Any]
    if value == nil || value is NSNull { chosen = [] }
    else if let list = value as? [Any] { chosen = list }
    else if let text = value as? String, text.isEmpty { chosen = [] }
    else { chosen = [value!] }
    let held = Set(chosen.compactMap { $0 as? String })
    let available = Set(staticControlOptions(node.props)
        .filter { !$0.value.isEmpty && !$0.label.isEmpty && (!$0.disabled || held.contains($0.value)) }
        .map(\.value))
    if chosen.allSatisfy({ ($0 as? String).map(available.contains) ?? false }) { return nil }
    return StaticFieldValidationError(code: "draft_unavailable",
                                      message: "This selection is no longer available. Choose another option or clear the selection.")
}

/// The field rules Foundation's renderers apply before a local calculation reads a control. Pass it
/// to `WidgetSurfaceDecoder.decode` or `StaticSurfaceDecoder.prepare` when rendering a surface
/// decoded outside `LittlePressWidgetSurface`, which applies it already.
public let staticCalculationFieldCheck: CalculationFieldCheck = { node, hints in
    guard let error = staticCalculationFieldError(node) else { return nil }
    let locale = staticSurfaceLanguage(hints)
    return staticFieldMessageWithLabel(node.props["label"] as? String, staticFieldErrorMessage(error, props: node.props, locale: locale), locale: locale)
}

/// The failure an `lp.stat` value holds, or nil.
func staticStatFailure(_ props: [String: Any]) -> CalculationFailure? { CalculationFailure.from(props["value"]) }

/// The reasons said once below the surface: failed amounts no field explains, each reason once, in
/// reading order. A field's own message already explains `invalid_input` with a message.
func staticCalculationSummary(_ root: StaticNode, locale: String?) -> [String] {
    var reasons: [String] = []
    func visit(_ node: StaticNode) {
        if foundationAliases[node.component] ?? node.component == "lp.stat",
           let failure = staticStatFailure(node.props), !(failure.code == "invalid_input" && failure.message != nil) {
            let reason = staticCalculationMessage(failure, locale: locale)
            if !reasons.contains(reason) { reasons.append(reason) }
        }
        node.children.forEach(visit)
    }
    visit(root)
    return reasons
}
