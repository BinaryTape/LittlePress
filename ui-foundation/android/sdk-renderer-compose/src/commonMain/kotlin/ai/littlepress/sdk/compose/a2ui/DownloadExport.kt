package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs

/** The two file formats `LPDownload_Default` writes, with the extension and MIME type each is saved under. */
internal enum class DownloadFormat(val wire: String, val extension: String, val mime: String) {
    Csv("csv", ".csv", "text/csv;charset=utf-8"),
    Json("json", ".json", "application/json");

    companion object {
        fun of(value: String?): DownloadFormat? = entries.firstOrNull { it.wire == value }
    }
}

/** Why a value was not turned into a file; [code] is the shared fixture's `error`. */
internal enum class DownloadError(val code: String) { TooLarge("too_large"), InvalidData("invalid_data") }

internal sealed interface DownloadExportResult {
    class Bytes(val bytes: ByteArray) : DownloadExportResult
    class Refused(val error: DownloadError) : DownloadExportResult
}

/**
 * The bytes `LPDownload_Default` saves. Web, Compose and SwiftUI write the same bytes for the same
 * value; the shared cases are `ui-foundation/surface/contracts/fixtures/renderer/download-export.json`.
 *
 * - The value is a list of flat objects (written in `columns` order, which they then require) or
 *   a list of lists (the first is the header). Any other shape, or an object or list as a cell,
 *   is `invalid_data`.
 * - CSV starts with a UTF-8 BOM, ends every record with CRLF, quotes as RFC 4180 does, and puts
 *   `'` before a string a spreadsheet would read as a formula.
 * - JSON is `JSON.stringify(value, null, 2)` plus a newline; object keys come in `columns`
 *   order, then the rest in UTF-16 order.
 * - Numbers are written as ECMAScript's `String(number)` writes them.
 * - Counting UTF-8 bytes as it writes, the export stops with `too_large` as soon as the file
 *   would exceed [LIMIT_BYTES]; it never produces a cut-off file.
 */
internal object DownloadExport {
    const val LIMIT_BYTES: Int = 1_048_576

    fun export(value: JsonElement?, format: DownloadFormat, columns: List<String>?, limit: Int = LIMIT_BYTES): DownloadExportResult {
        val shape = shape(value, columns?.takeIf { it.isNotEmpty() })
            ?: return DownloadExportResult.Refused(DownloadError.InvalidData)
        val sink = Utf8Sink(limit)
        return try {
            when (format) {
                DownloadFormat.Csv -> writeCsv(shape, sink)
                DownloadFormat.Json -> writeJson(shape, sink)
            }
            DownloadExportResult.Bytes(sink.bytes())
        } catch (_: TooLarge) {
            DownloadExportResult.Refused(DownloadError.TooLarge)
        } catch (_: InvalidNumber) {
            DownloadExportResult.Refused(DownloadError.InvalidData)
        }
    }

    /**
     * The name a file is saved under: only letters, digits, space and `._-()` of ASCII and
     * printable characters from U+00A0 on (no bidi controls, zero-width characters or BOM); a
     * trailing `.csv` / `.json` the author wrote is dropped, spaces and dots are trimmed from both
     * ends, the name is cut to 80 code points, `download` stands in for an empty name, and the
     * format's extension is appended.
     */
    fun filename(input: String, format: DownloadFormat): String {
        val kept = StringBuilder(input.length)
        var index = 0
        while (index < input.length) {
            val length = codePointLength(input, index)
            if (filenameAllows(codePointAt(input, index, length))) kept.append(input, index, index + length)
            index += length
        }
        var name = kept.toString()
        listOf(".csv", ".json").firstOrNull { endsWithAsciiIgnoreCase(name, it) }?.let { name = name.dropLast(it.length) }
        name = name.trim(' ', '.')
        var end = 0
        var count = 0
        while (end < name.length && count < MAX_FILENAME_CODE_POINTS) {
            end += codePointLength(name, end)
            count++
        }
        name = name.substring(0, end).trimEnd(' ', '.')
        return (name.ifEmpty { "download" }) + format.extension
    }

