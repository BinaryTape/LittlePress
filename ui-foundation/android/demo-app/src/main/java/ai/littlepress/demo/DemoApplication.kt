package ai.littlepress.demo

import android.app.Application
import ai.littlepress.sdk.aegis.AegisPrewarm
import ai.littlepress.sdk.images.coil.CoilWidgetImageLoader

/** One loader for the entire sample app, shared by all preset pages. */
class DemoApplication : Application() {
    val widgetImages by lazy { CoilWidgetImageLoader(this) }

    /**
     * A spare program container is the first thing to give back when memory is short. Moving to
     * the background alone (UI hidden) keeps it, so returning to the list is still fast.
     */
    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level == TRIM_MEMORY_RUNNING_LOW || level == TRIM_MEMORY_RUNNING_CRITICAL || level >= TRIM_MEMORY_BACKGROUND) AegisPrewarm.release()
    }
}
