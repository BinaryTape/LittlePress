package ai.littlepress.demo

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import ai.littlepress.demo.live.LiveError
import ai.littlepress.demo.live.LocalChat
import ai.littlepress.demo.live.await
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * An OpenAI-compatible model: `POST {baseUrl}/chat/completions` with [model], and [apiKey] as
 * `Authorization: Bearer` when there is one (a local endpoint may take none).
 */
data class ChatEndpoint(val baseUrl: HttpUrl, val model: String, val apiKey: String) {
    companion object {
        /** The endpoint as entered, or null while the address is not an `http(s)` URL or no model is named. */
        fun of(baseUrl: String, model: String, apiKey: String): ChatEndpoint? {
            val name = model.trim()
            val url = baseUrl.trim().toHttpUrlOrNull() ?: return null
            if (name.isEmpty()) return null
            return ChatEndpoint(url, name, apiKey.trim())
        }
    }
}

/**
 * The model on-device answers use (Chat and Aegis on this phone), kept in this app's private
 * preferences. A key is kept per base URL, so choosing another provider never sends one provider's
 * key to another; DeepSeek speech reads the key kept for [DEEPSEEK_URL]. Keys are never logged.
 */
object ChatModelStore {
    const val DEEPSEEK_URL = "https://api.deepseek.com/v1"
    private const val DEFAULT_URL = "https://api.openai.com/v1"
    private const val FILE = "chat_model"

    fun baseUrl(context: Context): String = prefs(context).getString("base_url", null) ?: DEFAULT_URL
    fun model(context: Context): String = prefs(context).getString("model", null).orEmpty()
    fun key(context: Context, baseUrl: String): String = prefs(context).getString("key@" + keyName(baseUrl), null).orEmpty()

    /** The saved model, or null until one is set up. */
    fun endpoint(context: Context): ChatEndpoint? {
        val url = baseUrl(context)
        return ChatEndpoint.of(url, model(context), key(context, url))
    }

    fun save(context: Context, baseUrl: String, apiKey: String, model: String) {
        prefs(context).edit()
            .putString("base_url", baseUrl.trim())
            .putString("model", model.trim())
            .putString("key@" + keyName(baseUrl), apiKey.trim())
            .apply()
    }

    /** Where Chat compiles answers: `device` (the Rust core on this phone) or `server`. */
    fun compiler(context: Context): String = prefs(context).getString("compiler", null) ?: "device"
    fun serverUrl(context: Context): String = prefs(context).getString("server_url", null) ?: DEFAULT_SERVER_URL
    /** The LittlePress service's token, kept for exactly that address. */
    fun serverToken(context: Context, serverUrl: String): String = prefs(context).getString("server_token@" + keyName(serverUrl), null).orEmpty()

    fun saveCompiler(context: Context, compiler: String, serverUrl: String, serverToken: String) {
        val editor = prefs(context).edit().putString("compiler", compiler)
        if (compiler == "server") {
            editor.putString("server_url", serverUrl.trim()).putString("server_token@" + keyName(serverUrl), serverToken.trim())
        }
        editor.apply()
    }

    /** `server/api` on this computer, as the emulator reaches it. */
    const val DEFAULT_SERVER_URL = "http://10.0.2.2:8080"

    private fun keyName(baseUrl: String): String = baseUrl.trim().trimEnd('/')
    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}

private data class ModelProvider(val name: String, val url: String, val model: String?)

private val MODEL_PROVIDERS = listOf(
    ModelProvider("OpenAI", "https://api.openai.com/v1", null),
    ModelProvider("DeepSeek", ChatModelStore.DEEPSEEK_URL, "deepseek-chat"),
    ModelProvider("OpenRouter", "https://openrouter.ai/api/v1", null),
    ModelProvider("Ollama (Mac)", "http://10.0.2.2:11434/v1", null),
)

/**
 * The model's fields, as Chat settings and Aegis settings show them: a menu that fills in a common
 * provider (with the key kept for it), the base URL, the key and the model.
 */
@Composable
fun ChatModelFields(
    url: String,
    key: String,
    model: String,
    onUrl: (String) -> Unit,
    onKey: (String) -> Unit,
    onModel: (String) -> Unit,
    t: (String, String) -> String,
) {
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { menu = true }, modifier = Modifier.testTag("chat-provider")) {
            Text(t("Fill in a common provider", "填入常用服务商"))
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            MODEL_PROVIDERS.forEach { provider ->
                DropdownMenuItem(
                    text = { Text(provider.name) },
                    onClick = {
                        menu = false
                        onUrl(provider.url)
                        provider.model?.let(onModel)
                        onKey(ChatModelStore.key(context, provider.url))
                    },
                )
            }
        }
    }
    OutlinedTextField(
        value = url,
        onValueChange = onUrl,
        singleLine = true,
        label = { Text("Base URL") },
        placeholder = { Text("https://api.openai.com/v1") },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth().testTag("chat-base-url"),
    )
    OutlinedTextField(
        value = key,
        onValueChange = onKey,
        singleLine = true,
        label = { Text("API key") },
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        modifier = Modifier.fillMaxWidth().testTag("chat-key"),
    )
    OutlinedTextField(
        value = model,
        onValueChange = onModel,
        singleLine = true,
        label = { Text(t("Model", "模型")) },
        modifier = Modifier.fillMaxWidth().testTag("chat-model"),
    )
}

/**
 * The streamed text of `POST {baseUrl}/chat/completions` for [messages] (`role` and `content`
 * pairs), piece by piece as the model writes it.
 */
fun streamChat(endpoint: ChatEndpoint, messages: List<Pair<String, String>>, http: OkHttpClient = LocalChat.HTTP): Flow<String> = flow {
    val body = buildJsonObject {
        put("model", endpoint.model)
        put("stream", true)
        put("messages", buildJsonArray {
            messages.forEach { (role, content) -> add(buildJsonObject { put("role", role); put("content", content) }) }
        })
    }
    val builder = Request.Builder()
        .url(endpoint.baseUrl.newBuilder().addPathSegments("chat/completions").build())
        .header("Accept", "text/event-stream")
        .post(body.toString().toRequestBody("application/json".toMediaType()))
    if (endpoint.apiKey.isNotEmpty()) builder.header("Authorization", "Bearer ${endpoint.apiKey}")
    http.newCall(builder.build()).await().use { response ->
        if (!response.isSuccessful) {
            val data = response.body?.string().orEmpty()
            val message = runCatching { ((Json.parseToJsonElement(data).jsonObject["error"] as? JsonObject)?.get("message") as? JsonPrimitive)?.content }
                .getOrNull() ?: data.take(300)
            throw LiveError(response.code, "HTTP ${response.code}: $message")
        }
        val source = response.body!!.source()
        while (!source.exhausted()) {
            val line = source.readUtf8Line() ?: break
            if (!line.startsWith("data:")) continue
            val payload = line.substring(5).trim()
            if (payload == "[DONE]") break
            contentDelta(payload)?.let { emit(it) }
        }
    }
}.flowOn(Dispatchers.IO)

/** `choices[0].delta.content` of one streamed chunk, when it has text. */
internal fun contentDelta(payload: String): String? = runCatching {
    val choice = (Json.parseToJsonElement(payload).jsonObject["choices"] as? JsonArray)?.firstOrNull() as? JsonObject
    ((choice?.get("delta") as? JsonObject)?.get("content") as? JsonPrimitive)?.takeIf { it.isString }?.content
}.getOrNull()?.takeIf { it.isNotEmpty() }
