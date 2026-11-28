import AVFoundation
import Foundation

/// Abstraction over the WebSocket transport so voice adapters can be unit-tested deterministically.
protocol LiveWebSocketHandle: AnyObject, Sendable {
    func send(text: String)
    func close(code: URLSessionWebSocketTask.CloseCode, reason: String?)
}

protocol LiveWebSocketFactory: Sendable {
    func connect(
        request: URLRequest,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) -> LiveWebSocketHandle
}

extension LiveWebSocketFactory {
    func connect(
        url: URL,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) -> LiveWebSocketHandle {
        connect(request: URLRequest(url: url), onOpen: onOpen, onMessage: onMessage, onClose: onClose)
    }
}

/// Abstraction over microphone capture (mono PCM16) and speaker playback (24 kHz mono PCM16).
protocol LiveAudioController: AnyObject {
    var micLevel: Float { get }
    var voiceLevel: Float { get }
    var isPlaying: Bool { get }
    func start(
        onMicChunk: @escaping @Sendable (Data) -> Void,
        onPlaybackIdle: @escaping @Sendable () -> Void
    ) throws
    func enqueuePlayback(_ pcm24k: Data)
    func resetPlaybackProgress()
    @discardableResult
    func flushPlayback() -> Int
    func stop()
}

/// Loudness of 16-bit little-endian PCM in 0...1, slightly boosted so speech reads clearly on the bar.
func pcm16Level(_ pcm: Data) -> Float {
    let sampleCount = pcm.count / 2
    guard sampleCount > 0 else { return 0 }
    var sum = 0.0
    pcm.withUnsafeBytes { raw in
        let bytes = raw.bindMemory(to: UInt8.self)
        for i in 0..<sampleCount {
            let lo = UInt16(bytes[i * 2])
            let hi = UInt16(bytes[i * 2 + 1])
            let sample = Int16(bitPattern: lo | (hi << 8))
            let normalized = Double(sample) / 32768.0
            sum += normalized * normalized
        }
    }
    let rms = sqrt(sum / Double(sampleCount)) * 3.2
    return Float(min(max(rms, 0.0), 1.0))
}

// ---- Native WebSocket transport ----------------------------------------------------------

final class URLSessionLiveWebSocketFactory: LiveWebSocketFactory {
    func connect(
        request: URLRequest,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) -> LiveWebSocketHandle {
        URLSessionLiveWebSocket(request: request, onOpen: onOpen, onMessage: onMessage, onClose: onClose)
    }
}

private final class URLSessionLiveWebSocket: NSObject, LiveWebSocketHandle, URLSessionWebSocketDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var onOpen: (@Sendable () -> Void)?
    private var onMessage: (@Sendable (String) -> Void)?
    private var onClose: (@Sendable (Int, String) -> Void)?
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var pingTimer: Task<Void, Never>?
    private var closed = false

    init(
        request: URLRequest,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) {
        self.onOpen = onOpen
        self.onMessage = onMessage
        self.onClose = onClose
        super.init()

        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        let wsTask = session.webSocketTask(with: request)
        self.session = session
        self.task = wsTask
        wsTask.resume()
        receiveLoop(wsTask)
    }

    func send(text: String) {
        let wsTask = lock.withLock { closed ? nil : task }
        wsTask?.send(.string(text)) { _ in }
    }

    func close(code: URLSessionWebSocketTask.CloseCode, reason: String?) {
        let (wsTask, urlSession) = lock.withLock { () -> (URLSessionWebSocketTask?, URLSession?) in
            guard !closed else { return (nil, nil) }
            closed = true
            pingTimer?.cancel()
            pingTimer = nil
            onOpen = nil
            onMessage = nil
            onClose = nil
            let t = task
            let s = session
            task = nil
            session = nil
            return (t, s)
        }
        wsTask?.cancel(with: code, reason: reason.map { Data($0.utf8) })
        urlSession?.invalidateAndCancel()
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // Never follow HTTP redirects on a WebSocket upgrade that may carry Studio credentials.
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        let openCallback: (@Sendable () -> Void)? = lock.withLock { closed ? nil : onOpen }
        guard let openCallback else { return }
        startPingLoop()
        openCallback()
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        notifyClose(code: closeCode.rawValue, reason: text)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return }
        notifyClose(code: 1006, reason: error.localizedDescription)
    }

    private func startPingLoop() {
        let timer = Task { [weak self] in
            while let self, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                let wsTask = self.lock.withLock { self.closed ? nil : self.task }
                guard let wsTask else { return }
                wsTask.sendPing { _ in }
            }
        }
        lock.withLock { pingTimer = timer }
    }

    private func receiveLoop(_ wsTask: URLSessionWebSocketTask) {
        wsTask.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                let messageCallback: (@Sendable (String) -> Void)? = self.lock.withLock { self.closed ? nil : self.onMessage }
                switch message {
                case .string(let text):
                    messageCallback?(text)
                case .data(let data):
                    if let text = String(data: data, encoding: .utf8) {
                        messageCallback?(text)
                    }
                @unknown default:
                    break
                }
                let active = self.lock.withLock { !self.closed && self.task === wsTask }
                if active { self.receiveLoop(wsTask) }
            case .failure(let error):
                self.notifyClose(code: 1006, reason: error.localizedDescription)
            }
        }
    }

    private func notifyClose(code: Int, reason: String) {
        let (closeCallback, urlSession) = lock.withLock { () -> ((@Sendable (Int, String) -> Void)?, URLSession?) in
            guard !closed else { return (nil, nil) }
            closed = true
            pingTimer?.cancel()
            pingTimer = nil
            let cb = onClose
            onOpen = nil
            onMessage = nil
            onClose = nil
            task = nil
            let s = session
            session = nil
            return (cb, s)
        }
        urlSession?.invalidateAndCancel()
        closeCallback?(code, reason)
    }
}

