# LittlePress Aegis Runtime for Web

`@littlepress/aegis` mounts admitted Aegis programs in a sandboxed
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

The UI runtime ships `2.0.0` (frozen default), `2.1.0` (frozen, Host-authorized raster images and user-initiated canvas PNG export) `2.2.0` (frozen, the cinematic 3D scene effects) and `2.3.0` (built from `src/`; the `2.2.0` contract plus `InstancedMesh3D`, `Scene3D reflections`, `Scene3D edges` (a thin line along every hard edge of each shape and instanced copy, lighter than the shape on a dark `background` and darker on a light one or none, at most `scene_vertices` line vertices per scene), `planRoute` and `routeAt` (`ui-foundation/aegis/runtime/src/ui/guest/route.js`: a path on the ground from one point to another that keeps a clearance from a list of still boxes, found on a grid of at most 160 × 160 cells with eight-way A* and shortened to straight legs; a goal inside a box ends beside it and an unreachable one as near as it gets, with `reached: false`), moving shapes kept out of still ones (`ui-foundation/aegis/runtime/src/ui/guest/solid.js`: before a flush leaves the realm, a mesh or group whose `position` changed in the last second is left alone unless one of its parts, turned and placed as the program draws it, would touch a still shape at its height on that step (not a wireframe, and not one with `opacity` under 0.3); then it is sent along a way around, its middle kept 0.03 farther from the shape than its farthest corner (measured from its place, riders and thin parts such as arms included), so no side or corner touches it however it is turned, and it turns only where it has that room; it goes back to the program's place in a straight line, turned as the program has it, once no part would touch anything that way; a still shape is in its way when it reaches more than 0.005 down into the mover's height from above or more than 0.05 up from below (the floor it stands on); a smaller, lower still shape by the place the program drives it to is a load it may pick up and is let through (its size here leaves out thin flat parts, lower than a quarter of their longer side on the ground such as a ring on the floor, unless every part is flat); a place it cannot reach with that room is approached as near as it gets and waited for there, at 1.5 times its own speed and at least 0.5 per second, with `transition` 0, until it is back at the program's place; a place inside a still shape is waited for beside it; a mover the program lowers onto or into a still shape it is above (sunk in it no more than 0.05) is shown stopped on top of it, no deeper than it was, and comes down to the program's height at the same speed once it is no longer above it (a `transition` step that would do so is moved by the runtime from where it starts instead); a label or load that takes the same step goes with it; at most 2 searches covering about 6,000 grid cells per flush; a mover waiting outside a place it could not reach looks again when a still shape goes, comes or changes; a moving node that draws more than 256 shapes, and copies in an `InstancedMesh3D` whose `instances` changed in the last second, are left out; a part moved in one step by a `transition` that stays within about its own length of its first place, such as a door into its wall or a drawer, is not steered; one that slides farther, is moved each frame or is lowered into another shape needs `collide={false}`; the program reads back its own values; `Scene3D collide={false}` turns it off), and `Label3D` names that never cover each other: the nearest keeps its point, the next move just above or below it, the rest fade and stay readable to assistive technology) under `assets/aegis-quickjs-ui/<version>/`. The build copies the frozen versions verbatim from `ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/` and fails if the registered `2.3.0` files are stale; regenerate them with `corepack pnpm --dir ui-foundation/surface/typescript --filter @littlepress/aegis run generate:assets`. Its examples include
`projectile` (controls and SVG), `bounce` (canvas and pointer events),
`budget` (Host state and confirmation), the 3D scenes `orbits` and `surface`, and `host-image` (`2.1.0`).

In `2.1.0`, the display gets the contract parsers from the bootstrap instead of bundling its own copy (the display is about 57 KB instead of about 413 KB). An idle program gets no turns. The Web Host still sends the display and worker text in `lp-launch`. Android and iOS serve `display.js` and `worker.js` beside the bootstrap and leave them out of the launch, the bootstrap checks `display.js` against a Subresource Integrity hash built into `bootstrap.js`, and `worker.js` is served with the page's `Content-Security-Policy` header, because a Worker loaded from a URL takes its policy from its own response. `node test/browser-native-launch.mjs <new evidence dir>` checks that path in Chromium.

`2.2.0` added the cinematic scene examples `world-obeys`, `data-city`, `galaxy-forge`, `sunset-flock`, `glass-nave` and `shape-shifter`, and `seed-hill`, a small game in the drawn 3D look (`material="toon"`, `outline`, `brush`, `fog`, `tone="neutral"`, `sky.clouds`, `Ocean3D drawn`). After building, open one locally with:

```sh
node scripts/serve-ui.mjs --program assets/aegis-quickjs-ui/example/projectile.js
```

For a `2.3.0` example, add `--runtime-version 2.3.0` and point `--program` at `assets/aegis-quickjs-ui/2.3.0/example/<name>.js`; `pump-station`, a monitoring board whose scene is drawn with three.js, also needs `--scene-scripts`. The script prints the address. Pass `--static-out <dir>` to write the page and
runtime files to a directory for static hosting.

## Scene scripts

`2.3.0` can draw 3D with three.js itself. A program passes a function to `ThreeScene`, and the function draws with `THREE`:

