// Bundles the fixed code of the `aegis-quickjs-ui` runtime. The in-realm code is built
// first and embedded as text in the modules that evaluate it inside QuickJS.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const common = { bundle: true, write: false, minify: true, legalComments: 'inline', charset: 'utf8', absWorkingDir: root };

/** The fixed code evaluated inside QuickJS before a program. */
export async function bundleGuest() {
  const result = await build({ ...common, entryPoints: ['src/ui/guest/index.js'], format: 'iife', target: 'es2020', platform: 'neutral', mainFields: ['module', 'main'] });
  return result.outputFiles[0].text;
}

const CONTRACTS = '@littlepress/ui-foundation-contracts/aegis-ui-runtime';

/**
 * The display runs in the same page as the bootstrap, which already carries the contract
 * parsers (most of either file). The display takes the bootstrap's copy from
 * `globalThis.__littlepressContracts` instead of bundling a second one.
 */
async function sharedContracts() {
  const names = Object.keys(await import(CONTRACTS)).sort();
  return {
    name: 'lp-shared-contracts',
    setup(builder) {
      builder.onResolve({ filter: /^@littlepress\/ui-foundation-contracts\/aegis-ui-runtime$/ }, args => ({ path: args.path, namespace: 'lp-shared-contracts' }));
      builder.onLoad({ filter: /.*/, namespace: 'lp-shared-contracts' }, () => ({
        loader: 'js',
        contents: [
          'const shared = globalThis.__littlepressContracts;',
          "if (!shared) throw new Error('contracts_unavailable');",
          `export const { ${names.join(', ')} } = shared;`,
        ].join('\n'),
      }));
    },
  };
}

/**
 * A browser script (`worker`, `display`, `bootstrap`) of the runtime. The bootstrap is built
 * after the display and carries the display's Subresource Integrity hash (`displayIntegrity`).
 */
export async function bundleBrowser(entry, guest, { displayIntegrity } = {}) {
  if (entry === 'bootstrap' && !displayIntegrity) throw new Error('The bootstrap needs the display integrity hash');
  const define = { __LP_UI_GUEST_SOURCE__: JSON.stringify(guest) };
  if (entry === 'bootstrap') define.__LP_DISPLAY_INTEGRITY__ = JSON.stringify(displayIntegrity);
  const plugins = entry === 'display' ? [await sharedContracts()] : [];
  const result = await build({ ...common, entryPoints: [`src/ui/${entry}.js`], format: 'iife', target: 'es2020', platform: 'browser', define, plugins });
  return result.outputFiles[0].text;
}

/** An on-demand module of the display, such as the 3D scene module with its pinned three.js. */
export async function bundleModule(entry) {
  const result = await build({ ...common, entryPoints: [`src/ui/${entry}.js`], format: 'iife', target: 'es2020', platform: 'browser' });
  return result.outputFiles[0].text;
}

/** The page-free trial runner used by the service-side checker. */
export async function bundleTrial(guest) {
  const result = await build({ ...common, entryPoints: ['src/ui/trial.js'], format: 'esm', target: 'node22', platform: 'node', define: { __LP_UI_GUEST_SOURCE__: JSON.stringify(guest) } });
  return result.outputFiles[0].text;
}
