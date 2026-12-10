# LittlePress Website

The public static site for `littlepress.ai`, serving English and Simplified Chinese homepages (`/en`, `/zh-Hans`) alongside the bilingual Fumadocs documentation (`/en/docs/...`, `/zh-Hans/docs/...`), built with React + Vite and prerendered to pure static HTML in `dist/`.

## Architecture & Boundaries

- **Pure static output**: `corepack pnpm build` compiles the client bundle, builds the SSR renderer, and runs `scripts/prerender.mjs` to emit every homepage and docs deep link into `dist/<path>/index.html`, plus a `_redirects` file so the host answers `/` → `/en/` and `/docs` → `/en/docs/` with an HTTP redirect (no page is written at `/` or `/docs`), `robots.txt`, and `sitemap.xml`. The site has no backend API, user accounts, or model calls.
- **Interactive showcases**: `scripts/stage-real-presets.mjs` stages 12 real compiled artifacts from `ui-foundation` into `lib/presets.generated.json` (rendered live in the browser via `@littlepress/web`) and discovers all bilingual MDX pages into `lib/doc-routes.generated.json`. The Aegis 3D Arena mounts real `aegis-quickjs-ui@2.2.0` programs from `public/aegis/` on demand (one active sandbox at a time).
- **Bilingual Fumadocs documentation**: Documentation lives under `content/docs/en/` and `content/docs/zh-Hans/`, compiled at build time by `fumadocs-mdx/vite` and `fumadocs-core` with full-text search, Shiki syntax highlighting, Copy Markdown, active TOC, and in-place locale switching.
- **SEO generation**: `site/seo.ts` generates `robots.txt` and `sitemap.xml`. When `PUBLIC_LITTLEPRESS_SITE_URL` is set, indexing is enabled; when unset (local builds), `robots.txt` disallows crawling and `sitemap.xml` stays empty.

## Local Development

Pack the Web renderer tarball from the repository root first (required on initial setup or after renderer changes):

```bash
./scripts/release/pack-renderer-web.sh
```

Then run inside `website/`:

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm dev          # Stages presets/doc routes and starts http://localhost:5176
corepack pnpm test         # Typecheck, preset validation, bilingual docs link checks, routing, and SEO tests
corepack pnpm build        # Prerenders all home and docs routes into dist/
```

Run the full site check from the repository root:

```bash
./website/scripts/check.sh
```