// ---- Native iOS Audio Engine (configurable PCM16 capture + 24 kHz playback + hardware AEC)

final class NativeLiveAudioIO: LiveAudioController, @unchecked Sendable {
    private let inputRate: Double
    private let outputRate: Double
    private let chunkBytes: Int

    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var playerNode: AVAudioPlayerNode?
    private var playbackFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var captureBuffer = Data()
    private var onPlaybackIdle: (@Sendable () -> Void)?
    private var playbackGeneration: UInt64 = 0
    private var playbackItemGeneration: UInt64 = 0
    private var playedSamples: Int64 = 0
    private var scheduledSamples: Int64 = 0
    private var streakStartUptime: TimeInterval?
    private var streakStartRenderSample: Int64?
    private var pendingBuffers = 0
    private var idleTask: Task<Void, Never>?
    private var interruptionObserver: NSObjectProtocol?
    private var stopped = true

    private var _micLevel: Float = 0
    private var _voiceLevel: Float = 0
    private var _isPlaying = false

    init(inputRate: Double = 16_000, outputRate: Double = 24_000) {
        self.inputRate = inputRate
        self.outputRate = outputRate
        // 40 ms mono Int16 chunks: 1,280 B @ 16 kHz (Gemini), 1,920 B @ 24 kHz (OpenAI).
        self.chunkBytes = max(2, Int(inputRate * 0.04) * MemoryLayout<Int16>.size)
    }

    var micLevel: Float { lock.withLock { _micLevel } }
    var voiceLevel: Float { lock.withLock { _voiceLevel } }
    var isPlaying: Bool { lock.withLock { _isPlaying } }

