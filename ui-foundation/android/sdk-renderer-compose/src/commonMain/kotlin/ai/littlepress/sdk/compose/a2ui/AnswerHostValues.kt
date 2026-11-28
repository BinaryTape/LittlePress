package ai.littlepress.sdk.compose.a2ui

/**
 * Defensive Host-value validation helpers shared by Compose answer renderers.
 *
 * Renderer layer: enforces ASCII-only hostnames (domain labels, IPv4, or bracketed IPv6; Unicode
 * hostnames are normalized to ASCII punycode by the compiler) while allowing Unicode scalars in
 * path, query, and fragment. Matches `ascii_https_url` in Python, TypeScript `renderer-web`, and
 * SwiftUI, verified against `ui-foundation/surface/contracts/fixtures/renderer/host-values.json`.
 */

internal const val MAX_HTTPS_URL_LENGTH = 2048
internal const val MAX_STABLE_ID_LENGTH = 120

private val ASCII_LABEL_REGEX = Regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
private val IPV4_OCTET_REGEX = Regex("^(?:0|[1-9][0-9]{0,2})$")
private val ENDS_IN_NUMBER_REGEX = Regex("^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$")
private val PORT_REGEX = Regex("^[0-9]{1,5}$")
private val HEX_GROUP_REGEX = Regex("^[0-9A-Fa-f]{1,4}$")
private val FORBIDDEN_HOST_CHARS = setOf(
    ' ', '\t', '\r', '\n', '\u000B', '\u000C', '|', '\\', '/', '?', '#', '@', '%',
    '[', ']', '<', '>', '"', '\'', '`', '{', '}', '^', '!', '$', '&',
    '(', ')', '*', '+', ',', ';', '=', '~', ':',
)

private fun isControl(cp: Int): Boolean = cp <= 0x1F || cp in 0x7F..0x9F

private fun isDisallowedDisplayControl(cp: Int): Boolean =
    isControl(cp) && cp != 0x09 && cp != 0x0A && cp != 0x0D

private fun isHostWhitespace(cp: Int): Boolean =
    cp == 0x09 || cp == 0x0A || cp == 0x0B || cp == 0x0C || cp == 0x0D || cp == 0x20 ||
        cp == 0x85 || cp == 0xA0 || cp == 0x1680 || cp in 0x2000..0x200A ||
        cp == 0x2028 || cp == 0x2029 || cp == 0x202F || cp == 0x205F || cp == 0x3000 ||
        cp == 0xFEFF

private fun isFormatCodePoint(cp: Int): Boolean {
    if (cp <= 0xFFFF) return cp.toChar().category == CharCategory.FORMAT
    return cp == 0x110BD || cp == 0x110CD ||
        cp in 0x13430..0x1343F ||
        cp in 0x1BCA0..0x1BCA3 ||
        cp in 0x1D173..0x1D17A ||
        cp == 0xE0001 ||
        cp in 0xE0020..0xE007F
}

private inline fun forEachCodePoint(text: String, block: (Int) -> Unit) {
    var i = 0
    while (i < text.length) {
        val hi = text[i]
        if (hi.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()) {
            val lo = text[i + 1]
            val cp = 0x10000 + ((hi.code - 0xD800) shl 10) + (lo.code - 0xDC00)
            block(cp)
            i += 2
        } else {
            block(hi.code)
            i += 1
        }
    }
}

internal fun unicodeScalarCount(text: String): Int {
    var count = 0
    forEachCodePoint(text) { count += 1 }
    return count
}

private fun isValidIpv4Labels(labels: List<String>): Boolean =
    labels.size == 4 && labels.all { IPV4_OCTET_REGEX.matches(it) && it.toInt() <= 255 }

private fun isValidIpv6(host: String): Boolean {
    if (host.isEmpty() || '%' in host) return false
    val halves = host.split("::")
    if (halves.size > 2) return false
    val hasCompression = halves.size == 2
    val left = if (halves[0].isEmpty()) emptyList() else halves[0].split(":")
    val right = if (hasCompression && halves[1].isNotEmpty()) halves[1].split(":") else emptyList()
    var groups = 0
    fun checkGroups(items: List<String>, allowEmbeddedIpv4: Boolean): Boolean {
        for (i in items.indices) {
            val part = items[i]
            if (part.isEmpty()) return false
            if (allowEmbeddedIpv4 && i == items.lastIndex && '.' in part) {
                if (!isValidIpv4Labels(part.split("."))) return false
                groups += 2
            } else {
                if (!HEX_GROUP_REGEX.matches(part)) return false
                groups += 1
            }
        }
        return true
    }
    if (!checkGroups(left, !hasCompression)) return false
    if (hasCompression && !checkGroups(right, true)) return false
    return if (hasCompression) groups < 8 else groups == 8
}

