package ai.littlepress.sdk.runtime

import ai.littlepress.sdk.export.a2ui.A2uiPointer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.abs
import kotlin.math.floor

/**
 * The renderer half of `local-calculation-v1`: the seven fixed functions of [CalculationSpec],
 * evaluated on the device with the semantics of Web's `renderer-web/src/controls/calculations.ts`.
 *
 * - Values are exact rationals. Every step reduces, then refuses a numerator or denominator
 *   beyond 2^53 − 1 (`calculation_overflow`); dividing by zero is `division_by_zero`.
 * - `roundMinor` and `formatMoney` round half away from zero; `formatMoney` writes `CNY 1.01`.
 * - A non-integer result shown as text keeps every digit (`0.3`), or is the reduced fraction
 *   (`1/3`) when the decimal would not end.
 * - Only `divide.right` may be a literal, `100` or `10000`; every other operand binds data.
 *   Calls nest at most [CalculationSpec.MAX_DEPTH] deep, and one input snapshot makes at most
 *   [CalculationSpec.MAX_CALLS_PER_EVALUATION] calls (`calculation_budget`).
 * - A failure is a [CalculationFailure], never null, zero or an old value.
 *
 * The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`.
 */
data class CalculationFailure(val code: String, val message: String? = null) {
    /** How a failure travels in resolved props: Web's `CalculationFailure` object. */
    fun toJson(): JsonObject = buildJsonObject {
        put("kind", KIND)
        put("code", code)
        message?.let { put("message", it) }
    }

    companion object {
        const val KIND = "calculation-error"

        /** The failure a resolved prop holds, or null when it holds a value. */
        fun from(value: JsonElement?): CalculationFailure? {
            val failure = value as? JsonObject ?: return null
            if (failure.string("kind") != KIND) return null
            val code = failure.string("code") ?: return null
            return CalculationFailure(code, failure.string("message"))
        }
    }
}

/** What one binding path holds for a calculation: a value (null when absent), or a refusal. */
sealed interface CalculationRead {
    data class Value(val value: JsonElement?) : CalculationRead
    data class Refused(val failure: CalculationFailure) : CalculationRead
}

/** A function call naming one of the seven calculation functions. */
fun isCalculationCall(value: JsonElement?): Boolean =
    value is JsonObject && (value["call"] as? JsonPrimitive)?.takeIf { it.isString }?.content in CalculationSpec.functions

/**
 * The absolute binding paths a calculation reads, whatever it evaluates to: a relative path
 * is read inside the repeated [item]. A renderer shows these fields' local errors as they are
 * typed, since the amounts depending on them say only that they are unavailable.
 */
fun calculationReadPaths(value: JsonElement, item: String?): Set<String> = buildSet {
    fun visit(node: JsonElement?) {
        val call = node as? JsonObject ?: return
        if (isBinding(call)) {
            val path = call.string("path")!!
            (if (path.startsWith("/")) path else item?.let { "$it/$path" })?.let(::add)
            return
        }
        (call["args"] as? JsonObject)?.values?.forEach(::visit)
    }
    visit(value)
}

/**
 * One input snapshot: the call budget and the cache belong to it. A new edit or Host update
 * gets a new session. [read] resolves a binding path (absolute, or relative to `item`).
 */
class CalculationSession(private val read: (path: String, item: String?) -> CalculationRead) {
    private val cache = HashMap<String, Outcome>()
    private var calls = 0

    companion object {
        /**
         * A snapshot of [dataModel] as a surface reads it: only under `/data`, a relative path
         * inside its item, and a path in [invalidInputs] (a field the renderer refuses) fails
         * with `invalid_input` and that field's message.
         */
        fun over(dataModel: JsonElement?, invalidInputs: Map<String, String> = emptyMap()): CalculationSession =
            CalculationSession { path, item ->
                val absolute = if (path.startsWith("/")) path else item?.let { "$it/$path" }
                when {
                    absolute == null || (absolute != "/data" && !absolute.startsWith("/data/")) ->
                        CalculationRead.Refused(CalculationFailure("invalid_calculation"))
                    absolute in invalidInputs -> CalculationRead.Refused(CalculationFailure("invalid_input", invalidInputs.getValue(absolute)))
                    else -> CalculationRead.Value(A2uiPointer.read(dataModel, absolute))
                }
            }
    }

