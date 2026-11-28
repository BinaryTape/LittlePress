package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisUiImageLimits
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisHostImageTest {
    private val now = Executor { it.run() }

    private val limits = AegisUiImageLimits(
        maxBytes = 2 * 1024 * 1024,
        totalBytes = 6 * 1024 * 1024,
        maxPixels = 4_000_000,
        maxSide = 4096,
        maxKeys = 8,
        maxNodes = 24,
        mediaTypes = listOf("image/png", "image/jpeg", "image/webp"),
    )

    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun pngHeader(width: Int, height: Int): ByteArray {
        val out = ByteArray(24)
        byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a).copyInto(out, 0)
        byteArrayOf(0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52).copyInto(out, 8)
        out[16] = ((width ushr 24) and 0xff).toByte()
        out[17] = ((width ushr 16) and 0xff).toByte()
        out[18] = ((width ushr 8) and 0xff).toByte()
        out[19] = (width and 0xff).toByte()
        out[20] = ((height ushr 24) and 0xff).toByte()
        out[21] = ((height ushr 16) and 0xff).toByte()
        out[22] = ((height ushr 8) and 0xff).toByte()
        out[23] = (height and 0xff).toByte()
        return out
    }

    private fun jpegHeader(width: Int, height: Int): ByteArray = byteArrayOf(
        0xff.toByte(), 0xd8.toByte(),
        0xff.toByte(), 0xe0.toByte(), 0x00, 0x04, 0x00, 0x00,
        0xff.toByte(), 0xc0.toByte(), 0x00, 0x0b, 0x08,
        ((height ushr 8) and 0xff).toByte(), (height and 0xff).toByte(),
        ((width ushr 8) and 0xff).toByte(), (width and 0xff).toByte(),
        0x01, 0x01, 0x11, 0x00,
        0xff.toByte(), 0xd9.toByte(),
    )

    private fun webpVp8lHeader(width: Int, height: Int): ByteArray {
        val out = ByteArray(30)
        "RIFF".toByteArray().copyInto(out, 0)
        "WEBP".toByteArray().copyInto(out, 8)
        "VP8L".toByteArray().copyInto(out, 12)
        out[20] = 0x2f
        val bits = ((width - 1) and 0x3fff) or (((height - 1) and 0x3fff) shl 14)
        out[21] = (bits and 0xff).toByte()
        out[22] = ((bits ushr 8) and 0xff).toByte()
        out[23] = ((bits ushr 16) and 0xff).toByte()
        out[24] = ((bits ushr 24) and 0xff).toByte()
        return out
    }

    @Test fun validatorAcceptsRasterHeadersAndRejectsSvgAndBombs() {
        assertEquals(VerifiedHostImage("image/png", 320, 200), AegisHostImageValidator.inspect(pngHeader(320, 200), limits))
        assertEquals(VerifiedHostImage("image/jpeg", 640, 480), AegisHostImageValidator.inspect(jpegHeader(640, 480), limits))
        assertEquals(VerifiedHostImage("image/webp", 240, 180), AegisHostImageValidator.inspect(webpVp8lHeader(240, 180), limits))

        assertNull(AegisHostImageValidator.inspect("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".toByteArray(), limits))
        assertNull(AegisHostImageValidator.inspect("GIF89a\u0001\u0000\u0001\u0000".toByteArray(), limits))
        assertNull(AegisHostImageValidator.inspect(pngHeader(4097, 10), limits))
        assertNull(AegisHostImageValidator.inspect(pngHeader(2500, 2500), limits))
        assertNull(AegisHostImageValidator.inspect(ByteArray(limits.maxBytes + 1).also { pngHeader(16, 16).copyInto(it) }, limits))

        assertTrue(AegisHostImageValidator.isValidKey("coffee_1.png"))
        assertFalse(AegisHostImageValidator.isValidKey("https://example.com/a.png"))
        assertFalse(AegisHostImageValidator.isValidKey("/data/photo"))
        assertFalse(AegisHostImageValidator.isValidKey("../secret"))
    }

    @Test fun imageRequestKeyRequiresExactFieldsAndNonce() {
        val valid = buildJsonObject { put("type", "lp-image-request"); put("nonce", "n1"); put("image_key", "coffee") }
        assertEquals("coffee", AegisPageMessages.imageRequestKey(valid, "n1"))
        assertNull(AegisPageMessages.imageRequestKey(valid, "other"))
        val extra = buildJsonObject { put("type", "lp-image-request"); put("nonce", "n1"); put("image_key", "coffee"); put("extra", 1) }
        assertNull(AegisPageMessages.imageRequestKey(extra, "n1"))
    }

    @Test fun dualPinManifestValidationAndCacheIsolation() {
        AegisRuntimeAssets.clearCacheForTests()
        fun buildRuntimeBundle(version: String, withImageLimits: Boolean): Pair<AegisRuntimeReference, Map<String, ByteArray>> {
            val salt = UUID.randomUUID().toString()
            val files = mapOf(
                "bootstrap.html" to "<html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"><!-- $version $salt --></html>".toByteArray(),
                "bootstrap.js" to "void 0;".toByteArray(),
                "display.js" to "void 0;".toByteArray(),
                "worker.js" to "void 0;".toByteArray(),
            )
            fun assetJson(key: String, media: String, bytes: ByteArray) =
                """{"asset_key":"$key","media_type":"$media","size_bytes":${bytes.size},"sha256":"${sha256(bytes)}"}"""
            val limitsMember = if (withImageLimits) {
                ""","image_limits":{"max_bytes":2097152,"total_bytes":6291456,"max_pixels":4000000,"max_side":4096,"max_keys":8,"max_nodes":24,"media_types":["image/png","image/jpeg","image/webp"]}"""
            } else ""
            val manifest = ("""{"schema_version":"1.0","runtime_id":"aegis-quickjs-ui","runtime_version":"$version","bridge_version":1,""" +
                """"assets":{"bootstrap_html":${assetJson("bootstrap.html", "text/html", files.getValue("bootstrap.html"))},""" +
                """"bootstrap_script":${assetJson("bootstrap.js", "text/javascript", files.getValue("bootstrap.js"))},""" +
                """"display_script":${assetJson("display.js", "text/javascript", files.getValue("display.js"))},""" +
                """"worker_script":${assetJson("worker.js", "text/javascript", files.getValue("worker.js"))}},"modules":[]$limitsMember}""").toByteArray()
            return AegisRuntimeReference("aegis-quickjs-ui", version, sha256(manifest)) to (files + ("manifest.json" to manifest))
        }

        val (ref200, bundle200) = buildRuntimeBundle("2.0.0", false)
        val (ref210, bundle210) = buildRuntimeBundle("2.1.0", true)
        var reads200 = 0
        var reads210 = 0
        val reader200 = AegisRuntimeReader { key, _, _ -> reads200++; CompletableFuture.completedFuture(bundle200.getValue(key)) }
        val reader210 = AegisRuntimeReader { key, _, _ -> reads210++; CompletableFuture.completedFuture(bundle210.getValue(key)) }

        val rt200 = AegisRuntimeAssets.load(ref200, reader200, AegisCancellation(), now).toCompletableFuture().get()
        val rt210 = AegisRuntimeAssets.load(ref210, reader210, AegisCancellation(), now).toCompletableFuture().get()
        assertNull(rt200.imageLimits)
        assertNotNull(rt210.imageLimits)
        assertEquals(24, rt210.imageLimits?.maxNodes)

        // Second loads hit isolated per-version cache entries without re-reading.
        val before200 = reads200
        val before210 = reads210
        assertEquals(rt200, AegisRuntimeAssets.load(ref200, reader200, AegisCancellation(), now).toCompletableFuture().get())
        assertEquals(rt210, AegisRuntimeAssets.load(ref210, reader210, AegisCancellation(), now).toCompletableFuture().get())
        assertEquals(before200, reads200)
        assertEquals(before210, reads210)

        // New -> Old degradation: 2.1.0 artifact is rejected on a 2.0.0-only pin.
        val source = "globalThis.__lpMount(App);".toByteArray()
        val artifact210 = """{"schema_version":"1.0","artifact_id":"img","artifact_revision":1,"bridge_version":1,""" +
            """"runtime":{"id":"aegis-quickjs-ui","version":"2.1.0","manifest_sha256":"${ref210.manifestSha256}"},""" +
            """"source":{"asset_key":"img.js","media_type":"text/javascript","size_bytes":${source.size},"sha256":"${sha256(source)}"},""" +
            """"dependencies":[],"inputs":{},"outputs":{},"required_actions":[],"client_effects":[],"fallback":{"text":"Old fallback"}}"""
        val oldPolicy = AegisPolicy(
            enabled = true,
            runtimes = listOf(ref200),
            surfaceActions = emptySet(),
            registeredActions = emptySet(),
            clientEffects = emptySet(),
            fallbackText = "Default fallback",
        )
        val degraded = AegisAdmission.prepareAegisArtifact(
            artifact210.toByteArray(), oldPolicy,
            AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(source) },
            AegisCancellation(),
        ).toCompletableFuture().get()
        assertTrue(degraded is AegisPreparationResult.Fallback)
        assertEquals(FallbackReason.RUNTIME_NOT_ALLOWED, (degraded as AegisPreparationResult.Fallback).reason)
        assertEquals("Old fallback", degraded.fallbackText)

        // Invalid 2.1.0 manifest without image_limits is rejected by decoder.
        val (_, bad210) = buildRuntimeBundle("2.1.0", false)
        assertTrue(runCatching { AegisUiRuntimeDecoder.decodeManifest(bad210.getValue("manifest.json")) }.isFailure)
    }

    @Test fun uncooperativeImageReaderSettlesNullAtDeadline() {
        val hanging = CompletableFuture<ByteArray?>()
        val reader = AegisImageReader { _, _, _ -> hanging }
        val started = System.nanoTime()
        val result = AegisHostImageValidator.readBounded("coffee", limits, reader, AegisCancellation(), timeoutMs = 50L)
        val elapsedMs = (System.nanoTime() - started) / 1_000_000L
        assertNull(result)
        assertTrue("hanging reader must be cancelled at deadline", hanging.isCancelled)
        assertTrue("expected prompt timeout settlement, took ${elapsedMs}ms", elapsedMs < 2_000L)
    }

    @Test fun exportPngValidatorAcceptsOnlyPngAndSanitizesFilenames() {
        assertEquals(VerifiedHostImage("image/png", 360, 220), AegisHostImageValidator.inspectPng(pngHeader(360, 220), limits))
        assertNull(AegisHostImageValidator.inspectPng(jpegHeader(360, 220), limits))
        assertNull(AegisHostImageValidator.inspectPng(webpVp8lHeader(360, 220), limits))
        assertNull(AegisHostImageValidator.inspectPng("<svg/>".toByteArray(), limits))
        assertNull(AegisHostImageValidator.inspectPng(pngHeader(4097, 10), limits))
        assertNull(AegisHostImageValidator.inspectPng(pngHeader(2500, 2500), limits))

        assertEquals("layered-sketch.png", AegisHostImageValidator.sanitizePngFilename("layered-sketch.png"))
        assertEquals("layered-sketch.png", AegisHostImageValidator.sanitizePngFilename("layered-sketch.PNG"))
        assertEquals("secret....sketch.png", AegisHostImageValidator.sanitizePngFilename("../secret/../../sketch.png"))
        assertEquals("image.png", AegisHostImageValidator.sanitizePngFilename("... .png"))
        assertEquals("画板导出.png", AegisHostImageValidator.sanitizePngFilename("画板\u202e导出"))
        assertEquals("${"a".repeat(80)}.png", AegisHostImageValidator.sanitizePngFilename("a".repeat(120)))
        assertEquals("image.png", AegisHostImageValidator.sanitizePngFilename(null))
        assertEquals(2_796_204, AegisHostImageValidator.maxSaveBase64Length(limits))
    }

    @Test fun imageSaveRequestRequiresExactKeysAndNonce() {
        val valid = buildJsonObject {
            put("type", "lp-image-save")
            put("nonce", "n1")
            put("filename", "layered-sketch.png")
            put("media_type", "image/png")
            put("data_base64", "AAAA")
        }
        val parsed = AegisPageMessages.imageSaveRequest(valid, "n1")
        assertNotNull(parsed)
        assertEquals("layered-sketch.png", parsed?.filename)
        assertEquals("image/png", parsed?.mediaType)
        assertEquals("AAAA", parsed?.dataBase64)
        assertNull(AegisPageMessages.imageSaveRequest(valid, "other"))
        val extra = buildJsonObject {
            put("type", "lp-image-save")
            put("nonce", "n1")
            put("filename", "layered-sketch.png")
            put("media_type", "image/png")
            put("data_base64", "AAAA")
            put("extra", true)
        }
        assertNull(AegisPageMessages.imageSaveRequest(extra, "n1"))
    }
}