```jsx
function scene({ canvas, view, values, onValues, send, THREE }) {
  const renderer = new THREE.WebGLRenderer({ canvas }), world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 2.4, 48), new THREE.MeshStandardMaterial()); world.add(tank, new THREE.HemisphereLight('#fff', '#334', 3)); camera.position.z = 7;
  onValues(({ level }) => tank.material.color.setHSL(level / 300, 0.7, 0.5));
  view.addEventListener('pointerdown', () => send('pick', 'T-101'));
  const frame = () => {
    renderer.setPixelRatio(view.ratio); renderer.setSize(view.width, view.height, false);
    camera.aspect = view.width / view.height; camera.updateProjectionMatrix();
    renderer.render(world, camera); requestAnimationFrame(frame);
  };
  frame();
}
<ThreeScene draw={scene} values={{ level: 62 }} onEvent={(name, data) => {}} label="Tank T-101" />
```

`canvas` is the `OffscreenCanvas` to draw on. `view` stands in for the page's element: `width`, `height` and `ratio` as they change, pointer and wheel events, `style.cursor`, and `wheel`, which is `false` to let the wheel scroll the page. `values` always holds the last values and `onValues` runs a function now and after every change. `requestAnimationFrame` stops while the program is paused; timers go on.

It is off by default. The Host turns it on for a mount with `sceneScripts: true` (Web `mountAegis`, Android `AegisViewOptions`, iOS `AegisConfiguration`); without it `ThreeScene` shows a fixed note, `three-stage.js` is never read and the rest of the program runs as before. Memory and GPU time of a scene script have no cap, and the isolation below depends on the Host keeping the runtime's sandboxed page and network-free CSP, so enable it only for programs the Host trusts, or when its own policy limits what untrusted model output may run.

| | QuickJS program | Scene script |
| --- | --- | --- |
| Runs in | QuickJS inside the runtime Worker | the browser's own JavaScript engine (the web view's on Android and iOS), in one Worker per scene inside the program's page |
| Reaches | checked operations only | an `OffscreenCanvas`, `values` from the program, `send` back to it |
| Network, storage, DOM, `eval` | none | none: the page's CSP has `connect-src 'none'` and no `unsafe-eval`, and the Worker removes the names, `URL.createObjectURL` and most of `navigator` too |
| A loop that never ends | interrupted by the turn budget, which leaves out up to 2 seconds in which the device did not run the program | the Worker is ended after 5 seconds without an answer (20 at the start); not checked while the page is hidden |
| A flood of messages | capped | sent once a frame, the last of each name; above 5,000 in a second the Worker is ended |
| Memory | capped | not capped; the browser decides |

The function's text travels to the frame (at most 192 KiB), so it sees nothing outside itself. At most 2 scenes run at a time. `values` hold at most 64 KiB and one event 8 KiB; of events with one name, the last in a frame is delivered. An error in the function is reported with its line and leaves the panels running.

### The kit

Beside `THREE`, the function gets the kit in `ui-foundation/aegis/runtime/src/ui/three-kit/`. It brings the renderer, light, ground, film look, framing and camera, so a function that uses it needs neither `canvas` nor `view`:

```jsx
function scene({ values, onValues, send }) {
  const stage = createStage({ mood: 'night', floor: 'grid' }), tank = new THREE.Group();
  part(tank, shape.cylinder(1, 2.4, { bevel: 0.1 }), 'metal', [0, 1.2, 0]);
  const name = stage.label(tank, 'T-101'); onValues(({ level }) => { name.value = `${level} %`; });
  stage.add(tank); stage.onTap(tank, () => send('pick', 'T-101')); stage.frame(tank); stage.start();
}
<ThreeScene draw={scene} values={{ level: 62 }} onEvent={(name, data) => {}} label="Tank T-101" />
```

The kit holds tools, not finished objects: `createStage` (light, film look, ground, framing, labels, taps, `select`, `explode`), `material`, `shape`, `part`, `repeat`, `scatter`, `createPath`, `createFlow`, `createParticles`, `createLight`, `createPicture`, `ghost`, `section`, `heat` and `trim`. `SceneBoard`, `Gauge`, `Sparkline` and `EventList` are ordinary components that lay readings over a scene; `SceneBoard` takes a `Scene3D` too. [`three-scene-guide.md`](../../../generation/aegis-check/src/aegis-ui/three-scene-guide.md) is the reference written for models. Check a program for a Host with scene scripts with [`ui-check.mjs --scene-scripts`](../../../generation/README.md#scene-scripts); `UI_CATALOG.sceneScriptNames` lists the names a scene finds ready.

A stage adapts to the device. The canvas and its labels always have the screen's sharpness (up to 2 pixels a CSS pixel). When a second of frames stays under 28 a second, the ground's reflection and the shadows are first drawn in turns, one a frame; if that is not enough, the scene behind the labels gets less sharp, down to 1 pixel a CSS pixel, or 0.75 under 20 frames a second. It gets sharp again after three seconds above 52. A function that brings its own renderer decides this itself.

Open a program with scene scripts on, then run the browser checks:

```sh
node scripts/serve-ui.mjs --program <program.js> --runtime-version 2.3.0 --scene-scripts
node test/browser-three-scene.mjs <new evidence dir>
```

## Run a trial

`@littlepress/aegis/trial` exports `trialRun(source, options)` for
running a compiled program in QuickJS without a browser. The
`largeTextEnvironment(environment)` helper doubles text sizes for a second
trial. `options.sceneTrace` adds `result.scene` (the 3D scene tree before and after the frames, and every change between) and `options.frameMs` sets the clock step per frame (default 16, 1..100). See the [service-side checker](../../../generation/README.md#aegis-program-checker) for how it uses these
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
