// Ported from generation/tests/test_answer_lpmdx.py: popover and segmented-control.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { compilePartial } from '../dist/streaming.js';
import { ACTIONS, CATALOG, CONTROL_ACTIONS, CONTROL_DATA, DATA, noMath, noScripts, words } from './helpers.mjs';

const compile = (text, data = DATA) =>
  compilePartial(text, { final: true, format: 'lp-mdx', actions: ACTIONS, data, scripts: noScripts, typesetter: noMath });
const controls = (text, data = CONTROL_DATA) =>
  compilePartial(text, { final: true, format: 'lp-mdx', actions: CONTROL_ACTIONS, data, scripts: noScripts, typesetter: noMath });
const kinds = (compiled) => [...compiled.components.values()].map((c) => c.component);
const checked = (text, extra = {}) =>
  compileAnswer(text, { surfaceId: 'ans.test', catalogId: CATALOG, format: 'lp-mdx', scripts: noScripts, typesetter: noMath, ...extra });

test('popover compiles with button and text triggers and passes the catalog check', async () => {
  const src = `<popover placement="bottom" label="Fee breakdown" closeLabel="Dismiss">
<popover-trigger><button variant="outline" intent="ink" size="sm">View fees</button></popover-trigger>
<popover-content>
<text size="sm">Origination fee: 0.5%</text>
<text size="sm">Escrow reserve: 2 months</text>
</popover-content>
</popover>

<popover placement="top">
<popover-trigger>Details</popover-trigger>
<popover-content>
<text>Simple note</text>
</popover-content>
</popover>`;
  const compiled = await compile(src);
  assert.deepEqual(compiled.diagnostics, []);
  const first = compiled.components.get(compiled.top[0]);
  assert.equal(first.component, 'LPPopover_Default');
  assert.equal(first.placement, 'bottom');
  assert.equal(first.label, 'Fee breakdown');
  assert.equal(first.closeLabel, 'Dismiss');
  assert.equal(first.triggerVariant, 'outline');
  assert.equal(first.triggerIntent, 'ink');
  assert.equal(first.triggerSize, 'sm');
  const [trigger, content] = first.children.map((id) => compiled.components.get(id));
  assert.equal(trigger.component, 'LPRichText_Default');
  assert.equal(words(compiled, trigger.id), 'View fees');
  assert.equal(content.component, 'LPStack_Default');
  assert.equal(content.children.length, 2);

  const second = compiled.components.get(compiled.top[1]);
  assert.equal(second.placement, 'top');
  assert.ok(!('triggerVariant' in second));
  assert.equal(words(compiled, second.children[0]), 'Details');
  assert.equal(words(compiled, second.children[1]), 'Simple note');

  const bundle = await checked(src);
  assert.ok(bundle.messages[0].createSurface.components.length);
});

const BAD_POPOVERS = [
  ['<popover><popover-trigger>A</popover-trigger></popover>', 'misplaced_tag'],
  ['<popover><popover-content><text>B</text></popover-content></popover>', 'misplaced_tag'],
  ['<popover>stray<popover-trigger>A</popover-trigger><popover-content><text>B</text></popover-content></popover>', 'misplaced_tag'],
  [`<popover><popover-trigger><button action="confirm_order" payload='{"id":"A"}'>Go</button></popover-trigger>`
    + '<popover-content><text>B</text></popover-content></popover>', 'invalid_attribute'],
  ['<popover placement="diagonal"><popover-trigger>A</popover-trigger><popover-content><text>B</text></popover-content></popover>',
    'invalid_attribute'],
  ['<popover label="   "><popover-trigger>A</popover-trigger><popover-content><text>B</text></popover-content></popover>',
    'invalid_attribute'],
  ['<popover><popover-trigger>See [docs](https://example.com)</popover-trigger><popover-content><text>B</text></popover-content></popover>',
    'misplaced_tag'],
  ['<popover><popover-trigger><Link url="https://example.com">Docs</Link></popover-trigger>'
    + '<popover-content><text>B</text></popover-content></popover>', 'misplaced_tag'],
  ['<popover><popover-trigger><segmented-control><segment label="A"><text>1</text></segment>'
    + '<segment label="B"><text>2</text></segment></segmented-control></popover-trigger>'
    + '<popover-content><text>B</text></popover-content></popover>', 'misplaced_tag'],
  ['<popover-trigger>Orphan trigger</popover-trigger>', 'misplaced_tag'],
  ['<popover-content><text>Orphan content</text></popover-content>', 'misplaced_tag'],
];
for (const [snippet, code] of BAD_POPOVERS) {
  test(`invalid or misplaced popover degrades cleanly to text: ${snippet.slice(0, 60)}`, async () => {
    const compiled = await compile(snippet);
    assert.ok(compiled.diagnostics.some((d) => d.code === code), JSON.stringify(compiled.diagnostics));
    assert.ok(!kinds(compiled).includes('LPPopover_Default'));
  });
}

test('a nested popover degrades the inner one while keeping the outer', async () => {
  const compiled = await compile(
    '<popover><popover-trigger>A</popover-trigger><popover-content>'
    + '<popover><popover-trigger>Inner</popover-trigger><popover-content><text>Nested</text></popover-content></popover>'
    + '</popover-content></popover>');
  assert.ok(compiled.diagnostics.some((d) => d.code === 'misplaced_tag'));
  assert.equal(kinds(compiled).filter((k) => k === 'LPPopover_Default').length, 1);
});

