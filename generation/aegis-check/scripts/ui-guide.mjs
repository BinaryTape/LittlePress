// Regenerates the part of the authoring guide that lists what a program may use, from the
// catalog of the built `aegis-quickjs-ui` runtime. `--check` fails when the guide is stale.
import fs from 'node:fs';
import { UI_CATALOG } from '@littlepress/aegis/trial';

const file = new URL('../src/aegis-ui/authoring-guide.md', import.meta.url);
const code = names => names.map(name => `\`${name}\``).join(', ');
const handler = name => `on${name === 'dblclick' ? 'DoubleClick' : name.replace(/^(pointer|mouse|touch|key)?(.)/, (_all, prefix, letter) => (prefix ? prefix[0].toUpperCase() + prefix.slice(1) : '') + letter.toUpperCase())}`;
const block = `<!-- catalog:start -->
### Tags

HTML: ${code(UI_CATALOG.htmlTags)}.

\`input\` types: ${code(UI_CATALOG.inputTypes)}.

SVG: ${code(UI_CATALOG.svgTags)}.

Not available, and replaced by an empty container: ${code(UI_CATALOG.inertTags)}.

### Events

On elements: ${code(UI_CATALOG.events.map(handler))}.

With \`window.addEventListener\` or \`document.addEventListener\`: ${code(UI_CATALOG.globalEvents)}.

### Canvas 2D

Methods: ${code(UI_CATALOG.canvasMethods)}, plus \`createLinearGradient\`, \`createRadialGradient\`, \`createConicGradient\`, \`measureText\` and \`Path2D\`.

Properties: ${code(UI_CATALOG.canvasProperties)}.

Not available: \`drawImage\`, \`getImageData\`, \`putImageData\`, \`createPattern\`, \`isPointInPath\`, \`getTransform\`.
<!-- catalog:end -->`;
const current = fs.readFileSync(file, 'utf8');
const pattern = /<!-- catalog:start -->[\s\S]*<!-- catalog:end -->/;
if (!pattern.test(current)) throw new Error('The guide has no catalog block.');
const next = current.replace(pattern, () => block);
// What only a Host with scene scripts offers is described in a guide of its own, which takes the place of the 3D section.
const described = next + fs.readFileSync(new URL('../src/aegis-ui/three-scene-guide.md', import.meta.url), 'utf8');
const missing = [...UI_CATALOG.components, ...UI_CATALOG.sceneComponents].filter(name => !new RegExp(`\`${name}\``).test(described));
if (missing.length) throw new Error(`The guide does not describe these components: ${missing.join(', ')}`);
if (process.argv.includes('--check')) {
  if (next !== current) { console.error('The authoring guide is stale. Run: node scripts/ui-guide.mjs'); process.exit(1); }
} else if (next !== current) fs.writeFileSync(file, next);
