package ai.littlepress.demo.live

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Verifies microphone handoff across consecutive voice calls on Android emulators with
 * `-allow-host-audio`, covering both OpenAI WebRTC (`JavaAudioDeviceModule`, 48 kHz) and
 * Gemini Live (`AudioRecord` + AEC/NS, 16 kHz) separated by idle intervals exceeding
 * AudioFlinger's 3-second HAL standby timeout.
 */
@RunWith(AndroidJUnit4::class)
class LiveMicKeepAliveTest {
    private fun grantMic(): Context {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
        return context
    }

    @Test
    fun disabledKeepAliveDoesNotHoldBetweenCalls() {
        val context = grantMic()
        val keepAlive = LiveMicKeepAlive(context, enabled = false)
        try {
            keepAlive.holdBetweenCalls()
            assertFalse("physical device mode must not hold standby recorder", keepAlive.isHolding)
        } finally {
            keepAlive.close()
        }
    }

    @Test
    fun keepsAudioInputAliveAcrossConsecutiveWebRtcAndGeminiCalls() {
        val context = grantMic()
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions()
        )
        val keepAlive = LiveMicKeepAlive(context, enabled = true)
        try {
            // 3 consecutive OpenAI WebRTC calls with >3s idle gaps between them.
            repeat(3) { cycle ->
                runWebRtcLoopbackCycle(context, am, keepAlive, cycle)
                assertTrue("standby must hold after WebRTC cycle $cycle", keepAlive.isHolding)
                Thread.sleep(3_500)
            }

            // 2 consecutive Gemini 16 kHz calls (with AEC/NS) handing off from the same stream.
            repeat(2) { cycle ->
                runGeminiMicCycle(keepAlive, cycle)
                assertTrue("standby must hold after Gemini cycle $cycle", keepAlive.isHolding)
                Thread.sleep(3_500)
            }

            // Backgrounding releases standby immediately and blocks later holds until foregrounded.
            keepAlive.setForeground(false)
            assertFalse("backgrounding must release standby recorder", keepAlive.isHolding)
            keepAlive.holdBetweenCalls()
            assertFalse("backgrounded keep-alive must not re-open standby recorder", keepAlive.isHolding)

            // Returning to foreground allows future holds again; closing permanently disables them.
            keepAlive.setForeground(true)
            keepAlive.close()
            keepAlive.holdBetweenCalls()
            assertFalse("closed keep-alive must not restart standby recorder", keepAlive.isHolding)
        } finally {
            keepAlive.close()
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
            am.mode = AudioManager.MODE_NORMAL
        }
    }

    private fun runWebRtcLoopbackCycle(
        context: Context,
        am: AudioManager,
        keepAlive: LiveMicKeepAlive,
        cycle: Int,
    ) {
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        @Suppress("DEPRECATION")
        am.isSpeakerphoneOn = true

        val startedLatch = CountDownLatch(1)
        val recordError = AtomicReference<String?>(null)
        val maxLevel = AtomicReference(0f)
        val callbacks = AtomicInteger(0)

        val module = JavaAudioDeviceModule.builder(context)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(true)
            .setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
                override fun onWebRtcAudioRecordInitError(errorMessage: String?) {
                    recordError.compareAndSet(null, "init: $errorMessage")
                }
                override fun onWebRtcAudioRecordStartError(
                    errorCode: JavaAudioDeviceModule.AudioRecordStartErrorCode?,
                    errorMessage: String?,
                ) {
                    recordError.compareAndSet(null, "start($errorCode): $errorMessage")
                }
                override fun onWebRtcAudioRecordError(errorMessage: String?) {
                    recordError.compareAndSet(null, "record: $errorMessage")
                }
            })
            .setAudioRecordStateCallback(object : JavaAudioDeviceModule.AudioRecordStateCallback {
                override fun onWebRtcAudioRecordStart() {
                    keepAlive.onCallMicActive()
                    startedLatch.countDown()
                }
                override fun onWebRtcAudioRecordStop() = Unit
            })
            .setSamplesReadyCallback { samples ->
                callbacks.incrementAndGet()
                val lvl = pcm16Level(samples.data, samples.data.size)
                maxLevel.updateAndGet { prev -> maxOf(prev, lvl) }
            }
            .createAudioDeviceModule()
        val factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(module)
            .createPeerConnectionFactory()

        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        lateinit var pc1: PeerConnection
        lateinit var pc2: PeerConnection
        pc1 = factory.createPeerConnection(config, loopbackObserver { pc2.addIceCandidate(it) })!!
        pc2 = factory.createPeerConnection(config, loopbackObserver { pc1.addIceCandidate(it) })!!

        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("googEchoCancellation", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googAutoGainControl", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googHighpassFilter", "true"))
        }
        val source = factory.createAudioSource(constraints)
        val track = factory.createAudioTrack("mic", source)
        pc1.addTrack(track, listOf("mic"))

        try {
            val offer = awaitSdp { obs -> pc1.createOffer(obs, MediaConstraints()) }
            awaitSet { obs -> pc1.setLocalDescription(obs, offer) }
            awaitSet { obs -> pc2.setRemoteDescription(obs, offer) }
            val answer = awaitSdp { obs -> pc2.createAnswer(obs, MediaConstraints()) }
            awaitSet { obs -> pc2.setLocalDescription(obs, answer) }
            awaitSet { obs -> pc1.setRemoteDescription(obs, answer) }

            assertTrue(
                "WebRTC audio record did not start on cycle $cycle (err=${recordError.get()})",
                startedLatch.await(15, TimeUnit.SECONDS),
            )
            assertFalse("standby must release once WebRTC call mic is active", keepAlive.isHolding)
            Thread.sleep(1_000)
            assertTrue("WebRTC produced no mic samples on cycle $cycle", callbacks.get() > 0)
            assertTrue(
                "WebRTC cycle $cycle hit full-scale fallback tone (maxLevel=${maxLevel.get()})",
                maxLevel.get() < 0.99f,
            )
            keepAlive.holdBetweenCalls()
        } finally {
            pc1.close(); pc1.dispose()
            pc2.close(); pc2.dispose()
            track.dispose()
            source.dispose()
            factory.dispose()
            module.release()
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
            am.mode = AudioManager.MODE_NORMAL
        }
    }

    @SuppressLint("MissingPermission")
    private fun runGeminiMicCycle(keepAlive: LiveMicKeepAlive, cycle: Int) {
        val sampleRate = 16_000
        val minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val chunkBytes = (sampleRate / 25) * 2
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(minBuf * 2, chunkBytes * 4),
        )
        assertEquals("Gemini AudioRecord failed to init on cycle $cycle", AudioRecord.STATE_INITIALIZED, rec.state)
        var aec: AcousticEchoCanceler? = null
        var ns: NoiseSuppressor? = null
        if (AcousticEchoCanceler.isAvailable()) {
            aec = runCatching { AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true } }.getOrNull()
        }
        if (NoiseSuppressor.isAvailable()) {
            ns = runCatching { NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true } }.getOrNull()
        }
        try {
            rec.startRecording()
            keepAlive.onCallMicActive()
            assertFalse("standby must release once Gemini call mic is active", keepAlive.isHolding)
            val buf = ByteArray(chunkBytes)
            var totalBytes = 0
            var maxLevel = 0f
            repeat(25) {
                val read = rec.read(buf, 0, buf.size)
                if (read > 0) {
                    totalBytes += read
                    maxLevel = maxOf(maxLevel, pcm16Level(buf, read))
                }
            }
            assertTrue("Gemini cycle $cycle read no audio", totalBytes > 0)
            assertTrue("Gemini cycle $cycle hit full-scale fallback tone (maxLevel=$maxLevel)", maxLevel < 0.99f)
            keepAlive.holdBetweenCalls()
        } finally {
            runCatching { rec.stop() }
            runCatching { aec?.release() }
            runCatching { ns?.release() }
            runCatching { rec.release() }
        }
    }

    private fun loopbackObserver(onCandidate: (IceCandidate) -> Unit) = object : PeerConnection.Observer {
        override fun onSignalingChange(p0: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(p0: PeerConnection.IceConnectionState?) = Unit
        override fun onIceConnectionReceivingChange(p0: Boolean) = Unit
        override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) = Unit
        override fun onIceCandidate(c: IceCandidate?) { if (c != null) onCandidate(c) }
        override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) = Unit
        override fun onAddStream(p0: MediaStream?) = Unit
        override fun onRemoveStream(p0: MediaStream?) = Unit
        override fun onDataChannel(p0: DataChannel?) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(p0: RtpReceiver?, p1: Array<out MediaStream>?) = Unit
    }

    private fun awaitSdp(call: (SdpObserver) -> Unit): SessionDescription {
        val latch = CountDownLatch(1)
        var result: SessionDescription? = null
        var err: String? = null
        call(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription) { result = sdp; latch.countDown() }
            override fun onCreateFailure(e: String?) { err = e; latch.countDown() }
            override fun onSetSuccess() = Unit
            override fun onSetFailure(e: String?) = Unit
        })
        assertTrue("SDP timeout: $err", latch.await(15, TimeUnit.SECONDS))
        return checkNotNull(result) { "SDP failed: $err" }
    }

    private fun awaitSet(call: (SdpObserver) -> Unit) {
        val latch = CountDownLatch(1)
        var err: String? = null
        call(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription) = Unit
            override fun onCreateFailure(e: String?) = Unit
            override fun onSetSuccess() { latch.countDown() }
            override fun onSetFailure(e: String?) { err = e; latch.countDown() }
        })
        assertTrue("setSdp timeout: $err", latch.await(15, TimeUnit.SECONDS))
        assertTrue("setSdp failed: $err", err == null)
    }
}
