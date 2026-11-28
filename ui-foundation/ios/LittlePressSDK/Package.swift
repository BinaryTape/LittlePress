// swift-tools-version: 5.10

import PackageDescription

let package = Package(
    name: "LittlePress",
    platforms: [.iOS(.v15), .macOS(.v14)],
    products: [
        .library(name: "LittlePressContracts", targets: ["LittlePressContracts"]),
        .library(name: "LittlePressAegis", targets: ["LittlePressAegis"]),
        .library(name: "LittlePressSwiftUI", targets: ["LittlePressSwiftUI"])
    ],
    targets: [
        .target(name: "LittlePressContracts", path: "Sources/LittlePressSurfaceSpec"),
        .target(name: "LittlePressAegis", dependencies: ["LittlePressContracts"], linkerSettings: [.linkedFramework("WebKit", .when(platforms: [.iOS]))]),
        .target(name: "LittlePressSwiftUI", dependencies: ["LittlePressContracts"]),
        .testTarget(
            name: "LittlePressAegisTests",
            dependencies: ["LittlePressAegis", "LittlePressContracts"],
            resources: [.copy("Fixtures")]
        ),
        .testTarget(
            name: "LittlePressSDKTests",
            dependencies: ["LittlePressContracts", "LittlePressSwiftUI"],
            resources: [.copy("Fixtures")]
        )
    ]
)