private fun isValidPort(port: String): Boolean =
    PORT_REGEX.matches(port) && port.toInt() <= 65535

private fun isValidAsciiDomainOrIpv4(host: String): Boolean {
    if (host.isEmpty()) return false
    for (ch in host) {
        val cp = ch.code
        if (cp >= 0x80 || ch in FORBIDDEN_HOST_CHARS || isControl(cp) || isHostWhitespace(cp)) {
            return false
        }
    }
    val trimmed = if (host.endsWith(".")) host.dropLast(1) else host
    if (trimmed.isEmpty() || trimmed.length > 253) return false
    val labels = trimmed.split(".")
    if (labels.any { it.isEmpty() }) return false
    if (ENDS_IN_NUMBER_REGEX.matches(labels.last())) {
        return isValidIpv4Labels(labels)
    }
    return labels.all { ASCII_LABEL_REGEX.matches(it) }
}

private val SCHEME_REGEX = Regex("^[A-Za-z][A-Za-z0-9+.-]*:")
private val DATA_IMAGE_REGEX = Regex("^data:image/[A-Za-z0-9][A-Za-z0-9.+-]*(?:;[^,]*)?,.+", RegexOption.IGNORE_CASE)
private val RASTER_LINK_DATA_REGEX = Regex("^data:image/(?:png|jpeg|gif|webp|avif|bmp)(?:;[^,]*)?,.+", RegexOption.IGNORE_CASE)
private val EXECUTABLE_LINK_SCHEMES = setOf("javascript", "vbscript")
private val DEFAULT_OPENABLE_LINK_SCHEMES = setOf("http", "https", "mailto", "tel")

private fun hasControlOrWhitespace(value: String): Boolean {
    var bad = false
    forEachCodePoint(value) { cp ->
        if (isControl(cp) || isHostWhitespace(cp)) bad = true
    }
    return bad
}

private fun hasControl(value: String): Boolean {
    var bad = false
    forEachCodePoint(value) { cp ->
        if (isControl(cp)) bad = true
    }
    return bad
}

private fun validHttpOrHttpsUrl(value: String, maxLen: Int): String? {
    if (value.isEmpty() || unicodeScalarCount(value) > maxLen) return null
    val lower = value.lowercase()
    val prefixLen = when {
        lower.startsWith("https://") -> 8
        lower.startsWith("http://") -> 7
        else -> return null
    }
    if (value.length > prefixLen && value[prefixLen] == '/') return null
    if (hasControlOrWhitespace(value)) return null
    val rest = value.substring(prefixLen)
    var end = rest.length
    for (sep in charArrayOf('/', '?', '#')) {
        val idx = rest.indexOf(sep)
        if (idx != -1 && idx < end) end = idx
    }
    val authority = rest.substring(0, end)
    if (authority.isEmpty() || '@' in authority || '\\' in authority) return null
    if (authority.startsWith("[")) {
        val close = authority.indexOf(']')
        if (close == -1) return null
        val ipv6Host = authority.substring(1, close)
        if (!isValidIpv6(ipv6Host)) return null
        val tail = authority.substring(close + 1)
        if (tail.isNotEmpty()) {
            if (!tail.startsWith(":") || !isValidPort(tail.substring(1))) return null
        }
        return value
    }
    if ('[' in authority || ']' in authority) return null
    val colon = authority.indexOf(':')
    val host = if (colon != -1) {
        if (authority.indexOf(':', colon + 1) != -1) return null
        val port = authority.substring(colon + 1)
        if (!isValidPort(port)) return null
        authority.substring(0, colon)
    } else {
        authority
    }
    if (!isValidAsciiDomainOrIpv4(host)) return null
    return value
}

internal fun isExecutableUrl(value: String?): Boolean {
    if (value == null) return false
    val stripped = buildString(value.length) {
        for (ch in value) {
            if (ch.code > 0x20) append(ch.lowercaseChar())
        }
    }
    if (stripped.startsWith("javascript:") || stripped.startsWith("vbscript:")) return true
    if (stripped.startsWith("data:")) return !DATA_IMAGE_REGEX.containsMatchIn(value.trim())
    return false
}

internal fun validImageUrl(value: String?, maxLen: Int = MAX_HTTPS_URL_LENGTH): String? {
    val trimmed = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val lower = trimmed.lowercase()
    if (lower.startsWith("http://") || lower.startsWith("https://")) {
        return validHttpOrHttpsUrl(trimmed, maxLen)
    }
    if (lower.startsWith("data:image/")) {
        if (hasControl(trimmed)) return null
        return if (DATA_IMAGE_REGEX.containsMatchIn(trimmed)) trimmed else null
    }
    return null
}

