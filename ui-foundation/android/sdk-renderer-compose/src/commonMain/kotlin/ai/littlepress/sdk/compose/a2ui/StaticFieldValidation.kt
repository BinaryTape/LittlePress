package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * Local checks on one form control, the same rules the Web renderer runs as the user types
 * (`renderer-web/src/controls/fieldValidation.ts`). This renderer runs them when a form is submitted
 * and keeps them live afterwards. The shared case table is
 * `ui-foundation/surface/contracts/fixtures/renderer/field-validation.json`, synced into this
 * module's JVM test resources by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
 *
 * The Host-supplied `error` prop is display-only and never changes the result, and a
 * disabled control is never checked.
 */
internal data class FieldValidationError(val code: String, val message: String)

private val fieldMessages = mapOf(
    "required" to "This field is required.",
    "invalid_email" to "Enter a valid email address.",
    "invalid_url" to "Enter a valid http or https URL.",
    "invalid_phone_e164" to "Enter a phone number with country code, such as +65 9123 4567.",
    "invalid_phone_sg" to "Enter a valid Singapore phone number.",
    "invalid_phone_cn" to "Enter a valid mainland China phone number.",
    "invalid_phone_us" to "Enter a valid US phone number.",
    "invalid_phone_gb" to "Enter a valid UK phone number.",
    "invalid_iso_date" to "Enter a valid date.",
    "invalid_time" to "Enter a valid time.",
    "invalid_datetime" to "Enter a valid date and time.",
    "invalid_number" to "Enter a valid number.",
    "invalid_slider_value" to "Choose a value within the allowed range.",
    "invalid_integer" to "Enter a whole number without spaces, decimals or an exponent.",
)

private fun fieldError(code: String) = FieldValidationError(code, fieldMessages.getValue(code))

internal val staticFieldComponents = setOf("lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider")

internal fun staticFieldValidationError(component: String, props: JsonObject): FieldValidationError? {
    if (props.flag("disabled")) return null
    val required = props.flag("required")
    return when (canonicalStaticName(component)) {
        "lp.input-field" -> inputFieldError(props)
        "lp.select" -> if (required && props.string("value").isNullOrEmpty()) fieldError("required") else null
        "lp.checkbox" -> if (required && !staticBooleanValue(props)) fieldError("required") else null
        "lp.choice-group" -> {
            val missing = if (props.flag("multiple")) staticStringValues(props).isEmpty() else props.string("value").isNullOrEmpty()
            if (required && missing) FieldValidationError("required", "Choose at least one option.") else null
        }
        "lp.slider" -> {
            val minimum = staticNumberValue(props, "min", 0.0)
            val maximum = staticNumberValue(props, "max", 100.0)
            val step = staticNumberValue(props, "step", 1.0)
            // A slider with no value starts at `min`, so an absent value is not an error.
            val value = staticNumberValue(props, "value", minimum)
            if (sliderValueIsValid(value, minimum, maximum, step)) null else fieldError("invalid_slider_value")
        }
        else -> null
    }
}

/**
 * The first control under [node], in reading order, that fails its local check. A control its
 * own or an ancestor's `visible` hides is not drawn, so it is not checked (`staticValidateForm`).
 */
internal fun firstInvalidField(node: StaticNode): StaticNode? = staticValidateForm(node).firstInvalid

internal fun formValuesAreValid(node: StaticNode): Boolean = firstInvalidField(node) == null

internal fun inputValueIsValid(props: JsonObject): Boolean = inputFieldError(props) == null

internal fun StaticNode.containsNode(id: String): Boolean = this.id == id || children.any { it.containsNode(id) }

private fun sliderValueIsValid(value: Double, minimum: Double, maximum: Double, step: Double): Boolean {
    if (!value.isFinite() || !minimum.isFinite() || !maximum.isFinite() || !step.isFinite()) return false
    if (minimum >= maximum || step <= 0.0 || value < minimum || value > maximum) return false
    val steps = (value - minimum) / step
    return kotlin.math.abs(steps - kotlin.math.round(steps)) <= 1e-9
}

private val boundedInputTypes = setOf("date", "time", "datetime-local")

private fun inputFieldError(props: JsonObject): FieldValidationError? {
    val text = staticStringValue(props)
    val value = text.trim()
    if (value.isEmpty()) return if (props.flag("required")) fieldError("required") else null
    // The integer profile checks the text as typed: a space around the digits is an error.
    if (props.string("validation") == "integer") integerFieldError(text, props)?.let { return it }
    else profileError(value, props.string("validation") ?: "none")?.let { return fieldError(it) }
    val inputType = props.string("inputType") ?: "text"
    inputTypeError(value, inputType)?.let { return fieldError(it) }
    if (inputType !in boundedInputTypes) return null
    val normalized = normalizeInputBound(value, inputType) ?: return null
    val minimum = props.string("min")
    val maximum = props.string("max")
    val min = minimum?.let { normalizeInputBound(it, inputType) }
    val max = maximum?.let { normalizeInputBound(it, inputType) }
    if (min != null && normalized < min) return FieldValidationError("below_min", "Choose a value on or after $minimum.")
    if (max != null && normalized > max) return FieldValidationError("above_max", "Choose a value on or before $maximum.")
    return null
}

