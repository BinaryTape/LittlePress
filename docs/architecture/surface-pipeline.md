# Surface Authoring, Runtime, and Rendering Pipeline

This document describes how untrusted model output becomes validated, updatable, cross-platform UI. Product delivery and repository boundaries live in [overview.md](overview.md).

## 1. One governed Surface pipeline

Chat Widgets, Flow Reports, and compiled Answers share one underlying pipeline rather than duplicating protocols, catalogs, action contracts, or renderers:

```text
content / conversation / tool result
  -> authoring frontend (or deterministic Markdown compiler for Answer)
  -> typed AST / Surface IR
  -> deterministic compile + validation
  -> pinned A2UI messages
  -> SurfaceArtifact or validated incremental update
  -> platform renderer + Host Action dispatch
```

`Surface IR` is an internal compiler representation and is never sent over the wire. Model output is always treated as untrusted input; renderers only consume messages that pass schema, catalog, data-binding, and action validation.

## 2. Replaceable authoring frontends

Authoring frontends carry an explicit format ID and version so the Host, harness adapters, A2UI runtime, and renderers never depend on a specific model-facing markup syntax.

- **Widget and Report authoring**: Models author UI using Widget LPML (`littlepress.widget-lpml` `0.1`), composing registered components, typed props, slots, data bindings, and semantic actions without arbitrary CSS or scripts.
- **Answer compilation**: Streaming Markdown answers are parsed deterministically into the same `SurfaceArtifact` and incremental `SurfaceUpdate` contracts without a model call.

