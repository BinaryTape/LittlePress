# LittlePress Answer Core

Rust workspace hosting the single-source deterministic LP-MDX and Markdown Answer compiler and its two thin host bindings:

- `crates/core` (`littlepress-answer-core`): pure Rust compiler kernel with zero Python/WASM/FFI dependencies.
- `crates/py` (`littlepress-answer-py`): PyO3 + `maturin` Python extension module (`_littlepress_answer_core`), consumed by `generation/src/littlepress_generation/answer/`.
- `crates/wasm` (`littlepress-answer-wasm`): `wasm-bindgen` WebAssembly binding (`--target web` ESM) consumed by `generation/answer/` (`@littlepress/generation-answer`) and bundled into `@littlepress/dsh`.
- `crates/ffi` (`littlepress-answer-ffi`): C ABI static library for native mobile hosts, packed by `scripts/build-ios.sh` into the XCFramework of the `LittlePressLocalAnswers` Swift package (`swift/`).
- `crates/android` (`littlepress-answer-android`): JNI entry points over that C ABI, built by `scripts/build-android.sh` into the shared library of the `local-answers` Android library (`android/`).

See [docs/architecture/answer-rust-core.md](../../docs/architecture/answer-rust-core.md) for the full architecture and boundary design.

## Build & Verify

Requires Rust 1.97.1 with the `wasm32-unknown-unknown` target (pinned in `rust-toolchain.toml`, installed by `rustup` on first use), the `wasm-bindgen` CLI at the version in `Cargo.lock` (`scripts/build-wasm.sh` refuses any other), `uv`, and Node 24:

```bash
# Pure Rust unit & conformance tests
cargo test --manifest-path generation/answer-core/Cargo.toml -p littlepress-answer-core

# Advisories and licenses of every crate in Cargo.lock (needs `cargo install --locked cargo-deny`)
(cd generation/answer-core && cargo deny check advisories licenses)

# Build release WASM + ESM glue into generation/answer/wasm/
./generation/answer-core/scripts/build-wasm.sh

# Cross-runtime Rust / PyO3 / Node WASM round-trip check
./generation/answer-core/scripts/verify-core.sh
```

## On-device answers on iOS

`swift/` is the `LittlePressLocalAnswers` Swift package (iOS 15, macOS 13). It is separate from the renderer SDK (`ui-foundation/ios/LittlePressSDK`) and neither depends on the other: a Host that compiles answers on a LittlePress server keeps depending on the renderer SDK alone, and a Host that compiles on the device adds this package.

| Product | What it adds |
| --- | --- |
| `LittlePressLocalAnswers` | The compiler (`LittlePressAnswerFFI.xcframework`, from `crates/ffi`) |
| `LittlePressAegisCheck` (optional, iOS 16+) | `WebAegisScriptChecker`: the Aegis UI checker of `generation/aegis-check` in a hidden `WKWebView`, so `<script-block>` / `<svg>` programs (3D scenes, games, calculators) run on the device; `AegisProgramWriter`, which has the Host's model write a program for a conversation. About 7.6 MB of JavaScript and WebAssembly |

```bash
# Needs the Rust targets (aarch64-apple-ios, aarch64-apple-ios-sim, aarch64-apple-darwin)
# and Node 24. The build installs the locked checker dependencies through Corepack.
./generation/answer-core/scripts/build-ios.sh      # XCFramework + checker bundle
swift test --package-path generation/answer-core/swift
```

- `LocalAnswerCompiler.authoringGuide` is the guide for the model's system prompt.
- `LocalAnswerSession(checker:)` compiles the whole text so far into the next revision of one surface (`artifact(for:done:)`) and returns `SurfaceArtifact` JSON for `LittlePressSurfaceStream.snapshot(_:)`. With a checker, each program is checked once its block closes; `finalArtifact(for:)` waits for every check, and the finished artifact's `scripts` carry the programs that passed.
- The C ABI (`crates/ffi/include/littlepress_answer_ffi.h`) returns `{"ok": SurfaceArtifact}` or `{"error": {code, path, message}}`; `lp_answer_extract_script_programs` lists the programs to check, and the compile request takes their verdicts in `script_verdicts`. Panics are caught at the boundary.
- `WebAegisScriptChecker` pins a passed program to the `aegis-quickjs-ui` `manifest.json` (2.0.0, 2.1.0, 2.2.0 or 2.3.0) shipped beside the checker; the Host's renderer must install the same runtime bytes.

