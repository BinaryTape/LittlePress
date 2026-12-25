# LittlePress UI Foundation

Define and render a validated UI card as one JSON artifact that Web, Compose, and
SwiftUI renderers read through the same data contract. Layout and native controls
can differ by platform, while all three renderers support the 68 public Atlas
components and follow the same visual contract.

Foundation is the shared contract and renderer layer:

- a **typed contract** between your agent harness and the renderer
  (`GenerateRequest` in, a pinned [A2UI](https://github.com/google/A2UI) v1.0
  `SurfaceArtifact` out), with JSON Schema and shared fixtures;
- the **LittlePress component catalog**: 68 public component definitions
  (71 source entries including 3 layout containers), the 42-primitive base view,
  the pinned runtime icon set, and five style packs;
- **contract types and validation** for requests, events, artifacts,
  `AuthoringDocument`, and `SurfaceIR`; this package validates those wire types
  but does not parse or compile LPML;
- a **complete Web renderer** (`@littlepress/web`, React) for all 68
  public components, Host appearance and style packs, and Host action callbacks.
  A Host can also register native renderers for components it declares itself
  (`host:<org>.<name>`); see [Host components](../../docs/architecture/host-components.md).
  Compose and SwiftUI registration is planned.

Nothing here reads an API key, picks a model vendor, or calls a LittlePress
service. Generation runs in the LittlePress service; a Host renders the returned
artifact and sends registered actions back to its own backend.

## Validate a program asset before execution

Check an `AegisArtifact` against the Host's installed runtime and action
allowlists before loading its source. See the
[Aegis integration guide](../../playground/web/content/docs/en/foundation/aegis.mdx)
and [Host architecture](../../docs/architecture/surface-pipeline.md#admission-and-isolation).

## Render an artifact

The Host receives a validated `SurfaceArtifact` from the LittlePress service.
Use the public renderer entries to read and render it:

```ts
import { readA2uiSurfaceState } from "@littlepress/web";
import { A2uiSurface } from "@littlepress/web/react";
import "@littlepress/web/styles.css";

// The Host implements authorization, execution and explicit result mapping.
<A2uiSurface state={readA2uiSurfaceState(artifact)} actionHandler={hostActions} />
```

A whole answer that streams arrives as one snapshot and then `SurfaceUpdate`s.
Keep it with `createSurfaceStream()` and draw it with `<A2uiSurface stream={stream} />`;
Compose and SwiftUI have `LittlePressSurfaceStream` with the same rules. See
[LP-MDX](../../playground/web/content/docs/en/answer/index.mdx).

See [Handling Actions](../../playground/web/content/docs/en/widget/handling-actions.mdx)
for frontend outcomes, row identity, and backend action validation. The
[Compose](../android/README.md) and [SwiftUI](../ios/README.md)
SDKs render the same artifact.

## Generation boundary

```text
question + answer/data + allowed actions ──GenerateRequest──▶ LittlePress service
  ──validated SurfaceArtifact──▶ renderer ──registered Action──▶ Host
```

The service owns model calls, Widget LPML parsing, deterministic compilation,
projection, and repair. Foundation keeps the language-neutral contract types and
validators used on both sides of that boundary. A renderer accepts only pinned
A2UI messages and catalog components; it never executes model text.

Bindings read from the artifact's data model. Repeated rows can use
[item-relative paths](#item-relative-bindings). A chip or icon can resolve its
`tone` from data. Unknown tone values draw as `default`; a chip without
`leadingIcon` chooses its default icon from the resolved tone. Actions can name
only capabilities the Host allowed. The renderer emits an action, and the Host
validates, authorizes, and executes it.

## Packages

All packages use the release version in [VERSION](../../VERSION).

| Package | What it gives you |
|---|---|
| `@littlepress/contracts` | Contract types, JSON Schema validation, `Generator` interface, base catalog manifest, and pinned protocol descriptor. `AuthoringDocument` and `SurfaceIR` remain data types; there is no LPML parser, compiler, or projection implementation. |
| `@littlepress/web` | Complete DOM-free A2UI runtime (main entry), complete React `A2uiSurface` and `LittlePressReportPage` (`/react`), flattened five-pack CSS (`/styles.css`), base and semantic icon data. |
| `@littlepress/aegis` (optional) | Web `mountAegis` entry and fixed runtime assets for an explicitly configured Host. It is installed separately from the ordinary renderer. |
| `littlepress-contracts` | Python contract models, pinned A2UI schema and catalog/icon/style data; no compiler or generator |

Import from the package entries listed above, not from private source files or
paths into this repository. The TypeScript contracts package declares
`sideEffects: false`, so bundlers can discard unused contract and validation code.

The shared JSON schema is `contracts/schema/foundation-contracts.json`
(generated from the Python models, embedded in the TypeScript validator).
`contracts/fixtures/` contains shared wire and renderer cases. These fixed
artifacts exercise client validation and rendering without generation.
The catalog source is the 71 files listed by `contracts/catalog/catalog.json`
(68 public component definitions plus 3 layout containers).
`scripts/export-catalog.py` generates the full A2UI wire catalog, the 42-component
base view, and package copies. Installed language packages reject stale copies and
do not read Atlas source files.

The Python contract owner also exports `contracts/schema/aegis-runtime.json`,
`contracts/schema/aegis-ui-runtime.json`,
the shared runtime fixtures, fixed TypeScript validators, and generated Kotlin and
Swift runtime declarations. Import the six public `parseAegis*` functions,
runtime types, and `PROGRAM_RUNTIME_LIMITS` from
`@littlepress/contracts/aegis-runtime` (and UI runtime helpers from
`@littlepress/contracts/aegis-ui-runtime`); see the
[runtime contract](../../docs/architecture/surface-pipeline.md#admission-and-isolation). To refresh the owner
outputs, run `uv run --directory ui-foundation/surface/python python ../scripts/export-contracts.py`,
then `uv run --directory ui-foundation/surface/python python ../scripts/sync-mobile-test-fixtures.py`
and `node ui-foundation/surface/typescript/packages/contracts/scripts/aegis-validator.mjs`.
Run `./scripts/release/pack-aegis-runtime.sh` to build the optional Aegis runtime tarball for
local Playground consumption. These are repository maintenance
commands; client applications consume the fixed installed artifacts.

## Requirements

Python 3.11–3.13; the wheel declares bounded compatible runtime dependencies, while
the repository lock fixes the versions used for development and validation. Use
Node 22–24 with the pinned pnpm and React 18.3 or 19 for the Web renderer. The core
libraries do not load configuration files, `.env`, or sibling source files. They
make no model or service request.

The files under `python/src/littlepress_contracts/contracts/a2ui/v1_0/` are one
atomic upstream pin (`PIN.json`), vendored byte-for-byte.

## Verify

```bash
./scripts/check.sh
```

Runs the Python and TypeScript suites, the cross-language conformance corpus,
and wheel resource and isolated import checks. The TypeScript package tests
build both packages and check the renderer against React 18 and 19 types;
the script then checks the contracts package's source and test types without
repeating those builds. The full wheel, sdist and tarball installation checks
run separately from the repository root with `./scripts/ci/check-package-isolation.sh`.

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE), and
[NOTICE](NOTICE) for third-party attributions (Lucide icon geometry, ISC with
Feather-derived icons under MIT; the A2UI schema pin, Apache-2.0, whose licence
text is in [licenses/APACHE-2.0.txt](licenses/APACHE-2.0.txt); QuickJS, Preact
and three.js in the program runtimes, MIT).

Contract schema export is a repository maintenance command and uses the locked
Pydantic version from `python/uv.lock`. Client applications validate against the
fixed JSON Schema shipped in the wheel; they do not regenerate that schema with
their own Pydantic version.

## Item-relative bindings

A template `children: {componentId, path}` on `lp.stack`, `lp.grid` or `lp.pager`
expands one component per array row. Read bindings in its subtree can be relative to the nearest enclosing
row, such as `cells/0/value`. Static children inherit their row and nested
templates switch to their own. Outside a template, or where a reused
component can also be reached from outside, use an absolute JSON Pointer.
Form writes through `valuePath` always use absolute pointers.

The catalog checks each template against every reachable row. A required
read must be present in every row. An optional read may be missing in some
rows but needs at least one value. An empty array is valid with no rows to
check. A nested template path must point to an array. Relative paths cannot
contain empty segments, `.`, or `..`. JSON Pointer escapes still apply.
Values must satisfy a literal branch of the property schema when one exists,
except that all three renderers can print finite bound numbers in text
slots. Bind-only props are checked for presence. Scope and type checks do not
change action payload validation.

Compile-time validation checks at most 20,000 distinct component-and-row
pairs. Native decoding also bounds expanded nodes, resolved JSON and text
by the input size, and rejects cycles and excessive depth. An
`updateDataModel` refresh changes repetitions in place without rerunning
compile-time validation. A missing value renders empty, with a diagnostic
on Compose and SwiftUI. The service still validates data refresh through
the projection plan. Python and TypeScript assert the same codes, paths, and
messages in the [shared template cases](contracts/catalog/template-binding-cases.json).

## Local quotation calculations

Host data and local drafts form a single snapshot for validation and
evaluation on all three platforms. Edits update the dependent amounts without
a request. Invalid or unfinished text stays editable, explains the rule at
the field, and replaces dependent results with an unavailable value. A valid
edit restores the result. Refresh preserves valid drafts and recalculates
against new prices. If an option disappears, leave the stale draft visible,
pause its dependent amounts and require a valid choice. Apply only a newer
revision of the current artifact. The Host must validate the authoritative
price, discount, permissions, and payload before committing a business action.

Use integer minor units and basis points. Calculate the total by rounding
`subtotal × discount_bps / 10000` to a minor unit with ties away from zero,
then calculate saving as subtotal minus that rounded total. The exact integer
parser rejects incomplete, non-integer, and unsafe values. Each arithmetic
step uses reduced fractions and caps absolute numerator and denominator
at `2^53 - 1`. Division by zero and overflow are typed failures. Direct display
preserves exact decimals or fractions. Currency comes from Host data.

The [calculation catalog](contracts/catalog/calculation-functions.json)
defines seven pure functions. Operands bind Host data or another calculation.
Only `divide.right` accepts the scaling literals 100 and 10,000. A Widget
can declare 64 calculations, nest calls to depth 8, and evaluate at most
1,024 calls per snapshot. Sharing a result within a snapshot does not carry
it to another revision. The compiler projects the source values and validates
them on refresh. Renderers advertise `local-calculation-v1`, and the compiler
adds that required capability when the surface uses calculations or integer
validation. Only deliver artifacts compiled for the target's advertised
capabilities. Web checks unsupported required capabilities directly.
Native renderers currently rely on the Host's selection.

Use a text field with an integer validation profile and numeric keyboard
hint so invalid drafts remain expressible. Field errors stay by the field.
Dependent stats announce unavailable while unrelated fields stay usable.
Pure calculation failures give one localized status per cause without raw
input or exception text. Web announces only changed, visible amounts after
400 ms and commits IME text once composition finishes. Native uses field
and amount indicators without the separate Web announcement or conflict
banner. The three platforms run the same
[calculation cases](contracts/fixtures/renderer/local-calculation.json) and
[edit and refresh replay](contracts/fixtures/renderer/interactive-quote.json).
See the [quotation guide](../../playground/web/content/docs/en/calculations.mdx)
for integration.
