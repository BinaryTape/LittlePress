package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisUiImageLimits

/** Reads one answer-authorized raster image by opaque key (never a URL or path). */
fun interface AegisImageReader {
    fun read(imageKey: String, maximumBytes: Int, cancellation: AegisCancellation): java.util.concurrent.CompletionStage<ByteArray?>
}

/** Saves one user-initiated canvas PNG export on the Host without returning a path or outcome to the program. */
fun interface AegisImageSaver {
    fun save(filename: String, mediaType: String, bytes: ByteArray): java.util.concurrent.CompletionStage<Unit>
}

internal data class VerifiedHostImage(
    val mediaType: String,
    val width: Int,
    val height: Int,
)

/**
 * Pure binary header inspector for Host-authorized raster images (`aegis-quickjs-ui` 2.1.0+).
 * Sniffs PNG/JPEG/WebP magic bytes and pixel dimensions without decoding pixels, rejecting SVG,
 * unsupported formats, malformed headers and decompression bombs against the verified manifest limits.
 */
internal object AegisHostImageValidator {
    private val keyPattern = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

    fun isValidKey(key: String): Boolean = keyPattern.matches(key)

    fun inspect(bytes: ByteArray, limits: AegisUiImageLimits): VerifiedHostImage? {
        if (bytes.isEmpty() || bytes.size > limits.maxBytes) return null
        val parsed = parsePng(bytes) ?: parseJpeg(bytes) ?: parseWebp(bytes) ?: return null
        if (parsed.mediaType !in limits.mediaTypes) return null
        if (parsed.width !in 1..limits.maxSide || parsed.height !in 1..limits.maxSide) return null
        if (parsed.width.toLong() * parsed.height.toLong() > limits.maxPixels.toLong()) return null
        return parsed
    }

    /** Strictly verifies an exported canvas PNG (`image/png` only) against manifest `image_limits`. */
    fun inspectPng(bytes: ByteArray, limits: AegisUiImageLimits): VerifiedHostImage? =
        inspect(bytes, limits)?.takeIf { it.mediaType == "image/png" }

    fun maxSaveBase64Length(limits: AegisUiImageLimits): Int =
        ((limits.maxBytes + 2) / 3) * 4

    fun maxSaveMessageBytes(limits: AegisUiImageLimits): Int =
        maxSaveBase64Length(limits) + 2048

    /**
     * Sanitizes a suggested PNG filename: keeps only safe characters, strips control/bidi/path
     * separators, caps the base name at 80 Unicode code points, and always forces `.png`.
     */
    fun sanitizePngFilename(raw: String?): String {
        val kept = StringBuilder()
        if (raw != null) {
            var index = 0
            while (index < raw.length) {
                val cp = raw.codePointAt(index)
                index += Character.charCount(cp)
                if (isAllowedFilenameCodePoint(cp)) kept.appendCodePoint(cp)
            }
        }
        var base = kept.toString()
        if (base.length >= 4 && base.substring(base.length - 4).equals(".png", ignoreCase = true)) {
            base = base.substring(0, base.length - 4)
        }
        base = trimFilenameEdges(base, leading = true)
        base = takeCodePoints(base, 80)
        base = trimFilenameEdges(base, leading = false)
        return "${base.ifEmpty { "image" }}.png"
    }

    private fun isAllowedFilenameCodePoint(cp: Int): Boolean {
        if ((cp in 'A'.code..'Z'.code) || (cp in 'a'.code..'z'.code) || (cp in '0'.code..'9'.code)) return true
        if (cp == ' '.code || cp == '.'.code || cp == '_'.code || cp == '-'.code || cp == '('.code || cp == ')'.code) return true
        if (cp < 0xa0 || (cp in 0xd800..0xdfff)) return false
        return !(cp == 0x2028 || cp == 0x2029 || cp == 0xfeff || (cp in 0x200b..0x200f)
            || (cp in 0x202a..0x202e) || (cp in 0x2066..0x2069))
    }

    private fun trimFilenameEdges(text: String, leading: Boolean): String {
        var start = 0
        var end = text.length
        while (leading && start < end && (text[start] == ' ' || text[start] == '.')) start++
        while (end > start && (text[end - 1] == ' ' || text[end - 1] == '.')) end--
        return text.substring(start, end)
    }

    private fun takeCodePoints(text: String, maxCodePoints: Int): String {
        var count = 0
        var index = 0
        while (index < text.length && count < maxCodePoints) {
            index += Character.charCount(text.codePointAt(index))
            count++
        }
        return text.substring(0, index)
    }

    /**
     * Reads and verifies one Host-authorized raster image under a hard deadline and cancellation
     * signal. An uncooperative reader whose future never completes is cancelled at [timeoutMs] and
     * settles to `null`, discarding any late return.
     */
    fun readBounded(
        key: String,
        limits: AegisUiImageLimits,
        reader: AegisImageReader,
        cancellation: AegisCancellation,
        timeoutMs: Long = AegisRuntimeAssets.MODULE_READ_TIMEOUT_MS,
    ): Pair<String, ByteArray>? {
        if (cancellation.isCancelled || !isValidKey(key)) return null
        val pending = runCatching { reader.read(key, limits.maxBytes, cancellation).toCompletableFuture() }
            .getOrNull() ?: return null
        val raw = try {
            pending.get(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)?.copyOf()
        } catch (_: Throwable) {
            pending.cancel(true)
            null
        } ?: return null
        if (cancellation.isCancelled) return null
        val checked = inspect(raw, limits) ?: return null
        return Pair(checked.mediaType, raw)
    }

