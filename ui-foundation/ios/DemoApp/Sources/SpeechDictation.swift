import AVFoundation
import Speech
import SwiftUI

/// Dictation for the Chat input: the microphone through iOS speech recognition, kept on the
/// device whenever the recognizer for the current language supports it. Each change of the
/// transcript replaces what was dictated so far; the user still sends the message.
@MainActor final class SpeechDictation: ObservableObject {
    @Published private(set) var listening = false
    /// Why dictation could not start or stopped early, for the input bar.
    @Published private(set) var problem: String?
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var tapped = false
    /// Bumped on every start and cancel; results from an older session are dropped.
    private var session = 0

    /// Starts listening. `onText` gets the whole transcript so far each time it changes.
    func start(onText: @escaping @MainActor (String) -> Void) async {
        problem = nil
        session += 1
        let current = session
        let allowed = await Self.authorized()
        // Stopped while iOS was asking.
        guard current == session else { return }
        guard allowed else {
            problem = cityWalkText("Allow the microphone and speech recognition in Settings to dictate.",
                                   "要语音输入，请在“设置”里允许麦克风和语音识别。")
            return
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
              recognizer.isAvailable else {
            problem = cityWalkText("Speech recognition is not available right now.", "语音识别暂时不可用。")
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: Self.feed(request))
            tapped = true
            engine.prepare()
            try engine.start()
            self.request = request
            listening = true
            task = recognizer.recognitionTask(with: request, resultHandler: Self.results { [weak self] text, ended in
                guard let self, self.session == current else { return }
                if let text { onText(text) }
                if ended { self.stop() }
            })
        } catch {
            problem = cityWalkText("The microphone could not start.", "麦克风没能启动。")
            stop()
        }
    }

    /// Stops listening; the recognizer still delivers what it heard last.
    func stop() {
        if !listening { session += 1 }
        if engine.isRunning { engine.stop() }
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        request?.endAudio()
        request = nil
        task = nil
        if listening {
            listening = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// Stops listening and drops anything the recognizer still delivers, e.g. after a send.
    func cancel() {
        session += 1
        task?.cancel()
        stop()
    }

    private static func authorized() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard speech == .authorized else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }

    /// The tap block runs on the audio thread, so it is built outside the main actor.
    nonisolated private static func feed(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in request.append(buffer) }
    }

    /// Recognition results arrive on a background queue; hand them to the main actor.
    nonisolated private static func results(
        _ handle: @escaping @MainActor (String?, Bool) -> Void
    ) -> @Sendable (SFSpeechRecognitionResult?, Error?) -> Void {
        { result, error in
            let text = result?.bestTranscription.formattedString
            let ended = error != nil || (result?.isFinal ?? false)
            Task { @MainActor in handle(text, ended) }
        }
    }
}
