package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.CalculationFailure
import ai.littlepress.sdk.runtime.CalculationFieldCheck
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * What a person sees of a local calculation (`local-calculation-v1`), with Web's text
 * (`renderer-web/src/controls/calculations.ts`, `fieldMessages.ts`):
 *
 * - An amount that cannot be calculated keeps its place as `—`, named "unavailable".
 * - A field a calculation reads shows its own rule as it is typed. Only that field says why;
 *   the amounts depending on it do not repeat it.
 * - A failure no field explains (division by zero, overflow) is said once below the surface.
 * - Integer rules and calculation reasons read the surface `locale` / `language`: Chinese for
 *   `zh…`, English otherwise. Other built-in prompts stay English, as on Web.
 *
 * The evaluation itself is the runtime's ([ai.littlepress.sdk.runtime.CalculationSession]). The
 * shared cases, messages included, are `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`.
 */
internal fun staticSurfaceLanguage(hints: JsonObject): String? = hints.string("locale") ?: hints.string("language")

internal fun isChineseLanguage(locale: String?): Boolean = locale?.lowercase()?.startsWith("zh") == true

internal class StaticFieldCopy(
    val invalidInteger: String,
    val range: (minimum: Long?, maximum: Long?) -> String,
    val step: (step: Long, minimum: Long) -> String,
    val fieldPrefix: (label: String, message: String) -> String,
    val unavailable: String,
    val unavailableLong: String,
    val showPassword: String,
    val hidePassword: String,
    /** What a screen reader hears in place of a password's value. */
    val hiddenValue: String,
)

private val chineseCopy = StaticFieldCopy(
    invalidInteger = "请输入整数，不要有空格、小数点或指数写法。",
    range = { minimum, maximum ->
        when {
            minimum != null && maximum != null -> "请输入 $minimum 到 $maximum 之间的整数。"
            minimum != null -> "请输入不小于 $minimum 的整数。"
            else -> "请输入不大于 ${maximum ?: "undefined"} 的整数。"
        }
    },
    step = { step, minimum -> "请输入从 $minimum 开始、步长为 $step 的整数。" },
    fieldPrefix = { label, message -> "$label：$message" },
    unavailable = "不可用",
    unavailableLong = "金额暂不可用。请修改标红的输入。",
    showPassword = "显示密码",
    hidePassword = "隐藏密码",
    hiddenValue = "已隐藏",
)

private val englishCopy = StaticFieldCopy(
    invalidInteger = "Enter a whole number without spaces, decimals or an exponent.",
    range = { minimum, maximum ->
        when {
            minimum != null && maximum != null -> "Enter a whole number from $minimum to $maximum."
            minimum != null -> "Enter a whole number of at least $minimum."
            else -> "Enter a whole number of at most ${maximum ?: "undefined"}."
        }
    },
    step = { step, minimum -> "Enter a whole number in steps of $step, starting at $minimum." },
    fieldPrefix = { label, message -> "$label: $message" },
    unavailable = "unavailable",
    unavailableLong = "Amounts are unavailable. Fix the highlighted input.",
    showPassword = "Show password",
    hidePassword = "Hide password",
    hiddenValue = "Hidden",
)

/** Only Chinese is translated; any other locale reads English. The password toggle reads the same way, as on Web. */
internal fun staticFieldCopy(locale: String?): StaticFieldCopy = if (isChineseLanguage(locale)) chineseCopy else englishCopy

/** Why a calculation failed, for the surface summary or a text that holds the calculation. */
internal fun staticCalculationMessage(failure: CalculationFailure, locale: String?): String {
    failure.message?.let { return it }
    return if (isChineseLanguage(locale)) when (failure.code) {
        "invalid_integer" -> "请输入有效整数，或选择整数选项后重新计算。"
        "invalid_input" -> "请修改输入或选择可用的选项后重新计算。"
        "division_by_zero" -> "除数不能为 0，请修改除数后重新计算。"
        "calculation_overflow" -> "结果超出支持的计算范围，请减小输入后重试。"
        "unsupported_currency" -> "当前币种不支持本地计算。"
        "calculation_budget" -> "计算超过支持的大小，请重新生成内容。"
        else -> "无法计算，请重新生成内容。"
    } else when (failure.code) {
        "invalid_integer" -> "Enter a valid whole number or choose an integer option to calculate this amount."
        "invalid_input" -> "Correct the input or choose an available option to calculate this amount."
        "division_by_zero" -> "The divisor cannot be zero. Change the divisor to calculate this amount."
        "calculation_overflow" -> "This result exceeds the supported calculation range. Reduce the input and try again."
        "unsupported_currency" -> "This currency is not supported for local calculation."
        "calculation_budget" -> "This calculation exceeds the supported size."
        else -> "This amount cannot be calculated. Generate the content again."
    }
}

