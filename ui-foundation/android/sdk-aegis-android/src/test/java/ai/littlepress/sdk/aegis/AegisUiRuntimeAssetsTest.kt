package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicInteger

/** The `aegis-quickjs-ui` runtime: its manifest, and modules read only when asked for and checked first. */
class AegisUiRuntimeAssetsTest {
    private fun hash(value: ByteArray) = MessageDigest.getInstance("SHA-256").digest(value)
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    private fun fixture(
        module: ByteArray = "globalThis.scene = 1;".toByteArray(),
        listed: ByteArray = module,
        moduleKey: String = "scene3d.js",
        moduleMedia: String = "text/javascript",
        version: String = "2.0.0",
    ): Pair<AegisRuntimeReference, Map<String, ByteArray>> {
        val files = mapOf(
            "bootstrap.html" to "<html><head><meta http-equiv=\"Content-Security-Policy\" content=\"$PAGE_CSP\"></head><!-- ${java.util.UUID.randomUUID()} --></html>".toByteArray(),
            "bootstrap.js" to "void 0;".toByteArray(),
            "display.js" to "void 0;".toByteArray(),
            "worker.js" to "void 0;".toByteArray(),
            moduleKey to module,
        )
        fun entry(key: String, media: String, bytes: ByteArray = files.getValue(key)) =
            """{"asset_key":"$key","media_type":"$media","size_bytes":${bytes.size},"sha256":"${hash(bytes)}"}"""
        val imageLimits = if (version == "2.0.0") "" else
            ""","image_limits":{"max_bytes":2097152,"total_bytes":6291456,"max_pixels":4000000,"max_side":4096,"max_keys":8,"max_nodes":24,"media_types":["image/png"]}"""
        val manifest = ("""{"schema_version":"1.0","runtime_id":"aegis-quickjs-ui","runtime_version":"$version","bridge_version":1,""" +
            """"assets":{"bootstrap_html":${entry("bootstrap.html", "text/html")},"bootstrap_script":${entry("bootstrap.js", "text/javascript")},""" +
            """"display_script":${entry("display.js", "text/javascript")},"worker_script":${entry("worker.js", "text/javascript")}},""" +
            """"modules":[${entry(moduleKey, moduleMedia, listed)}]$imageLimits}""").toByteArray()
        return AegisRuntimeReference("aegis-quickjs-ui", version, hash(manifest)) to files.plus("manifest.json" to manifest)
    }

    private val now = Executor { it.run() }