    func start(
        onMicChunk: @escaping @Sendable (Data) -> Void,
        onPlaybackIdle: @escaping @Sendable () -> Void
    ) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.defaultToSpeaker, .allowBluetoothHFP]
        )
        try session.setPreferredSampleRate(inputRate)
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        // Enable hardware AEC & noise suppression when supported by the audio route.
        try? inputNode.setVoiceProcessingEnabled(true)

        let playerNode = AVAudioPlayerNode()
        engine.attach(playerNode)
        guard let playFmt = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: outputRate,
            channels: 1,
            interleaved: false
        ) else {
            throw LiveError(status: 0, message: "failed to create 24 kHz playback format")
        }
        engine.connect(playerNode, to: engine.mainMixerNode, format: playFmt)

        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0,
              let targetCaptureFormat = AVAudioFormat(
                commonFormat: .pcmFormatInt16,
                sampleRate: inputRate,
                channels: 1,
                interleaved: true
              ),
              let converter = AVAudioConverter(from: hwFormat, to: targetCaptureFormat) else {
            throw LiveError(status: 0, message: "microphone audio format unavailable")
        }

        lock.withLock {
            self.engine = engine
            self.playerNode = playerNode
            self.playbackFormat = playFmt
            self.converter = converter
            self.onPlaybackIdle = onPlaybackIdle
            self.captureBuffer.removeAll(keepingCapacity: true)
            self.pendingBuffers = 0
            self.playbackGeneration = 0
            self.playbackItemGeneration = 0
            self.playedSamples = 0
            self.scheduledSamples = 0
            self.streakStartUptime = nil
            self.streakStartRenderSample = nil
            self._micLevel = 0
            self._voiceLevel = 0
            self._isPlaying = false
            self.stopped = false
        }

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            self?.processCapture(buffer: buffer, targetFormat: targetCaptureFormat, onMicChunk: onMicChunk)
        }

        engine.prepare()
        try engine.start()
        playerNode.play()

        let observer = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: nil
        ) { [weak self] note in
            self?.handleInterruption(note)
        }
        lock.withLock { interruptionObserver = observer }
    }

    func enqueuePlayback(_ pcm24k: Data) {
        guard !pcm24k.isEmpty else { return }
        let sampleCount = pcm24k.count / 2
        guard sampleCount > 0 else { return }

        let (player, format, generation, itemGen): (AVAudioPlayerNode?, AVAudioFormat?, UInt64, UInt64) = lock.withLock {
            guard !stopped, let p = playerNode, let f = playbackFormat else { return (nil, nil, 0, 0) }
            idleTask?.cancel()
            idleTask = nil
            if pendingBuffers == 0 {
                streakStartUptime = ProcessInfo.processInfo.systemUptime
                streakStartRenderSample = currentRenderSample(p)
            }
            _isPlaying = true
            _voiceLevel = pcm16Level(pcm24k)
            pendingBuffers += 1
            scheduledSamples += Int64(sampleCount)
            return (p, f, playbackGeneration, playbackItemGeneration)
        }
        guard let player, let format,
              let pcmBuffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(sampleCount)),
              let dst = pcmBuffer.floatChannelData?[0] else {
            decrementPending(generation: generation, itemGeneration: itemGen, playedSampleCount: 0)
            return
        }
        pcmBuffer.frameLength = AVAudioFrameCount(sampleCount)
        pcm24k.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            for i in 0..<sampleCount {
                let lo = UInt16(bytes[i * 2])
                let hi = UInt16(bytes[i * 2 + 1])
                let s = Int16(bitPattern: lo | (hi << 8))
                dst[i] = Float(s) / 32768.0
            }
        }
        if !player.isPlaying { player.play() }
        player.scheduleBuffer(pcmBuffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            self?.decrementPending(generation: generation, itemGeneration: itemGen, playedSampleCount: sampleCount)
        }
    }

    func resetPlaybackProgress() {
        lock.withLock {
            playbackItemGeneration &+= 1
            playedSamples = 0
            scheduledSamples = 0
            streakStartUptime = nil
            streakStartRenderSample = nil
        }
    }

    @discardableResult
    func flushPlayback() -> Int {
        let (player, playedMs): (AVAudioPlayerNode?, Int) = lock.withLock {
            let ms = computePlayedMsLocked(player: playerNode)
            playbackGeneration &+= 1
            playbackItemGeneration &+= 1
            playedSamples = 0
            scheduledSamples = 0
            streakStartUptime = nil
            streakStartRenderSample = nil
            pendingBuffers = 0
            idleTask?.cancel()
            idleTask = nil
            _isPlaying = false
            _voiceLevel = 0
            return (stopped ? nil : playerNode, ms)
        }
        player?.stop()
        player?.reset()
        player?.play()
        return playedMs
    }

    func stop() {
        let (eng, player, observer): (AVAudioEngine?, AVAudioPlayerNode?, NSObjectProtocol?) = lock.withLock {
            stopped = true
            playbackGeneration &+= 1
            playbackItemGeneration &+= 1
            playedSamples = 0
            scheduledSamples = 0
            streakStartUptime = nil
            streakStartRenderSample = nil
            pendingBuffers = 0
            idleTask?.cancel()
            idleTask = nil
            _micLevel = 0
            _voiceLevel = 0
            _isPlaying = false
            captureBuffer.removeAll()
            let e = engine
            let p = playerNode
            let o = interruptionObserver
            engine = nil
            playerNode = nil
            converter = nil
            playbackFormat = nil
            onPlaybackIdle = nil
            interruptionObserver = nil
            return (e, p, o)
        }
        if let observer { NotificationCenter.default.removeObserver(observer) }
        eng?.inputNode.removeTap(onBus: 0)
        player?.stop()
        eng?.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func processCapture(
        buffer: AVAudioPCMBuffer,
        targetFormat: AVAudioFormat,
        onMicChunk: @Sendable (Data) -> Void
    ) {
        let activeConverter: AVAudioConverter? = lock.withLock { stopped ? nil : converter }
        guard let activeConverter else { return }

        let ratio = inputRate / buffer.format.sampleRate
        let outFrames = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 16))
        guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outFrames) else { return }

        var supplied = false
        var error: NSError?
        activeConverter.convert(to: converted, error: &error) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return buffer
        }
        guard error == nil, converted.frameLength > 0,
              let int16Ptr = converted.int16ChannelData?[0] else { return }

        let byteCount = Int(converted.frameLength) * MemoryLayout<Int16>.size
        let chunk = Data(bytes: int16Ptr, count: byteCount)

        var readyChunks: [Data] = []
        lock.withLock {
            guard !stopped else { return }
            captureBuffer.append(chunk)
            while captureBuffer.count >= chunkBytes {
                let slice = Data(captureBuffer.prefix(chunkBytes))
                captureBuffer.removeFirst(chunkBytes)
                _micLevel = pcm16Level(slice)
                readyChunks.append(slice)
            }
        }
        for slice in readyChunks {
            onMicChunk(slice)
        }
    }

    private func currentRenderSample(_ player: AVAudioPlayerNode?) -> Int64? {
        guard let player, player.isPlaying,
              let nodeTime = player.lastRenderTime,
              nodeTime.isSampleTimeValid,
              let playerTime = player.playerTime(forNodeTime: nodeTime),
              playerTime.isSampleTimeValid else { return nil }
        return playerTime.sampleTime
    }

    private func computePlayedMsLocked(player: AVAudioPlayerNode?) -> Int {
        guard outputRate > 0 else { return 0 }
        var total = playedSamples
        if pendingBuffers > 0 {
            var delta: Int64 = 0
            if let startSample = streakStartRenderSample, let nowSample = currentRenderSample(player) {
                delta = max(0, nowSample - startSample)
            } else if let startUptime = streakStartUptime {
                delta = Int64(max(0, ProcessInfo.processInfo.systemUptime - startUptime) * outputRate)
            }
            total += delta
        }
        let clamped = min(scheduledSamples, max(0, total))
        return Int((clamped * 1000) / Int64(outputRate))
    }

    private func decrementPending(generation: UInt64, itemGeneration: UInt64, playedSampleCount: Int) {
        let shouldScheduleIdle: Bool = lock.withLock {
            guard !stopped, generation == playbackGeneration else { return false }
            pendingBuffers = max(0, pendingBuffers - 1)
            if itemGeneration == playbackItemGeneration {
                playedSamples = min(scheduledSamples, playedSamples + Int64(playedSampleCount))
                if pendingBuffers > 0 {
                    streakStartUptime = ProcessInfo.processInfo.systemUptime
                    streakStartRenderSample = currentRenderSample(playerNode)
                } else {
                    streakStartUptime = nil
                    streakStartRenderSample = nil
                }
            }
            return pendingBuffers == 0
        }
        guard shouldScheduleIdle else { return }
        let task = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 180_000_000)
            guard let self, !Task.isCancelled else { return }
            let callback: (@Sendable () -> Void)? = self.lock.withLock {
                guard !self.stopped, generation == self.playbackGeneration, self.pendingBuffers == 0 else {
                    return nil
                }
                self._isPlaying = false
                self._voiceLevel = 0
                return self.onPlaybackIdle
            }
            callback?()
        }
        lock.withLock {
            idleTask?.cancel()
            idleTask = task
        }
    }

    private func handleInterruption(_ notification: Notification) {
        guard let typeVal = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeVal) else { return }
        if type == .ended,
           let optVal = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
           AVAudioSession.InterruptionOptions(rawValue: optVal).contains(.shouldResume) {
            let (eng, player) = lock.withLock { stopped ? (nil, nil) : (engine, playerNode) }
            try? AVAudioSession.sharedInstance().setActive(true)
            try? eng?.start()
            player?.play()
        }
    }
}
