package ai.littlepress.demo.live

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID
import kotlin.concurrent.thread
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal suspend fun <T : Any> timeoutAsLiveError(
    timeoutMs: Long,
    chinese: Boolean,
    block: suspend () -> T,
): T =
    // withTimeout would throw a CancellationException, which ends the worker if rethrown;
    // converting a timeout into a LiveError lets the call recover like any failed step.
    withTimeoutOrNull(timeoutMs) { block() }
        ?: throw LiveError(0, if (chinese) "语音识别超时。" else "Speech recognition timed out.")

/**
 * [PhoneSpeech] with Android's own services: [SpeechRecognizer] fed the recorded utterance
 * (`EXTRA_AUDIO_SOURCE`, Android 13 and later; on-device recognition when the phone has it) and
 * [TextToSpeech] written to a file, then resampled to 24 kHz. Recognition follows the app language
 * (`zh-CN` or `en-US`). A phone without a recognition service, or older than Android 13, cannot
 * hear with it; the error ends the call.
 */
class AndroidPhoneSpeech(context: Context) : PhoneSpeech {
    private val app = context.applicationContext
    private val ttsLock = Mutex()
    private var tts: TextToSpeech? = null

    override suspend fun transcribe(wav: ByteArray, chinese: Boolean): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            throw LiveError(403, if (chinese) "手机语音识别需要 Android 13 或更高版本，请换成 DeepSeek 语音。" else "Phone speech recognition needs Android 13 or later; choose DeepSeek voice instead.")
        }
        val audio = readWav(wav) ?: return ""
        return timeoutAsLiveError(30_000, chinese) {
            withContext(Dispatchers.Main) { recognize(audio, chinese) }
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private suspend fun recognize(audio: WavAudio, chinese: Boolean): String = suspendCancellableCoroutine { continuation ->
        val onDevice = SpeechRecognizer.isOnDeviceRecognitionAvailable(app)
        if (!onDevice && !SpeechRecognizer.isRecognitionAvailable(app)) {
            continuation.resumeWithException(LiveError(403, if (chinese) "这台手机没有语音识别服务，请换成 DeepSeek 语音。" else "This phone has no speech recognition service; choose DeepSeek voice instead."))
            return@suspendCancellableCoroutine
        }
        val recognizer = if (onDevice) SpeechRecognizer.createOnDeviceSpeechRecognizer(app) else SpeechRecognizer.createSpeechRecognizer(app)
        val pipe = ParcelFileDescriptor.createPipe()
        fun finish(result: Result<String>) {
            recognizer.destroy()
            runCatching { pipe[0].close() }
            if (continuation.isActive) {
                result.fold(continuation::resume, continuation::resumeWithException)
            }
        }
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
                finish(Result.success(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()))
            }

            override fun onError(error: Int) {
                val nothing = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                finish(if (nothing) Result.success("") else Result.failure(LiveError(0, "speech recognition: error $error")))
            }

            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onPartialResults(partialResults: Bundle?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (chinese) "zh-CN" else "en-US")
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, audio.rate)
        })
        // The utterance, then a second of quiet so the recognizer hears it end.
        thread(isDaemon = true, name = "lp-speech-feed") {
            runCatching {
                ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
                    out.write(pcmBytes(audio.samples))
                    out.write(ByteArray(audio.rate * 2))
                }
            }
        }
        continuation.invokeOnCancellation {
            android.os.Handler(android.os.Looper.getMainLooper()).post { recognizer.destroy(); runCatching { pipe[0].close() } }
        }
    }

    override suspend fun speak(text: String, chinese: Boolean, onChunk: (ByteArray) -> Unit) {
        val spoken = text.trim()
        if (spoken.isEmpty()) return
        val file = File.createTempFile("lp-speech", ".wav", app.cacheDir)
        try {
            ttsLock.withLock {
                val engine = engine(chinese)
                engine.language = if (chinese) Locale.SIMPLIFIED_CHINESE else Locale.US
                synthesize(engine, spoken, file)
            }
            val audio = withContext(Dispatchers.IO) { readWav(file.readBytes()) } ?: return
            val pcm = pcmBytes(resample(audio.samples, audio.rate, 24_000))
            var at = 0
            while (at < pcm.size) {
                val end = minOf(pcm.size, at + 4800)
                onChunk(pcm.copyOfRange(at, end))
                at = end
            }
        } finally {
            file.delete()
        }
    }

    private suspend fun engine(chinese: Boolean): TextToSpeech {
        tts?.let { return it }
        lateinit var created: TextToSpeech
        val status = withContext(Dispatchers.Main) {
            suspendCancellableCoroutine { continuation ->
                created = TextToSpeech(app) { status -> if (continuation.isActive) continuation.resume(status) }
            }
        }
        if (status != TextToSpeech.SUCCESS) {
            created.shutdown()
            throw LiveError(403, if (chinese) "这台手机的语音合成不可用，请换成 DeepSeek 语音。" else "This phone's speech synthesis is unavailable; choose DeepSeek voice instead.")
        }
        tts = created
        return created
    }

    private suspend fun synthesize(engine: TextToSpeech, text: String, file: File) = suspendCancellableCoroutine { continuation ->
        val id = UUID.randomUUID().toString()
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            override fun onDone(utteranceId: String?) {
                if (utteranceId == id && continuation.isActive) continuation.resume(Unit)
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = onError(utteranceId, TextToSpeech.ERROR)

            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId == id && continuation.isActive) continuation.resumeWithException(LiveError(0, "speech synthesis: error $errorCode"))
            }
        })
        val queued = engine.synthesizeToFile(text.take(TextToSpeech.getMaxSpeechInputLength() - 1), Bundle(), file, id)
        if (queued != TextToSpeech.SUCCESS && continuation.isActive) {
            continuation.resumeWithException(LiveError(0, "speech synthesis: error $queued"))
        }
        continuation.invokeOnCancellation { engine.stop() }
    }
}

