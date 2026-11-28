package ai.littlepress.demo

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class WidgetPhotoResourcesTest {
    @Test fun allSavedPhotosHaveExactBundledURLs() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        for ((id, count) in listOf("hotels-with-photos" to 4, "restaurant-with-photos" to 4, "headphones-with-photos" to 3)) {
            val bundle = context.assets.open("presets/$id.json").bufferedReader().use { it.readText() }
            val images = loadWidgetImages(context, bundle)
            assertEquals(id, count, images.size)
            assertTrue(images.keys.all { it.startsWith("https://littlepress.ai/samples/images/") })
        }
        for (url in listOf("https://other.example/hotel-1.webp", "https://littlepress.ai/samples/images/hotel-1.webp?x=1", "/samples/images/hotel-1.webp")) {
            assertTrue(loadWidgetImages(context, "{\"url\":\"$url\"}").isEmpty())
        }
    }
}
