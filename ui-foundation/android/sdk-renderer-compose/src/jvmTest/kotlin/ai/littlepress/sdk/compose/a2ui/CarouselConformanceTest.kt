package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.number
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared carousel answer from `ui-foundation/surface/contracts/fixtures/renderer/carousel.json`, synced here by
 * `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: the numbers and words every renderer uses, and what
 * the decoded pagers and images hold. Web (`carousel.test.mjs`) and SwiftUI assert the same cases;
 * the drawn behaviour (arrows, count, viewer) is tested in `playground/compose-preview` `CarouselTest`.
 */
class CarouselConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("carousel.json")) {
            "Missing synced Foundation fixture carousel.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject
    private val expect = fixture.getValue("expect").jsonObject
    private val copy = expect.getValue("copy").jsonObject
    private val root = WidgetSurfaceDecoder.decode(artifact(fixture.getValue("messages").jsonArray)).surface.root

    @Test
    fun everySharedLayoutCaseComesOutTheSameAsOnWebAndSwiftUI() {
        for (case in expect.getValue("layouts").jsonArray.map { it.jsonObject }) {
            fun n(key: String) = case.getValue(key).jsonPrimitive.double
            val layout = carouselLayout(n("width").toFloat(), n("gap").toFloat(), n("visibleItems").toInt(), n("count").toInt())
            val name = "${n("width")} ${n("visibleItems")}/${n("count")}"
            assertEquals(n("perView").toInt(), layout.perView, name)
            assertEquals(n("itemWidth").toFloat(), layout.itemWidth, 0.01f, name)
            assertEquals(case.getValue("peeking").jsonPrimitive.content.toBoolean(), layout.peeking, name)
        }
        // A card first takes the minimum width, or the whole carousel when it is narrower.
        assertEquals(160f, carouselLayout(160f, 10f, 1, 3).itemWidth)
        assertEquals(120f, carouselLayout(120f, 10f, 1, 3).itemWidth)
    }

    @Test
    fun theSharedNumbersAndWordsAreTheOnesComposeUses() {
        assertEquals(expect.getValue("gaps").jsonObject.mapValues { it.value.jsonPrimitive.int }, CarouselMetrics.gaps)
        assertEquals(expect.getValue("minItemWidth").jsonPrimitive.double.toFloat(), CarouselMetrics.minItemWidth)
        assertEquals(expect.getValue("peek").jsonPrimitive.double.toFloat(), CarouselMetrics.peek)
        assertEquals(copy.text("carousel"), CarouselCopy.roleDescription)
        assertEquals(copy.text("previous"), CarouselCopy.previous)
        assertEquals(copy.text("next"), CarouselCopy.next)
        assertEquals(copy.text("item")!!.replace("{index}", "2").replace("{count}", "5"), CarouselCopy.item(2, 5))
        assertEquals(copy.text("preview"), ImagePreviewCopy.open)
        assertEquals(copy.text("close"), ImagePreviewCopy.close)
        assertEquals(copy.text("action"), ImagePreviewCopy.action)
        // A tappable image is named by its alt text, else its caption, else the default.
        assertEquals("The lobby", tappableImageName("The lobby", "Lobby"))
        assertEquals("Lobby", tappableImageName(" ", "Lobby"))
        assertEquals(ImagePreviewCopy.action, tappableImageName("", null))
        assertEquals(ImagePreviewCopy.action, tappableImageName(null, " "))
        // Three side by side that all fit: nothing peeks, so nothing scrolls.
        assertEquals(CarouselLayout(3, (720f - 20f) / 3f, false), carouselLayout(720f, 10f, 3, 3))
        // At the end of a row of two or three in view, the first of the last ones counts.
        assertEquals(1, carouselIndex(300f, 300f, 314f, 3, 2))
        assertEquals(2, carouselIndex(420f, 420f, 220f, 5, 3))
    }

    @Test
    fun eachPagerHoldsItsItemsLabelGapAndVisibleCount() {
        expect.getValue("carousels").jsonArray.map { it.jsonObject }.forEach { carousel ->
            val pager = checkNotNull(root.find(carousel.text("id")!!))
            assertEquals("lp.pager", canonicalStaticName(pager.component))
            val items = carouselItems(pager)
            assertEquals(carousel.getValue("items").jsonPrimitive.int, items.size)
            assertEquals(carousel.text("label"), pager.props.text("label"))
            assertEquals(carousel.text("gap"), carouselGap(pager.props.string("gap")))
            assertEquals(carousel.getValue("visibleItems").jsonPrimitive.int, carouselVisibleItems(pager.props.number("visibleItems")))
            assertEquals(carousel.getValue("itemLabels").jsonArray.map { it.jsonPrimitive.content },
                items.indices.map { CarouselCopy.item(it + 1, items.size) })
        }
    }

    @Test
    fun aHiddenChildIsNotAnItem() {
        val pager = checkNotNull(root.find("b4"))
        val hidden = pager.copy(children = pager.children.mapIndexed { index, child ->
            if (index == 1) child.copy(props = JsonObject(child.props + ("visible" to JsonPrimitive(false)))) else child
        })
        assertEquals(listOf("b4.v1", "b4.v3", "b4.v4"), carouselItems(hidden).map { it.sourceId })
    }

    @Test
    fun itemsKeepTheNextOnePeekingAndNeverShrinkUnderTheMinimum() {
        // The same cases as Web's `carousel.test.mjs`.
        assertEquals(CarouselLayout(2, (720 * 0.9f - 20) / 2, true), carouselLayout(720f, 10f, 2, 3))
        assertEquals(CarouselLayout(1, 343 * 0.9f - 10, true), carouselLayout(343f, 10f, 2, 3))
        assertEquals(CarouselLayout(2, 295f, false), carouselLayout(600f, 10f, 3, 2))
        assertEquals(CarouselLayout(1, 600f, false), carouselLayout(600f, 10f, 1, 1))
        for (width in listOf(200f, 320f, 480f, 720f, 1024f)) for (visible in 1..3) {
            val layout = carouselLayout(width, 10f, visible, 5)
            assertTrue(layout.perView == 1 || layout.itemWidth >= CarouselMetrics.minItemWidth, "$width $visible")
        }
    }

    @Test
    fun theCountFollowsTheFirstItemInViewAndEndsOnTheLast() {
        val step = 314f
        assertEquals(0, carouselIndex(0f, 300f, step, 3, 2))
        assertEquals(0, carouselIndex(150f, 300f, step, 3, 2))
        assertEquals(1, carouselIndex(170f, 600f, step, 3, 1))
        assertEquals(2, carouselIndex(600f, 600f, step, 3, 1))
        assertEquals(1, carouselIndex(300f, 300f, step, 3, 2))
    }

    @Test
    fun previewImagesAndTheHostEventImageDecodeWithWhatTheViewerAndTapNeed() {
        expect.getValue("previewImages").jsonArray.map { it.jsonPrimitive.content }.forEach { id ->
            val image = checkNotNull(root.find(id)) { id }
            assertEquals(JsonPrimitive(true), image.props["preview"], id)
            assertTrue(image.props.toString().contains("https://littlepress.ai/samples/images/"), id)
        }
        val event = expect.getValue("hostEventImage").jsonObject
        val image = checkNotNull(root.find(event.text("id")!!))
        val binding = checkNotNull(image.actions["tapAction"])
        assertEquals(event.text("event"), binding.name)
        assertEquals(event.getValue("context").jsonObject.text("photo"), binding.payload.text("photo"))
        assertEquals("Tap the photo to see it larger.", imagePreviewText(root.find("b5")!!.props.text("alt"), root.find("b5")!!.props.text("caption")))
        assertEquals("A room", imagePreviewText("A room", null))
    }

    private fun artifact(messages: List<JsonElement>): String {
        val create = messages.first().jsonObject.getValue("createSurface").jsonObject
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(messages))
        }.toString()
    }

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }
}
