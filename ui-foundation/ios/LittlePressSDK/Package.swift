// swift-tools-version: 5.10

import PackageDescription

let package = Package(
    name: "LittlePressSDK",
    platforms: [.iOS(.v15), .macOS(.v14)],
    products: [
        .library(name: "LittlePressSurfaceSpec", targets: ["LittlePressSurfaceSpec"]),
        .library(name: "LittlePressAegis", targets: ["LittlePressAegis"]),
        .library(name: "LittlePressSwiftUI", targets: ["LittlePressSwiftUI"])
    ],
    targets: [
        .target(name: "LittlePressSurfaceSpec"),
        .target(name: "LittlePressAegis", dependencies: ["LittlePressSurfaceSpec"], linkerSettings: [.linkedFramework("WebKit", .when(platforms: [.iOS]))]),
        .target(name: "LittlePressSwiftUI", dependencies: ["LittlePressSurfaceSpec"]),
        .testTarget(
            name: "LittlePressAegisTests",
            dependencies: ["LittlePressAegis", "LittlePressSurfaceSpec"],
            resources: [.copy("Fixtures")]
        ),
        .testTarget(
            name: "LittlePressSDKTests",
            dependencies: ["LittlePressSurfaceSpec", "LittlePressSwiftUI"],
            resources: [.copy("Fixtures")]
        )
    ]
)
