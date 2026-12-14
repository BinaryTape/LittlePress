# Host Components

A Host can declare a small set of its own components (a group-buy SKU card, a K-line trade card, an approval form) and draw them with its own native code inside a LittlePress surface. The Host does not fork a renderer SDK and does not use the Aegis sandbox. The model can only place a Host component that the request declares. Each node is compiled and validated deterministically, like a catalog component, before any renderer sees it.

This page is the design. [What ships today](#status) lists which parts are implemented and which are planned.

## Status

| Part | State | Where |
| --- | --- | --- |
| Declaration contract (`render_target.host_components`), including `props_schema` checks that refuse malformed schemas | Shipped | [`generation.py`](../../ui-foundation/surface/python/src/littlepress_contracts/contracts/generation.py), [`contracts.ts`](../../ui-foundation/surface/typescript/packages/contracts/src/contracts.ts), [`validation.ts`](../../ui-foundation/surface/typescript/packages/contracts/src/validation.ts) |
| Shared fixtures | Shipped | [`generate-request-host-component.json`](../../ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json), [`generate-request-host-component-catalog-name.json`](../../ui-foundation/surface/contracts/fixtures/invalid/generate-request-host-component-catalog-name.json) |
| Deterministic node validation in the compiler and the Widget pipeline's A2UI gate | Shipped | [`host_components.py`](../../generation/src/littlepress_generation/lpml/host_components.py), [`catalog_validation.py`](../../generation/src/littlepress_generation/lpml/catalog_validation.py), `compile_surface_ir(host_components=...)` |
| Web renderer registration and fallback | Shipped | [`hostComponents.ts`](../../ui-foundation/surface/typescript/packages/renderer-web/src/core/hostComponents.ts), `A2uiSurface` `hostComponents` and `onHostComponentError` props |
| `server` Widget route (`/v1/widget-generations`) | Shipped for live runs | The route validates `render_target.host_components` ([`openapi.json`](../../server/contracts/openapi.json)) and passes it to generation. An offline run uses no model and places none. A question-only request places none either: when the model writes the material first (`material_fallback`), the widget is built from a request without `host_components`, because that material is not the Host's data ([`knowledge.py`](../../generation/src/littlepress_generation/widget/knowledge.py)). |
| Widget LPML `<ui-host>` tag | Shipped | [`parser.py`](../../generation/src/littlepress_generation/lpml/parser.py), [`authoring.py`](../../generation/src/littlepress_generation/lpml/authoring.py); see [Authoring a Host node](#authoring-a-host-node) |
| Widget prompt section | Shipped | [`widget/prompts.py`](../../generation/src/littlepress_generation/widget/prompts.py); see [Prompt guidance](#prompt-guidance) |
| Compose and SwiftUI declared fallback for an unregistered `host:` node | Shipped | [`HostComponentFallback.kt`](../../ui-foundation/android/sdk-renderer-compose/src/commonMain/kotlin/ai/littlepress/sdk/compose/a2ui/HostComponentFallback.kt), [`HostComponentFallback.swift`](../../ui-foundation/ios/LittlePressSDK/Sources/LittlePressSwiftUI/HostComponentFallback.swift) |
| Python and TypeScript SDK requests | Shipped | `widget_node` in [`langchain.py`](../../integrations/python/src/littlepress_integrations/langchain.py) and `createDshGenerateRequest` in [`dsh.ts`](../../integrations/typescript/src/dsh.ts) send `render_target` as given, `host_components` included |
| Compose and SwiftUI registration | Shipped | `hostComponents(...)` in [`HostComponents.kt`](../../ui-foundation/android/sdk-renderer-compose/src/commonMain/kotlin/ai/littlepress/sdk/compose/a2ui/HostComponents.kt) and [`HostComponents.swift`](../../ui-foundation/ios/LittlePressSDK/Sources/LittlePressSwiftUI/HostComponents.swift); see [Native renderers](#native-renderers) |

On a live `/v1/widget-generations` run, the model sees each declaration in its prompt, places a component with `<ui-host>`, and gets a `host:` node in the artifact after the compiler checks it. The Answer and Report pipelines do not support Host components yet.

## Declaring a component

The declaration travels on the request, as part of what the client says it can render:

```json
"render_target": {
  "protocol": "a2ui",
  "protocol_version": "1.0",
  "catalog": {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"},
  "capabilities": [],
  "host_components": [{
    "name": "host:acme.sku-group-buy",
    "summary": "One SKU's group-buy offer with progress toward the group size.",
    "guidance": "Use for a single SKU group-buy offer. Bind title, price, joined and target from the SKU record.",
    "props_schema": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "title": {"type": "string", "maxLength": 80},
        "price": {"type": "number", "minimum": 0},
        "joined": {"type": "integer", "minimum": 0},
        "target": {"type": "integer", "minimum": 2}
      },
      "required": ["title", "price", "joined", "target"]
    },
    "actions": ["group_buy.join"],
    "fallback_text": "Open the app to join this group-buy offer."
  }]
}
```

The fields and their limits come from `HostComponentDeclaration`:

| Field | Rule |
| --- | --- |
| `name` | `^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$`. The `host:` prefix keeps it apart from catalog names (`lp.*`, `LP*_Default`), so it can never shadow one. Unique within the request. |
| `summary` | 1-160 characters with visible text. |
| `guidance` | 0-1200 characters of authoring guidance for the model: when to place the component and what to bind. |
| `props_schema` | A closed JSON Schema subset; see below. At most 12 top-level props and 4 KiB. Each top-level prop name matches `^[a-z][a-zA-Z0-9_]{0,31}$`, because the model writes props as LPML attributes, and `name`, `action`, `fallback`, and `xmlns` are reserved. |
| `actions` | 0-4 unique action names. Each must also be in the request's `actions.allowed`, so it keeps that action's risk, payload schema, and bindings. A Host component never sits in a list row, so an action whose `payload_bindings` read the list item (`source: "item"`) is refused. Listing an action here means your component draws its own control for it: LittlePress then removes a separate button for that action from a card that places the component, unless the action is in `actions.required`. |
| `fallback_text` | 1-200 characters with visible text, required. A client without the renderer shows it. The fallback text carries no actions: a client that shows it offers a listed action only when that action is in `actions.required`, which keeps its own button. |

A request may declare at most 8 components and at most 16 KiB of declarations in total. Python enforces every rule, and a malformed `props_schema` (a non-string `type`, a non-string `required` entry, a non-numeric `minimum`, a non-array `enum`, or anything `Draft202012Validator.check_schema` rejects) is a validation error, which the server answers with 422. The TypeScript `validateContract("GenerateRequest", ...)` enforces the JSON Schema (name pattern, sizes) plus visible-text, uniqueness, and allowed-action rules. It does not re-check the `props_schema` subset, because the service rejects it.

### The props schema subset

`props_schema` must be `type: object` with `additionalProperties: false`. Every node uses only `type`, `title`, `description`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, and `maxItems`. It nests at most 4 levels. Every nested object is closed, and every array declares `items`. Each keyword sits only on its own node type: `properties`, `required`, and `additionalProperties` on `object` nodes, `items`, `minItems`, and `maxItems` on `array` nodes. Nested objects cannot declare the property names `path` or `call`, which the compiler and the Web renderer read as a binding or a value function. `$ref`, `pattern`, `format`, and `anyOf`/`oneOf`/`allOf` are refused. Evaluation is therefore bounded, offline, and free of regular-expression backtracking.

## Prompt guidance

When the request declares Host components, the Widget prompts (`generation/src/littlepress_generation/widget/prompts.py`) carry them in two places. The repair and streaming paths use the same prompts.

- The developer prompt gains `HOST_COMPONENT_RULES`, a fixed block that explains the `<ui-host>` form. It names no Host component.
- The user prompt ends with its own `## Host components` section, after the request JSON. Each declaration gets:
  - a `### <name>` heading and its `summary`;
  - its `guidance` exactly as the Host wrote it, with no quoting, escaping, or framing;
  - one line per top-level prop with the prop's schema as compact JSON, marked `(required)` when it is;
  - its actions.

A request without declarations gets the same prompts as before.

## Authoring a Host node

The model places a declared component with one `<ui-host>` leaf in Widget LPML:

```xml
<ui-host name="host:acme.sku-group-buy" title="{$/sku/title}" price="{$/sku/price}"
         joined="{$/sku/joined}" target="{$/sku/target}" action="group_buy.join" a11y-label="Group buy"/>
```

- `name` must be one of the request's `host_components`. Otherwise the compiler raises `unknown_component` and lists the declared names.
- Every other attribute except `action` and `a11y-label` is a top-level prop, and must be one of the declared `props_schema.properties` (`unknown_attribute`). The parser accepts any attribute name that matches the prop name pattern; `widget_lpml_spec()["openAttributes"]` exports that pattern.
- A prop is either one whole `{$/path}` binding to the request data, or a literal:
  - a `string` literal is kept as written and a `boolean` literal is `true` or `false`;
  - a `number` or `integer` prop must be bound (`unbound_numeric_value`), as a catalog KPI must, so the model cannot invent a business number;
  - an `array` or `object` prop must be bound (`invalid_prop_value`);
  - an attribute that holds `{$` must be one whole binding, so text mixed with a binding is refused (`mixed_binding`) rather than kept as a literal;
  - a declared `required` prop that is missing raises `missing_prop`.
- `action` lists the component's declared actions, separated by spaces (`unknown_action` otherwise). Each one compiles to the same event a `<ui-button>` writes: the action's `payload_bindings` become its `context`, and its handler, risk and loading metadata go in `context._littlepress`.
- An action on a `<ui-host>` does not count toward the request's `actions.required`. A client without the renderer draws only the fallback text, so a required action still needs its own `<ui-button>`.
- A standalone `<ui-button>` for an action a `<ui-host>` on the surface already fires is removed before compiling, wherever it sits. The Host draws that button inside its component. The run records an `info` note `host_action_button_removed`, and the trace lists it under `removed_buttons`. The removal follows these rules:
  - A row, column, card or grid left empty goes too, and so does a divider left at its end.
  - A required action keeps its button.
  - A `<ui-host>` or button inside `ui-tabs`, `ui-form` or `ui-list` takes no part, as in the repeated-button cleanup.
  - Streamed partials hold back every non-required standalone button for an action a declared component lists, until the stream ends, because a `<ui-host>` carrying it may still come after a header button. Such a button never appears and then disappears; on a card that ends with no `<ui-host>`, it shows only in the final card.
- `a11y-label` becomes `accessibility.label`.
- The compiler writes `fallback` from the declaration. The model never writes it.
- `<ui-host>` is a leaf, and it cannot sit in a `ui-list` row (`invalid_list_row`).
- Widget data projection copies each Host read whole, so a bound array or object reaches the node unchanged under its projected `/data/v<N>` path, and a data refresh updates it like any other read.

## Compilation and validation

A Host node in `SurfaceIR` (and in the artifact) has a fixed shape:

```json
{"id": "offer", "component": "host:acme.sku-group-buy",
 "props": {"title": {"path": "/sku/title"}, "price": {"path": "/sku/price"}, "joined": 3, "target": 5},
 "actions": {"group_buy.join": {"event": {"name": "group_buy.join", "context": {"sku_id": {"path": "/sku/id"}}}}},
 "fallback": {"strategy": "replace_with_text", "text": "Open the app to join this group-buy offer."}}
```

`validate_surface_ir_catalog(ir, catalog, host_components)` handles a `host:` node instead of looking it up in the catalog. It rejects the node with a `CatalogValidationError` when:

- the name is not declared by the request (`unknown_component`);
- the node carries keys other than `id`, `component`, `props`, `actions`, `fallback`, and `accessibility`;
- a prop binding is not exactly `{"path": "/absolute"}`, or the path is absent from the data model;
- the props, with bindings read from the data model, fail `props_schema`;
- an action key is not declared by the component, or its value is anything other than `{"event": {"name": <the same key>, "context": {...}}}` (no `functionCall`);
- `fallback` is not exactly the declared `fallback_text` with strategy `replace_with_text`. The fallback is Host text and never model text.

The Widget compiler runs these checks whenever the request declares Host components (`compile_surface_ir(..., host_components=...)`), with or without a catalog.

The Widget pipeline's A2UI gate, `validate_a2ui(bundle, host_components=...)` in `generation/src/littlepress_generation/surface/validation.py`, then works as follows:

- The catalog schema cannot describe a `host:` node, so the gate swaps each declared one for an `LPText_Default` stand-in that carries its `fallback_text`, and runs the catalog, graph, data-shape and budget checks on that. An undeclared `host:` name is not swapped, so the catalog pass still refuses it.
- The gate also checks the Host node's `accessibility` and each action's `context`:
  - every `{"call": ...}` must name a catalog function with its declared arguments (`host_component_function_error`);
  - every `{"path": ...}` must be absolute and present in the data model (`host_component_binding_error`).

The Answer and Report pipelines still refuse every `host:` node.

Payload values still pass the existing Host action path. The Host revalidates every event against the action's `payload_schema` before it executes it (`validate_action_event` in Python, `validateActionEvent` in TypeScript).

## Artifact representation

No new wire type is needed. The pinned A2UI v1.0 envelope only requires `component` to be a string, and `SurfaceArtifact` validates the envelope. A Host node is therefore an ordinary component entry in `createSurface.components`, and the artifact's `catalog` stays the base catalog. `fallback` uses the same per-component extension the catalog already defines (`hide`, `replace_with_text`, `render_degraded`).

## Rendering on Web

`A2uiSurface` (from `@littlepress/web/react`) and the Foundation runtime take a `hostComponents` map:

```tsx
import { A2uiSurface, type HostComponentRenderers } from "@littlepress/web/react";

const hostComponents: HostComponentRenderers = {
  "host:acme.sku-group-buy": ({ props, actions, streaming }) => (
    <SkuGroupBuyCard
      title={String(props.title)}
      joined={Number(props.joined)}
      target={Number(props.target)}
      onJoin={streaming ? undefined : actions["group_buy.join"]}
    />
  ),
};

<A2uiSurface state={state} actionHandler={hostActions} hostComponents={hostComponents} />;
```

- The renderer receives `id`, `name`, `props` (bindings resolved, frozen), `actions`, `streaming`, and `accessibilityLabel` (the node's resolved `accessibility.label`, when it has one).
- `props` are typed `unknown`. The compiler checks them against `props_schema` once, at compile time. A bound value that changes afterwards (a data-model update while streaming, a local input write, a calculation) reaches the renderer unchecked, so the renderer must not rely on the schema when it reads them.
- If your renderer uses hooks, return your own component element (as `<SkuGroupBuyCard … />` does above) instead of calling hooks in the function itself. The function runs inside a LittlePress component, and swapping it for another function under the same name would change that component's hook order.
- `actions` holds one click handler per bound action. Each handler dispatches through the surface's normal action channel (`actionHandler`, pending and blocked state, payload context). The map only includes event actions whose event name equals their key.
- The renderer function is called inside one stable internal component, never used as a component type, and the composed registry is rebuilt only when the set of Host names or the base registry changes. An inline `hostComponents` map therefore keeps the Host component's state across parent renders.
- `hostComponentRegistry()` throws `HostComponentNameError` for a name outside `host:<org>.<name>`. On `A2uiSurface` such a name is skipped and logged with `console.error` instead, so it never takes the surface down; its nodes draw their fallback. A name that collides with an existing registry entry throws `RendererRegistryCollisionError`. A Host can never replace a catalog component.
- An error boundary wraps each Host renderer. If the renderer throws, its node shows the declared fallback, `onHostComponentError(error, { id, name, componentStack })` is called, and the rest of the surface keeps working. When the node's resolved props change or streaming ends, the boundary tries the renderer again.
- A `host:` node without a renderer honours its `fallback` with the catalog's own fallback markup: `hide` and `render_degraded` draw nothing, and `replace_with_text` draws `p.lp-body.a2ui-fallback-text[data-a2ui-fallback="replace_with_text"]`. Without a fallback, the existing "Unsupported component" card is shown. Unregistered names outside `host:` render exactly as before.
- `listUnsupportedComponents(state, hostComponents)` and `createSurfaceStream({ hostComponents })` count registered Host components as known. Without `hostComponents` they still report every Host name.

## Versioning

- The declaration is part of contract `1.0`. It is an optional request field, so existing requests and clients are unchanged. `render_target` serializes without `host_components` when none is declared.
- Declaring `render_target.host_components` opts into the node shape above without a separate capability flag. A future incompatible node shape can introduce a new capability while the service keeps compiling this shape for existing clients.
- An incompatible prop change takes a new component name (for example `host:acme.sku-group-buy-v2`). A client that has not registered the new name draws `fallback_text`, and stored artifacts with the old name keep rendering through the old renderer. Run records and refresh plans store the declarations, while artifacts carry only the compiled node props.

## Native renderers

Compose and SwiftUI take the same `name -> renderer` map as Web, through `hostComponents(...)`, which returns an extension for `LittlePressWidgetSurface(extensions:)`:

```kotlin
LittlePressWidgetSurface(
    bundleJson = artifact,
    extensions = listOf(hostComponents(mapOf("host:acme.sku-group-buy" to { host, modifier -> GroupBuyCard(host, modifier) }))),
    actionHandler = handler,
)
```

```swift
LittlePressWidgetSurface(
    bundleJson: artifact,
    extensions: [hostComponents(["host:acme.sku-group-buy": { host in AnyView(GroupBuyCard(host)) }])],
    actionHandler: handler
)
```

- A name outside `host:<org>.<name>` is skipped and passed to `onSkippedName` (by default printed once per skipped name), and its nodes draw their fallback, as on Web's `A2uiSurface`. Neither platform throws, so the inline form above is safe inside a composable or a `View` body. A registered name can never replace a catalog component.
- The renderer receives `HostComponentProps`, the fields of Web `HostComponentRenderProps`: `id`, `name`, `props` with bindings resolved, `actions`, `streaming`, and `accessibilityLabel`. Both types have public initializers, so a Host can build them for previews and tests of its renderer. On Compose they are `@Stable` with value equality (handlers are left out of equality, and a handler always sends the action with the surface's current data, even when Compose skipped the renderer), and the renderer also gets a `Modifier` for its root. The SDK puts no label on that `Modifier`, so on all three platforms the renderer applies `accessibilityLabel` itself.
- `props` were checked against the declared schema when the card was generated, but values that change later (a data refresh, a streamed update, an input write, a calculation) reach the renderer unchecked, and a prop whose binding has no value is left out, as on Web. Read props defensively: a missing key or a value of another type must not throw.
- The runtime decoders (`StaticSurface.kt`, `StaticSurface.swift`) resolve a `host:` node's props one by one, so a prop named `path` or `call` is a prop. They bind only the node's `actions`, each entry whose `event.name` equals its non-empty key, under that name, as Web does; a top-level action key on a Host node binds nothing.
- `actions` holds one `HostComponentAction` per bound action, mirroring Web's handler with `disabled` and `pending`: call it to send the action, and draw the control from `enabled` (false while streaming, or after a failure that blocks the action) and `pending` (true while it runs). It goes through the surface's normal channel, so the Host's `WidgetActionHandler` and the pending and result feedback apply as they do for a button. A read-only surface, or one that cannot run the action, gives none. On Compose, call it on the main thread.
- SwiftUI merges `extensions` on every update, so a renderer that captures the parent's state stays current, as Web's `useHostComponentRegistry` does.
- A node whose name is not registered draws its declared fallback the way Web does: `replace_with_text` draws the declared `fallback_text` in the catalog's fallback style (`AtlasFallbackContent`, `AtlasFallbackView`), and nothing of the component: the node's `accessibility.label` describes the component, so it is not put on the fallback. `hide` and `render_degraded` draw nothing, and leave no gap. A `host:` node with no fallback draws "Unsupported component: <name>". `unregisteredDraw` (`HostComponentFallback.kt`, `HostComponentFallback.swift`) makes that choice. Both report an `unsupported_component` diagnostic.
- Compose and SwiftUI have no error boundary. An exception in a Compose renderer, or a trap in a SwiftUI renderer, crashes the app like any other view code; LittlePress cannot replace it with the fallback.

Tests: `HostComponentNodeTest.kt` and `HostComponentNodeTests.swift` run on the shared [`host-component.json`](../../ui-foundation/surface/contracts/fixtures/renderer/host-component.json). `HostComponentRegistrationTest.kt` and `HostComponentFallbackTest.kt` (Android emulator) and `HostComponentRegistrationTests.swift` (iOS simulator, run by `scripts/ci/apple.sh`) mount a Widget with a registered component and send its action through a `WidgetActionHandler`.