    @Test fun theFixedFilesAreVerifiedAndModulesWaitUntilAskedFor() {
        val (reference, files) = fixture()
        val reads = mutableListOf<String>()
        val reader = AegisRuntimeReader { key, _, _ -> reads += key; CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), now).toCompletableFuture().get()
        assertTrue(runtime.ui)
        assertEquals(setOf("scene3d.js"), runtime.modules.keys)
        assertFalse("scene3d.js" in reads)
        assertEquals("globalThis.scene = 1;", AegisRuntimeAssets.module(runtime, "scene3d.js", reader, AegisCancellation(), now).toCompletableFuture().get())
        assertEquals(1, reads.count { it == "scene3d.js" })
        // A second request is answered from the checked copy.
        AegisRuntimeAssets.module(runtime, "scene3d.js", reader, AegisCancellation(), now).toCompletableFuture().get()
        assertEquals(1, reads.count { it == "scene3d.js" })
    }

    @Test fun afterTwoZeroThePageServesTheDisplayAndWorkerInsteadOfTheLaunch() {
        val (frozen, frozenFiles) = fixture()
        val old = AegisRuntimeAssets.load(frozen, { key, _, _ -> CompletableFuture.completedFuture(frozenFiles.getValue(key)) }, AegisCancellation(), now).toCompletableFuture().get()
        assertFalse(old.servesScripts)
        assertTrue(old.launchMembers.contains("\"workerSource\""))

        val (current, files) = fixture(version = "2.1.0")
        val runtime = AegisRuntimeAssets.load(current, { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }, AegisCancellation(), now).toCompletableFuture().get()
        assertTrue(runtime.servesScripts)
        assertEquals("", runtime.launchMembers)
        assertTrue(files.getValue("display.js").contentEquals(runtime.display))
        assertTrue(files.getValue("worker.js").contentEquals(runtime.worker))
    }

    @Test fun theServedWorkerCarriesThePagePolicyAndTheFrozenRuntimeServesNoScripts() {
        val (frozen, frozenFiles) = fixture()
        val old = AegisRuntimeAssets.load(frozen, { key, _, _ -> CompletableFuture.completedFuture(frozenFiles.getValue(key)) }, AegisCancellation(), now).toCompletableFuture().get()
        assertEquals("text/html", servedProgramFile(old, "/bootstrap.html")?.mediaType)
        assertEquals(null, servedProgramFile(old, "/display.js"))
        assertEquals(null, servedProgramFile(old, "/worker.js"))

        val (current, files) = fixture(version = "2.1.0")
        val runtime = AegisRuntimeAssets.load(current, { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }, AegisCancellation(), now).toCompletableFuture().get()
        val worker = servedProgramFile(runtime, "/worker.js")!!
        // A Worker started from a URL takes its policy from its response, not from the page.
        assertEquals(mapOf("Content-Security-Policy" to PAGE_CSP), worker.headers)
        assertTrue(files.getValue("worker.js").contentEquals(worker.bytes))
        assertEquals(emptyMap<String, String>(), servedProgramFile(runtime, "/display.js")!!.headers)
        assertEquals(null, servedProgramFile(runtime, "/manifest.json"))
        assertEquals(null, servedProgramFile(runtime, "/scene3d.js"))
    }

    @Test fun aServingRuntimeWithoutAPagePolicyIsRefused() {
        val (reference, files) = fixture(version = "2.1.0")
        val bare = "<html></html>".toByteArray()
        val manifest = files.getValue("manifest.json").toString(Charsets.UTF_8)
            .replace(Regex("\"bootstrap_html\":\\{[^}]*\\}"), "\"bootstrap_html\":{\"asset_key\":\"bootstrap.html\",\"media_type\":\"text/html\",\"size_bytes\":${bare.size},\"sha256\":\"${hash(bare)}\"}")
            .toByteArray()
        val patched = files + mapOf("bootstrap.html" to bare, "manifest.json" to manifest)
        val renamed = AegisRuntimeReference(reference.id, reference.version, hash(manifest))
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.load(renamed, { key, _, _ -> CompletableFuture.completedFuture(patched.getValue(key)) }, AegisCancellation(), now).toCompletableFuture().get()
        }
    }

    private companion object {
        const val PAGE_CSP = "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src blob: 'self'; connect-src 'none'"
    }

    @Test fun aModuleThatDoesNotMatchTheManifestNeverReachesThePage() {
        val (reference, files) = fixture(module = "globalThis.evil = 1;".toByteArray(), listed = "globalThis.scene = 1;".toByteArray())
        val reader = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), now).toCompletableFuture().get()
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.module(runtime, "scene3d.js", reader, AegisCancellation(), now).toCompletableFuture().get()
        }
        assertTrue(runtime.moduleSources.isEmpty())
    }

    @Test fun onlyModulesTheManifestNamesCanBeAskedFor() {
        val (reference, files) = fixture()
        val reads = AtomicInteger()
        val reader = AegisRuntimeReader { key, _, _ -> reads.incrementAndGet(); CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), now).toCompletableFuture().get()
        val before = reads.get()
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.module(runtime, "worker.js", reader, AegisCancellation(), now).toCompletableFuture().get()
        }
        assertEquals(before, reads.get())
    }

    @Test fun aModuleMustBeAScriptWithANameOfItsOwn() {
        for ((key, media) in listOf("scene3d.js" to "text/html", "scene3d.html" to "text/javascript", "worker.js" to "text/javascript")) {
            val (reference, files) = fixture(moduleKey = key, moduleMedia = media)
            val reader = AegisRuntimeReader { name, _, _ -> CompletableFuture.completedFuture(files.getValue(name)) }
            assertThrows("$key as $media", Exception::class.java) {
                AegisRuntimeAssets.load(reference, reader, AegisCancellation(), now).toCompletableFuture().get()
            }
        }
    }

    private fun code(stage: java.util.concurrent.CompletionStage<String>): String = try {
        stage.toCompletableFuture().get(); "ok"
    } catch (error: ExecutionException) {
        (error.cause as AegisModuleReadException).code
    }

    @Test fun aModuleThatCannotBeGivenSaysWhyAsTheWebHostDoes() {
        val (reference, files) = fixture()
        val good = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, good, AegisCancellation(), now).toCompletableFuture().get()
        fun read(bytes: CompletableFuture<ByteArray>, cancellation: AegisCancellation = AegisCancellation(), key: String = "scene3d.js") =
            code(AegisRuntimeAssets.module(runtime, key, { _, _, _ -> bytes }, cancellation, now, timeoutMs = 50))
        val listed = files.getValue("scene3d.js")
        assertEquals("module_unavailable", read(CompletableFuture.completedFuture(listed), key = "other.js"))
        assertEquals("asset_read_failed", read(CompletableFuture.failedFuture(java.io.IOException("missing"))))
        assertEquals("asset_timeout", read(CompletableFuture()))
        // More bytes than listed is too large, fewer is a length mismatch: the Web Host's codes.
        assertEquals("asset_too_large", read(CompletableFuture.completedFuture(listed + 32)))
        assertEquals("asset_length_mismatch", read(CompletableFuture.completedFuture(listed.copyOf(listed.size - 1))))
        assertEquals("asset_hash_mismatch", read(CompletableFuture.completedFuture(listed.copyOf().also { it[0] = 'G'.code.toByte() })))
        assertEquals("cancelled", read(CompletableFuture.completedFuture(listed), AegisCancellation().also { it.cancel() }))
        assertTrue(runtime.moduleSources.isEmpty())
    }

    @Test fun aModuleThatIsNotUtf8IsAnEncodingFailure() {
        val bad = byteArrayOf(0x67, 0xC3.toByte(), 0x28)
        val (reference, files) = fixture(module = bad)
        val reader = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), now).toCompletableFuture().get()
        assertEquals("asset_encoding", code(AegisRuntimeAssets.module(runtime, "scene3d.js", reader, AegisCancellation(), now)))
    }
}
