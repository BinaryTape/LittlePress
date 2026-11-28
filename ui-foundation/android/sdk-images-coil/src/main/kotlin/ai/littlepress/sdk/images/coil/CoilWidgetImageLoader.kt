package ai.littlepress.sdk.images.coil

import android.content.Context
import ai.littlepress.sdk.compose.a2ui.WidgetImageLoader
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import coil3.ImageLoader
import coil3.memory.MemoryCache
import coil3.disk.DiskCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.size.Size
import coil3.request.maxBitmapSize
import coil3.size.Scale
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.toBitmap
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath
import java.net.URI
import java.io.IOException

/** Optional Android adapter. Keep one instance per Host, not one per row. */
class CoilWidgetImageLoader(
    context: Context,
    allowedSchemes: Set<String> = setOf("http", "https"),
    private val allowsUrl: (String) -> Boolean = { true },
) : WidgetImageLoader {
    private val appContext = context.applicationContext
    private val normalizedSchemes = allowedSchemes.mapTo(mutableSetOf()) { it.lowercase() }
    private fun allowed(raw: String): Boolean = runCatching {
        val url = URI(raw)
        val scheme = url.scheme?.lowercase() ?: return@runCatching false
        scheme in normalizedSchemes && !url.host.isNullOrEmpty() &&
            url.rawUserInfo == null && allowsUrl(raw)
    }.getOrDefault(false)

    private val client = OkHttpClient.Builder()
        .followSslRedirects("http" in normalizedSchemes && "https" in normalizedSchemes)
        .addNetworkInterceptor { chain ->
            // Network interceptors see every redirect target, not only the initial URL.
            if (!allowed(chain.request().url.toString())) throw IOException("Image URL is not allowed")
            chain.proceed(chain.request())
        }.build()
    private val loader = ImageLoader.Builder(appContext)
        .memoryCache { MemoryCache.Builder().maxSizeBytes(32L * 1024 * 1024).build() }
        .diskCache { SharedImageDiskCache.get(appContext) }
        .components { add(OkHttpNetworkFetcherFactory(callFactory = client)) }.build()

    override suspend fun load(url: String, widthPx: Int, heightPx: Int): ImageBitmap? {
        if (!allowed(url) || widthPx <= 0 || heightPx <= 0) return null
        val result = loader.execute(ImageRequest.Builder(appContext).data(url)
            .size(widthPx.coerceAtMost(2048), heightPx.coerceAtMost(2048))
            .scale(Scale.FILL).maxBitmapSize(Size(2048, 2048)).build())
        return (result as? SuccessResult)?.image?.toBitmap()?.asImageBitmap()
    }
}

/** Coil's journal must have a single owner for this directory in each app process. */
private object SharedImageDiskCache {
    private var cache: DiskCache? = null
    @Synchronized fun get(context: Context): DiskCache = cache ?: DiskCache.Builder()
        .directory(context.cacheDir.resolve("littlepress-images").toOkioPath())
        .maxSizeBytes(64L * 1024 * 1024).build().also { cache = it }
}
