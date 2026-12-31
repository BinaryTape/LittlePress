# LittlePress Atlas

Atlas supplies component and icon guidance to Generation. Foundation owns
the wire catalog and the renderer implementations. Open `/atlas/` in local
Playground to see examples, props, limits, and which workflows use a component.
`./scripts/dev.sh` starts the Lab server. To run only the data server:

```bash
uv run --directory atlas/retrieval python ../catalog/serve.py 8123
```

Refresh after editing component JSON, examples, or tokens. Restart the server
after changing its code. Other modules consume exported artifacts and need
a fresh export to see source changes.

## Edit the catalog

Keep one component definition at its owning source. Add a new component file
to its owner's `sources.json` and put its stable ID into every applicable
flow index. Keep each flow's list aligned with what its compiler can emit.
`All` aggregates every registered component, including entries unused by the
compilers. Public contract changes belong in the
[Foundation catalog](../../ui-foundation/surface/contracts/catalog/), while descriptions,
examples and usage guidance belong here.

To retire a component, set `"deprecated": true` in its Foundation definition and
export again. The wire catalog then carries JSON Schema's `deprecated`, and Atlas
labels the component Deprecated. Renderers keep drawing it, so saved surfaces still
open. A generation test fails when a compiler can emit a deprecated component.

Reference examples should use real A2UI messages and their bound data.
Keep usage limits that schema cannot express, such as platform differences
and overflow behavior. Name a prop default only when the renderer actually
uses it. HTML examples are visual inspection fixtures. Use the
[component source schema](component-source.schema.json) and neighboring
component files for the rest of the record shape.

## Verify changes

From the repository root:

```bash
./atlas/scripts/export-catalog.sh
./atlas/scripts/check.sh
```

The checks reconcile source registrations, export hashes, compiler flow
membership and the Lab server. Icon matching can use a local encoder if
configured and otherwise uses the bundled keyword index. Keep the runtime
icon set and generation retrieval corpus separate so browsing assets do
not add renderer dependencies.

## Asset sources

Font subsets are for local catalog preview. Their attribution and license
live with the fonts in [OFL-1.1.txt](assets/fonts/OFL-1.1.txt). The sample
images in `assets/media/` are generated fictional scenes.

The generic phone and tablet frames and their system bars are drawn for
preview. The Android Pixel 10 Pro system bar approximates the static status
bar in [Notebookcheck's Pixel 10 Pro review](https://www.notebookcheck.net/Google-Pixel-10-Pro-Smartphone-Review-Compact-AI-monster-with-top-cameras.1129342.0.html).
Time text uses paths from the bundled Inter or Roboto subsets. The status
bar artwork stays black so the preview can invert it in dark mode. When
changing a frame, update the cutout in the preview layout as well. Device
art copied from Android Studio is attributed in the
[repository NOTICE](../../NOTICE).