LPML is an internal authoring frontend, not a permanent external standard. Upstream authoring formats such as [A2UI Express](https://a2ui.org/specification/proposals/express/a2ui_express/) can replace or sit behind the same frontend boundary without affecting Hosts, SDKs, or renderers.

## 3. Pinned A2UI wire protocol

- A2UI messages are the renderer contract. They do not carry authoring prompts, provider details, or business execution logic.
- Package versions, protocol versions, and authoring format versions are independent and cannot substitute for one another.
- The repository pins an exact upstream A2UI v1.0 schema revision and checksum in [`ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui/v1_0/PIN.json`](../../ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui/v1_0/PIN.json).
- Runtime adapters isolate upstream layout changes so renderers never depend on the upstream repository tree.

## 4. Component catalog and bounded calculations

Component definitions, props, defaults, icons, accessibility semantics, and visual tokens come from the versioned catalog owned by `ui-foundation` (`ui-foundation/surface/contracts/catalog/`). Messages only reference registered component and icon names; standard surfaces never carry scripts, arbitrary SVG paths, or executable expressions.

For interactive calculations such as quote totals ([local quotation calculations](../../ui-foundation/surface/README.md#local-quotation-calculations)), Foundation defines a fixed set of pure arithmetic, rounding, and formatting functions. The server validates dependencies, types, and budgets and compiles them into standard A2UI `FunctionCall` expressions that Web, Compose, and SwiftUI evaluate identically on device. These functions cannot evaluate arbitrary strings, mutate business records, access the network, or invoke Host handlers. Clients opt in by advertising `local-calculation-v1` in `render_target.capabilities`.

Hosts may also declare `host:<org>.<name>` components on `render_target.host_components`. The compiler validates those nodes against the Host's declaration instead of the catalog, and a client without a registered renderer shows the Host's `fallback_text`. See [Host components](host-components.md).

## 5. Orthogonal layout dimensions

Keep these dimensions separate instead of overloading a single enum:

- **Product surface**: Widget, Report, Answer, Aegis.
- **Presentation**: responsive flow layout vs. paged/bounded containers.
- **Host footprint**: width and height constraints provided by the embedding container.

Responsive surfaces adapt to the Host's footprint using registered component rules and [Host Appearance](../../playground/web/content/docs/en/host-appearance.mdx). Renderers never drop valid content silently to fit a narrow viewport.

## 6. Three distinct streaming layers

1. **Token streaming**: raw text chunks emitted by an LLM.
2. **Compile streaming**: incremental parsing and validation that yields complete sections or blocks.
3. **Runtime incremental updates**: complete `createSurface`, `updateComponents`, or `updateDataModel` messages consumed by a renderer.

LittlePress only emits downstream UI updates on complete, validated semantic block or message boundaries. Half-written tags or invalid partial component trees never reach a renderer.

## 7. Data, actions, and security boundaries

- Component structure is separated from data. Bindings use validated JSON Pointers and typed data shapes.
- List items and actions use stable business IDs rather than display indices.
- The Host registers allowed business actions (`event`), their closed payload schemas, and their handlers. Models may only select from declared actions.
- Input validation uses built-in validation profiles or Host-side checks, never remote regexes or scripts.
- Consequential actions (payments, bookings, deletions, approvals) are always authorized and executed by the Host; a UI tap never implies business completion.
- Client-only functions (`functionCall`, such as `openUrl`) execute only within a user gesture. Renderers validate the gesture and arguments, route the call through the Host's `actionHandler` (distinguished by `kind`), and fall back to the built-in implementation only if the Host declines to handle it.

## 8. Native renderers and Web-first verification

Web (`@littlepress/web`) is the reference renderer. Android uses Jetpack Compose (with Kotlin Multiplatform `commonMain` sharing), and iOS uses SwiftUI (rendering target iOS 18+, Foundation-only decoding target iOS 15+). Core component rendering never uses a WebView.

Each platform maintains its own contract, fallback, visual, and accessibility checks. Web verification does not substitute for native verification.

## 9. Sandboxed program runtimes (Aegis)

Frame-driven interactive programs (games, simulations, diagrams, custom interactive tools) require a continuous loop and imperative drawing that declarative component trees do not cover. As an explicit exception to Section 8, Aegis executes program UIs inside an isolated embedded Web container (sandboxed `iframe` without `allow-same-origin` on Web, `WebView` with `WebMessageListener` on Android, non-persistent `WKWebView` on iOS). Core A2UI components remain native and never move into WebViews.

### Admission and isolation

The Host treats a program as untrusted before it reads any bytes. If Aegis
is disabled, return the plain-text fallback with zero asset reads. Otherwise
validate the closed `AegisArtifact` v1 description (64 KiB, at most 32 nested
containers), match the bridge and exact runtime ID, version, and manifest
hash to the Host's allowlist, and check the required actions and effects
against Surface and Host policy. The manifest grants no authority on its own.
A program has one script with an opaque asset key, no dependencies, and up to
64 typed, explicitly nullable input and output ports each. Read the script
through the Host reader with a 10-second deadline and verify UTF-8, exact
length (up to 1 MiB), and SHA-256 before handing it to the container.

All Hosts use the same pinned bytes. Verify the manifest and the exact four
fixed runtime files by role, size, and hash. The total is at most 5 MiB for 2D
and 8 MiB including modules for UI. Web defaults to a sandboxed `srcdoc`,
with the verified bootstrap pinned by CSP. An explicit `bootstrapUrl`
requires a separate trusted HTTPS origin. The private `MessageChannel`
handshake checks the window, nonce, and bridge version. Transfer verified
display and Worker bytes over the port for internal Blob loading. The
bridge becoming ready does not imply that the UI painted: reveal the same
iframe and enable interactions after the current epoch's valid first frame.

### Scene scripts

A Host can let programs draw with three.js by mounting with
`sceneScripts: true` on Web, Android or iOS. This widens the boundary above:
the `draw` function of a `ThreeScene` runs in the browser's own JavaScript
engine instead of QuickJS. What still holds it is the program's own page (the
sandboxed frame on Web, a web view on Android and iOS), a CSP without network
access or `unsafe-eval`, and a Worker of its own that has no DOM, no bridge
port and only an `OffscreenCanvas`. The frame's origin is opaque, so the
browser gives it no storage. A web view's page has a real, single-use origin;
there the Worker removes the storage names, and the rest of `navigator` with
them, before `draw` runs. Data crosses as plain values with fixed size limits,
and a scene that stops answering is ended. Memory and GPU time have no cap.
Enabling `sceneScripts` is the Host's decision: the isolation above holds only
while the Host keeps the sandboxed frame/WebView origin, the network-free CSP
and the bridge restrictions. Leave it off when model-authored programs must
stay inside QuickJS. See the
[runtime README](../../ui-foundation/aegis/runtime/README.md#scene-scripts).

Android uses a per-instance virtual origin and intercepts reads of verified
local assets. Unmapped requests fail locally. File and content access, mixed
content, popups, downloads, and unapproved permissions are disabled.
`WebMessageListener` requires the exact origin and main frame. iOS uses a
verified local scheme handler, a non-persistent website data store, and a
reply handler that checks origin and main frame. The Web iframe has
`allow-scripts` without `allow-same-origin`. These containers live in
optional SDK modules, separate from the native declarative renderers.

Fixed container CSP blocks connections, external images, fonts and scripts,
nested frames, submissions, and remote Workers. It permits fixed verified
bootstrap code, internal Blob scripts and Workers, and the WASM execution
required by QuickJS. Program text is input to QuickJS in a Worker. The
program has JSON bridge hooks and no browser DOM, network APIs, persistent
storage, filesystem, or native bridge objects. Program-created functions
stay inside the interpreter.

### Bridge, state, and lifecycle

Envelopes carry the bridge version, Host-assigned instance and page session,
execution epoch, request ID, a closed message kind, and finite JSON within
32 KiB and 32 container levels. The Host owns the trusted artifact and Surface
identity. Each epoch remembers up to 4,096 executable request IDs. Late
results from earlier epochs are discarded. A Worker retry advances the epoch
while retaining the page session and adjacent Host drafts. Reloading the
page creates a new session. First-frame deadlines count only while visible
and active. Pause halts scheduling and refuses new executable requests.
Resume sends the latest Host snapshot. Native prewarming can verify and open
an empty page with a one-time origin and nonce for the exact matching runtime.
No program or Host data is loaded during that warmup.

The Host commits updates to declared outputs against the expected revision.
Stale revisions return the current snapshot. Authorize the proposed value and
resolve surrounding business details from Host data by stable ID. State
updates preserve unrelated drafts. Output proposals have a 29-second budget
including queueing, with at most 32 unfinished proposals. An already-started
write can still finish after a timeout, so check the revision at commit.

### Consequential actions

A program can request actions without a tap, so its UI cannot establish user
consent. The effective allowlist is the intersection of artifact declarations,
Surface policy, and Host registrations. Validate origin and epoch, check
capacity, copy and freeze raw arguments, then decode once. Authorize before
showing confirmation. Every registration classifies its consequence. Actions
that spend, disclose private data, change privileges or settings, communicate
externally, or have irreversible effects require confirmation. Reject a
missing classification or a confirmation action without `describe` at mount.

Confirm outside the program frame with trusted input. The Host renders a title
and field values it derives from authoritative data, and quotes untrusted
program text separately as plain text. Account for each top-level argument
exactly as shown or explicitly omitted with a reason. Before showing UI,
refuse incomplete or oversized descriptions. Display admitted text in full,
limited to 2,000 characters per entry and 8,000 overall. Initial focus stays
away from Confirm. Ignore activation for 500 ms after appearing, and on Web
restart that interval when the button moves. Hold program height updates while
the confirmation is open. A custom Host confirmation must use the same rules,
including native trusted taps and rejection of obscured Android touches.

Only one confirmation may be active. Its 25-second expiry uses a monotonic
clock. Pause or hide revokes it. Three consecutive user cancellations or
expirations block further confirmations in that epoch until retry or remount.
Confirm each consequential call separately. The 1–60,000 ms action budget
covers decoding, authorization, description, and handling. It pauses while
the user decides. The display waits at most 86 seconds for the full exchange.
Authorize again before `handle` with the same immutable decoded value. The
Host rechecks price, recipient, or other business versions before committing.
Return `confirmation_stale` when what the user saw has changed. Expose side
effects triggered from `setOutput` as confirmed actions or run them from
Host-owned controls.

The mount allows 32 pending actions and 256 remembered invocation records.
Identical args for the same invocation ID reuse the pending or recorded
result. Different args get `invocation_conflict`. The Host owns durable
business idempotency. Outcomes are `succeeded`, `cancelled`, `rejected`,
`failed`, or `unknown`. A timeout or disconnect after handling starts can
leave the outcome unknown. Check it before retrying. `openUrl` uses built-in
out-of-frame confirmation for a full HTTP(S) URL from a Host-allowlisted
origin. The panel shows the normalized URL, expires in 25 seconds, and the
Web navigation uses `noopener noreferrer` and no referrer.

### 2D frames

`aegis-quickjs-2d@1.0.0` replaces the previous frame on each valid
`lp.present`. The fixed display rejects unknown fields and draws at most
500 bounded primitives and 100 accessible targets within the message budget.
Coordinates have magnitude at most 65,536. The canvas lowers pixel density
above 4,000,000 backing pixels. A frame carries a summary and stable target
IDs. Targets use fixed controls, support Enter and Space, and use arrow keys
when movable. Pointer movement coalesces per frame without losing the end
event. Host size, theme and reduced-motion changes let programs reflow.
The touch policy keeps pinch zoom and declared drags without double-tap zoom.

The QuickJS heap is 8 MiB with a 256 KiB stack. Initialization has 500 ms,
ordinary turns 60 ms, and each turn permits 256 Promise jobs and 32 outbound
messages. The outer Worker watchdog is 700 ms. Host ticks cap elapsed time
at 250 ms.

### UI runtime and budgets

`aegis-quickjs-ui` ships as `2.0.0`, `2.1.0`, `2.2.0`, and `2.3.0`, each pinned
separately. Complete JSX is compiled to JavaScript before admission.
Its guest libraries share a QuickJS realm with the program. The fixed display
therefore validates every operation received from the Worker before writing
to real HTML, SVG, Canvas, or the 3D scene. It creates allowlisted nodes and
plain text without parsing HTML. Attribute and style allowlists exclude
network URL fields, event-handler strings, raw style strings, and unsafe CSS
or canvas values. SVG paint references may target internal IDs only. Program
IDs and label targets are prefixed. Fixed positioning, cycles, and excess
depth over a whole inserted subtree are refused. Sanitized control, pointer,
and key events flow back. A report is untrusted text and data. A focus
request only moves focus already inside the program. Timers freeze when
hidden or suspended and resume without replaying a backlog.

The installed [operation catalog](../../ui-foundation/aegis/runtime/src/ui/catalog.js)
owns the allowed vocabulary and budgets. Key limits are:

| Area | Bounds |
| --- | --- |
| Interpreter | 64 MiB heap, 3,000 ms startup, 500 ms per evaluation turn |
| Operations and tree | 20,000 operations or 512 KiB per turn, 4,000 nodes, 64 levels, 400,000 insertion traversal steps per turn |
| Text and attributes | 4 KiB single text node or attribute/style value, 64 KiB SVG path, 8,000,000 aggregate characters, 32 each per-node data/ARIA fields and custom properties |
| Canvas | 16 canvases, 20,000 commands per canvas per turn, 4,000,000 backing pixels before density reduction |
| Events and reports | 2,000 listeners, 256 timers, 20 reports per 10 seconds at 2 KiB each. Excess reports are dropped |
| Host | 10-second first-frame deadline, 2-second Worker watchdog. Size reports are bounded and the Host clamps container height |
| 3D display | 4 scenes, 1,500 scene nodes, 500 objects per scene, 4,096 points per line, 128 × 128 surface, 192 KiB per attribute, 2× pixel density, 300,000 total vertices and 100,000 built per turn. From `2.2.0`: 131,072 particles and 4,096 flock birds in total. From `2.3.0`: 2,048 instances per instanced mesh |

3D uses only typed geometry, lights, labels, and built-in effects. The display loads the
manifest-listed module on demand after length and hash verification. Programs
cannot supply textures, external models, or shaders. WebGL or module failures
leave the rest of the program running, with a visible scene status. Display
work is bounded by operation, command, and vertex counts. These controls
protect responsiveness inside the interpreter and display. They provide no OS
process or GPU memory ceiling, and disposal may reclaim resources later.

### Host appearance

`environment` messages only go from Host to page. The Host sends a complete, validated appearance and uses live environment
updates to change it while preserving component state. Invalid shapes are
rejected. The display checks four text/background pairs at 4.5:1 and falls
back to the entire built-in appearance if any fail. Android applies system
text scaling before passing CSS px and pins WebView text zoom at 100 to avoid
doubling the scale. App integrations are in the
[Aegis guide](../../playground/web/content/docs/en/foundation/aegis.mdx), with
Host parity checks pinned by the
[shared conformance fixture](../../ui-foundation/surface/contracts/fixtures/aegis-ui-host-conformance.json).
