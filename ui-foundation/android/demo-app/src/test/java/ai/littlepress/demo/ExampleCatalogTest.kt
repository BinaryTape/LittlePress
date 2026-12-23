package ai.littlepress.demo

import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The shared example index against what is packaged. The iOS demo's `ExampleIndexTests.swift` checks the same file. */
class ExampleCatalogTest {
    // Unit tests run in the module directory, so the packaged files are read where they are kept.
    private val folder = File("../../demo-assets/examples")
    private val index = ExampleIndex.parse(File(folder, "index.json").readText())
    private val presets = Json.decodeFromString<PresetCatalog>(File("src/main/assets/presets/index.json").readText())

    @Test
    fun everySavedWidgetIsInExactlyOneGroup() {
        // A widget added to the export has to be given a group and a Chinese title here too.
        assertEquals(presets.entries.map { it.id }.sorted(), index.presetGroups.flatMap { group -> group.presets.map { it.id } }.sorted())
        for (group in index.presetGroups) for (preset in group.presets) assertEquals(group, index.groupOf(preset.id))
        assertNull(index.groupOf("no-such-widget"))
    }

    @Test
    fun englishTitlesAreTheExportsOwn() {
        val exported = presets.entries.associate { it.id to it.title }
        for (preset in index.presetGroups.flatMap { it.presets }) assertEquals(exported[preset.id], preset.title.en)
    }

    @Test
    fun picturesAreOfWidgetsThatExist() {
        for (picture in index.picturePresets) assertTrue(picture.id, index.groupOf(picture.id) != null)
    }

    @Test
    fun everyProgramAndPictureHasAThumbnail() {
        for (entry in index.programs + index.picturePresets) {
            val file = File(folder, "thumbnails/${entry.id}.webp")
            assertTrue("$file is missing", file.isFile)
            assertTrue("$file is ${file.length()} bytes", file.length() in 1..60_000)
        }
    }

    @Test
    fun anExampleIsNamedByKindAndId() {
        val ref = ExampleRef(ExampleKind.PROGRAM, "orbits")
        assertEquals("program/orbits", ref.toString())
        assertEquals(ref, ExampleRef.parse("program/orbits"))
        for (bad in listOf(null, "", "orbits", "game/orbits")) assertNull("$bad", ExampleRef.parse(bad))
    }
}
