# Live Widget Data: Host-Side Projection and Empty Feeds (Proposal)

**Status: proposal.** Nothing in this document is implemented. Sections titled "Current behavior" describe the code on `main`; every other section describes planned work.

**Owners:** `generation` (projection, compiler, projector core), `server` (manifest endpoint), `integrations` (SDK wrappers), `ui-foundation` (request contract, renderer empty paths).

## 1. Problem

Widgets whose data changes often — alarm and event feeds, telemetry readouts, ticket and order queues, delivery tracking, market data — run into two gaps. Neither gap is specific to one industry.

1. **Every data change goes through the server.** A Host can change a Widget's data only through `POST /v1/widget-generations/{run_id}/data-updates`. Each call re-projects the whole `data`, writes one persisted snapshot, and replaces `/data` on the client. The renderers already accept smaller updates built by the Host, but the Host cannot build them because it has no way to learn the runtime data layout.
2. **A feed that is empty at generation time cannot fill later.** The compiler removes a list, table, or chart whose source array is empty. When the first row arrives, `data-updates` refuses with `regenerate_required`, so a new model call is needed. Alarm lists, notification feeds, and "today's orders" often start empty.

## 2. Current behavior

### 2.1 Server refresh

`update_generation_data` in [`routes.py`](../../server/api/src/littlepress_api/widget/routes.py) handles `data-updates`:

- It calls `compile_data_update` in [`data_updates.py`](../../generation/src/littlepress_generation/widget/data_updates.py). That function re-reads every source through the projection plan frozen at generation time. It checks types, stable IDs, action payloads, form identities, icon names, Host component props, and component capacity. A failed check rejects the whole update.
- The output is a single `updateDataModel` message with `path: "/data"`, carrying the whole projected value.
- `_commit_data_update` in [`store.py`](../../server/api/src/littlepress_api/runs/store.py) rewrites the stored `createSurface` data. It increments `revision` and persists one snapshot per call, using compare-and-swap on the update count.
- `updateData()` in [`cloud.ts`](../../integrations/typescript/src/cloud.ts) posts the update and then GETs the run. One refresh therefore costs two HTTP round trips.
- Limits: 1 MiB of raw input, 64 KiB and 32 levels of projected runtime data. The route rejects calls while the run is `accepted` or `running`.

This path fits refreshes every few seconds or minutes. It does not fit 1–10 Hz updates or single-field pushes.

### 2.2 Runtime data layout and the private plan

`project_widget_data` in [`projection.py`](../../generation/src/littlepress_generation/lpml/projection.py) copies only the values that components and actions read into a flat runtime model: `/data/v0`, `/data/v1`, and so on.

- Each slot records its `source` pointer into the Host's business JSON and a `kind`: `leaf`, `rows`, or `json`.
- `leaf` slots record a type `rule`. The rule is inferred from the generation-time value and widened by the consuming property. For example, text-like props accept `null`, `string`, `number`, or `boolean`.
- `rows` slots record `id_path`, an optional `window` (from `window="last:N"`), and per-field `runtime_path`, `types`, and `required`.
- A row field with no sample values gets `types: []`, and refresh skips type checks for it.

The function's docstring states the invariant: *"the private plan must never be added to an artifact."* The plan is excluded from `WidgetSurfaceOutput` and lives only in the server's run record. Nothing documents why the plan is private. The likely reasons are:
- The plan holds pointers into the Host's raw JSON and validation state (authoring root, allowed icons, Host component declarations).
- The plan's format (`PLAN_VERSION = 1`) is internal.

### 2.3 Client update paths

All three platforms already accept a Host-built `SurfaceUpdate` (`surface_id`, `base_revision`, `revision`, `messages`):

