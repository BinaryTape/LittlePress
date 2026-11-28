// swift-tools-version: 5.10

import PackageDescription

// The source checkout's nested manifest also serves the demo and local image adapter.
let sdk = "ui-foundation/ios/LittlePressSDK"
let package = Package(
    name: "LittlePress",
    platforms: [.iOS(.v15), .macOS(.v14)],
    products: [
        .library(name: "LittlePressContracts", targets: ["LittlePressContracts"]),
        .library(name: "LittlePressAegis", targets: ["LittlePressAegis"]),
        .library(name: "LittlePressSwiftUI", targets: ["LittlePressSwiftUI"])
    ],
    targets: [
        .target(name: "LittlePressContracts", path: "\(sdk)/Sources/LittlePressSurfaceSpec"),
        .target(
            name: "LittlePressAegis",
            dependencies: ["LittlePressContracts"],
            path: "\(sdk)/Sources/LittlePressAegis",
            linkerSettings: [.linkedFramework("WebKit", .when(platforms: [.iOS]))]
        ),
        .target(
            name: "LittlePressSwiftUI",
            dependencies: ["LittlePressContracts"],
            path: "\(sdk)/Sources/LittlePressSwiftUI"
        ),
        .testTarget(
            name: "LittlePressAegisTests",
            dependencies: ["LittlePressAegis", "LittlePressContracts"],
            path: "\(sdk)/Tests/LittlePressAegisTests",
            resources: [.copy("Fixtures")]
        ),
        .testTarget(
            name: "LittlePressSDKTests",
            dependencies: ["LittlePressContracts", "LittlePressSwiftUI"],
            path: "\(sdk)/Tests/LittlePressSDKTests",
            resources: [.copy("Fixtures")]
        )
    ]
)
