import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import { bundleGuest } from '../scripts/ui-bundle.mjs';
import { compileExample } from '../scripts/build-ui.mjs';
import { createUiSession } from '../src/ui/session.js';
import { boardStylesheet, stylesheet } from '../src/ui/styles.js';
import { appearanceProblem, checkedAppearance, largeTextEnvironment, PALETTES } from '../src/ui/appearance.js';
import { trialRun } from '../dist/trial.js';

const before = theme => fs.readFileSync(new URL(`./fixtures/stylesheet-${theme}-before-appearance.css`, import.meta.url), 'utf8');
const appearance = {
  color: { ...PALETTES.dark, bg: '#101010', accent: '#ffb000', accentText: '#101010' },
  text: { body: 20, title: 26, heading: 22, caption: 16.5 },
  boldText: true, minTouchTarget: 48, controlHeight: 44,
  radius: { control: 4, card: 20, pill: 6 },
  space: { gap: 16, cardPadding: 18, cardGap: 8 },
};

/** The stylesheet with every new size variable written out as its value, and their declarations removed. */
function inlined(css) {
  const root = /^\n:root\{([^}]*)\}/.exec(css)[1];
  const added = Object.fromEntries(root.split(';').map(item => item.split(':')).filter(([name]) => /^--lp-(text|radius|space|min|control|weight)-/.test(name)));
  let out = css.replace(/--lp-(?:text|radius|space|min|control|weight)-[a-z-]+:[^;]*;/g, '');
  for (const [name, value] of Object.entries(added)) out = out.replaceAll(`var(${name})`, value);
  return out;
}

test('without an appearance the stylesheet is the one before appearances, with each value moved into a variable', () => {
  for (const theme of ['light', 'dark']) {
    const css = stylesheet(theme === 'dark');
    assert.equal(inlined(css), before(theme));
    assert.equal(css, stylesheet(theme === 'dark', null));
    // Every size the rules use comes from a variable, so a Host appearance reaches all of them.
    assert.doesNotMatch(css.replace(/^\n:root\{[^}]*\}/, ''), /border-radius:(8|12)px|min-height:40px|gap:(10|12)px|padding:1[24]px|font-weight:6[05]0/);
  }
});

test('a Host appearance sets every variable, and bold text makes the stylesheet\'s weights heavier', () => {
  const css = stylesheet(true, appearance);
  for (const part of ['--lp-bg:#101010', '--lp-accent:#ffb000', '--lp-text-body:20px', '--lp-text-title:26px', '--lp-text-heading:22px', '--lp-text-caption:16.5px',
    '--lp-radius-control:4px', '--lp-radius-card:20px', '--lp-radius-pill:6px', '--lp-space-gap:16px', '--lp-space-card-padding:18px', '--lp-space-card-gap:8px',
    '--lp-min-touch:48px', '--lp-control-height:44px', '--lp-control-min-height:48px', '--lp-weight-semibold:800', '--lp-weight-bold:800', 'color-scheme:dark', 'html,body{font-weight:700}']) {
    assert.ok(css.includes(part), part);
  }
  const regular = stylesheet(false, { ...appearance, boldText: false, controlHeight: 52 });
  assert.ok(regular.includes('--lp-control-min-height:52px') && regular.includes('--lp-weight-semibold:600') && regular.includes('--lp-weight-bold:650'));
  assert.ok(!regular.includes('html,body{font-weight:700}'));
});

test('a board keeps the Host\'s accent, sizes and corners, and has its own colours for lying over a scene', () => {
  assert.ok(boardStylesheet(null).includes('--lp-accent:#35c4ff')); assert.doesNotMatch(boardStylesheet(appearance).split('.lp-board-light')[0], /--lp-accent:/);
  assert.doesNotMatch(boardStylesheet(null), /border-radius:(8|12)px|padding:1[24]px|font-weight:6[05]0/);
});

