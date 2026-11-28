// Shared fixtures for the answer compiler tests (ported from generation/tests/test_answer_*.py).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const CATALOG = 'https://littlepress.ai/catalogs/base';
export const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(REPO, ...parts), 'utf8'));

/** Fakes, so these tests need neither the Aegis checker nor the typesetter. */
export const noScripts = { check: async () => ({ status: 'unavailable', code: 'test' }) };
export const noMath = { typeset: async () => ({ status: 'unavailable', code: 'test' }) };
export const passingScripts = {
  check: async () => ({
    status: 'ok', compiled: new TextEncoder().encode(';compiled;'), code: '',
    runtime: { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: 'a'.repeat(64) },
  }),
};

/** A clock the test moves by hand, in seconds. */
export class Clock {
  now = 0;
  read = () => this.now;
}

export const action = (name, risk, loadingBehavior, properties, required) => ({
  name, risk, loading_behavior: loadingBehavior, invokes_model: false,
  payload_schema: { type: 'object', additionalProperties: false, required, properties },
});

export const ACTIONS = [action('confirm_order', 'medium', 'component',
  { id: { type: 'string' }, qty: { type: 'integer', minimum: 1 } }, ['id'])];
export const BOOK = action('book_trip', 'medium', 'container', {
  source: { type: 'string' }, name: { type: 'string' }, date: { type: 'string' }, city: { type: 'string' },
  seat: { type: 'string' }, nights: { type: 'integer' }, notes: { type: 'string' },
}, ['name', 'date']);
export const BOOK_GUEST = action('book', 'low', 'component', { guest: { type: 'string' }, other: { type: 'string' } }, ['guest']);
export const CONTROL_ACTIONS = [...ACTIONS, BOOK, BOOK_GUEST];

/** The Host's data for the MIXED answer: the only image addresses an answer may show. */
export const DATA = { plans: [{ name: 'A', chart: 'https://example.com/chart.png' }], insecure: 'http://example.com/a.png' };
export const CONTROL_DATA = {
  todo: { passport: false }, showMore: false, trip: { name: '', seat: 'window', nights: 3 },
  cities: [{ value: 'tokyo', label: 'Tokyo' }, { value: 'osaka', label: 'Osaka' }],
  prices: [{ month: 'Jan', fare: 300, hotel: 120 }, { month: 'Feb', fare: 280, hotel: 110 }],
  budget: [{ item: 'Fare', share: 60 }, { item: 'Hotel', share: 40 }],
  code: 'TRIP-42', count: 2, note: null, photo: 'https://example.com/chart.png', private: { card: 'never shipped' },
};

export const MIXED = `# Two plans

Plan A is **cheaper**; see <Link url="https://example.com/plans">the <italic>full</italic> terms</Link>.

<card padding="lg" background="muted">
  <title size="lg">Plan A</title>
  <text>Fixed monthly payment of <bold>$3,416</bold>.</text>
  <row gap="sm"><badge color="success">Recommended</badge><icon name="circle-check" color="positive"/></row>
  <button action="confirm_order" payload='{"id": "A", "qty": 1}' intent="accent">Choose Plan A</button>
</card>

<grid columns="2">
  <card><caption>Rate</caption><text size="lg">3.1%</text></card>
  <card><caption>Term</caption><text size="lg">30 years</text></card>
</grid>

<list ordered>
  <list-item>Check your income</list-item>
  <list-item checked="true">Sign the form</list-item>
</list>

<table>
  <table-row header><table-cell>Plan</table-cell><table-cell>Interest</table-cell></table-row>
  <table-row><table-cell>A</table-cell><table-cell>$429,860</table-cell></table-row>
  <table-row><table-cell colSpan="2">Rates as of today</table-cell></table-row>
</table>

<widget>An unknown tag keeps its words.</widget>

<image src="https://example.com/chart.png" alt="Payment chart" ratio="wide"/>

<divider/>

\`<card>\` in code and \\<card> escaped stay text.

\`\`\`html
<card>inside a fence</card>
\`\`\`

That is all.
`;

export const CONTROLS = `## Plan your trip

<card variant="outline" radius="lg">
  <title size="md" color="accent" align="center">Trip</title>
  <checkbox bind="/data/todo/passport">Renew passport</checkbox>
  <button toggle="/data/showMore" variant="ghost" size="sm">Show details</button>
  <box visible="/data/showMore" padding="sm" background="muted" border="subtle" radius="md">
    <text color="muted">Visa takes two weeks.</text>
  </box>
</card>

<form action="book_trip" payload='{"source": "answer"}' title="Book">
  <input bind="/data/trip/name" name="name" label="Name" placeholder="Your name" required/>
  <date-picker bind="/data/trip/date" name="date" label="Date" min="2026-12-01" max="2027-06-30"/>
  <select bind="/data/trip/city" name="city" label="City" options="/data/cities"/>
  <radio-group bind="/data/trip/seat" name="seat" label="Seat">
    <radio value="window">Window</radio>
    <radio value="aisle">Aisle</radio>
  </radio-group>
  <slider bind="/data/trip/nights" name="nights" label="Nights" min="1" max="14" step="1"/>
  <textarea bind="/data/trip/notes" name="notes" label="Notes" rows="3"/>
  <button submit>Book trip</button>
</form>

<chart type="line" data="/data/prices" xAxis="month" series="fare,hotel" seriesLabels="Fare,Hotel" title="Prices" unit="USD"/>

<pie-chart data="/data/budget" xAxis="item" donut title="Budget"/>

<button copy="/data/code" label="Copy code"/>

<button href="https://example.com/help">Help</button>

<button set="/data/trip/seat" value="aisle" fullWidth>Pick aisle</button>

Done.
`;

/** Every component under `blockId`, by id. */
export function subtree(components, blockId) {
  const found = {};
  const pending = [blockId];
  while (pending.length) {
    const component = components.get(pending.pop());
    found[component.id] = component;
    if (Array.isArray(component.children)) pending.push(...component.children);
  }
  return found;
}

/** The text of a rich-text block. */
export const words = (compiled, blockId) => compiled.components.get(blockId).content.map((span) => span.text).join('');

/** Apply the stream's messages to `state` the way a renderer would. */
export function fold(messages, state) {
  for (const message of messages) {
    if (message.createSurface) {
      state.components = new Map(message.createSurface.components.map((c) => [c.id, c]));
      state.data = structuredClone(message.createSurface.dataModel);
    } else if (message.updateComponents) {
      for (const c of message.updateComponents.components) state.components.set(c.id, c);
    } else if (message.updateDataModel) {
      const parts = message.updateDataModel.path.replace(/^\/|\/$/g, '').split('/');
      const last = parts.pop();
      let target = state.data;
      for (const part of parts) target = target[part] ??= {};
      if (message.updateDataModel.value === null) delete target[last];
      else target[last] = message.updateDataModel.value;
    }
  }
}

/** Components by id from a createSurface message's list. */
export const byId = (components) => new Map(components.map((c) => [c.id, c]));
