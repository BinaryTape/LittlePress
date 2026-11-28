package ai.littlepress.demo

import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress

/**
 * Shared generation-stream conformance tests for Android `StudioReportClient`, reading the
 * recorded server responses from `server/contracts/fixtures/generation-stream-conformance.json`.
 */
class StudioReportStreamConformanceTest {
    private val servers = mutableListOf<HttpServer>()

    @After
    fun tearDown() {
        servers.forEach { it.stop(0) }
        servers.clear()
    }

    private fun loadFixture(): JsonObject {
        val file = File("../../../server/contracts/fixtures/generation-stream-conformance.json")
        assertTrue("missing fixture at ${file.canonicalPath}", file.isFile)
        return Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun serve(record: JsonObject): String {
        val status = record["status"]!!.jsonPrimitive.int
        val contentType = record["content_type"]!!.jsonPrimitive.content
        val bodyBytes = record["body"]!!.jsonPrimitive.content.toByteArray(Charsets.UTF_8)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/stream") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            exchange.responseHeaders.add("Content-Type", contentType)
            exchange.sendResponseHeaders(status, bodyBytes.size.toLong())
            exchange.responseBody.use { it.write(bodyBytes) }
        }
        server.start()
        servers += server
        return "http://127.0.0.1:${server.address.port}/stream"
    }

    @Test
    fun widgetNormalAndKeepaliveStreamsDecodeRealArtifact() = runBlocking {
        val fixture = loadFixture()
        val streams = fixture["streams"]!!.jsonObject

        for (name in listOf("widget_normal", "widget_keepalive_and_empty_fields")) {
            val entry = streams[name]!!.jsonObject
            val exceptions = entry["exceptions"]!!.jsonObject
            assertNull("$name must not be excepted for $CONSUMER", exceptions[CONSUMER])
            val expect = entry["expect"]!!.jsonObject
            val requestId = expect["request_id"]!!.jsonPrimitive.content
            val expectedArtifactId = expect["artifact_id"]!!.jsonPrimitive.content
            val endpoint = serve(entry["stream_response"]!!.jsonObject)

            val artifactJson = StudioReportClient.generateWidget(
                endpoint = endpoint,
                token = "test-token",
                question = "Check health",
                material = "Healthy",
                chinese = false,
                requestId = requestId,
            )
            val artifactObj = Json.parseToJsonElement(artifactJson).jsonObject
            assertEquals(name, expectedArtifactId, artifactObj["artifact_id"]!!.jsonPrimitive.content)
            assertNotNull(name, WidgetSurfaceDecoder.decode(artifactJson))
        }
    }

    @Test
    fun widgetPartialStreamDeliversPartialsAndCompletedArtifact() = runBlocking {
        val fixture = loadFixture()
        val entry = fixture["streams"]!!.jsonObject["widget_partial"]!!.jsonObject
        assertNull(entry["exceptions"]!!.jsonObject[CONSUMER])
        val expect = entry["expect"]!!.jsonObject
        val requestId = expect["request_id"]!!.jsonPrimitive.content
        val expectedArtifactId = expect["artifact_id"]!!.jsonPrimitive.content
        val expectedPreTerminalCount = expect["pre_terminal_artifact_count"]!!.jsonPrimitive.int
        val endpoint = serve(entry["stream_response"]!!.jsonObject)

        val partials = mutableListOf<String>()
        val artifactJson = StudioReportClient.generateWidget(
            endpoint = endpoint,
            token = "test-token",
            question = "Summarize service health",
            material = "Healthy",
            chinese = false,
            onPartial = { partials += it },
            requestId = requestId,
        )

        assertEquals(expectedPreTerminalCount, partials.size)
        partials.forEach { assertNotNull(WidgetSurfaceDecoder.decode(it)) }
        val artifactObj = Json.parseToJsonElement(artifactJson).jsonObject
        assertEquals(expectedArtifactId, artifactObj["artifact_id"]!!.jsonPrimitive.content)
        assertNotNull(WidgetSurfaceDecoder.decode(artifactJson))
    }

