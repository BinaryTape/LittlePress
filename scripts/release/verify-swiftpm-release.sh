#!/usr/bin/env bash
# Build the SwiftPM products through the published Git tag in an external package.
set -euo pipefail

REPOSITORY="${1:?Expected the Git repository URL}"
VERSION="${2:?Expected the release tag}"
COMMIT="${3:?Expected the released commit}"
[[ "$REPOSITORY" =~ ^(https|file)://[A-Za-z0-9._/-]+$ ]]
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$COMMIT" =~ ^[a-f0-9]{40}$ ]]
IDENTITY="${REPOSITORY##*/}"
IDENTITY="${IDENTITY%.git}"
IDENTITY="$(printf '%s' "$IDENTITY" | tr '[:upper:]' '[:lower:]')"

CONSUMER="$(mktemp -d)"
trap 'rm -r -- "$CONSUMER"' EXIT
mkdir -p "$CONSUMER/Sources/DecoderProbe" "$CONSUMER/Sources/RendererProbe"
cat > "$CONSUMER/Package.swift" <<SWIFT
// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "LittlePressReleaseConsumer",
    platforms: [.iOS(.v15)],
    dependencies: [.package(url: "$REPOSITORY", exact: "$VERSION")],
    targets: [
        .target(name: "DecoderProbe", dependencies: [
            .product(name: "LittlePressSurfaceSpec", package: "$IDENTITY"),
            .product(name: "LittlePressAegis", package: "$IDENTITY")
        ]),
        .target(name: "RendererProbe", dependencies: [
            .product(name: "LittlePressSwiftUI", package: "$IDENTITY")
        ])
    ]
)
SWIFT

cat > "$CONSUMER/Sources/DecoderProbe/Probe.swift" <<'SWIFT'
import LittlePressAegis
import LittlePressSurfaceSpec

public let decoder = StaticSurfaceDecoder.self
public let admission = AegisAdmission.self
SWIFT

cat > "$CONSUMER/Sources/RendererProbe/Probe.swift" <<'SWIFT'
import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor public let renderer = StaticSurfaceView.self
SWIFT

swift package --package-path "$CONSUMER" resolve
jq -e --arg version "$VERSION" --arg commit "$COMMIT" '
  .pins | length == 1 and .[0].state.version == $version and .[0].state.revision == $commit
' "$CONSUMER/Package.resolved" >/dev/null
SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
swift build --package-path "$CONSUMER" --sdk "$SDK" --triple arm64-apple-ios15.0-simulator --target DecoderProbe
swift build --package-path "$CONSUMER" --sdk "$SDK" --triple arm64-apple-ios18.0-simulator --target RendererProbe