- Web: `createSurfaceStream().update()` in [`surfaceStream.ts`](../../ui-foundation/surface/typescript/packages/renderer-web/src/answer/surfaceStream.ts).
- SwiftUI: `LittlePressSurfaceStream.update(_:)` in [`LittlePressSurfaceStream.swift`](../../ui-foundation/ios/LittlePressSDK/Sources/LittlePressSwiftUI/LittlePressSurfaceStream.swift).
- Compose: `LittlePressSurfaceStream` in [`LittlePressSurfaceStream.kt`](../../ui-foundation/android/sdk-renderer-compose/src/commonMain/kotlin/ai/littlepress/sdk/compose/a2ui/LittlePressSurfaceStream.kt).

The rules are the same everywhere:
- `base_revision` must equal the revision shown and `revision` must be greater. A gap returns `needs_snapshot`, and a late update returns `ignored`.
- After an answer is done, updates may touch only `/data/...` and the Widget's `w.` components.
- Any `/data/...` pointer is accepted, so a single slot can change without replacing `/data`.

Client checks are structural only: valid JSON Pointer, no array gaps, and depth limits. Clients do not check `dataShapes` or the plan's type rules.

`WidgetSurface.update(valuePath:value:)` (Swift) and `update(valuePath, value)` (Kotlin) accept only registered input-control paths. They are not a push channel.

### 2.4 Empty whole-data blocks

`_skip_empty_blocks` in [`compiler.py`](../../generation/src/littlepress_generation/widget/compiler.py) removes a whole-data component whose bound array is empty. The behavior was decided on 2026-09-21 because "a feed that did not arrive is normal for a daily report."

The only exception is a component carrying a Host-required action. The removed declaration is stored in the plan's `validation.omitted_blocks`. When refresh data gives that source rows, the update is rejected with `regenerate_required` (see [`data-updates.mdx`](../../playground/web/content/docs/en/widget/data-updates.mdx), section 4).

When a bound list or chart has no items, the Web renderer draws `EmptyComponent` from `baseComponents.tsx` in [`renderer-web`](../../ui-foundation/surface/typescript/packages/renderer-web/src/core). This is a developer placeholder: "No bound content" plus the component name. It is what the [`data-updates.mdx`](../../playground/web/content/docs/en/widget/data-updates.mdx) error table calls the component's "empty fallback" for a list refreshed to `[]`, and end users see it too.

Components already accept an optional `fallback` (`hide`, `replace_with_text` with `text`, or `render_degraded`), read by `readFallback`. Web honors it through `withFallback` for content components, but the list path in `cards.tsx` and the chart paths return `EmptyComponent` directly. On Compose and SwiftUI, `replace_with_text` is handled only for Host components and a few Atlas components.

### 2.5 Aegis programs

Aegis programs already receive pushed Host state. A Host implements `AegisStateBinding` (`getSnapshot`, `subscribe`, `commitOutput`) in [`types.ts`](../../ui-foundation/aegis/runtime/src/web/types.ts). The mount checks each snapshot against the artifact's declared `inputs` and forwards it to the program as a whole snapshot. Each envelope is limited to 32 KiB. This proposal does not change Aegis.

## 3. Goals and non-goals

Goals:

- A Host can turn a change in its own business JSON into a validated `SurfaceUpdate` without a server call, using only what generation already froze.
- Writes made by a Host get the same validation as a server refresh for the slots they touch. Any slot that cannot be validated locally is refused locally rather than checked less strictly.
- Proposal 1 needs no renderer or wire-format change and works on all three platforms through the existing `SurfaceStream` APIs.
- A block over a feed the Host declares as possibly empty survives compilation and draws an empty state.
- Existing requests compile and refresh exactly as they do today.

Non-goals:

- Adding, removing, or re-laying out components at runtime. That still requires a new generation.
- The transport between the Host backend and its app (WebSocket, SSE, push). That remains the Host's choice.
- Delta encoding or binary transports.
- Domain components such as alarm severity and acknowledgement.
- Changes to A2UI messages.

## 4. Proposal 1: Binding manifest and Host-side projector

