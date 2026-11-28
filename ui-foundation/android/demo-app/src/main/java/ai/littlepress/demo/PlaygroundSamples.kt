package ai.littlepress.demo

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/**
 * The web Playground's Answer samples and Report presets, packaged with the app by
 * `playground/scripts/export-demo-samples.py`, which writes the same files for the iOS demo. The app
 * reads only these files: no network and no model call.
 */
@Serializable
internal data class PlaygroundSampleTitle(val en: String, val zh: String) {
    fun text(chinese: Boolean) = if (chinese) zh else en
}

@Serializable
internal data class PlaygroundSampleEntry(val id: String, val title: PlaygroundSampleTitle)

/**
 * One thing the Host sends the app while an answer is written: the first compiled artifact as a
 * whole `SurfaceArtifact`, then each later one as a `SurfaceUpdate`, both as JSON.
 */
internal sealed interface AnswerStreamEvent {
    val json: String
    data class Snapshot(override val json: String, val scripts: Map<String, String> = emptyMap()) : AnswerStreamEvent
    data class Update(override val json: String) : AnswerStreamEvent
}

/**
 * The parts of a saved `ReportDocument` the page shows (the export keeps only these). The body is
 * one surface; each section points at the heading in it where the section starts.
 */
internal data class ReportSample(
    val id: String,
    val title: String,
    val question: String?,
    val issues: List<String>,
    val sections: List<Section>,
    val bodyJson: String,
) {
    data class Section(val id: String, val title: String, val componentId: String)
}

/** Reads the packaged files through [read], which takes a path such as `answers/index.json`. */
internal class PlaygroundSamples(private val read: (String) -> String) {
    constructor(context: Context) : this({ path ->
        context.assets.open(path).bufferedReader().use { it.readText() }
    })

    @Serializable
    private data class AnswerIndex(val version: Int, val samples: List<PlaygroundSampleEntry>)

    @Serializable
    private data class ReportIndex(val version: Int, val reports: List<PlaygroundSampleEntry>)

    private val json = Json { ignoreUnknownKeys = false }

    fun answerSamples(): List<PlaygroundSampleEntry> {
        val index = json.decodeFromString<AnswerIndex>(read("answers/index.json"))
        require(index.version == 1 && index.samples.isNotEmpty()) { "Unsupported answer sample list." }
        return index.samples
    }

    fun answerEvents(id: String, language: String): List<AnswerStreamEvent> {
        val path = "answers/$id.$language.json"
        val events = Json.parseToJsonElement(read(path)).jsonObject["events"]?.jsonArray
        require(!events.isNullOrEmpty()) { "$path has no events." }
        return events.map { element ->
            val event = element.jsonObject
            val body = requireNotNull(event["body"] as? JsonObject) { "$path has an event without a body." }
            when ((event["kind"] as? JsonPrimitive)?.content) {
                "snapshot" -> {
                    val scripts = (body["scripts"] as? JsonArray).orEmpty().mapNotNull { value ->
                        val entry = value as? JsonObject ?: return@mapNotNull null
                        val key = (entry["asset_key"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                            ?: return@mapNotNull null
                        val data = (entry["content_base64"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                            ?: return@mapNotNull null
                        key to data
                    }.toMap()
                    AnswerStreamEvent.Snapshot(body.toString(), scripts)
                }
                "update" -> AnswerStreamEvent.Update(body.toString())
                else -> throw IllegalArgumentException("$path has an event of an unknown kind.")
            }
        }
    }

    fun reportSamples(): List<PlaygroundSampleEntry> {
        val index = json.decodeFromString<ReportIndex>(read("reports/index.json"))
        require(index.version == 1 && index.reports.isNotEmpty()) { "Unsupported report sample list." }
        return index.reports
    }

    fun report(id: String, language: String): ReportSample {
        val path = "reports/$id.$language.json"
        return parseReport(Json.parseToJsonElement(read(path)).jsonObject, id, path)
    }

    companion object {
        /**
         * A Report document (`format_version` "0") as the page shows it: from a packaged file, or
         * from the `report` of a Studio generation's completed event. [where] names it in errors.
         */
        fun parseReport(document: JsonObject, id: String, where: String): ReportSample {
            val title = document.text("title")
            val body = document["body"] as? JsonObject
            val sections = document["sections"]?.jsonArray
            require(document.text("format_version") == "0" && title != null && body != null && !sections.isNullOrEmpty()) {
                "$where is not a report."
            }
            return ReportSample(
                id = id,
                title = title,
                question = document.text("question")?.takeIf { it.isNotBlank() },
                issues = document["issues"]?.jsonArray.orEmpty().mapNotNull { it.jsonObject.text("message") },
                sections = sections.map { element ->
                    val section = element.jsonObject
                    val target = section["target"] as? JsonObject
                    ReportSample.Section(
                        id = requireNotNull(section.text("id")) { "$where has a section without an id." },
                        title = requireNotNull(section.text("title")) { "$where has a section without a title." },
                        componentId = requireNotNull(target?.text("component_id")) { "$where has a section without a target." },
                    )
                },
                bodyJson = body.toString(),
            )
        }

        private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
}