// Digit classes are spelled [0-9]: the Web and SwiftUI renderers must accept the same text.
private val emailPattern = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$")
private val urlPattern = Regex("^https?://[^\\s/?#]+(?:[/?#]\\S*)?$", RegexOption.IGNORE_CASE)
private val decimalPattern = Regex("^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")
private val timePattern = Regex("^([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\\.([0-9]{1,3}))?)?$")
private val datePattern = Regex("^([0-9]{4})-([0-9]{2})-([0-9]{2})$")

private fun profileError(value: String, profile: String): String? {
    val valid = when (profile) {
        "email" -> emailPattern.matches(value)
        "url" -> urlPattern.matches(value)
        "phone-e164" -> compactPhone(value)?.matches(Regex("^\\+[1-9][0-9]{7,14}$")) == true
        "phone-sg" -> localPhone(value, "+65", "65", 10)?.matches(Regex("^[3689][0-9]{7}$")) == true
        "phone-cn" -> localPhone(value, "+86", "86", 13)?.matches(Regex("^1[3-9][0-9]{9}$")) == true
        "phone-us" -> localPhone(value, "+1", "1", 11)?.matches(Regex("^[2-9][0-9]{2}[2-9][0-9]{6}$")) == true
        "phone-gb" -> compactPhone(value)?.let { Regex("^\\+44[0-9]{10}$").matches(it) || Regex("^0[0-9]{10}$").matches(it) } == true
        "iso-date" -> isIsoDate(value)
        "number" -> isDecimalNumber(value)
        // `none`, `host` and anything unknown run no local format check, as on Web.
        else -> return null
    }
    // `phone-e164` -> `invalid_phone_e164`, `iso-date` -> `invalid_iso_date`.
    return if (valid) null else "invalid_" + profile.replace('-', '_')
}

private fun inputTypeError(value: String, inputType: String): String? = when (inputType) {
    "date" -> if (isIsoDate(value)) null else "invalid_iso_date"
    "time" -> if (timePattern.matches(value)) null else "invalid_time"
    "datetime-local" -> {
        val separator = value.indexOf('T')
        val valid = separator > 0 && isIsoDate(value.substring(0, separator)) && timePattern.matches(value.substring(separator + 1))
        if (valid) null else "invalid_datetime"
    }
    "number" -> if (isDecimalNumber(value)) null else "invalid_number"
    else -> null
}

private fun isDecimalNumber(value: String): Boolean =
    decimalPattern.matches(value) && value.toDoubleOrNull()?.isFinite() == true

private fun isIsoDate(value: String): Boolean {
    val match = datePattern.matchEntire(value) ?: return false
    val year = match.groupValues[1].toInt()
    val month = match.groupValues[2].toInt()
    val day = match.groupValues[3].toInt()
    val leap = year % 400 == 0 || (year % 4 == 0 && year % 100 != 0)
    val daysInMonth = when (month) { 2 -> if (leap) 29 else 28; 4, 6, 9, 11 -> 30; in 1..12 -> 31; else -> return false }
    return day in 1..daysInMonth
}

/** Web `normalizeInputBound`: compare dates as written and times as `HH:MM:SS.mmm`. */
private fun normalizeInputBound(value: String, inputType: String): String? = when (inputType) {
    "date" -> value.takeIf { isIsoDate(it) }
    "time" -> normalizeTime(value)
    "datetime-local" -> {
        val separator = value.indexOf('T')
        if (separator <= 0) null else {
            val date = value.substring(0, separator)
            val time = normalizeTime(value.substring(separator + 1))
            if (isIsoDate(date) && time != null) "${date}T$time" else null
        }
    }
    else -> null
}

private fun normalizeTime(value: String): String? {
    val match = timePattern.matchEntire(value) ?: return null
    val (hour, minute, second, fraction) = match.destructured
    return "$hour:$minute:${second.ifEmpty { "00" }}.${fraction.padEnd(3, '0')}"
}

private fun compactPhone(value: String): String? {
    val compact = value.replace(Regex("[\\s().-]"), "")
    return compact.takeIf { Regex("^\\+?[0-9]+$").matches(it) }
}

private fun localPhone(value: String, international: String, country: String, countryLength: Int): String? {
    val phone = compactPhone(value) ?: return null
    return when {
        phone.startsWith(international) -> phone.drop(international.length)
        phone.length == countryLength && phone.startsWith(country) -> phone.drop(country.length)
        else -> phone
    }
}

/**
 * Web's `validation="integer"` rule (`fieldValidation.ts`): safe-integer text, then the decimal
 * string bounds `min` and `max`, then `step` counted from `min` (or 0). A bound that is not a
 * safe integer refuses every value, and a step that is not a positive safe integer counts as 1.
 * The calculation reading the field converts the same text the same way.
 */
