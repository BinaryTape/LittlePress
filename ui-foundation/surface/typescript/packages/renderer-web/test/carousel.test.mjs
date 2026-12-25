import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import {
  Carousel,
  carouselCopy,
  carouselGaps,
  carouselIndex,
  carouselKeyTarget,
  carouselLayout,
  carouselMinItemWidth,
  carouselPeek,
} from "../dist/core/Carousel.js";
import { ImageAction, ImagePreview, imagePreviewCopy, imagePreviewText, tappableImageName } from "../dist/core/ImagePreview.js";

// The answer Compose (sdk-renderer-compose) and SwiftUI (LittlePressSDKTests) test from synced
// copies; its `expect` holds the numbers and words every renderer shares. The behaviour in a
// browser (swipe, arrows, keys, the viewer's Esc and focus) is checked by the Playground's
// `tests/e2e/carousel.spec.ts`.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/carousel.json", import.meta.url), "utf8"));
const expect = fixture.expect;

function stateOf(messages, answerState = "done") {
  const copy = structuredClone(messages);
  copy[0].createSurface.dataModel.runtimeState = { answerState };
  return applyMessages(createEmptyA2uiState(), copy);
}
const done = stateOf(fixture.messages);
const streaming = stateOf(fixture.messages, "streaming");
const context = (state, extra = {}) => ({
  state, registry: rendererRegistry, binding: { dataModel: state.dataModel ?? {}, itemPointer: null },
  valueFunctions: undefined, ancestors: [], depth: 0, layout: "flow", onAction() {}, ...extra,
});
const render = (state, id, extra) => rendererRegistry[state.components[id].component](state.components[id], context(state, extra));

/** Every React element under `node`, depth first; function components are not expanded. */
function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
const find = (tree, type) => elements(tree).find((element) => element.type === type);

test("the shared numbers and words are the ones the Web carousel uses", () => {
  assert.deepEqual(carouselGaps, expect.gaps);
  assert.equal(carouselMinItemWidth, expect.minItemWidth);
  assert.equal(carouselPeek, expect.peek);
  assert.equal(carouselCopy.roleDescription, expect.copy.carousel);
  assert.equal(carouselCopy.previous, expect.copy.previous);
  assert.equal(carouselCopy.next, expect.copy.next);
  assert.equal(carouselCopy.item(2, 5), expect.copy.item.replace("{index}", "2").replace("{count}", "5"));
  assert.equal(imagePreviewCopy.open, expect.copy.preview);
  assert.equal(imagePreviewCopy.close, expect.copy.close);
  assert.equal(imagePreviewCopy.action, expect.copy.action);
});

test("a tappable image is named by its alt text, else its caption, else a default", () => {
  assert.equal(tappableImageName("The lobby", "Lobby"), "The lobby");
  assert.equal(tappableImageName("  ", "Lobby"), "Lobby");
  assert.equal(tappableImageName("", null), expect.copy.action);
  assert.equal(tappableImageName("", " "), expect.copy.action);
  // An action image whose alt is empty still passes its caption on to be named by.
  const messages = structuredClone(fixture.messages);
  const image = messages[0].createSurface.components.find((c) => c.id === expect.hostEventImage.id);
  image.alt = "";
  image.caption = "Lobby";
  const action = find(render(stateOf(messages), image.id), ImageAction);
  assert.equal(action.props.alt, "");
  assert.equal(tappableImageName(action.props.alt, action.props.caption), "Lobby");
});

test("each pager draws a carousel with its items, label, gap and visible count", () => {
  for (const carousel of expect.carousels) {
    const element = find(render(done, carousel.id), Carousel);
    assert.ok(element, carousel.id);
    assert.equal(element.props.items.length, carousel.items);
    assert.deepEqual(element.props.items.map((item) => item.key), done.components[carousel.id].children);
    assert.equal(element.props.label, carousel.label);
    assert.equal(element.props.visibleItems, carousel.visibleItems);
    assert.equal(element.props.gap ?? "sm", carousel.gap);
    assert.equal(element.props.locked, false);
    assert.equal(carouselCopy.item(1, carousel.items), carousel.itemLabels[0]);
  }
  // While the answer streams, its arrows and keys wait for the end.
  assert.equal(find(render(streaming, "b2"), Carousel).props.locked, true);
});

test("a hidden child is not an item, so the count says how many can be seen", () => {
  const messages = structuredClone(fixture.messages);
  messages[0].createSurface.components.find((c) => c.id === "b4.v2").visible = false;
  const element = find(render(stateOf(messages), "b4"), Carousel);
  assert.deepEqual(element.props.items.map((item) => item.key), ["b4.v1", "b4.v3", "b4.v4"]);
});

test("items keep the next one peeking and never shrink under the minimum width", () => {
  // Two cards in a wide answer: a tenth of the width is left for the third.
  assert.deepEqual(carouselLayout(720, 10, 2, 3), { perView: 2, itemWidth: (720 * 0.9 - 20) / 2, peeking: true });
  // Three cards that all fit share the width: nothing peeks and nothing scrolls.
  assert.deepEqual(carouselLayout(720, 10, 3, 3), { perView: 3, itemWidth: (720 - 20) / 3, peeking: false });
  // A phone-wide column fits one card and the edge of the next.
  assert.deepEqual(carouselLayout(343, 10, 2, 3), { perView: 1, itemWidth: 343 * 0.9 - 10, peeking: true });
  // As many items as fit share the whole width, with no peek.
  assert.deepEqual(carouselLayout(600, 10, 3, 2), { perView: 2, itemWidth: 295, peeking: false });
  assert.deepEqual(carouselLayout(600, 10, 1, 1), { perView: 1, itemWidth: 600, peeking: false });
  for (const width of [200, 320, 480, 720, 1024]) {
    for (const visible of [1, 2, 3]) {
      const layout = carouselLayout(width, 10, visible, 5);
      assert.ok(layout.perView === 1 || layout.itemWidth >= carouselMinItemWidth, `${width} ${visible}`);
    }
  }
});

