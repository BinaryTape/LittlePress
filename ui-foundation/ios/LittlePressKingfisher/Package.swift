// swift-tools-version: 5.10
import PackageDescription
let package = Package(
    name: "LittlePressKingfisher",
    platforms: [.iOS("18.0")],
    products: [.library(name: "LittlePressKingfisher", targets: ["LittlePressKingfisher"])],
    dependencies: [
        .package(path: "../LittlePressSDK"),
        .package(url: "https://github.com/onevcat/Kingfisher.git", exact: "8.13.0")
    ],
    targets: [.target(name: "LittlePressKingfisher", dependencies: [
        .product(name: "LittlePressSwiftUI", package: "LittlePressSDK"),
        .product(name: "Kingfisher", package: "Kingfisher")
    ]), .testTarget(name: "LittlePressKingfisherTests", dependencies: ["LittlePressKingfisher", .product(name: "Kingfisher", package: "Kingfisher")])]
)