/** 16-bit PCM from a WAV file, mixed down to mono. */
internal class WavAudio(val rate: Int, val samples: ShortArray)

/** The 16-bit PCM of [wav] (`fmt ` and `data` chunks in any order), or null when it is not one. */
internal fun readWav(wav: ByteArray): WavAudio? {
    if (wav.size < 12 || String(wav, 0, 4, Charsets.US_ASCII) != "RIFF" || String(wav, 8, 4, Charsets.US_ASCII) != "WAVE") return null
    val buffer = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
    var at = 12
    var rate = 0
    var channels = 0
    var bits = 0
    while (at + 8 <= wav.size) {
        val id = String(wav, at, 4, Charsets.US_ASCII)
        val declared = buffer.getInt(at + 4)
        val body = at + 8
        // A streamed file may leave the data size unwritten (0 or -1): take the rest.
        val size = if (declared <= 0 || body + declared > wav.size) wav.size - body else declared
        if (id == "fmt " && size >= 16) {
            channels = buffer.getShort(body + 2).toInt()
            rate = buffer.getInt(body + 4)
            bits = buffer.getShort(body + 14).toInt()
        } else if (id == "data") {
            if (bits != 16 || channels < 1 || rate <= 0) return null
            val frames = size / (2 * channels)
            val samples = ShortArray(frames) { frame ->
                var sum = 0
                for (channel in 0 until channels) sum += buffer.getShort(body + (frame * channels + channel) * 2)
                (sum / channels).toShort()
            }
            return WavAudio(rate, samples)
        }
        at = body + size + (size and 1)
    }
    return null
}

/** [samples] at [to] Hz, by linear interpolation. */
internal fun resample(samples: ShortArray, from: Int, to: Int): ShortArray {
    if (from == to || samples.isEmpty()) return samples
    val count = (samples.size.toLong() * to / from).toInt()
    return ShortArray(count) { index ->
        val position = index.toDouble() * from / to
        val left = position.toInt().coerceAtMost(samples.size - 1)
        val right = (left + 1).coerceAtMost(samples.size - 1)
        val fraction = position - left
        (samples[left] * (1 - fraction) + samples[right] * fraction).toInt().toShort()
    }
}

internal fun pcmBytes(samples: ShortArray): ByteArray {
    val buffer = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    samples.forEach(buffer::putShort)
    return buffer.array()
}
