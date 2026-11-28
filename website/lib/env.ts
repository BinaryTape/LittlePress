/**
 * The addresses written into the pages at build time. Vite replaces `import.meta.env.PUBLIC_*` in
 * the bundles (`envPrefix` in vite.config.ts); under Node's own test runner there is no
 * `import.meta.env`, so every value reads as unset there and tests pass addresses in explicitly.
 * The `PUBLIC_` prefix is the website's own: the local launcher also sets `VITE_*` for the Playground.
 */
type PublicEnv = {
  PUBLIC_LITTLEPRESS_SITE_URL?: string;
  PUBLIC_LITTLEPRESS_APP_URL?: string;
};

export const publicEnv: PublicEnv = (import.meta as { env?: PublicEnv }).env ?? {};
