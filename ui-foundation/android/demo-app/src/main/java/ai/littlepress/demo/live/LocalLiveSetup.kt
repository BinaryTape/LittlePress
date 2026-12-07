package ai.littlepress.demo.live

import ai.littlepress.answers.aegis.WebAegisScriptChecker
import ai.littlepress.demo.ChatModelStore
import android.content.Context
import org.json.JSONObject

/**
 * [LocalLiveBackend] as the app runs it: the model saved in [ChatModelStore], the Aegis checker in
 * a hidden WebView (`generation/answer-core/android/aegis-check`) with the authoring guide and rules
 * shipped beside it, the phone's speech, and DeepSeek speech with the key saved for DeepSeek.
 */
internal fun localLiveBackend(context: Context, speech: PhoneSpeech): LiveBackend {
    val app = context.applicationContext
    val checker = WebAegisScriptChecker(app)
    val writer = LocalProgramWriter(
        checker = { source, state ->
            val check = checker.checkProgram(source, JSONObject(state.toString()))
            LocalProgramCheck(check.status, check.code, check.problems, check.compiled)
        },
        guide = { WebAegisScriptChecker.authoringGuide(app) },
        rules = { WebAegisScriptChecker.liveProgramRules(app) },
    )
    return LocalLiveBackend(
        model = { ChatModelStore.endpoint(app)?.let(::LocalChat) },
        writer = writer,
        speech = speech,
        deepseek = DeepSeekSpeech(),
        deepseekKey = { ChatModelStore.key(app, ChatModelStore.DEEPSEEK_URL) },
    )
}