private fun integerFieldError(text: String, props: JsonObject): FieldValidationError? {
    val current = staticSafeIntegerText(text) ?: return fieldError("invalid_integer")
    val minimum = props["min"]?.let(::staticJsNumber)
    val maximum = props["max"]?.let(::staticJsNumber)
    val declaredStep = props["step"]?.let(::staticJsNumber) ?: 1.0
    val step = if (isSafeInteger(declaredStep) && declaredStep > 0) declaredStep.toLong() else 1L
    if ((minimum != null && (!isSafeInteger(minimum) || current < minimum)) ||
        (maximum != null && (!isSafeInteger(maximum) || current > maximum))
    ) {
        val min = minimum?.let(::staticJsNumberText)
        val max = maximum?.let(::staticJsNumberText)
        return FieldValidationError("integer_range", when {
            min != null && max != null -> "Enter a whole number from $min to $max."
            min != null -> "Enter a whole number of at least $min."
            else -> "Enter a whole number of at most $max."
        })
    }
    val start = minimum?.toLong() ?: 0L
    if ((current - start) % step != 0L) {
        return FieldValidationError("integer_step", "Enter a whole number in steps of $step, starting at $start.")
    }
    return null
}

private const val maxSafeInteger = 9_007_199_254_740_991L

private fun isSafeInteger(value: Double): Boolean =
    value.isFinite() && kotlin.math.floor(value) == value && kotlin.math.abs(value) <= maxSafeInteger.toDouble()

/** Web `isSafeIntegerText`: up to 512 ASCII digits with an optional sign, within 2^53 − 1. */
internal fun staticSafeIntegerText(text: String): Long? {
    val digits = if (text.startsWith('+') || text.startsWith('-')) text.substring(1) else text
    if (text.length > 512 || digits.isEmpty() || digits.any { it !in '0'..'9' }) return null
    val significant = digits.trimStart('0').ifEmpty { "0" }
    if (significant.length > 16) return null
    val magnitude = significant.toLong()
    if (magnitude > maxSafeInteger) return null
    return if (text.startsWith('-')) -magnitude else magnitude
}

/**
 * JavaScript `Number(value)` for the JSON a bound prop can hold: numbers as they are, booleans
 * as 1 and 0, null as 0, and text trimmed, empty as 0, otherwise a decimal, `Infinity` or a
 * `0x`/`0o`/`0b` integer. Anything else is NaN.
 */
internal fun staticJsNumber(value: JsonElement): Double {
    val primitive = value as? JsonPrimitive ?: return Double.NaN
    if (primitive is JsonNull) return 0.0
    if (!primitive.isString) return primitive.booleanOrNull?.let { if (it) 1.0 else 0.0 } ?: primitive.content.toDoubleOrNull() ?: Double.NaN
    val text = primitive.content.trim()
    if (text.isEmpty()) return 0.0
    if (decimalPattern.matches(text)) return text.toDouble()
    when (text) {
        "Infinity", "+Infinity" -> return Double.POSITIVE_INFINITY
        "-Infinity" -> return Double.NEGATIVE_INFINITY
    }
    val radix = when (text.take(2).lowercase()) { "0x" -> 16; "0o" -> 8; "0b" -> 2; else -> return Double.NaN }
    val digits = text.drop(2)
    if (digits.isEmpty()) return Double.NaN
    return digits.fold(0.0) { total, digit -> total * radix + (digit.digitToIntOrNull(radix) ?: return Double.NaN) }
}

/** ECMAScript `Number::toString` formatting, matching Web and Swift's `staticNumberText`. */
internal fun staticJsNumberText(value: Double): String {
    if (value.isNaN()) return "NaN"
    if (value.isInfinite()) return if (value < 0.0) "-Infinity" else "Infinity"
    if (value == 0.0) return "0"
    val printed = kotlin.math.abs(value).toString()
    val expIndex = printed.indexOfFirst { it == 'e' || it == 'E' }
    val mantissa = if (expIndex >= 0) printed.substring(0, expIndex) else printed
    val exponent = if (expIndex >= 0) printed.substring(expIndex + 1).toInt() else 0
    val dotIndex = mantissa.indexOf('.')
    val intPart = if (dotIndex >= 0) mantissa.substring(0, dotIndex) else mantissa
    val fracPart = if (dotIndex >= 0) mantissa.substring(dotIndex + 1) else ""
    var digits = intPart + fracPart
    var point = intPart.length + exponent
    while (digits.startsWith('0')) {
        digits = digits.substring(1)
        point -= 1
    }
    while (digits.endsWith('0')) {
        digits = digits.dropLast(1)
    }
    val count = digits.length
    val text = when {
        count <= point && point <= 21 -> digits + "0".repeat(point - count)
        point in 1..21 -> digits.substring(0, point) + "." + digits.substring(point)
        point in -5..0 -> "0." + "0".repeat(-point) + digits
        else -> {
            val power = point - 1
            val lead = if (count == 1) digits else "${digits[0]}.${digits.substring(1)}"
            "${lead}e${if (power < 0) "-" else "+"}${kotlin.math.abs(power)}"
        }
    }
    return if (value < 0.0) "-$text" else text
}