    /** A number or a string, or a [CalculationFailure.toJson] object. */
    fun resolve(value: JsonElement, item: String? = null): JsonElement {
        // Imported JSON need not have passed the server: bound the static tree before anything else.
        var count = 0
        var forbiddenLiteral = false
        fun bounded(node: JsonElement, depth: Int): Boolean {
            if (++count > CalculationSpec.MAX_CALLS_PER_EVALUATION * 8 || depth > CalculationSpec.MAX_DEPTH * 2 + 4) return false
            val children = when (node) {
                is JsonObject -> node.values
                is JsonArray -> node
                else -> return true
            }
            if (node is JsonObject && isCalculationCall(node)) {
                val literals = CalculationSpec.literalArguments[node.string("call")]
                (node["args"] as? JsonObject)?.forEach { (name, argument) ->
                    val literal = numberOf(argument)
                    if (!isBinding(argument) && !isFunctionCall(argument) &&
                        (literal == null || literals?.get(name)?.any { it.toDouble() == literal } != true)
                    ) forbiddenLiteral = true
                }
            }
            return children.all { bounded(it, depth + 1) }
        }
        if (!bounded(value, 0)) return CalculationFailure("calculation_budget").toJson()
        // Every branch is inspected before an unfinished draft can short-circuit evaluation.
        if (forbiddenLiteral) return CalculationFailure("invalid_calculation").toJson()
        val key = JsonArray(listOf(item?.let(::JsonPrimitive) ?: JsonNull, value)).toString()
        val outcome = cache.getOrPut(key) { evaluate(value, item, 0) }
        return when (outcome) {
            is Outcome.Failed -> outcome.failure.toJson()
            is Outcome.Ok -> when (val result = outcome.value) {
                is Value.Text -> JsonPrimitive(result.text)
                is Value.Number -> result.rational.display()
            }
        }
    }

    private fun evaluate(value: JsonElement, item: String?, depth: Int): Outcome {
        if (isBinding(value)) {
            value as JsonObject
            if (value.keys != setOf("path")) return failed("invalid_calculation")
            return when (val resolved = read(value.string("path")!!, item)) {
                is CalculationRead.Refused -> Outcome.Failed(resolved.failure)
                // Strings are only consumed by parseInteger or the currency parameter.
                is CalculationRead.Value -> (resolved.value as? JsonPrimitive)?.takeIf { it.isString }
                    ?.let { Outcome.Ok(Value.Text(it.content)) } ?: integer(resolved.value)
            }
        }
        if (value is JsonPrimitive && value.isString) return Outcome.Ok(Value.Text(value.content))
        if (numberOf(value) != null) return integer(value)
        val call = value as? JsonObject ?: return failed("invalid_calculation")
        val name = call.string("call")
        val arguments = CalculationSpec.functions[name]
        val args = call["args"] as? JsonObject
        val catalogId = call["catalogId"]
        if (!isFunctionCall(call) || arguments == null || args == null ||
            (catalogId != null && (catalogId as? JsonPrimitive)?.takeIf { it.isString }?.content !in CalculationSpec.acceptedCatalogIds) ||
            call.keys.any { it !in setOf("call", "args", "catalogId") }
        ) return failed("invalid_calculation")
        if (depth >= CalculationSpec.MAX_DEPTH || ++calls > CalculationSpec.MAX_CALLS_PER_EVALUATION) return failed("calculation_budget")
        if (args.size != arguments.size || arguments.any { it !in args }) return failed("invalid_calculation")
        val values = arguments.map { argument ->
            when (val evaluated = evaluate(args.getValue(argument), item, depth + 1)) {
                is Outcome.Failed -> return evaluated
                is Outcome.Ok -> evaluated.value
            }
        }
        val left = values[0]
        val right = values.getOrNull(1)
        if (name == "parseInteger") return when (left) {
            is Value.Text -> integerText(left.text)
            is Value.Number -> if (left.rational.denominator == 1L) Outcome.Ok(left) else failed("invalid_integer")
        }
        if (name == "formatMoney") {
            if ((right as? Value.Text)?.text != "CNY") return failed("unsupported_currency")
            return if (left is Value.Number) Outcome.Ok(Value.Text(left.rational.money())) else failed("invalid_calculation")
        }
        if (left !is Value.Number) return failed("invalid_calculation")
        if (name == "roundMinor") return Rational.of(left.rational.rounded(), 1)
        if (right !is Value.Number) return failed("invalid_calculation")
        val a = left.rational
        val b = right.rational
        return when (name) {
            "add" -> a.plus(b, negate = false)
            "subtract" -> a.plus(b, negate = true)
            "multiply" -> a.times(b)
            "divide" -> if (b.numerator == 0L) failed("division_by_zero") else a.times(b.reciprocal())
            else -> failed("invalid_calculation")
        }
    }
}

internal sealed interface Value {
    data class Text(val text: String) : Value
    data class Number(val rational: Rational) : Value
}

internal sealed interface Outcome {
    data class Ok(val value: Value) : Outcome
    data class Failed(val failure: CalculationFailure) : Outcome
}

private fun failed(code: String): Outcome = Outcome.Failed(CalculationFailure(code))

