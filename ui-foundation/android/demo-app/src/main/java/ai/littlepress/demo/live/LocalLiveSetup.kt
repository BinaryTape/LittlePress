package ai.littlepress.demo.live

import ai.littlepress.answers.aegis.AegisProgramWriter
import ai.littlepress.answers.aegis.WebAegisScriptChecker
import ai.littlepress.demo.ChatModelStore
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import android.content.Context
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.json.JSONObject

/**
 * [LocalLiveBackend] as the app runs it: the model saved in [ChatModelStore], programs written
 * and checked by `generation/answer-core/android/aegis-check` in a hidden WebView, the phone's
 * speech, and DeepSeek speech with the key saved for DeepSeek.
 */
internal fun localLiveBackend(context: Context, speech: PhoneSpeech): LiveBackend {
    val app = context.applicationContext
    val writer = AegisProgramWriter(WebAegisScriptChecker(app))
    return LocalLiveBackend(
        model = { ChatModelStore.endpoint(app)?.let(::LocalChat) },
        writer = { request, words, language, base, model, sceneScripts ->
            val onScreen = base?.let { AegisProgramWriter.Base(JSONObject(it.spec.toString()), it.source, it.sceneScripts) }
            writer.write(AegisProgramWriter.Request(request, words, language, onScreen, sceneScripts), model::text).toLocal()
        },
        speech = speech,
        deepseek = DeepSeekSpeech(),
        deepseekKey = { ChatModelStore.key(app, ChatModelStore.DEEPSEEK_URL) },
    )
}

private fun AegisProgramWriter.Program.toLocal() = LocalProgram(
    title = title.ifEmpty { "Screen" },
    usage = usage,
    inputs = Json.parseToJsonElement(inputs.toString()).jsonArray.map { it.jsonObject },
    compiled = compiled,
    hostMeta = Json.parseToJsonElement(hostMeta.toString()).jsonObject,
    spec = Json.parseToJsonElement(spec.toString()).jsonObject,
    source = source,
    runtime = AegisRuntimeReference(runtime.id, runtime.version, runtime.manifestSha256),
    sceneScripts = sceneScripts,
)