/** The text a failed local check shows: integer rules in the surface language, others as the rule says. */
internal fun staticFieldErrorMessage(error: FieldValidationError, props: JsonObject, locale: String?): String {
    val copy = staticFieldCopy(locale)
    fun bound(value: JsonElement?): Long? =
        value?.let(::staticJsNumber)?.takeIf { it.isFinite() && kotlin.math.floor(it) == it && kotlin.math.abs(it) <= 9_007_199_254_740_991.0 }?.toLong()
    val step = bound(props["step"])?.takeIf { it > 0 } ?: 1L
    return when (error.code) {
        "invalid_integer" -> copy.invalidInteger
        "integer_range" -> copy.range(bound(props["min"]), bound(props["max"]))
        "integer_step" -> copy.step(step, bound(props["min"]) ?: 0L)
        else -> error.message
    }
}

internal fun staticFieldMessageWithLabel(label: String?, message: String, locale: String?): String =
    if (label.isNullOrEmpty()) message else staticFieldCopy(locale).fieldPrefix(label, message)

private val choiceComponents = setOf("lp.select", "lp.choice-group")

/**
 * The rule a calculation applies to a control it reads: the control's own local check, then, for
 * a select or a choice group, whether every chosen value is still an enabled option. A refresh can
 * withdraw an option the user chose; a disabled option the value already holds stays valid.
 */
internal fun staticCalculationFieldError(node: StaticNode): FieldValidationError? {
    val name = canonicalStaticName(node.component)
    if (name !in staticFieldComponents) return null
    staticFieldValidationError(node.component, node.props)?.let { return it }
    if (name !in choiceComponents || node.props.flag("disabled")) return null
    val value = node.props["value"]
    val chosen: List<JsonElement> = when (value) {
        null, JsonNull -> emptyList()
        is JsonArray -> value
        is JsonPrimitive -> if (value.isString && value.content.isEmpty()) emptyList() else listOf(value)
        else -> listOf(value)
    }
    val held = chosen.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.toSet()
    val available = staticControlOptions(node.props)
        .filter { it.value.isNotEmpty() && it.label.isNotEmpty() && (!it.disabled || it.value in held) }
        .mapTo(mutableSetOf()) { it.value }
    if (chosen.all { (it as? JsonPrimitive)?.isString == true && it.content in available }) return null
    return FieldValidationError("draft_unavailable", "This selection is no longer available. Choose another option or clear the selection.")
}

/**
 * The field rules Foundation's renderers apply before a local calculation reads a control. Pass it
 * to `WidgetSurfaceDecoder.decode` or `StaticSurfaceDecoder.prepare` when rendering a surface
 * decoded outside `LittlePressWidgetSurface`, which applies it already.
 */
object StaticCalculationFieldCheck : CalculationFieldCheck {
    override fun invalidMessage(node: StaticNode, rendererHints: JsonObject): String? {
        val error = staticCalculationFieldError(node) ?: return null
        val locale = staticSurfaceLanguage(rendererHints)
        return staticFieldMessageWithLabel(node.props.text("label")?.takeIf { it.isNotEmpty() },
            staticFieldErrorMessage(error, node.props, locale), locale)
    }
}

/** The failure an `lp.stat` value holds, or null. */
internal fun staticStatFailure(node: StaticNode): CalculationFailure? = CalculationFailure.from(node.props["value"])

/** A text prop: the reason when it holds a failed calculation, else its text. */
internal fun JsonObject.calculatedText(key: String, locale: String?): String? =
    CalculationFailure.from(this[key])?.let { staticCalculationMessage(it, locale) } ?: text(key)

/**
 * The reasons said once below the surface: failed amounts no field explains, each reason once,
 * in reading order. A field's own message already explains `invalid_input` with a message.
 */
internal fun staticCalculationSummary(root: StaticNode, locale: String?): List<String> {
    val reasons = linkedSetOf<String>()
    fun visit(node: StaticNode) {
        if (canonicalStaticName(node.component) == "lp.stat") {
            staticStatFailure(node)?.takeUnless { it.code == "invalid_input" && it.message != null }
                ?.let { reasons += staticCalculationMessage(it, locale) }
        }
        node.children.forEach(::visit)
    }
    visit(root)
    return reasons.toList()
}