test('a popover rejects controls spanning an outer form but allows a standalone form inside', async () => {
  const spanning = controls(
    '<form action="book" submitLabel="Register">\n'
    + '<popover><popover-trigger>Extra</popover-trigger><popover-content>\n'
    + '<input bind="/data/guest" name="guest" label="Guest" required/>\n'
    + '</popover-content></popover>\n</form>', { guest: '' });
  const bad = await spanning;
  assert.ok(bad.diagnostics.some((d) => d.code === 'misplaced_tag'), JSON.stringify(bad.diagnostics));
  assert.ok(!kinds(bad).includes('LPPopover_Default'));

  const ok = await controls(
    '<popover><popover-trigger>Book now</popover-trigger><popover-content>\n'
    + '<form action="book" submitLabel="Register">\n'
    + '<input bind="/data/guest" name="guest" label="Guest" required/>\n'
    + '</form>\n</popover-content></popover>', { guest: '' });
  assert.deepEqual(ok.diagnostics, []);
  assert.ok(kinds(ok).includes('LPPopover_Default'));
  assert.ok(kinds(ok).includes('LPForm_Default'));
});

test('a popover waits for its closing tag while streaming', async () => {
  const partial = await compilePartial(
    'Intro text.\n\n<popover><popover-trigger>Info</popover-trigger><popover-content><text>Still typing',
    { final: false, format: 'lp-mdx', scripts: noScripts, typesetter: noMath });
  assert.ok(!kinds(partial).includes('LPPopover_Default'));
  assert.equal(partial.top.length, 1);
});

test('segmented-control switches segment panels and passes the catalog check', async () => {
  const src = `<segmented-control default="1">
<segment label="Monthly">
<text>Pay $29 every month.</text>
</segment>
<segment label="Yearly">
<title size="sm">Save 20%</title>
<text>Pay $278 once a year.</text>
</segment>
</segmented-control>`;
  const compiled = await compile(src);
  assert.deepEqual(compiled.diagnostics, []);
  const tabs = compiled.components.get(compiled.top[0]);
  assert.equal(tabs.component, 'LPTabs_Default');
  assert.equal(tabs.variant, 'segmented');
  assert.deepEqual(tabs.labels, ['Monthly', 'Yearly']);
  assert.equal(tabs.initialIndex, 1);
  assert.equal(compiled.components.get(tabs.children[0]).component, 'LPRichText_Default');
  assert.equal(compiled.components.get(tabs.children[1]).component, 'LPStack_Default');

  const selected = await compile(`<segmented-control>
<segment label="Overview"><text>Summary</text></segment>
<segment label="Specs" selected><text>Details</text></segment>
</segmented-control>`);
  assert.deepEqual(selected.diagnostics, []);
  assert.equal(selected.components.get(selected.top[0]).initialIndex, 1);

  const bundle = await checked(src);
  assert.ok(bundle.messages[0].createSurface.components.length);
});

test('a bound segmented-control binds a data path and works inside forms', async () => {
  const compiled = await controls(`<form action="book" submitLabel="Confirm">
<segmented-control bind="/data/guest" name="guest" label="Billing">
<option value="monthly">Monthly</option>
<option value="yearly">Yearly</option>
</segmented-control>
</form>`, { guest: 'monthly' });
  assert.deepEqual(compiled.diagnostics, []);
  const form = compiled.components.get(compiled.top[0]);
  assert.equal(form.component, 'LPForm_Default');
  const choice = compiled.components.get(form.children[0]);
  assert.equal(choice.component, 'LPChoiceGroup_Default');
  assert.equal(choice.variant, 'segmented');
  assert.equal(choice.multiple, false);
  assert.equal(choice.valuePath, '/data/guest');
  assert.deepEqual(compiled.data.answer.options[choice.id], [
    { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]);

  const choices = '<segmented-control bind="/data/billing" label="Billing">'
    + '<option value="monthly">Monthly</option><option value="yearly">Yearly</option></segmented-control>';
  const standalone = await compilePartial(`${choices}\n\n<button set="/data/billing" value="yearly">Switch</button>`,
    { final: true, format: 'lp-mdx', data: {}, scripts: noScripts, typesetter: noMath });
  assert.deepEqual(standalone.diagnostics, []);
  assert.equal(standalone.data.data.billing, '');
  assert.equal(standalone.components.get(standalone.top[0]).variant, 'segmented');

  const bundle = await checked(choices, { data: { billing: 'yearly' } });
  assert.ok(bundle.messages[0].createSurface.components.length);
});

const BAD_SEGMENTED = [
  ['<segmented-control></segmented-control>', 'misplaced_tag'],
  ['<segmented-control default="3"><segment label="A"><text>1</text></segment></segmented-control>', 'invalid_attribute'],
  ['<segmented-control default="0"><segment label="A" selected><text>1</text></segment></segmented-control>', 'invalid_attribute'],
  ['<segmented-control><segment label="A" selected><text>1</text></segment>'
    + '<segment label="B" selected><text>2</text></segment></segmented-control>', 'invalid_attribute'],
  ['<segmented-control label="Billing"><segment label="A"><text>1</text></segment></segmented-control>', 'invalid_attribute'],
  ['<segmented-control bind="/data/x" label="Billing" default="0"><option value="a">A</option></segmented-control>', 'invalid_attribute'],
  ['<segmented-control bind="/data/x" label="Billing"><segment label="A"><text>1</text></segment></segmented-control>', 'misplaced_tag'],
  ['<segment label="Orphan"><text>Text</text></segment>', 'misplaced_tag'],
];
for (const [snippet, code] of BAD_SEGMENTED) {
  test(`invalid or misplaced segmented-control degrades to text: ${snippet.slice(0, 60)}`, async () => {
    const compiled = await compile(snippet, { x: 'a' });
    assert.ok(compiled.diagnostics.some((d) => d.code === code), JSON.stringify(compiled.diagnostics));
    assert.ok(!kinds(compiled).some((k) => k === 'LPTabs_Default' || k === 'LPChoiceGroup_Default'));
  });
}