/** Web `isDataBinding`: an object with a string `path` and no `call`. */
private fun isBinding(value: JsonElement?): Boolean =
    value is JsonObject && (value["path"] as? JsonPrimitive)?.isString == true && "call" !in value

/** Web `isFunctionCall`: an object with a string `call`. */
private fun isFunctionCall(value: JsonElement?): Boolean =
    value is JsonObject && (value["call"] as? JsonPrimitive)?.isString == true

/** A JSON number as JavaScript reads it (the nearest double); null for anything else. */
private fun numberOf(value: JsonElement?): Double? {
    val primitive = value as? JsonPrimitive ?: return null
    if (primitive.isString || primitive is JsonNull || primitive.booleanOrNull != null) return null
    return primitive.content.toDoubleOrNull()
}

/** Web `integer()`: a whole JSON number or decimal integer text, within the safe range. */
private fun integer(value: JsonElement?): Outcome {
    (value as? JsonPrimitive)?.takeIf { it.isString }?.let { return integerText(it.content) }
    val number = numberOf(value) ?: return failed("invalid_integer")
    if (!number.isFinite() || floor(number) != number) return failed("invalid_integer")
    if (abs(number) > CalculationSpec.MAX_SAFE_INTEGER.toDouble()) return failed("calculation_overflow")
    return Rational.of(number.toLong(), 1)
}

/** 1–512 ASCII digits with an optional sign: no whitespace, fraction or exponent. */
private fun integerText(text: String): Outcome {
    val digits = if (text.startsWith('+') || text.startsWith('-')) text.substring(1) else text
    if (text.length > 512 || digits.isEmpty() || digits.any { it !in '0'..'9' }) return failed("invalid_integer")
    val significant = digits.trimStart('0')
    // 2^53 − 1 has 16 digits.
    if (significant.length > 16) return failed("calculation_overflow")
    val magnitude = significant.ifEmpty { "0" }.toLong()
    if (magnitude > CalculationSpec.MAX_SAFE_INTEGER) return failed("calculation_overflow")
    return Rational.of(if (text.startsWith('-')) -magnitude else magnitude, 1)
}

/** A reduced fraction with a positive denominator; both parts stay within 2^53 − 1. */
internal class Rational private constructor(val numerator: Long, val denominator: Long) {
    fun times(other: Rational): Outcome {
        // Cancelling across first keeps the result reduced, so the bound applies to it directly.
        val g1 = gcd(numerator, other.denominator)
        val g2 = gcd(other.numerator, denominator)
        val n = safeProduct(numerator / g1, other.numerator / g2) ?: return failed("calculation_overflow")
        val d = safeProduct(denominator / g2, other.denominator / g1) ?: return failed("calculation_overflow")
        return Outcome.Ok(Value.Number(Rational(n, d)))
    }

    fun reciprocal(): Rational = if (numerator < 0) Rational(-denominator, -numerator) else Rational(denominator, numerator)

    /**
     * a/b ± c/d over the reduced denominator b·d/g, g = gcd(b, d). The numerator t is coprime
     * with b/g and d/g, so the only factor left to cancel is gcd(t, g). t can pass 64 bits
     * (|t| < 2^107) while the reduced result still fits, so it is kept as 128 bits.
     */
    fun plus(other: Rational, negate: Boolean): Outcome {
        val g = gcd(denominator, other.denominator)
        val left = denominator / g
        val right = other.denominator / g
        val t = Wide.product(numerator, right).plus(Wide.product(if (negate) -other.numerator else other.numerator, left))
        if (t.isZero) return Outcome.Ok(Value.Number(Rational(0, 1)))
        val g2 = gcd(t.remainder(g), g)
        val n = t.quotient(g2) ?: return failed("calculation_overflow")
        val d = safeProduct(left, right)?.let { safeProduct(it, g / g2) } ?: return failed("calculation_overflow")
        return Outcome.Ok(Value.Number(Rational(n, d)))
    }

    /** The nearest whole number, half away from zero. */
    fun rounded(): Long {
        val magnitude = abs(numerator)
        val quotient = magnitude / denominator
        val bump = if ((magnitude % denominator) * 2 >= denominator) 1 else 0
        return (if (numerator < 0) -1 else 1) * (quotient + bump)
    }

    /** `CNY -1.01`: the amount in minor units, rounded, with two minor digits. */
    fun money(): String {
        val minor = rounded()
        val magnitude = abs(minor)
        return "CNY ${if (minor < 0) "-" else ""}${magnitude / 100}.${(magnitude % 100).toString().padStart(2, '0')}"
    }