    /** ECMAScript `Number.prototype.toString()` of [value]: `1e+21`, `1e-7`, `0.000001`, `100`, `-0.5`. */
    fun numberText(value: Double): String {
        if (value.isNaN()) return "NaN"
        if (value.isInfinite()) return if (value > 0) "Infinity" else "-Infinity"
        if (value == 0.0) return "0"
        if (value < 0) return "-" + numberText(-value)
        val (digits, n) = shortestDigits(value)
        val k = digits.length
        return when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val e = n - 1
                val exponent = (if (e >= 0) "e+" else "e-") + abs(e)
                if (k == 1) digits + exponent else digits.substring(0, 1) + "." + digits.substring(1) + exponent
            }
        }
    }

    private const val MAX_FILENAME_CODE_POINTS = 80

    private sealed interface Shape {
        class Objects(val rows: List<JsonObject>, val columns: List<String>) : Shape
        class Rows(val rows: List<JsonArray>) : Shape
    }

    private fun shape(value: JsonElement?, columns: List<String>?): Shape? {
        val list = value as? JsonArray ?: return null
        if (leadingBom(list, columns.orEmpty())) return null
        val shaped = shapeOf(list, columns) ?: return null
        // An empty list with `columns` is objects too, so its columns are checked alike.
        return if (shaped is Shape.Objects && unicodeClash(shaped.rows, shaped.columns)) null else shaped
    }

    /**
     * Whether a column, a key or a text cell starts with U+FEFF. Swift's JSON decoding drops that
     * character at the start of a string, so the file would differ between platforms; inside a
     * string every platform keeps it.
     */
    private fun leadingBom(list: JsonArray, columns: List<String>): Boolean {
        fun starts(text: String) = text.startsWith('\uFEFF')
        fun startsCell(cell: JsonElement) = cell is JsonPrimitive && cell.isString && starts(cell.content)
        return columns.any(::starts) || list.any { row ->
            when (row) {
                is JsonArray -> row.any(::startsCell)
                is JsonObject -> row.any { (key, cell) -> starts(key) || startsCell(cell) }
                else -> false
            }
        }
    }

    /**
     * Whether two names are one text in two Unicode forms (equal in NFC, different code points):
     * two columns, two keys of one row, or a key and the column that names it. Swift compares
     * strings by canonical equivalence and Web and Kotlin by code points, so such a file would
     * differ between platforms; it is refused.
     */
    private fun unicodeClash(rows: List<JsonObject>, columns: List<String>): Boolean {
        val named = HashMap<String, String>()
        for (column in columns) {
            val form = nfc(column)
            if ((named[form] ?: column) != column) return true
            named[form] = column
        }
        for (row in rows) {
            val seen = HashSet<String>()
            for (key in row.keys) {
                val form = nfc(key)
                if (!seen.add(form) || (named[form] ?: key) != key) return true
            }
        }
        return false
    }

    private fun shapeOf(list: JsonArray, columns: List<String>?): Shape? {
        // `JsonNull` is a `JsonPrimitive`: null, booleans, numbers and strings are the cells allowed.
        return when {
            list.isEmpty() -> if (columns != null) Shape.Objects(emptyList(), columns) else Shape.Rows(emptyList())
            list.all { it is JsonObject } -> {
                if (columns == null) return null
                val rows = list.map { it as JsonObject }
                if (rows.any { row -> row.values.any { it !is JsonPrimitive } }) null else Shape.Objects(rows, columns)
            }
            list.all { it is JsonArray } -> {
                val rows = list.map { it as JsonArray }
                if (rows.any { row -> row.any { it !is JsonPrimitive } }) null else Shape.Rows(rows)
            }
            else -> null
        }
    }

    private fun writeCsv(shape: Shape, sink: Utf8Sink) {
        sink.write("﻿")
        fun record(cells: List<JsonElement?>, width: Int = cells.size) {
            for (index in 0 until width) {
                if (index > 0) sink.write(",")
                sink.write(csvCell(cells.getOrNull(index)))
            }
            sink.write("\r\n")
        }
        when (shape) {
            is Shape.Objects -> {
                record(shape.columns.map(::JsonPrimitive))
                shape.rows.forEach { row -> record(shape.columns.map { row[it] }) }
            }
            is Shape.Rows -> {
                val width = shape.rows.maxOfOrNull { it.size } ?: 0
                shape.rows.forEach { record(it, width) }
            }
        }
    }

    private fun csvCell(cell: JsonElement?): String {
        val primitive = cell as? JsonPrimitive ?: return ""
        if (primitive is JsonNull) return ""
        if (!primitive.isString) return if (isBoolean(primitive)) primitive.content else numberText(number(primitive))
        val text = primitive.content
        val guarded = if (formulaLike(text)) "'$text" else text
        return if (guarded.any { it == '"' || it == ',' || it == '\r' || it == '\n' }) "\"" + guarded.replace("\"", "\"\"") + "\"" else guarded
    }

    private fun formulaLike(text: String): Boolean {
        if (text.startsWith('\t') || text.startsWith('\r')) return true
        val first = text.firstOrNull { it !in CSV_LEADING_WHITESPACE } ?: return false
        return first == '=' || first == '+' || first == '-' || first == '@'
    }

    private const val CSV_LEADING_WHITESPACE = " \t\n\r\u000B\u000C"

    private fun writeJson(shape: Shape, sink: Utf8Sink) {
        when (shape) {
            is Shape.Objects -> jsonList(shape.rows.size, 0, sink) { index, indent ->
                val row = shape.rows[index]
                val keys = shape.columns.filter { it in row.keys } + (row.keys - shape.columns.toSet()).sorted()
                jsonList(keys.size, indent, sink, open = "{", close = "}") { keyIndex, _ ->
                    val key = keys[keyIndex]
                    jsonString(key, sink)
                    sink.write(": ")
                    jsonPrimitive(row.getValue(key) as JsonPrimitive, sink)
                }
            }
            is Shape.Rows -> jsonList(shape.rows.size, 0, sink) { index, indent ->
                val row = shape.rows[index]
                jsonList(row.size, indent, sink) { cell, _ -> jsonPrimitive(row[cell] as JsonPrimitive, sink) }
            }
        }
        sink.write("\n")
    }

    /** `[]` / `{}`, or one entry per line, each indented two spaces deeper than [indent]. */
    private inline fun jsonList(
        size: Int,
        indent: Int,
        sink: Utf8Sink,
        open: String = "[",
        close: String = "]",
        entry: (index: Int, indent: Int) -> Unit,
    ) {
        if (size == 0) {
            sink.write(open + close)
            return
        }
        sink.write(open)
        for (index in 0 until size) {
            sink.write(if (index == 0) "\n" else ",\n")
            sink.spaces(indent + 2)
            entry(index, indent + 2)
        }
        sink.write("\n")
        sink.spaces(indent)
        sink.write(close)
    }

    private fun jsonPrimitive(value: JsonPrimitive, sink: Utf8Sink) {
        when {
            value is JsonNull -> sink.write("null")
            value.isString -> jsonString(value.content, sink)
            isBoolean(value) -> sink.write(value.content)
            else -> {
                // `JSON.stringify` writes a non-finite number as `null`.
                val number = number(value)
                sink.write(if (number.isFinite()) numberText(number) else "null")
            }
        }
    }

    private fun jsonString(text: String, sink: Utf8Sink) {
        sink.write("\"")
        var start = 0
        var index = 0
        fun flush() { if (start < index) sink.write(text, start, index) }
        while (index < text.length) {
            val ch = text[index]
            val escape = when {
                ch == '"' -> "\\\""
                ch == '\\' -> "\\\\"
                ch == '\b' -> "\\b"
                ch == '\u000C' -> "\\f"
                ch == '\n' -> "\\n"
                ch == '\r' -> "\\r"
                ch == '\t' -> "\\t"
                ch.code < 0x20 -> unicodeEscape(ch)
                // A lone surrogate is escaped, as well-formed `JSON.stringify` (ES2019) does.
                ch.isHighSurrogate() && !(index + 1 < text.length && text[index + 1].isLowSurrogate()) -> unicodeEscape(ch)
                ch.isLowSurrogate() && !(index > 0 && text[index - 1].isHighSurrogate()) -> unicodeEscape(ch)
                else -> null
            }
            if (escape != null) {
                flush()
                sink.write(escape)
                start = index + 1
            }
            index++
        }
        flush()
        sink.write("\"")
    }

    private fun unicodeEscape(ch: Char): String = "\\u" + ch.code.toString(16).padStart(4, '0')

    private fun isBoolean(value: JsonPrimitive): Boolean = !value.isString && (value.content == "true" || value.content == "false")

    /** A JSON number literal as the double a JavaScript `JSON.parse` would make of it. */
    private fun number(value: JsonPrimitive): Double = value.content.toDoubleOrNull() ?: throw InvalidNumber

    /**
     * The shortest decimal digits (no leading or trailing zeros) that read back as [value], and
     * the exponent `n` with value = 0.digits × 10^n. `Double.toString` is close but not always
     * the shortest: JDK 19+ prints two digits where one would do but two are closer (`4.9E-324`
     * for ECMAScript's `5e-324`), and older runtimes (Android's) can print a 16–18 digit result
     * where fewer read back. Those results are shortened by trying each shorter rounding.
     */
    internal fun shortestDigits(value: Double, text: String = value.toString()): Pair<String, Int> {
        val exponentAt = text.indexOfFirst { it == 'E' || it == 'e' }
        val mantissa = if (exponentAt < 0) text else text.substring(0, exponentAt)
        val exponent = if (exponentAt < 0) 0 else text.substring(exponentAt + 1).removePrefix("+").toInt()
        val dot = mantissa.indexOf('.')
        val whole = if (dot < 0) mantissa else mantissa.substring(0, dot)
        val all = whole + (if (dot < 0) "" else mantissa.substring(dot + 1))
        val leading = all.indexOfFirst { it != '0' }
        val digits = all.substring(leading).trimEnd('0')
        val n = whole.length + exponent - leading
        if (digits.length in 3..15) return digits to n
        for (k in 1 until digits.length) {
            val down = digits.substring(0, k)
            val (upDigits, upCarry) = incremented(down)
            val downTrips = readsBack(down, n, value)
            val upTrips = readsBack(upDigits, n + upCarry, value)
            if (!downTrips && !upTrips) continue
            val pickUp = when {
                !downTrips -> true
                !upTrips -> false
                else -> {
                    val rest = digits.substring(k)
                    when {
                        rest[0] > '5' || (rest[0] == '5' && rest.drop(1).any { it != '0' }) -> true
                        rest[0] < '5' -> false
                        else -> (down.last() - '0') % 2 == 1
                    }
                }
            }
            return if (pickUp) upDigits.trimEnd('0') to n + upCarry else down.trimEnd('0') to n
        }
        return digits to n
    }

    /** [digits] plus one in its last place, and 1 when that carried into a new leading digit. */
    private fun incremented(digits: String): Pair<String, Int> {
        val chars = digits.toCharArray()
        var index = chars.lastIndex
        while (index >= 0) {
            if (chars[index] == '9') {
                chars[index] = '0'
                index--
            } else {
                chars[index] = chars[index] + 1
                return chars.concatToString() to 0
            }
        }
        return ("1" + chars.concatToString()) to 1
    }

    private fun readsBack(digits: String, n: Int, value: Double): Boolean =
        "0.${digits}E$n".toDoubleOrNull() == value

    private fun filenameAllows(codePoint: Int): Boolean = when {
        codePoint in 'A'.code..'Z'.code || codePoint in 'a'.code..'z'.code || codePoint in '0'.code..'9'.code -> true
        codePoint < 0x80 -> codePoint.toChar() in " ._-()"
        codePoint < 0xA0 -> false
        codePoint in 0x200B..0x200F || codePoint in 0x2028..0x202E || codePoint in 0x2066..0x2069 -> false
        codePoint == 0xFEFF || codePoint in 0xD800..0xDFFF -> false
        else -> true
    }

    private fun endsWithAsciiIgnoreCase(text: String, suffix: String): Boolean =
        text.length >= suffix.length && suffix.indices.all { index ->
            val ch = text[text.length - suffix.length + index]
            (if (ch in 'A'..'Z') ch + 32 else ch) == suffix[index]
        }

    private fun codePointLength(text: String, index: Int): Int =
        if (text[index].isHighSurrogate() && index + 1 < text.length && text[index + 1].isLowSurrogate()) 2 else 1

    private fun codePointAt(text: String, index: Int, length: Int): Int =
        if (length == 2) 0x10000 + ((text[index].code - 0xD800) shl 10) + (text[index + 1].code - 0xDC00) else text[index].code

    private object TooLarge : RuntimeException("too_large")
    private object InvalidNumber : RuntimeException("invalid_number")

    /** UTF-8 bytes as they are written; fails with [TooLarge] at the first byte past the limit. */
    private class Utf8Sink(private val limit: Int) {
        private var buffer = ByteArray(minOf(4096, limit.coerceAtLeast(1)))
        private var size = 0

        fun bytes(): ByteArray = buffer.copyOf(size)

        fun spaces(count: Int) = repeat(count) { byte(0x20) }

        fun write(text: String, start: Int = 0, end: Int = text.length) {
            var index = start
            while (index < end) {
                val ch = text[index]
                val code = ch.code
                when {
                    code < 0x80 -> byte(code)
                    code < 0x800 -> { byte(0xC0 or (code shr 6)); byte(0x80 or (code and 0x3F)) }
                    ch.isHighSurrogate() && index + 1 < end && text[index + 1].isLowSurrogate() -> {
                        val point = codePointAt(text, index, 2)
                        byte(0xF0 or (point shr 18))
                        byte(0x80 or ((point shr 12) and 0x3F))
                        byte(0x80 or ((point shr 6) and 0x3F))
                        byte(0x80 or (point and 0x3F))
                        index++
                    }
                    // A lone surrogate becomes U+FFFD, as `TextEncoder` writes it.
                    ch.isSurrogate() -> { byte(0xEF); byte(0xBF); byte(0xBD) }
                    else -> { byte(0xE0 or (code shr 12)); byte(0x80 or ((code shr 6) and 0x3F)); byte(0x80 or (code and 0x3F)) }
                }
                index++
            }
        }

        private fun byte(value: Int) {
            if (size >= limit) throw TooLarge
            if (size == buffer.size) buffer = buffer.copyOf(minOf(limit, buffer.size * 2))
            buffer[size++] = value.toByte()
        }
    }
}

/** [text] in Unicode Normalization Form C. */
internal expect fun nfc(text: String): String