test("every shared layout case, a 160 and a 120 wide carousel among them, comes out the same", () => {
  for (const { width, gap, visibleItems, count, perView, itemWidth, peeking } of expect.layouts) {
    const layout = carouselLayout(width, gap, visibleItems, count);
    const name = `${width} ${visibleItems}/${count}`;
    assert.equal(layout.perView, perView, name);
    assert.ok(Math.abs(layout.itemWidth - itemWidth) < 0.001, `${name}: ${layout.itemWidth}`);
    assert.equal(layout.peeking, peeking, name);
  }
  // A card first takes the minimum width, or the whole carousel when it is narrower.
  assert.equal(carouselLayout(160, 10, 1, 3).itemWidth, 160);
  assert.equal(carouselLayout(120, 10, 1, 3).itemWidth, 120);
});

test("the count follows the first item in view and ends on the last", () => {
  const step = 314;
  assert.equal(carouselIndex(0, 300, step, 3, 2), 0);
  assert.equal(carouselIndex(150, 300, step, 3, 2), 0);
  assert.equal(carouselIndex(170, 600, step, 3, 1), 1);
  // At the end of the row, even short of a whole step.
  assert.equal(carouselIndex(600, 600, step, 3, 1), 2);
  // Two or three side by side: the end shows the last two or three, so the first of them counts.
  assert.equal(carouselIndex(300, 300, step, 3, 2), 1);
  assert.equal(carouselIndex(420, 420, 220, 5, 3), 2);
  assert.equal(carouselIndex(0, 0, 220, 3, 3), 0);
});

test("the arrow keys move one item, Home and End to either end, and others are left alone", () => {
  assert.equal(carouselKeyTarget("ArrowRight", 0, 3), 1);
  assert.equal(carouselKeyTarget("ArrowRight", 2, 3), 2);
  assert.equal(carouselKeyTarget("ArrowLeft", 0, 3), 0);
  assert.equal(carouselKeyTarget("ArrowLeft", 2, 3), 1);
  assert.equal(carouselKeyTarget("Home", 2, 3), 0);
  assert.equal(carouselKeyTarget("End", 0, 3), 2);
  assert.equal(carouselKeyTarget("ArrowDown", 0, 3), null);
  assert.equal(carouselKeyTarget("Enter", 0, 3), null);
});

test("an image with preview opens the viewer, locked while the answer streams", () => {
  for (const id of expect.previewImages) {
    const preview = find(render(done, id), ImagePreview);
    assert.ok(preview, id);
    assert.equal(preview.props.locked, false);
    assert.match(preview.props.url, /^https:\/\/littlepress\.ai\/samples\/images\//);
    assert.equal(preview.props.alt, done.components[id].alt);
    assert.equal(find(render(streaming, id), ImagePreview).props.locked, true);
  }
  // The viewer says the caption, or else the alt text.
  assert.equal(imagePreviewText("A room", "Tap the photo"), "Tap the photo");
  assert.equal(imagePreviewText("A room", null), "A room");
  // An image without preview or tapAction is not a button.
  const plain = structuredClone(fixture.messages);
  delete plain[0].createSurface.components.find((c) => c.id === "b5").preview;
  const tree = render(stateOf(plain), "b5");
  assert.equal(find(tree, ImagePreview), undefined);
  assert.equal(find(tree, ImageAction), undefined);
});

test("an image with a Host event sends it when tapped, and not while the answer streams", () => {
  const sent = [];
  const { id, event, context: payload } = expect.hostEventImage;
  const action = find(render(done, id, { onAction: (resolved) => sent.push(resolved) }), ImageAction);
  assert.ok(action);
  assert.equal(find(render(done, id), ImagePreview), undefined);
  assert.equal(action.props.locked, false);
  action.props.activate();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "event");
  assert.equal(sent[0].name, event);
  assert.deepEqual(sent[0].payload, payload);
  assert.equal(find(render(streaming, id), ImageAction).props.locked, true);
});

test("a pager repeats over a bound array: every row is an item, also past 12, and a hidden row is not", async () => {
  const repeated = JSON.parse(await readFile(
    new URL("../../../../contracts/fixtures/renderer/repeated-items.json", import.meta.url), "utf8"));
  const { pager } = repeated.expect;
  const messages = structuredClone(repeated.messages);
  const items = (from) => find(render(applyMessages(createEmptyA2uiState(), from), pager.id), Carousel).props.items;
  const drawn = items(messages);
  assert.equal(drawn.length, pager.names.length);
  assert.ok(drawn.length > 12);
  assert.equal(new Set(drawn.map((item) => item.key)).size, drawn.length);
  assert.deepEqual(drawn.map((item) => item.node.props.context.binding.itemPointer), pager.names.map((_name, index) => `/data/stops/${index}`));
  // `visible` is read against each row, so only the row that says so is left out.
  messages[0].createSurface.components.find((component) => component.id === "stop").visible = { path: "show" };
  messages[0].createSurface.dataModel.data.stops.forEach((stop, index) => { stop.show = index !== 2; });
  assert.deepEqual(items(messages).map((item) => item.node.props.context.binding.itemPointer.split("/").at(-1)),
    pager.names.map((_name, index) => String(index)).filter((index) => index !== "2"));
});
