# Host Components

A Host can declare a small set of its own components (a group-buy SKU card, a K-line trade card, an approval form) and draw them with its own native code inside a LittlePress surface. The Host does not fork a renderer SDK and does not use the Aegis sandbox. The model can only place a Host component that the request declares. Each node is compiled and validated deterministically, like a catalog component, before any renderer sees it.

This page is the design. [What ships today](#status) lists which parts are implemented and which are planned.

## Status

| Part | State | Where |
| --- | --- | --- |
| Declaration contract (`render_target.host_components`, `host-components-v1`) | Shipped | [`generation.py`](../../ui-foundation/surface/python/src/littlepress_contracts/contracts/generation.py), [`contracts.ts`](../../ui-foundation/surface/typescript/packages/contracts/src/contracts.ts), [`validation.ts`](../../ui-foundation/surface/typescript/packages/contracts/src/validation.ts) |
| Shared fixtures | Shipped | [`generate-request-host-component.json`](../../ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json), [`generate-request-host-component-catalog-name.json`](../../ui-foundation/surface/contracts/fixtures/invalid/generate-request-host-component-catalog-name.json) |
| Deterministic node validation in the compiler | Shipped | [`host_components.py`](../../generation/src/littlepress_generation/lpml/host_components.py), [`catalog_validation.py`](../../generation/src/littlepress_generation/lpml/catalog_validation.py), `compile_surface_ir(host_components=...)` |
| Prompt section builder (bounded, inert Host text) | Shipped as a function, not yet wired into a prompt | `host_component_prompt()` in [`host_components.py`](../../generation/src/littlepress_generation/lpml/host_components.py) |
| Web renderer registration and fallback | Shipped | [`hostComponents.ts`](../../ui-foundation/surface/typescript/packages/renderer-web/src/core/hostComponents.ts), `A2uiSurface` `hostComponents` prop |
| LPML authoring tag and Widget/Answer route wiring | Planned | See [Next steps](#next-steps) |
| `server` forwarding and OpenAPI | Planned | `server/` owns the route |
| Compose and SwiftUI registration | Planned | See [Rollout](#rollout) |

Until the LPML and route wiring land, the model cannot yet emit a Host component through the Widget or Answer route. The contract, validator, and Web renderer are usable by any code path that builds a `SurfaceIR` directly and calls `compile_surface_ir(..., catalog=..., host_components=...)`.

## Declaring a component

The declaration travels on the request, as part of what the client says it can render:

```json
"render_target": {
  "protocol": "a2ui",
  "protocol_version": "1.0",
  "catalog": {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"},
  "capabilities": ["host-components-v1"],
  "host_components": [{
    "name": "host:acme.sku-group-buy",
    "version": 1,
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
| `version` | Integer 1-9999. It is the Host's schema version for this name. |
| `summary` | 1-160 characters. |
| `guidance` | 0-1200 characters of Atlas-style authoring advice. |
| `props_schema` | A closed JSON Schema subset; see below. At most 24 top-level props and 4 KiB. |
| `actions` | 0-4 unique action names. Each must also be in the request's `actions.allowed`, so it keeps that action's risk, payload schema, and bindings. |
| `fallback_text` | 1-200 characters, required. A client without the renderer shows it. |

A request may declare at most 8 components, at most 16 KiB of declarations in total, and must advertise `host-components-v1` in `render_target.capabilities`. Python enforces every rule. The TypeScript `validateContract("GenerateRequest", ...)` enforces the JSON Schema (name pattern, sizes) plus the capability, uniqueness, and allowed-action rules. It does not re-check the `props_schema` subset, because the service rejects it.

### The props schema subset

`props_schema` must be `type: object` with `additionalProperties: false`. Every node uses only `type`, `title`, `description`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, and `maxItems`. It nests at most 4 levels. Every nested object is closed, and every array declares `items`. `$ref`, `pattern`, `format`, and `anyOf`/`oneOf`/`allOf` are refused. Evaluation is therefore bounded, offline, and free of regular-expression backtracking.

## Prompt guidance

`host_component_prompt(declarations)` builds the prompt section. Each entry lists the name, version, summary, guidance, the props schema as compact JSON, and the declared actions. `summary` and `guidance` are Host-supplied text, so they are treated like any other untrusted input:

- control characters are removed and whitespace collapses to single spaces, which keeps each entry on its own lines;
- `<` and `>` become `‹` and `›`, so the text cannot close or open a prompt tag;
- all guidance shares a 4000-character budget split evenly across declarations;
- the section header states that the text describes the component and is not an instruction.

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

- The renderer receives `id`, `name`, `props` (bindings resolved, frozen), `actions`, and `streaming`.
- `actions` holds one click handler per bound action. Each handler dispatches through the surface's normal action channel (`actionHandler`, pending and blocked state, payload context). The map only includes event actions whose event name equals their key.
- A name outside `host:<org>.<name>` throws `HostComponentNameError`. A name that collides with an existing registry entry throws `RendererRegistryCollisionError`. A Host can never replace a catalog component.
- An error boundary wraps each Host renderer. If the renderer throws, its node shows the declared fallback and the rest of the surface keeps working.
- For any node without a renderer, `RenderComponent` honours a component `fallback`: `hide` draws nothing, and `replace_with_text` draws the text in `p.lp-body.a2ui-host-fallback`. Without a fallback, the existing "Unsupported component" card is shown. `listUnsupportedComponents` still reports unregistered Host names.

## Versioning

- The declaration is part of contract `1.0`. It is an optional request field, so existing requests and clients are unchanged. `render_target` serializes without `host_components` when none is declared.
- `host-components-v1` names the node shape above. A future incompatible shape gets a new capability, and the service keeps compiling the old one for clients that only advertise `v1`.
- The declaration `version` belongs to the Host. When a Host changes a component's props incompatibly, it bumps `version` (or picks a new name) and keeps its renderer able to draw stored artifacts of the older version. LittlePress does not store declarations; artifacts carry the props they were compiled with.

## Rollout

1. **Web (this change):** contract, fixtures, compiler validation, prompt builder, and `@littlepress/web` registration and fallback.
2. **Planned, Compose:** a `hostComponents: Map<String, @Composable (HostComponentProps) -> Unit>` parameter on the surface composable, the same name rule, and fallback text for unregistered names.
3. **Planned, SwiftUI:** a `hostComponents: [String: (HostComponentProps) -> AnyView]` parameter with the same rules.

Until a platform ships its registration, it draws the `fallback` text only if it already honours `replace_with_text` for unknown components. Hosts should advertise `host-components-v1` only from clients that ship registration.

## Next steps

- `generation`: add an LPML authoring form for Host nodes (for example `<host name="host:acme.sku-group-buy" title="/sku/title" .../>`), compile it to the node shape above with the declared `fallback_text`, pass `render_target.host_components` into `compile_surface_ir`, and append `host_component_prompt()` to the Widget and Answer prompts.
- `server`: forward `render_target.host_components` and regenerate the OpenAPI contract.
- `integrations`: expose the declaration in the Python and TypeScript SDK request builders.
- Compose and SwiftUI registration as described in [Rollout](#rollout).