### 4.1 Binding manifest

The manifest is a new versioned document derived from the projection plan and returned only to the Host backend:

```http
GET /v1/widget-generations/{run_id}/bindings
```

- It uses the same principal check as `GET /v1/widget-generations/{run_id}`. The endpoint returns `409` until the run is terminal with a surface, and `404` otherwise.
- The manifest is never placed in a `SurfaceArtifact` and never reaches a renderer, so the invariant in `project_widget_data` still holds.
- The manifest contains only what a projector needs: source pointers, runtime pointers, kinds, type rules, row fields, `id_path`, and `window`. It leaves out the authoring root, icon allowlists, and Host component declarations.

```json
{
  "manifest_version": "1",
  "run_id": "run.3b8a01",
  "surface_id": "widget.surface.e152e9dbb5",
  "revision": 0,
  "catalog": { "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0" },
  "slots": [
    { "runtime": "/data/v0", "source": "/line/temperature", "kind": "leaf",
      "types": ["null", "string", "number", "boolean"], "local": true },
    { "runtime": "/data/v1", "source": "/alarms", "kind": "rows", "id_path": "/id", "window": 20,
      "fields": [
        { "path": "/id", "runtime_path": "/id", "types": ["string"], "required": true },
        { "path": "/message", "runtime_path": "/message", "types": ["string"], "required": true }
      ],
      "local": true },
    { "runtime": "/data/v2", "source": "/line/target_rate", "kind": "leaf",
      "types": ["string", "number", "null"], "local": false, "reason": "action_payload" }
  ]
}
```

**`local: false`** marks a slot whose full validation needs server-side state that the manifest leaves out. In v1 these are slots read by:
- action payload bindings
- form controls (`valuePath`, `options`)
- Host component props
- icon names
- local-calculation inputs

A change to such a slot is refused locally with `server_refresh_required`. The Host then uses `data-updates` (see 4.3 for how the two paths combine). This keeps validation equal between the two paths instead of quietly weakening it.

### 4.2 Projector

A deterministic projector takes a manifest and business data, and produces either a `SurfaceUpdate` or a typed refusal:

```ts
const projector = createWidgetProjector(manifest);           // integrations, TS and Python
const result = projector.update(nextData, { baseRevision }); // or projector.patch([{ source, value }])
// result: { status: "update", update: SurfaceUpdate }
//       | { status: "unchanged" }
//       | { status: "refused", code: "invalid_value" | "server_refresh_required" | "regenerate_required", source }
```

- **Granularity.** A `leaf` slot produces one `updateDataModel` at its runtime pointer. A `rows` slot replaces its whole array, applying `window`. Only changed slots are emitted. Per-row writes wait for the measurements in section 7.
- **Validation.** The projector applies the same type, `required`, unique-ID, window, and capacity rules as `compile_data_update`. A refusal reports the business `source` pointer, never the runtime pointer.
- **Implementation.** The projector is one Rust implementation owned by `generation`, compiled to PyO3 and WebAssembly. This follows the precedent in [answer-rust-core.md](answer-rust-core.md), which merged separate Python and TypeScript compilers because they drifted. `compile_data_update` then calls the same core for its slot checks. `integrations` wraps the core through the existing `@littlepress/generation-answer` style facade and the top-level `littlepress_generation` API, so no new module edge is needed. Any new edge is registered in [module-boundaries.toml](module-boundaries.toml) before consumers change.
- **Conformance.** `generation` publishes fixtures (manifest, data, expected messages or refusal). The server refresh and both SDK wrappers must produce byte-identical messages for them.

### 4.3 Revisions: one writer per surface

Clients require `base_revision` to equal the revision shown. Two independent writers would therefore break each other: a server refresh numbers its update `artifact.revision + 1`, which the client ignores once local pushes have passed it.

