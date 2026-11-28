import Foundation
import Vision

// Read the top of the real PNG, including captures cut at the 4000 pt canvas cap.
for path in CommandLine.arguments.dropFirst() {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.regionOfInterest = CGRect(x: 0, y: 0.94, width: 1, height: 0.06)
    try VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])
    let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    guard text.contains(where: { $0.contains("Full page") }) else {
        fputs("The report title is missing from the top of \(path): \(text)\n", stderr)
        exit(1)
    }
}
print("SwiftUI full-page PNGs retain the first title, including capped long reports")