/**
 * Validates any link URL that may be handed to the Host `actionHandler` or default opener.
 * Execution-layer safety: rejects `javascript:`, `vbscript:`, and non-raster `data:` (including
 * `data:text/html` and `data:image/svg+xml`) unconditionally. Safe raster `data:image/...` links
 * are allowed through to the Host `actionHandler` (never opened by the built-in default opener).
 */
internal fun validLinkUrl(value: String?, maxLen: Int = MAX_HTTPS_URL_LENGTH): String? {
    val trimmed = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    if (hasControlOrWhitespace(trimmed)) return null
    if (!SCHEME_REGEX.containsMatchIn(trimmed)) return null
    val colon = trimmed.indexOf(':')
    val scheme = trimmed.substring(0, colon).lowercase()
    if (scheme in EXECUTABLE_LINK_SCHEMES) return null
    if (scheme == "data") {
        return if (RASTER_LINK_DATA_REGEX.containsMatchIn(trimmed)) trimmed else null
    }
    if (unicodeScalarCount(trimmed) > maxLen) return null
    if (scheme == "http" || scheme == "https") {
        return validHttpOrHttpsUrl(trimmed, maxLen)
    }
    if (colon + 1 >= trimmed.length) return null
    return trimmed
}

internal fun isDefaultOpenableLinkUrl(value: String?, maxLen: Int = MAX_HTTPS_URL_LENGTH): Boolean {
    val safe = validLinkUrl(value, maxLen) ?: return false
    val scheme = safe.substringBefore(':').lowercase()
    return scheme in DEFAULT_OPENABLE_LINK_SCHEMES
}

internal fun validHttpsUrl(value: String?, maxLen: Int = MAX_HTTPS_URL_LENGTH): String? {
    if (value == null || value.isEmpty() || unicodeScalarCount(value) > maxLen) return null
    if (!value.startsWith("https://") || value.startsWith("https:///")) return null
    var invalidChar = false
    forEachCodePoint(value) { cp ->
        if (isControl(cp) || isHostWhitespace(cp)) invalidChar = true
    }
    if (invalidChar) return null
    val rest = value.substring(8)
    var end = rest.length
    for (sep in charArrayOf('/', '?', '#')) {
        val idx = rest.indexOf(sep)
        if (idx != -1 && idx < end) end = idx
    }
    val authority = rest.substring(0, end)
    if (authority.isEmpty() || '@' in authority || '\\' in authority) return null
    if (authority.startsWith("[")) {
        val close = authority.indexOf(']')
        if (close == -1) return null
        val ipv6Host = authority.substring(1, close)
        if (!isValidIpv6(ipv6Host)) return null
        val tail = authority.substring(close + 1)
        if (tail.isNotEmpty()) {
            if (!tail.startsWith(":") || !isValidPort(tail.substring(1))) return null
        }
        return value
    }
    if ('[' in authority || ']' in authority) return null
    val colon = authority.indexOf(':')
    val host = if (colon != -1) {
        if (authority.indexOf(':', colon + 1) != -1) return null
        val port = authority.substring(colon + 1)
        if (!isValidPort(port)) return null
        authority.substring(0, colon)
    } else {
        authority
    }
    if (!isValidAsciiDomainOrIpv4(host)) return null
    return value
}

internal fun validDisplayText(value: String?, maxLen: Int): String? {
    if (value == null || value.isEmpty() || unicodeScalarCount(value) > maxLen) return null
    var hasVisible = false
    var badControl = false
    forEachCodePoint(value) { cp ->
        if (isDisallowedDisplayControl(cp)) badControl = true
        else if (!isHostWhitespace(cp) && !isFormatCodePoint(cp)) hasVisible = true
    }
    return if (!badControl && hasVisible) value else null
}

internal fun validStableId(value: String?, maxLen: Int = MAX_STABLE_ID_LENGTH): String? {
    if (value == null || value.isEmpty()) return null
    var count = 0
    var firstCp = -1
    var lastCp = -1
    var bad = false
    forEachCodePoint(value) { cp ->
        if (isControl(cp)) bad = true
        if (firstCp == -1) firstCp = cp
        lastCp = cp
        count += 1
        if (count > maxLen) bad = true
    }
    if (
        bad || firstCp == -1 ||
        isHostWhitespace(firstCp) || isFormatCodePoint(firstCp) ||
        isHostWhitespace(lastCp) || isFormatCodePoint(lastCp)
    ) {
        return null
    }
    return value
}

/** Canonical Unicode NFC key reusing the KMP `nfc()` implementation in `DownloadUnicode.*.kt`. */
internal fun nfcKey(value: String): String = nfc(value)

internal fun hasDuplicateNfcIds(ids: Iterable<String>): Boolean {
    val seen = HashSet<String>()
    for (item in ids) {
        if (!seen.add(nfcKey(item))) return true
    }
    return false
}