- Once a Host starts projecting locally for a run, it owns that surface's revisions. The projector continues from the manifest's `revision`.
- For a `local: false` change in this mode, the Host calls `data-updates` with a new optional `base_revision` field. The server rejects the call with `409 revision_conflict` unless `base_revision` matches the run's state, and returns the update numbered `base_revision + 1`. The server's stored revision advances to match. This keeps one revision sequence. Clients that never use the projector omit `base_revision` and keep today's behavior.
- **Reconnects and reloads.** After local pushes, the server's stored artifact is stale. `projector.snapshot(artifact, data, revision)` builds a complete `SurfaceArtifact` the same way `_commit_data_update` does. The Host sends it whenever a client reports `needs_snapshot`, which all three clients already handle.
- **Answer-attached Widgets.** The projector's output goes through `AnswerSession` in [`answers.ts`](../../integrations/typescript/src/answers.ts), next to `refreshWidget()`, so the answer's revision counter stays the only one. Writes stay under `/data/...`, which a done answer accepts.
- **Action events.** `HostBridge` stamps the attached artifact's `revision` on each `ActionEvent` (see [`host.ts`](../../integrations/typescript/src/host.ts) and [`host.py`](../../integrations/python/src/littlepress_integrations/host.py)). Neither bridge compares it with anything, so today the field records which revision the action belongs to and nothing more. The proposal keeps it that way:
  - The bridge keeps stamping the revision. A projector bound to the bridge advances the bridge's revision on every update it hands out, so events carry the latest revision pushed. No wire or renderer change is needed.
  - Clients do not report the revision they drew. That would change the action envelope on all three platforms. A per-surface equality check is also useless for live data: at 10 Hz the revision changes every 100 ms, so almost every tap would look stale.
  - Staleness is checked per business entity, not per surface. [surface-pipeline.md](surface-pipeline.md) already requires the Host to resolve business details from its own data by stable ID before authorizing. A Host that needs a stricter check (for example "acknowledge this alarm only if it has not changed") binds an entity version from its data into the action payload. That works today without SDK support.

### 4.4 Security

- The manifest exposes business field names, never values. It goes only to the authenticated principal that supplied the data in the first place.
- The projector runs in the Host's trusted code. A compromised Host can already send anything to its own app, so the renderer gains no new trust boundary. Renderers keep their structural checks.
- Model output never enters this path.

## 5. Proposal 2: Keep blocks over declared live feeds

### 5.1 Request field

A new optional field is added to the Widget generate request contract (`GenerateRequest` in [`generation.py`](../../ui-foundation/surface/python/src/littlepress_contracts/contracts/generation.py)) and to `WidgetSurfaceRequest` in `generation`:

```json
"live_sources": [
  { "path": "/alarms", "row_example": { "id": "a-1", "severity": "high", "message": "Pump 3 pressure low", "at": "2026-12-20T08:00:00Z" } }
]
```

- **`path`** is a JSON Pointer into `data` for an array that may be empty now and fill later. At most 16 entries are allowed.
- **`row_example`** is one representative row and is required. The model cannot author an item template for fields it has never seen. The compiler infers row field types from sample values (`_leaf_rule`), so the example supplies both the authoring context and the type rules. It is used for prompting and plan construction only and never appears in runtime data.
- A per-source list is preferred over a global `empty_blocks: "keep"` switch. It keeps the 2026-09-21 default for everything the Host did not name, and it tells the compiler exactly which empty arrays are expected.

### 5.2 Compiler and plan

- `_skip_empty_blocks` keeps a block whose binding resolves to a declared live source, and does not record it in `omitted_blocks`.
- `project_widget_data` builds the `rows` slot from `row_example`. Field rules come from the example, widened by the consuming property as today. The runtime value is `[]`.
- A refresh or a projector update that adds rows then passes validation instead of returning `regenerate_required`.
- A chart derives its series from rows (`_series_paths_from_rows`), so `row_example` serves as the row it reads.
- A declared `path` that does not resolve to an array is a request error (`invalid_live_source`). It is not silently ignored.

