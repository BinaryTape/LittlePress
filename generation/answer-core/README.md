# LittlePress Answer Core

Rust workspace hosting the single-source deterministic LP-MDX and Markdown Answer compiler and its two thin host bindings:

- `crates/core` (`littlepress-answer-core`): pure Rust compiler kernel with zero Python/WASM/FFI dependencies.
- `crates/py` (`littlepress-answer-py`): PyO3 + `maturin` Python extension module (`_littlepress_answer_core`), consumed by `generation/src/littlepress_generation/answer/`.
- `crates/wasm` (`littlepress-answer-wasm`): `wasm-bindgen` WebAssembly binding (`--target web` ESM) consumed by `generation/answer/` (`@littlepress/generation-answer`) and bundled into `@littlepress/dsh`.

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
