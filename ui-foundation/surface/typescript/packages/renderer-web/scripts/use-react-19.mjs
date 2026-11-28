// Loaded with `node --import` so the test run resolves `react` (and `react/*`) to the React 19
// devDependency installed under the `react-19` alias. Every importer is redirected, lucide-react
// included, so the process holds a single React copy. The peer range is ^18.3.1 || ^19.0.0 and the
// plain `node --test` run already covers React 18.
import { registerHooks } from "node:module";

process.env.LITTLEPRESS_TEST_REACT_MAJOR = "19";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react" || specifier.startsWith("react/")) {
      return nextResolve(`react-19${specifier.slice("react".length)}`, { ...context, parentURL: import.meta.url });
    }
    return nextResolve(specifier, context);
  },
});
