package ai.littlepress.demo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

/** The same cases as the iOS demo's `StudioReportClientTests.swift`. */
class StudioReportClientTest {
    @Test
    fun aTokenPastedFromATerminalIsTrimmed() {
        assertEquals("example", StudioReportClient.normalizedToken(" example\r\n"))
        assertNull(StudioReportClient.normalizedToken(" \t\n"))
        assertNull(StudioReportClient.normalizedToken("first\nsecond"))
    }

    @Test
    fun theServiceAddressMustBeAnOrigin() {
        assertEquals(
            "http://10.0.2.2:8200/api/service/report-generations/stream",
            StudioReportClient.endpoint(" http://10.0.2.2:8200/ "),
        )
        assertEquals(
            "https://studio.example.com:443/api/service/report-generations/stream",
            StudioReportClient.endpoint("https://studio.example.com"),
        )
        listOf(
            "10.0.2.2:8200", "file:///tmp/demo", "https://user@studio.local", "https://studio.local/?x=1",
            "https://studio.local/#lp-token=example", "https://studio.local/playground",
            // The whole page address pasted from the launcher, and one with a space in its path.
            "https://app.wt-1.littlepress.localhost:1355/playground/flow/chat-widget#lp-token=abc",
            "http://10.0.2.2:8200/play ground", "http://10.0.2.2:8200/%zz", "http://[::1",
        ).forEach { assertNull(it, StudioReportClient.endpoint(it)) }
    }

    @Test
    fun onlyTheCompletedReportOfThisRequestIsShown() {
        assertNull(StudioReportClient.completed("""{"event":"progress","report":{"title":"Draft"}}""", "r"))
        listOf(
            """{"event":"completed","request_id":"other","report":{}}""",
            """{"event":"completed","request_id":"r","report":{}}""",
            """{"event":"failed"}""",
            """{"event":"cancelled"}""",
            "not json",
        ).forEach { data -> assertThrows(data, StudioReportError::class.java) { StudioReportClient.completed(data, "r") } }
    }

    @Test
    fun aCompletedReportReadsLikeAPackagedOne() {
        // A packaged report is a Report document the web Playground saved, the same shape as `report`.
        val document = File("src/main/assets/reports/field-ops-1.en.json").readText()
        val report = StudioReportClient.completed("""{"event":"completed","request_id":"r","report":$document}""", "r")!!
        val packaged = PlaygroundSamples { path -> File("src/main/assets", path).readText() }.report("field-ops-1", "en")
        assertEquals(packaged.copy(id = "r"), report)
    }

    @Test
    fun onlyTheCompletedWidgetOfThisRequestIsShown() {
        assertNull(StudioReportClient.completedWidget("""{"event":"progress"}""", "r"))
        listOf(
            """{"event":"completed","request_id":"other","artifact":{}}""",
            """{"event":"completed","request_id":"r"}""",
            """{"event":"completed","request_id":"r","artifact":{"messages":[]}}""",
            """{"event":"failed"}""",
        ).forEach { data -> assertThrows(data, StudioReportError::class.java) { StudioReportClient.completedWidget(data, "r") } }
        // A report's body is a surface artifact the SDK draws, like a Widget's.
        val body = Json.parseToJsonElement(File("src/main/assets/reports/field-ops-1.en.json").readText()).jsonObject["body"]!!
        assertEquals(body.toString(), StudioReportClient.completedWidget("""{"event":"completed","request_id":"r","artifact":$body}""", "r"))
        assertEquals(
            "http://10.0.2.2:8200/api/service/widget-generations/stream",
            StudioReportClient.endpoint("http://10.0.2.2:8200", StudioReportClient.WIDGET_PATH),
        )
    }

    @Test
    fun aPartialWidgetIsDrawnOnlyWhenItIsThisRequestsAndReadable() {
        val body = Json.parseToJsonElement(File("src/main/assets/reports/field-ops-1.en.json").readText()).jsonObject["body"]!!
        assertEquals(body.toString(), StudioReportClient.partialWidget("""{"event":"surface","request_id":"r","artifact":$body}""", "r"))
        assertNull(StudioReportClient.partialWidget("""{"event":"surface","request_id":"other","artifact":$body}""", "r"))
        assertNull(StudioReportClient.partialWidget("""{"event":"surface","request_id":"r","artifact":{"messages":[]}}""", "r"))
        assertNull(StudioReportClient.partialWidget("""{"event":"progress","request_id":"r"}""", "r"))
        // The engine sends a section at a time as `progress` (stage `streaming`) with an artifact.
        assertEquals(body.toString(), StudioReportClient.partialWidget("""{"event":"progress","stage":"streaming","request_id":"r","artifact":$body}""", "r"))
        assertNull(StudioReportClient.partialWidget("""{"event":"completed","request_id":"r","artifact":$body}""", "r"))
        assertNull(StudioReportClient.partialWidget("not json", "r"))
        // A partial event is never the answer.
        assertNull(StudioReportClient.completedWidget("""{"event":"surface","request_id":"r","artifact":$body}""", "r"))
    }
}
