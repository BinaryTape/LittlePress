// swift-tools-version: 5.10

import PackageDescription

// The source checkout's nested manifest also serves the demo and local image adapter.
let sdk = "ui-foundation/ios/LittlePressSDK"
let package = Package(
    name: "LittlePressSDK",
    platforms: [.iOS(.v15), .macOS(.v14)],
    products: [
        .library(name: "LittlePressSurfaceSpec", targets: ["LittlePressSurfaceSpec"]),
        .library(name: "LittlePressAegis", targets: ["LittlePressAegis"]),
        .library(name: "LittlePressSwiftUI", targets: ["LittlePressSwiftUI"])
    ],
    targets: [
        .target(name: "LittlePressSurfaceSpec", path: "\(sdk)/Sources/LittlePressSurfaceSpec"),
        .target(
            name: "LittlePressAegis",
            dependencies: ["LittlePressSurfaceSpec"],
            path: "\(sdk)/Sources/LittlePressAegis",
            linkerSettings: [.linkedFramework("WebKit", .when(platforms: [.iOS]))]
        ),
        .target(
            name: "LittlePressSwiftUI",
            dependencies: ["LittlePressSurfaceSpec"],
            path: "\(sdk)/Sources/LittlePressSwiftUI"
        ),
        .testTarget(
            name: "LittlePressAegisTests",
            dependencies: ["LittlePressAegis", "LittlePressSurfaceSpec"],
            path: "\(sdk)/Tests/LittlePressAegisTests",
            resources: [.copy("Fixtures")]
        ),
        .testTarget(
            name: "LittlePressSDKTests",
            dependencies: ["LittlePressSurfaceSpec", "LittlePressSwiftUI"],
            path: "\(sdk)/Tests/LittlePressSDKTests",
            resources: [.copy("Fixtures")]
        )
    ]
)