Limits:

- Formulas keep their TeX source (no `ratex` typesetting) and code blocks are not highlighted.
- Without `LittlePressAegisCheck`, every program degrades as `unavailable` and its fallback text is shown.
- The browser checker cannot read files, so the trial runs without the 2.1.0 manifest's image limits; the runtime still enforces them when the program runs.
- The `SurfaceArtifact` envelope constants in `crates/ffi/src/lib.rs` mirror `@littlepress/contracts` and `generation/answer/src/artifact.ts` by hand, and `browser.ts` in `generation/aegis-check/src/aegis-ui/` mirrors the verdict mapping of `generation/answer/src/scripts.ts`.

The demo app's Chat tab (`ui-foundation/ios/DemoApp/Sources/ChatScreen.swift`) uses both products in its default On this device mode: the app calls an OpenAI-compatible `/chat/completions` endpoint with the user's own key (kept in the Keychain), with no LittlePress server. Its other mode sends the text to a LittlePress service's `POST /v1/answers/compile` instead. A key in a client app suits demos and bring-your-own-key use only.

## On-device answers on Android

`android/` holds two Android libraries (minSdk 29), the counterparts of the Swift products. Like those, they are separate from the renderer SDK (`ui-foundation/android`), which does not depend on them.

| Library (Gradle project in the Android demo build) | What it adds |
| --- | --- |
| `local-answers` (`:answer-local`, package `ai.littlepress.answers`) | `LocalAnswerCompiler`, `LocalAnswerSession` and `LocalScriptChecker`: the compiler through JNI (`liblittlepress_answer_android.so`, from `crates/android`) |
| `aegis-check` (`:answer-aegis-check`, optional) | `WebAegisScriptChecker`: the same browser checker in a hidden `WebView`, served from the library's assets through `WebViewAssetLoader`; every other request is refused. `AegisProgramWriter`: has the Host's model write a program for a conversation |

```bash
# Needs Android NDK 28.2.13676358, cargo-ndk 4.1.2 and Node 24. The build adds the Rust
# targets for arm64-v8a and x86_64 and installs the locked checker dependencies through Corepack.
./generation/answer-core/scripts/build-android.sh   # build/jniLibs + build/assets/aegis-check
cd ui-foundation/android && ./gradlew :answer-local:connectedAndroidTest :answer-aegis-check:connectedAndroidTest
```

- The Android demo build includes both projects from `ui-foundation/android/settings.gradle.kts`, which also supplies the Android Gradle plugin version; the libraries have no Gradle build of their own.
- The Kotlin API mirrors the Swift one: `LocalAnswerSession(checker, scope)` runs each check in the given coroutine scope, and `WebAegisScriptChecker.checkProgram(source, state, sceneScripts)` returns `problems` for one repair, the runtime to mount the program on, and `sceneScripts` when it draws with three.js. `authoringGuide(context)` (`authoringGuide(context, sceneScripts = true)` and Swift's `sceneAuthoringGuide` for such programs) and `liveProgramRules(context)` read the guides shipped with the checker.
- `AegisProgramWriter(checker).write(request) { system, prompt, maxTokens -> ... }` has the Host's own model write an Aegis program. It runs the `device` policy of the [loop the server uses](../README.md#programs-written-into-a-conversation) in the checker's WebView: the Host gets each prompt, returns the model's whole answer, and receives a checked program with the runtime to mount it on, or an `AegisProgramException` that says why there is none. Swift's `AegisProgramWriter(checker:).write(_:model:)` does the same and throws `AegisProgramWriter.Failure`. Aegis on the phone in both demo apps is built on it.
- Only `arm64-v8a` (devices and Apple-silicon emulators) and `x86_64` (Intel emulators) are built.
