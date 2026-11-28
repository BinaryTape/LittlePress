package ai.littlepress.demo.live

import android.content.Context
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The studio token (`LITTLEPRESS_TOKEN` on the computer running the service), kept in this app's
 * private preferences so it is entered once. Each service address keeps its own ([tokenKey]): a token
 * is only read back for the address it was entered for, so changing the address, typed in or passed
 * at launch, never sends it elsewhere. It is never logged.
 */
internal object LiveTokenStore {
    /** `adb shell am start -n ai.littlepress.demo/.MainActivity --ez aegisLive true --es aegisLiveToken <token>` */
    const val LAUNCH_EXTRA = "aegisLiveToken"
    private const val FILE = "aegis_live"
    /** One entry per service: this prefix and its [tokenKey]. */
    private const val KEY_PREFIX = "studio_token@"
    /** An earlier build kept a single token for whatever address was in use; it is dropped, never sent. */
    private const val UNKEYED = "studio_token"

    /** The token kept for exactly [origin]'s service, or "" when none is. */
    fun read(context: Context, origin: String): String {
        val key = tokenKey(origin) ?: return ""
        return prefs(context).getString(KEY_PREFIX + key, null).orEmpty()
    }

    /** Keeps [raw] for [origin]'s service when it can be sent as a token; anything else is ignored. */
    fun write(context: Context, origin: String, raw: String) {
        val key = tokenKey(origin) ?: return
        val token = LiveClient.usableToken(raw)?.takeIf { it.isNotEmpty() } ?: return
        prefs(context).edit().putString(KEY_PREFIX + key, token).remove(UNKEYED).apply()
    }

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}

/**
 * The service a token belongs to: `scheme://host:port` of [origin] with the port always written out,
 * the same parts [LiveClient] checks before it adds the token to a request. So
 * `https://studio.example.com` and `https://studio.example.com:443/` are one service, and
 * `http://10.0.2.2:8200` and `http://10.0.2.2:8201` are two. Null when [origin] is no address.
 */
internal fun tokenKey(origin: String): String? {
    val url = usableOrigin(origin)?.toHttpUrlOrNull() ?: return null
    val host = if (':' in url.host) "[${url.host}]" else url.host
    return "${url.scheme}://$host:${url.port}"
}
