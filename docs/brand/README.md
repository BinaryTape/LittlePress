# LittlePress Brand and Visual Identity (VI)

The LittlePress identity combines a monochrome folded-ribbon mark (connected pages formed through folds and negative space) with the mixed-case `LittlePress` wordmark. All geometric source files, exports, and distributed application assets live under `docs/brand/`, generated from the single source `docs/brand/vi/logo.svg`.

![VI overview](vi/exports/overview.png)

## Asset selection

Both the mark and wordmark are stored as outlined SVG paths in [docs/brand/vi/logo.svg](vi/logo.svg) so rendering never depends on installed fonts. Reuse these exports across web, docs, and mobile apps rather than redrawing the logo inline.

| Context | Asset | Notes |
| --- | --- | --- |
| Website, README, doc covers | [vi/logo.svg](vi/logo.svg) | Preserve lockup spacing and proportions; root README switches automatically with `<picture>` |
| App navigation bar | [vi/exports/logo-centered.svg](vi/exports/logo-centered.svg) | Vertically centered lockup matching the standard geometry |
| Avatars and standalone mark | [logo.svg](logo.svg), [logo-512.png](logo-512.png), [logo-1024.png](logo-1024.png), [vi/exports/mark.svg](vi/exports/mark.svg) | Mark only, no wordmark |
| Browser tab icon | [vi/favicon.svg](vi/favicon.svg) | Adapts automatically to light and dark browser themes |
| Dark backgrounds | [vi/exports/logo-white.svg](vi/exports/logo-white.svg), [vi/exports/mark-white.svg](vi/exports/mark-white.svg) | Do not add drop shadows or outlines |
| GitHub social preview | [github-social-preview.png](github-social-preview.png) (1280 x 640), [github-social-preview.svg](github-social-preview.svg) | Outlined paths; upload under repository **Settings > General > Social preview** ([GitHub docs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)) |

## Visual guidelines

- Standard lockup viewBox: `0 0 1060 260`. Standalone mark viewBox: `-12 0 260 260`.
- Colors: `#111111` on light surfaces, `#FFFFFF` on dark surfaces, or inherited text color via SVG mask.
- Keep clear space around the lockup equal to at least one-quarter of the mark height. Do not stretch the mark, re-typeset the wordmark, or adjust letter spacing.
- Typical navigation sizing is 132 px wide (~32 px mark height). Check 16 px and 32 px favicon exports to ensure fold gaps stay legible.
- When the logo links home, give the link an accessible name (`LittlePress home`), hide the inner graphic from assistive technology, and separate visual logo dimensions from the link's tap target. Standalone images use `alt="LittlePress"`.

## Generation and distribution

`docs/brand/vi/logo.svg` contains named `mark` and `wordmark` groups and is the single source of truth. Run the VI export script first, then distribute generated copies into local app static directories (`atlas/catalog/assets/`, `playground/web/public/brand/`, `website/public/brand/`) and mobile demo app resources. Hash manifests record source and output SHA-256 digests; do not hand-edit generated copies.

```bash
# Requires uv-managed Python 3.13 and rsvg-convert (librsvg).
uv run --no-project --python 3.13 python scripts/brand/generate-vi-assets.py
uv run --no-project --python 3.13 python scripts/brand/generate-brand-assets.py

# Verify both stages.
uv run --no-project --python 3.13 python scripts/brand/generate-vi-assets.py --check
uv run --no-project --python 3.13 python scripts/brand/generate-brand-assets.py --check
```

## Mobile launcher icons

Android and iOS demo app launcher icons are generated from the same source: iOS AppIcon uses an opaque white background, while Android adaptive foreground preserves transparency and safe crop margins. Rebuild the native app after regenerating assets to update device icons.