### 5.3 Empty state

- No new catalog property. The empty paths of lists, tables, and charts honor the component's existing `fallback` on all three renderers, the way Web content components already do through `withFallback`. With `replace_with_text`, the text replaces the rows while the array is empty and disappears as soon as a row arrives.
- For a block over a live source, the compiler sets `fallback: { "strategy": "replace_with_text", "text": … }`. The text is authored by the model (the prompt asks for it only for live sources), or the compiler fills a short default for the request `locale`.
- This also fixes today's case: a list that had rows and is refreshed to `[]` can show user-facing text instead of the developer placeholder.
- Web is implemented first, then Compose and SwiftUI, following the [accessibility skill](../../.agents/skills/littlepress-accessibility/SKILL.md). The fallback text is announced as status text, so it is not silent to screen readers.
- **Rejected alternative:** a new `emptyText` property on `LPList_Default`, `LPTable_Default`, and the `InsightChart_*` variants. It would duplicate `fallback` and change the catalog contract on every platform.
- **Rejected alternative:** wrapping the block in `LPAsyncState_Default` and switching on row count. That needs a new derived binding and a second component for the same state.

## 6. Rollout

1. **`generation` + `server`:** manifest derivation, `GET .../bindings`, `base_revision` on `data-updates`, the Rust projector core, conformance fixtures, and the Python wrapper. A Web Playground flow pushes through `createSurfaceStream()`.
2. **`integrations`:** the TypeScript wrapper, `AnswerSession` integration, and the `HostBridge` revision handling.
3. **`ui-foundation` + `generation`:** `live_sources` in the contract, compiler and plan changes, and `fallback` handling in the list, table, and chart empty paths (Web, then Compose, then SwiftUI).
4. **Docs:** update [`data-updates.mdx`](../../playground/web/content/docs/en/widget/data-updates.mdx), the API registry in [overview.md](overview.md), and [module-boundaries.toml](module-boundaries.toml).

The docs step also fixes an existing mismatch. The `data-updates.mdx` response example shows `"path": "/"` with raw business data, while `compile_data_update` emits `"path": "/data"` with projected values.

## 7. Verification

- **Conformance:** server refresh and projector produce identical messages and refusals for every fixture.
- **`generation` tests:** live sources survive pruning; undeclared empty arrays are still pruned; `invalid_live_source`; plan rules come from `row_example`.
- **`server` tests:** manifest auth and status codes; `base_revision` conflict handling; `local: false` refusals.
- **Renderer tests:** `replace_with_text` fallback appears on empty lists, tables, and charts and disappears when rows arrive, on all three platforms, with Playground screenshots of the empty and filled states.
- **Measurement, before any per-row optimization:** on Web, push 10 Hz updates to a Widget with six stats and a 20-row table for 60 s. Record main-thread time per update and dropped frames, then repeat on Compose and SwiftUI.

## 8. Open questions

1. Should the projector live in `generation/answer-core` or in a sibling crate in the same workspace?
2. Should the app (not only the Host backend) ever receive a manifest, for in-app sources such as Bluetooth devices? This proposal says no for v1.
3. Should `local: false` shrink over time, for example by moving icon and form-option checks into the manifest?
4. Naming: `live_sources`, `streaming_sources`, or `feeds`.

## 9. Delivery order

Proposal 2 does not depend on Proposal 1: once declared live feeds survive compilation, the existing server refresh can fill them. It touches fewer modules and adds no new API surface, so it can ship first while Proposal 1's endpoint and revision rules are discussed.

This file is a review document and is not meant to merge into `docs/architecture/` as is. Once the direction is agreed, each implementation PR updates [surface-pipeline.md](surface-pipeline.md), [overview.md](overview.md), and the module READMEs in present tense, and this proposal is dropped.