    @Test
    fun reportNormalStreamDecodesRealReport() = runBlocking {
        val fixture = loadFixture()
        val entry = fixture["streams"]!!.jsonObject["report_normal"]!!.jsonObject
        assertNull(entry["exceptions"]!!.jsonObject[CONSUMER])
        val expect = entry["expect"]!!.jsonObject
        val requestId = expect["request_id"]!!.jsonPrimitive.content
        val expectedTitle = expect["report_title"]!!.jsonPrimitive.content
        val endpoint = serve(entry["stream_response"]!!.jsonObject)

        val sample = StudioReportClient.generate(
            endpoint = endpoint,
            token = "test-token",
            question = "How did each channel perform yesterday?",
            material = "Search 12000",
            chinese = false,
            requestId = requestId,
        )
        assertEquals(requestId, sample.id)
        assertEquals(expectedTitle, sample.title)
        assertFalse(sample.sections.isEmpty())
    }

    @Test
    fun cancelledAndTruncatedStreamsMatchContractAndRecordExceptions() = runBlocking {
        val fixture = loadFixture()
        val streams = fixture["streams"]!!.jsonObject

        for (name in listOf("widget_cancelled", "report_cancelled")) {
            val entry = streams[name]!!.jsonObject
            assertNotNull("$name must document $CONSUMER exception", entry["exceptions"]!!.jsonObject[CONSUMER])
            val requestId = entry["expect"]!!.jsonObject["request_id"]!!.jsonPrimitive.content
            val endpoint = serve(entry["stream_response"]!!.jsonObject)
            try {
                if (entry["product"]!!.jsonPrimitive.content == "widget") {
                    StudioReportClient.generateWidget(endpoint, "test-token", "q", "m", false, requestId)
                } else {
                    StudioReportClient.generate(endpoint, "test-token", "q", "m", false, requestId)
                }
                fail("$name: expected StudioReportError.Failed")
            } catch (_: StudioReportError.Failed) {
                // expected
            }
        }

        for (name in listOf("widget_resume_last_event_id", "report_resume_last_event_id")) {
            val entry = streams[name]!!.jsonObject
            assertNotNull("$name must document $CONSUMER exception", entry["exceptions"]!!.jsonObject[CONSUMER])
            val requestId = entry["expect"]!!.jsonObject["request_id"]!!.jsonPrimitive.content
            val endpoint = serve(entry["first_attempt_response"]!!.jsonObject)
            try {
                if (entry["product"]!!.jsonPrimitive.content == "widget") {
                    StudioReportClient.generateWidget(endpoint, "test-token", "q", "m", false, requestId)
                } else {
                    StudioReportClient.generate(endpoint, "test-token", "q", "m", false, requestId)
                }
                fail("$name: expected StudioReportError.Incomplete")
            } catch (_: StudioReportError.Incomplete) {
                // expected
            }
        }

        val replay = streams["widget_idempotency_replay"]!!.jsonObject
        assertNotNull(replay["exceptions"]!!.jsonObject[CONSUMER])
    }

    @Test
    fun httpErrorRefusalsSurfaceExactStatusCode() = runBlocking {
        val fixture = loadFixture()
        val errors = fixture["http_errors"]!!.jsonObject

        for (name in listOf(
            "unauthorized_401",
            "idempotency_conflict_409",
            "missing_material_422",
            "engine_not_configured_501",
        )) {
            val entry = errors[name]!!.jsonObject
            assertNotNull("$name must document $CONSUMER exception", entry["exceptions"]!!.jsonObject[CONSUMER])
            val expectedStatus = entry["expect"]!!.jsonObject["status"]!!.jsonPrimitive.int
            val endpoint = serve(entry["response"]!!.jsonObject)
            try {
                StudioReportClient.generateWidget(endpoint, "test-token", "q", "m", false, "req.err.$expectedStatus")
                fail("$name: expected StudioReportError.Http($expectedStatus)")
            } catch (err: StudioReportError.Http) {
                assertEquals(name, expectedStatus, err.status)
            }
        }
    }

    private companion object {
        const val CONSUMER = "android_studio"
    }
}
