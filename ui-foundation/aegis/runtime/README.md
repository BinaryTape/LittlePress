# LittlePress Aegis Runtime for Web

`@littlepress/ui-foundation-aegis` mounts admitted Aegis programs in a sandboxed
iframe. It loads verified runtime files and runs program source in QuickJS. The
Host supplies input state and decides which actions the program can use.

The [Aegis integration guide](../../../playground/web/content/docs/en/foundation/aegis.mdx)
shows how to mount a program and load its files. The
[Surface pipeline](../../../docs/architecture/surface-pipeline.md#admission-and-isolation)
specifies admission, isolation, confirmation, and runtime budgets.

## Build

From `ui-foundation/aegis/runtime/`, run:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

The build checks runtime files against the registered manifest and recreates
`assets/` and `dist/`. Edit runtime sources in `src/` and examples in `examples/`.

## Try the bundled programs

The 2D examples in `assets/example/` include Kyoto City Walk, which uses Host
state and a registered planning action, plus the animated Neon Breaker and Snake
Garden games. Each program ships with an artifact, source, and initial state.

The UI runtime ships `2.0.0` (frozen default) and `2.1.0` (Host-authorized raster images and user-initiated canvas PNG export) under `assets/aegis-quickjs-ui/2.0.0/` and `assets/aegis-quickjs-ui/2.1.0/`. Its examples include
`projectile` (controls and SVG), `bounce` (canvas and pointer events),
`budget` (Host state and confirmation), the 3D scenes `orbits` and `surface`, and `host-image` (`2.1.0`).

In `2.1.0`, the display gets the contract parsers from the bootstrap instead of bundling its own copy (the display is about 57 KB instead of about 413 KB). An idle program gets no turns. The Web Host still sends the display and worker text in `lp-launch`. Android and iOS serve `display.js` and `worker.js` beside the bootstrap and leave them out of the launch, the bootstrap checks `display.js` against a Subresource Integrity hash built into `bootstrap.js`, and `worker.js` is served with the page's `Content-Security-Policy` header, because a Worker loaded from a URL takes its policy from its own response. `node test/browser-native-launch.mjs <new evidence dir>` checks that path in Chromium.

After building, open one locally with:

```sh
node scripts/serve-ui.mjs --program assets/aegis-quickjs-ui/example/projectile.js
```

The script prints the address. Pass `--static-out <dir>` to write the page and
runtime files to a directory for static hosting.

## Run a trial

`@littlepress/ui-foundation-aegis/trial` exports `trialRun(source, options)` for
running a compiled program in QuickJS without a browser. The
`largeTextEnvironment(environment)` helper doubles text sizes for a second
trial. See the [service-side checker](../../../generation/README.md#aegis-program-checker) for how it uses these
exports and what each check verifies.

## Check browser compatibility

Start the acceptance fixture with `node scripts/serve-test.mjs`, then run:

```sh
node scripts/probe-compatibility.mjs <acceptance-base-url> <output-directory> chromium
```

The probe exercises the installed Worker and WebAssembly under the fixture's
CSP, waits for a valid first frame, and tests event listener removal,
`ResizeObserver`, and flex gaps. The JSON report and screenshot identify the
loaded runtime by its manifest hash. To use WebKit, pass `webkit` and install
its browser binary first. The probe reports an unavailable browser with exit
code 2. Check Android WebView compatibility on the target device.

## Render a benchmark

`scripts/benchmark-browser.mjs` mounts compiled Aegis UI programs from one
[Generation benchmark run](../../../generation/README.md) and builds a review
gallery. It reads the run's plan, scenarios, outcomes, compiled source, and
Host metadata. For each program it saves load and render timings, errors,
reports, Host calls, and screenshots before and after one automatic action.
Use the screenshots and recorded behavior to decide whether the action met the
scenario's goal. Pass `--resume` to reuse completed checks and retry incomplete
ones.
