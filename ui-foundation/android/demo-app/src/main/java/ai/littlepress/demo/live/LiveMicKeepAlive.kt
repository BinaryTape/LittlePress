package ai.littlepress.demo.live

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Coordinates microphone handoff across consecutive voice calls on the Aegis Live screen.
 *
 * On Android emulators with `-allow-host-audio`, QEMU's host audio backend (`coreaudio` on macOS)
 * frequently fails to re-initialize capture (`Could not initialize record`) once Android's
 * AudioFlinger closes its HAL input stream after a call ends, silently substituting a synthetic
 * tone on the next call. Overlapping a lightweight standby [AudioRecord] across hangup and the
 * start of the next call keeps AudioFlinger's HAL input stream continuously open while the user
 * remains on the screen, without running two recorders during an active call.
 *
 * Physical devices use [NoOpMicKeepAlive] (or `enabled = false`) so the OS microphone privacy
 * indicator turns off immediately when a call ends.
 */
interface MicKeepAlive {
    /** Called once the active voice session's own [AudioRecord] has started recording. */
    fun onCallMicActive()

    /** Called right before the active voice session stops and releases its [AudioRecord]. */
    fun holdBetweenCalls()

    /**
     * Updates whether the hosting screen is in the foreground. Moving to the background releases
     * any idle standby capture immediately and prevents later hangup callbacks from opening a new
     * standby capture until the screen returns to the foreground.
     */
    fun setForeground(foreground: Boolean)

    /** Releases any idle standby capture immediately. */
    fun releaseStandby()

    /** Permanently disables future holds and releases any standby capture (screen disposal). */
    fun close()
}

object NoOpMicKeepAlive : MicKeepAlive {
    override fun onCallMicActive() = Unit
    override fun holdBetweenCalls() = Unit
    override fun setForeground(foreground: Boolean) = Unit
    override fun releaseStandby() = Unit
    override fun close() = Unit
}

class LiveMicKeepAlive(
    context: Context,
    private val enabled: Boolean = isAndroidEmulator(),
) : MicKeepAlive {
    private val app = context.applicationContext
    private val lock = Any()
    private var closed = false
    private var foreground = true
    @Volatile private var holding = false
    private var recorder: AudioRecord? = null
    private var drainThread: Thread? = null

    val isHolding: Boolean get() = holding

    override fun onCallMicActive() {
        releaseStandby()
    }

    override fun setForeground(foreground: Boolean) {
        synchronized(lock) {
            this.foreground = foreground
        }
        if (!foreground) releaseStandby()
    }

    @SuppressLint("MissingPermission")
    override fun holdBetweenCalls() {
        if (!enabled) return
        synchronized(lock) {
            if (closed || !foreground || recorder != null) return
            if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                return
            }
            var sampleRate = preferredInputSampleRate()
            var minBuf = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuf <= 0 && sampleRate != DEFAULT_SAMPLE_RATE) {
                sampleRate = DEFAULT_SAMPLE_RATE
                minBuf = AudioRecord.getMinBufferSize(
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                )
            }
            if (minBuf <= 0) return
            val chunkBytes = (sampleRate / 25) * 2
            val bufferSize = maxOf(minBuf * 2, chunkBytes * 4)
            val candidate = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize,
                )
            } catch (error: Throwable) {
                Log.w(TAG, "standby AudioRecord creation failed: ${error.javaClass.simpleName}")
                return
            }
            if (candidate.state != AudioRecord.STATE_INITIALIZED) {
                runCatching { candidate.release() }
                Log.w(TAG, "standby AudioRecord failed to initialize")
                return
            }
            try {
                candidate.startRecording()
            } catch (error: Throwable) {
                runCatching { candidate.release() }
                Log.w(TAG, "standby AudioRecord failed to start: ${error.javaClass.simpleName}")
                return
            }
            recorder = candidate
            holding = true
            drainThread = Thread({
                val discard = ByteArray(chunkBytes)
                while (holding) {
                    val read = candidate.read(discard, 0, discard.size)
                    if (read < 0) break
                }
            }, "aegis-live-mic-standby").apply {
                isDaemon = true
                start()
            }
        }
    }

    override fun releaseStandby() {
        val oldRecorder: AudioRecord?
        val oldThread: Thread?
        synchronized(lock) {
            holding = false
            oldRecorder = recorder
            recorder = null
            oldThread = drainThread
            drainThread = null
        }
        if (oldRecorder == null && oldThread == null) return
        runCatching { oldRecorder?.stop() }
        runCatching { oldThread?.join(300) }
        runCatching { oldRecorder?.release() }
    }

    override fun close() {
        synchronized(lock) { closed = true }
        releaseStandby()
    }

    private fun preferredInputSampleRate(): Int {
        val manager = app.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val nativeRate = manager?.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
        return if (nativeRate != null && nativeRate in 8_000..96_000) nativeRate else DEFAULT_SAMPLE_RATE
    }

    companion object {
        private const val TAG = "AegisLiveMicKeepAlive"
        private const val DEFAULT_SAMPLE_RATE = 48_000
    }
}

internal fun isAndroidEmulator(
    fingerprint: String = Build.FINGERPRINT.orEmpty(),
    hardware: String = Build.HARDWARE.orEmpty(),
    model: String = Build.MODEL.orEmpty(),
    product: String = Build.PRODUCT.orEmpty(),
    manufacturer: String = Build.MANUFACTURER.orEmpty(),
): Boolean {
    val fp = fingerprint.lowercase()
    val hw = hardware.lowercase()
    val md = model.lowercase()
    val pr = product.lowercase()
    val mf = manufacturer.lowercase()
    return hw.contains("goldfish") ||
        hw.contains("ranchu") ||
        hw.contains("vbox86") ||
        fp.contains("emulator") ||
        md.contains("emulator") ||
        md.contains("android sdk built for") ||
        md.contains("google_sdk") ||
        pr.startsWith("sdk_gphone") ||
        pr.startsWith("sdk_tablet") ||
        pr.contains("emulator") ||
        pr.contains("simulator") ||
        mf.contains("genymotion")
}