    /** A whole number as a number; otherwise every decimal digit, or `n/d` when it would not end. */
    fun display(): JsonPrimitive {
        if (denominator == 1L) return JsonPrimitive(numerator)
        var factors = denominator
        for (prime in longArrayOf(2, 5)) while (factors % prime == 0L) factors /= prime
        if (factors != 1L) return JsonPrimitive("$numerator/$denominator")
        val magnitude = abs(numerator)
        var remainder = magnitude % denominator
        val decimals = StringBuilder()
        // A denominator of 2s and 5s below 2^53 ends within 53 digits.
        while (remainder != 0L) {
            remainder *= 10
            decimals.append(remainder / denominator)
            remainder %= denominator
        }
        return JsonPrimitive("${if (numerator < 0) "-" else ""}${magnitude / denominator}.$decimals")
    }

    companion object {
        fun of(numerator: Long, denominator: Long): Outcome {
            if (denominator == 0L) return failed("division_by_zero")
            val sign = if (denominator < 0) -1 else 1
            val divisor = gcd(numerator, denominator)
            val n = sign * numerator / divisor
            val d = abs(denominator) / divisor
            return if (abs(n) > CalculationSpec.MAX_SAFE_INTEGER || d > CalculationSpec.MAX_SAFE_INTEGER) failed("calculation_overflow")
            else Outcome.Ok(Value.Number(Rational(n, d)))
        }
    }
}

private fun gcd(left: Long, right: Long): Long {
    var a = abs(left)
    var b = abs(right)
    while (b != 0L) {
        val next = a % b
        a = b
        b = next
    }
    return if (a == 0L) 1 else a
}

/** x·y when it stays within 2^53 − 1; both factors already do. */
private fun safeProduct(x: Long, y: Long): Long? {
    if (x == 0L || y == 0L) return 0
    return if (abs(y) > CalculationSpec.MAX_SAFE_INTEGER / abs(x)) null else x * y
}

/** A signed integer below 2^128 in magnitude, for the one intermediate that passes 64 bits. */
private class Wide(val negative: Boolean, val high: ULong, val low: ULong) {
    val isZero: Boolean get() = high == 0uL && low == 0uL

    fun plus(other: Wide): Wide {
        if (negative == other.negative) {
            val low = low + other.low
            val carry = if (low < this.low) 1uL else 0uL
            return Wide(negative, high + other.high + carry, low)
        }
        val (larger, smaller) = if (compareMagnitude(other) >= 0) this to other else other to this
        val borrow = if (larger.low < smaller.low) 1uL else 0uL
        return Wide(larger.negative, larger.high - smaller.high - borrow, larger.low - smaller.low)
    }

    private fun compareMagnitude(other: Wide): Int =
        if (high != other.high) high.compareTo(other.high) else low.compareTo(other.low)

    /** |this| mod [divisor], for a divisor below 2^53. */
    fun remainder(divisor: Long): Long = divide(divisor.toULong()).second.toLong()

    /** this / [divisor] when it divides exactly and fits the safe range, else null. */
    fun quotient(divisor: Long): Long? {
        val (quotient, remainder) = divide(divisor.toULong())
        if (remainder != 0uL || quotient.high != 0uL || quotient.low > CalculationSpec.MAX_SAFE_INTEGER.toULong()) return null
        return if (negative) -quotient.low.toLong() else quotient.low.toLong()
    }

    /** Long division a bit at a time: the remainder stays below the divisor, so below 2^54. */
    private fun divide(divisor: ULong): Pair<Wide, ULong> {
        var remainder = 0uL
        var high = 0uL
        var low = 0uL
        for (bit in 127 downTo 0) {
            val next = if (bit >= 64) (this.high shr (bit - 64)) and 1uL else (this.low shr bit) and 1uL
            remainder = (remainder shl 1) or next
            if (remainder >= divisor) {
                remainder -= divisor
                if (bit >= 64) high = high or (1uL shl (bit - 64)) else low = low or (1uL shl bit)
            }
        }
        return Wide(negative, high, low) to remainder
    }

    companion object {
        /** The exact product of two values within 2^53 − 1. */
        fun product(x: Long, y: Long): Wide {
            val a = abs(x).toULong()
            val b = abs(y).toULong()
            val mask = 0xFFFF_FFFFuL
            val a0 = a and mask
            val a1 = a shr 32
            val b0 = b and mask
            val b1 = b shr 32
            val p00 = a0 * b0
            val p01 = a0 * b1
            val p10 = a1 * b0
            val middle = (p00 shr 32) + (p01 and mask) + (p10 and mask)
            val low = (p00 and mask) or (middle shl 32)
            val high = a1 * b1 + (p01 shr 32) + (p10 shr 32) + (middle shr 32)
            return Wide((x < 0) != (y < 0) && x != 0L && y != 0L, high, low)
        }
    }
}
