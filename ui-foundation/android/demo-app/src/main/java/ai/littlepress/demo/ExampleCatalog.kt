package ai.littlepress.demo

import android.content.Context
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What an example is, which decides the screen that opens it. */
internal enum class ExampleKind { PROGRAM, WIDGET, ANSWER, REPORT }

/** One example by kind and id, written `program/kyoto` in saved state and in the launch intent. */
internal data class ExampleRef(val kind: ExampleKind, val id: String) {
    override fun toString() = "${kind.name.lowercase()}/$id"

    companion object {
        fun parse(text: String?): ExampleRef? {
            val (kind, id) = text?.split('/', limit = 2)?.takeIf { it.size == 2 } ?: return null
            return ExampleKind.entries.firstOrNull { it.name.lowercase() == kind }?.let { ExampleRef(it, id) }
        }
    }
}

@Serializable
internal data class ExampleTitle(val en: String, val zh: String) {
    fun text(chinese: Boolean) = if (chinese) zh else en
}

@Serializable
internal data class ExampleEntry(val id: String, val title: ExampleTitle)

@Serializable
internal data class PresetGroup(val id: String, val title: ExampleTitle, val presets: List<ExampleEntry>)

/**
 * `examples/index.json` of `ui-foundation/demo-assets`, which both phone demos package: the
 * programs in the order they are shown, the saved widgets by what they are for, and the few of those
 * worth a picture. Each program and picture has `examples/thumbnails/<id>.webp`.
 */
@Serializable
internal data class ExampleIndex(
    val version: Int,
    val programs: List<ExampleEntry>,
    val picturePresets: List<ExampleEntry>,
    val presetGroups: List<PresetGroup>,
) {
    fun groupOf(presetId: String): PresetGroup? = presetGroups.firstOrNull { group -> group.presets.any { it.id == presetId } }

    companion object {
        fun parse(json: String): ExampleIndex = Json.decodeFromString<ExampleIndex>(json).also {
            require(it.version == 1) { "Unsupported example index version: ${it.version}" }
        }
    }
}

/** Everything 案例 lists, read once from the packaged files. */
internal class Examples(val index: ExampleIndex, val presets: PresetCatalog, val answers: List<ExampleEntry>, val reports: List<ExampleEntry>) {
    companion object {
        fun load(context: Context): Examples {
            val samples = PlaygroundSamples(context.applicationContext)
            fun entry(sample: PlaygroundSampleEntry) = ExampleEntry(sample.id, ExampleTitle(sample.title.en, sample.title.zh))
            return Examples(
                index = ExampleIndex.parse(context.assets.open("examples/index.json").bufferedReader().use { it.readText() }),
                presets = AssetPresetRepository(context).loadCatalog(),
                answers = samples.answerSamples().map(::entry),
                reports = samples.reportSamples().map(::entry),
            )
        }
    }
}

@Serializable
internal data class PresetCatalog(
    val version: Int,
    val sourceSha256: String,
    val model: String,
    val entries: List<PresetEntry>,
)

@Serializable
internal data class PresetEntry(
    val id: String,
    val title: String,
    val description: String,
    val prompt: String,
    val assetPath: String,
    val sha256: String,
    /** What made this saved result: a model provider, or `deterministic` for the offline engine. */
    val providerId: String,
    val model: String,
) {
    /** A short, accurate source line for this result. */
    val source: String get() = if (providerId == "deterministic") "offline deterministic engine" else model
}

/** The saved widgets `playground/service/scripts/export_widget_presets.py` writes, checked against their digests. */
internal class AssetPresetRepository(private val context: Context) {
    private val json = Json { ignoreUnknownKeys = false }

    fun loadCatalog(): PresetCatalog = json.decodeFromString<PresetCatalog>(open("presets/index.json")).also { catalog ->
        require(catalog.version == 1) { "Unsupported preset catalog version: ${catalog.version}" }
        require(catalog.entries.isNotEmpty()) { "The preset catalog is empty." }
        require(catalog.entries.map(PresetEntry::id).distinct().size == catalog.entries.size) {
            "The preset catalog contains duplicate ids."
        }
    }

    fun loadBundle(entry: PresetEntry): String {
        require(entry.assetPath.startsWith("presets/") && ".." !in entry.assetPath) { "Invalid preset asset path." }
        val bundle = open(entry.assetPath)
        val actual = MessageDigest.getInstance("SHA-256")
            .digest(bundle.toByteArray(Charsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
        require(actual == entry.sha256) { "Preset bundle integrity check failed." }
        return bundle
    }

    private fun open(path: String): String = context.assets.open(path).bufferedReader().use { it.readText() }
}
