// swift-tools-version:5.9
// The on-device LP-MDX answer compiler. It is independent of the LittlePress renderer SDK
// (ui-foundation/ios/LittlePressSDK): it returns `SurfaceArtifact` JSON, which a Host hands to
// `LittlePressSurfaceStream`. Run ../scripts/build-ios.sh first to build the XCFramework and
// the browser checker bundle.
import PackageDescription

let package = Package(
    name: "LittlePressLocalAnswers",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [
        .library(name: "LittlePressLocalAnswers", targets: ["LittlePressLocalAnswers"]),
        // Optional: the Aegis UI checker in a web view, so script blocks (3D scenes, games,
        // calculators) run on the device. Adds about 6 MB of JavaScript and WebAssembly.
        .library(name: "LittlePressAegisCheck", targets: ["LittlePressAegisCheck"]),
    ],
    targets: [
        .binaryTarget(name: "LittlePressAnswerFFI", path: "build/LittlePressAnswerFFI.xcframework"),
        .target(name: "LittlePressLocalAnswers", dependencies: ["LittlePressAnswerFFI"]),
        .target(
            name: "LittlePressAegisCheck",
            dependencies: ["LittlePressLocalAnswers"],
            // Written by ../scripts/build-ios.sh from generation/aegis-check (build:browser).
            resources: [.copy("build/aegis-check")]
        ),
        .testTarget(name: "LittlePressLocalAnswersTests", dependencies: ["LittlePressLocalAnswers"]),
        .testTarget(name: "LittlePressAegisCheckTests", dependencies: ["LittlePressAegisCheck"]),
    ]
)