test('a Host accent too close to the board\'s ground gets a shade that can be read there', () => {
  const green = { ...appearance, color: { ...appearance.color, accent: '#3d5f49', accentText: '#ffffff' } }, css = boardStylesheet(green);
  const [dark, light] = css.split('.lp-board-light'), [, r, g, b] = /--lp-accent:#(..)(..)(..);/.exec(dark).map(part => parseInt(part, 16));
  assert.ok(g > r && g > b && g > 0x80, `${r} ${g} ${b}`); assert.doesNotMatch(light, /--lp-accent:/);
  assert.match(dark, /--lp-accent-text:#0b121d;/);
});

test('the built-in palettes pass the checks; a hard-to-read or malformed appearance falls back as a whole', () => {
  for (const theme of ['light', 'dark']) assert.equal(appearanceProblem(largeTextEnvironment({ theme, locale: 'en', reducedMotion: false }).appearance, theme === 'dark'), null);
  assert.equal(appearanceProblem(appearance, true), null);
  const color = changes => ({ ...appearance, color: { ...appearance.color, ...changes } });
  assert.equal(appearanceProblem(color({ text: '#303030' }), true), 'contrast:text/bg');
  assert.equal(appearanceProblem(color({ surface: '#d0d0d0' }), true), 'contrast:text/surface');
  assert.equal(appearanceProblem(color({ muted: '#404040' }), true), 'contrast:muted/bg');
  assert.equal(appearanceProblem(color({ accentText: '#ffffff' }), true), 'contrast:accentText/accent');
  // A translucent colour is judged as drawn: over the background, which is over black in a dark theme.
  assert.equal(appearanceProblem(color({ text: '#f2f6fa33' }), true), 'contrast:text/bg');
  assert.equal(appearanceProblem(color({ bg: '#ffffff00' }), true), null);
  assert.equal(appearanceProblem(color({ bg: 'white' }), true), 'invalid:/color/bg');
  assert.equal(appearanceProblem({ ...appearance, text: { ...appearance.text, body: 200 } }, true), 'invalid:/text/body');
  const environment = { theme: 'dark', locale: 'en', reducedMotion: false };
  assert.deepEqual(checkedAppearance(environment), { appearance: null, status: { status: 'built-in' } });
  assert.deepEqual(checkedAppearance({ ...environment, appearance }), { appearance, status: { status: 'host' } });
  assert.deepEqual(checkedAppearance({ ...environment, appearance: color({ text: '#303030' }) }), { appearance: null, status: { status: 'fallback', reason: 'contrast:text/bg' } });
});

test('an environment message reaches the program without a restart: lp.environment, onEnvironment and useEnvironment all see it', async () => {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const session = createUiSession(module, { guestSource: await bundleGuest() });
  const first = session.boot({
    programSource: await compileExample(`
      let heard = 0;
      lp.onEnvironment(() => { heard++; });
      function Size() { const environment = useEnvironment(); return <p>hook {environment.appearance ? environment.appearance.text.body : 'none'}</p>; }
      function App() {
        const [count, setCount] = React.useState(0);
        const appearance = lp.environment.appearance;
        return <div>
          <button onClick={() => setCount(count + 1)}>count {count}</button>
          <p>read {lp.environment.theme} {appearance ? appearance.color.bg : 'built-in'} heard {heard}</p>
          <Size />
        </div>;
      }`),
    state: { revision: 0, inputs: {} }, environment: { theme: 'light', locale: 'en', reducedMotion: false }, viewport: { width: 360, height: 640 },
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const texts = new Map(first.ops.filter(op => op[0] === 't').map(op => [op[1], op[2]]));
  const text = ops => { for (const op of ops) if (op[0] === 't' || op[0] === 'd') texts.set(op[1], op[2]); return [...texts.values()].join(''); };
  assert.match(text([]), /read light built-in heard 0/);
  const button = first.ops.find(op => op[0] === 'c' && op[2] === 'button')[1];
  assert.match(text(session.deliver({ kind: 'event', path: [button], type: 'click', data: {}, nodes: {} }).ops), /count 1/);
  const turn = session.deliver({ kind: 'environment', payload: { theme: 'dark', locale: 'en', reducedMotion: false, appearance } });
  assert.equal(turn.ok, true, JSON.stringify(turn));
  const after = text(turn.ops);
  // The component state (count 1) survived; the text read during rendering and the hook both changed.
  assert.match(after, /count 1/);
  assert.match(after, /read dark #101010 heard 1/);
  assert.match(after, /hook 20/);
  session.dispose();
});

test('the large-text environment doubles every text size and a program still runs with it', async () => {
  const environment = largeTextEnvironment({ theme: 'dark', locale: 'zh-CN', reducedMotion: true });
  assert.deepEqual(environment.appearance.text, { body: 30, title: 37.5, heading: 31.5, caption: 25.5 });
  assert.equal(environment.locale, 'zh-CN');
  const source = await compileExample(`function App() { return <p style={{ fontSize: lp.environment.appearance.text.body * 1.2 }}>Hi</p>; }`);
  assert.equal((await trialRun(source, { environment })).status, 'ok');
  // The same program fails without an appearance: the check runs it both ways to find this.
  assert.equal((await trialRun(source)).status, 'invalid');
});
