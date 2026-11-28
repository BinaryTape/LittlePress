import AppKit
import Vision

func fail(_ message: String) -> Never { fputs("\(message)\n", stderr); exit(1) }
func require(_ condition: Bool, _ message: String) { if !condition { fail(message) } }

// Regression oracle for the existing flight-status fixture's actual PNG.
// Successful transport alone cannot prove columns or semantic colors are correct.
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(url: url).perform([request])
var boxes: [String: [CGRect]] = [:]
for observation in request.results ?? [] {
    guard let text = observation.topCandidates(1).first else { continue }
    for value in ["B7", "22:42", "18A"] {
        if let range = text.string.range(of: value), let box = try text.boundingBox(for: range) {
            boxes[value, default: []].append(box.boundingBox)
        }
    }
}
guard let time = boxes["22:42"]?.first, let seat = boxes["18A"]?.first,
      abs(time.midY - seat.midY) < 0.008,
      boxes["B7"]?.contains(where: { abs($0.midY - time.midY) < 0.008 && $0.midX < time.midX }) == true,
      time.midX < seat.midX else { fail("Metric values must occupy three ordered columns on the same row") }

guard let image = NSImage(contentsOf: url)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("Invalid PNG") }
let width = image.width, height = image.height
var pixels = [UInt8](repeating: 0, count: width * height * 4)
pixels.withUnsafeMutableBytes { data in
    let context = CGContext(data: data.baseAddress, width: width, height: height, bitsPerComponent: 8,
                            bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
}
var positive = 0, unexpectedRed = 0
for index in stride(from: 0, to: pixels.count, by: 4) {
    let r = Int(pixels[index]), g = Int(pixels[index + 1]), b = Int(pixels[index + 2])
    if g > r * 2 && g > b && g < 180 { positive += 1 }
    if r > 150 && g < 90 && b < 90 { unexpectedRed += 1 }
}
require(positive > 50, "The positive status must retain its semantic green")
require(unexpectedRed < 30, "Primary metric emphasis must not turn the time red")
print("Flight PNG: three ordered metric columns, positive status color and neutral time passed")