    private fun u8(bytes: ByteArray, offset: Int): Int = bytes[offset].toInt() and 0xff
    private fun u16be(bytes: ByteArray, offset: Int): Int = (u8(bytes, offset) shl 8) or u8(bytes, offset + 1)
    private fun u16le(bytes: ByteArray, offset: Int): Int = u8(bytes, offset) or (u8(bytes, offset + 1) shl 8)
    private fun u24le(bytes: ByteArray, offset: Int): Int =
        u8(bytes, offset) or (u8(bytes, offset + 1) shl 8) or (u8(bytes, offset + 2) shl 16)
    private fun u32be(bytes: ByteArray, offset: Int): Long =
        (u8(bytes, offset).toLong() shl 24) or
            (u8(bytes, offset + 1).toLong() shl 16) or
            (u8(bytes, offset + 2).toLong() shl 8) or
            u8(bytes, offset + 3).toLong()

    private fun parsePng(bytes: ByteArray): VerifiedHostImage? {
        if (bytes.size < 24) return null
        if (u8(bytes, 0) != 0x89 || u8(bytes, 1) != 0x50 || u8(bytes, 2) != 0x4e || u8(bytes, 3) != 0x47 ||
            u8(bytes, 4) != 0x0d || u8(bytes, 5) != 0x0a || u8(bytes, 6) != 0x1a || u8(bytes, 7) != 0x0a) return null
        if (u32be(bytes, 8) != 13L || u8(bytes, 12) != 0x49 || u8(bytes, 13) != 0x48 || u8(bytes, 14) != 0x44 || u8(bytes, 15) != 0x52) {
            return null
        }
        val width = u32be(bytes, 16)
        val height = u32be(bytes, 20)
        if (width !in 1L..Int.MAX_VALUE.toLong() || height !in 1L..Int.MAX_VALUE.toLong()) return null
        return VerifiedHostImage("image/png", width.toInt(), height.toInt())
    }

    private fun parseJpeg(bytes: ByteArray): VerifiedHostImage? {
        if (bytes.size < 4 || u8(bytes, 0) != 0xff || u8(bytes, 1) != 0xd8) return null
        var offset = 2
        while (offset + 1 < bytes.size) {
            if (u8(bytes, offset) != 0xff) return null
            while (offset < bytes.size && u8(bytes, offset) == 0xff) offset++
            if (offset >= bytes.size) return null
            val marker = u8(bytes, offset++)
            if (marker == 0x00 || marker == 0x01 || marker in 0xd0..0xd8) continue
            if (marker == 0xd9 || marker == 0xda) return null
            if (offset + 2 > bytes.size) return null
            val length = u16be(bytes, offset)
            if (length < 2 || offset + length > bytes.size) return null
            val isSof = marker in 0xc0..0xc3 || marker in 0xc5..0xc7 || marker in 0xc9..0xcb || marker in 0xcd..0xcf
            if (isSof) {
                if (length < 7 || offset + 7 > bytes.size) return null
                val height = u16be(bytes, offset + 3)
                val width = u16be(bytes, offset + 5)
                if (width < 1 || height < 1) return null
                return VerifiedHostImage("image/jpeg", width, height)
            }
            offset += length
        }
        return null
    }

    private fun parseWebp(bytes: ByteArray): VerifiedHostImage? {
        if (bytes.size < 30) return null
        if (u8(bytes, 0) != 0x52 || u8(bytes, 1) != 0x49 || u8(bytes, 2) != 0x46 || u8(bytes, 3) != 0x46 ||
            u8(bytes, 8) != 0x57 || u8(bytes, 9) != 0x45 || u8(bytes, 10) != 0x42 || u8(bytes, 11) != 0x50) return null
        val c0 = u8(bytes, 12); val c1 = u8(bytes, 13); val c2 = u8(bytes, 14); val c3 = u8(bytes, 15)
        if (c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x20) {
            if (u8(bytes, 23) != 0x9d || u8(bytes, 24) != 0x01 || u8(bytes, 25) != 0x2a) return null
            val width = u16le(bytes, 26) and 0x3fff
            val height = u16le(bytes, 28) and 0x3fff
            return if (width >= 1 && height >= 1) VerifiedHostImage("image/webp", width, height) else null
        }
        if (c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x4c) {
            if (bytes.size < 25 || u8(bytes, 20) != 0x2f) return null
            val bits = u8(bytes, 21).toLong() or
                (u8(bytes, 22).toLong() shl 8) or
                (u8(bytes, 23).toLong() shl 16) or
                (u8(bytes, 24).toLong() shl 24)
            val width = ((bits and 0x3fffL) + 1L).toInt()
            val height = (((bits ushr 14) and 0x3fffL) + 1L).toInt()
            return if (width >= 1 && height >= 1) VerifiedHostImage("image/webp", width, height) else null
        }
        if (c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x58) {
            val width = u24le(bytes, 24) + 1
            val height = u24le(bytes, 27) + 1
            return if (width >= 1 && height >= 1) VerifiedHostImage("image/webp", width, height) else null
        }
        return null
    }
}
