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
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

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
