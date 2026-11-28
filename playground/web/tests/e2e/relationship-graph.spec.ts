import { expect, test } from "@playwright/test";

const address = "/playground/flow/chat-widget/relationship-graph";
const frameTitle = "Interactive device relationship graph";

for (const width of [390, 1440]) {
  test(`direct preview, bidirectional selection, zoom and drag at ${width}px`, async ({ page }) => {
    // Capture one actual frame-to-Host message, then delay it past a newer external choice.
    // This stays in the test harness; the product exposes no debug port or replay operation.
    await page.addInitScript(() => {
      const send = MessagePort.prototype.postMessage;
      const start = MessagePort.prototype.start;
      const observed = window as unknown as { receivedGraphChoices: number };
      observed.receivedGraphChoices = 0;
      MessagePort.prototype.start = function() {
        this.addEventListener("message", event => { if (event.data?.kind === "select") observed.receivedGraphChoices++; });
        return Reflect.apply(start, this, []);
      };
      let captured: { port: MessagePort; data: unknown } | null = null;
      MessagePort.prototype.postMessage = function(data: unknown, ...args: unknown[]) {
        if (data && typeof data === "object" && "kind" in data && data.kind === "select") captured = { port: this, data: structuredClone(data) };
        return Reflect.apply(send, this, [data, ...args]);
      };
      Object.defineProperty(window, "replayGraphChoice", { value: () => {
        if (!captured) throw new Error("No real graph choice captured");
        Reflect.apply(send, captured.port, [captured.data]);
      } });
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`${address}$`));
    const graph = page.locator('[data-relationship-graph-state="ready"]');
    await expect(graph).toBeVisible();
    const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
    const selected = page.getByRole("combobox", { name: "Selected device", exact: true });
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    let posts = 0;
    page.on("request", request => { if (request.method() === "POST") posts++; });
    await notes.fill("Keep this note while exploring.");
    await frame.getByRole("button", { name: "Temperature sensor B", exact: true }).click();
    await expect(selected).toHaveValue("device-B");
    const received = await page.evaluate(() => (window as unknown as { receivedGraphChoices: number }).receivedGraphChoices);
    await expect(page.getByRole("heading", { level: 2 })).toHaveText("Temperature sensor B");
    await selected.selectOption("device-C");
    await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
    await frame.locator("body").evaluate(() => (window as unknown as { replayGraphChoice: () => void }).replayGraphChoice());
    await expect.poll(() => page.evaluate(() => (window as unknown as { receivedGraphChoices: number }).receivedGraphChoices)).toBeGreaterThan(received);
    await expect(selected).toHaveValue("device-C");
    await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(notes).toHaveValue("Keep this note while exploring.");
    const zoom = frame.locator("#scale");
    const originalZoom = await zoom.innerText();
    await frame.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(zoom).not.toHaveText(originalZoom);
    await frame.getByRole("button", { name: "Zoom out", exact: true }).click();
    await frame.getByRole("button", { name: "Reset view", exact: true }).click();
    await expect(zoom).toHaveText(originalZoom);
    const stage = frame.locator("#stage");
    const transform = await stage.evaluate(element => element.style.transform);
    const bounds = (await frame.locator("#viewport").boundingBox())!;
    await page.mouse.move(bounds.x + 12, bounds.y + 12);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 62, bounds.y + 32, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => stage.evaluate(element => element.style.transform)).not.toBe(transform);
    await frame.getByRole("button", { name: "Reset view", exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const button of [frame.getByRole("button", { name: "Zoom in", exact: true }), frame.getByRole("button", { name: "Gateway A", exact: true })]) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
    }
    await page.screenshot({ path: `../../build/relationship-graph/selected-${width}.png`, fullPage: true });
    expect(posts).toBe(0);
  });
}

test("an actual frame error, retry and disabling preserve the Host's selection and draft", async ({ page }) => {
  await page.goto(address);
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const selected = page.getByRole("combobox", { name: "Selected device", exact: true });
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  await selected.selectOption("device-B");
  await notes.fill("Do not lose this draft.");
  const graphFrame = page.frames().find(frame => frame.parentFrame() && frame.url() === "about:srcdoc")!;
  await graphFrame.evaluate(() => { setTimeout(() => { throw new Error("graph fault for recovery verification"); }, 0); });
  await expect(page.getByRole("alert")).toContainText("The graph could not run.");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Temperature sensor B");
  await expect(notes).toHaveValue("Do not lose this draft.");
  await page.screenshot({ path: "../../build/relationship-graph/failed-1440.png", fullPage: true });
  await page.getByRole("button", { name: "Retry graph", exact: true }).click();
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await expect(frame.getByRole("button", { name: "Temperature sensor B", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("checkbox", { name: "Enable interactive graph", exact: true }).uncheck();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.getByText("This application has disabled the graph.", { exact: false })).toBeVisible();
  await selected.selectOption("device-C");
  await expect(notes).toHaveValue("Do not lose this draft.");
  await page.screenshot({ path: "../../build/relationship-graph/disabled-1440.png", fullPage: true });
  await page.getByRole("checkbox", { name: "Enable interactive graph", exact: true }).check();
  await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
  // A global message has no access to the private MessagePort or current revision.
  await page.evaluate(() => window.postMessage({ kind: "select", revision: 0, id: "device-A" }, "*"));
  await expect(selected).toHaveValue("device-C");
  await page.getByRole("button", { name: "Reload graph", exact: true }).click();
  await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(notes).toHaveValue("Do not lose this draft.");
});

test("keyboard selection, viewport panning and navigation work without moving focus on state updates", async ({ page }) => {
  await page.goto(address);
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  const sensor = frame.getByRole("button", { name: "Temperature sensor B", exact: true });
  await sensor.focus();
  await sensor.press("Enter");
  await expect(page.getByRole("combobox", { name: "Selected device", exact: true })).toHaveValue("device-B");
  await expect(sensor).toBeFocused();
  const viewport = frame.getByRole("group", { name: "Graph viewport; arrow keys pan", exact: true });
  await viewport.focus();
  const before = await frame.locator("#stage").evaluate(element => element.style.transform);
  await viewport.press("ArrowRight");
  await expect.poll(() => frame.locator("#stage").evaluate(element => element.style.transform)).not.toBe(before);
  await expect(viewport).toBeFocused();
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeHidden();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("温度传感器 B");
  await expect(page.frameLocator('iframe[title="可交互设备关系图"]').getByRole("button", { name: "温度传感器 B", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: "../../build/relationship-graph/selected-zh-1440.png", fullPage: true });
  await page.getByRole("link", { name: "返回对话组件", exact: true }).click();
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
});

test("changing graph data rebuilds the instance and keeps complete long labels readable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto("/tests/fixtures/relationship-graph-host.html");
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await frame.getByRole("button", { name: "Sensor B", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Selected: B");
  await page.getByRole("button", { name: "Change graph labels", exact: true }).click();
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const long = frame.getByRole("button", { name: "Gateway serving the equipment on the north side of the meeting room", exact: true });
  await expect(long).toBeVisible();
  await expect(frame.getByRole("button", { name: "Sensor B", exact: true })).toHaveAttribute("aria-pressed", "true");
  const viewport = (await frame.locator("#viewport").boundingBox())!;
  const label = (await long.boundingBox())!;
  expect(label.y).toBeGreaterThanOrEqual(viewport.y);
  await page.screenshot({ path: "../../build/relationship-graph/long-label-390.png", fullPage: true });
  await long.focus();
  await long.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Selected: A");
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await expect(page.getByRole("button", { name: "Change graph labels", exact: true })).toBeVisible();
  await expect.poll(async () => {
    const gateway = (await long.boundingBox())!;
    const sensor = (await frame.getByRole("button", { name: "Sensor B", exact: true }).boundingBox())!;
    return gateway.y + gateway.height <= sensor.y;
  }).toBe(true);
  await page.getByText("View devices and connections", { exact: true }).click();
  await expect(page.getByRole("list").first()).toContainText("Gateway serving the equipment on the north side of the meeting room");
  await page.screenshot({ path: "../../build/relationship-graph/zoom-200-390.png", fullPage: true });
});

test("external and keyboard selection reveal offscreen nodes in a 24-device graph", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto("/tests/fixtures/relationship-graph-host.html?dense");
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const viewport = frame.locator("#viewport");
  const last = frame.getByRole("button", { name: "Device 24", exact: true });
  await page.getByRole("combobox", { name: "Selected device", exact: true }).focus();
  await page.getByRole("combobox", { name: "Selected device", exact: true }).selectOption("24");
  await expect(last).toHaveAttribute("aria-pressed", "true");
  const contained = async (button: typeof last) => {
    const outer = (await viewport.boundingBox())!;
    const inner = (await button.boundingBox())!;
    return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
  };
  await expect.poll(() => contained(last)).toBe(true);
  await expect(page.getByRole("combobox", { name: "Selected device", exact: true })).toBeFocused();
  // Browser focus may scroll a clipped frame. The graph must pan rather than lose its origin.
  await last.focus();
  await last.press("Shift+Tab");
  const previous = frame.getByRole("button", { name: "Device 23", exact: true });
  await expect(previous).toBeFocused();
  await expect.poll(() => contained(previous)).toBe(true);
  await previous.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Selected: 23");
  await frame.getByRole("button", { name: "Reset view", exact: true }).click();
  await expect.poll(() => contained(previous)).toBe(true);
  await page.screenshot({ path: "../../build/relationship-graph/dense-390.png", fullPage: true });
});

test("switching example networks preserves notes and shows a distant external selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(address);
  const note = page.getByRole("textbox", { name: "Notes", exact: true });
  await note.fill("Keep this note when the network changes.");
  await page.getByRole("combobox", { name: "Example network", exact: true }).selectOption("large");
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const select = page.getByRole("combobox", { name: "Selected device", exact: true });
  await select.focus();
  await select.selectOption("device-X");
  const sensor = frame.getByRole("button", { name: "Sensor 24", exact: true });
  await expect(sensor).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Sensor 24");
  await expect(select).toBeFocused();
  const viewport = (await frame.locator("#viewport").boundingBox())!;
  await expect.poll(async () => {
    const box = (await sensor.boundingBox())!;
    return box.x >= viewport.x && box.y >= viewport.y && box.x + box.width <= viewport.x + viewport.width && box.y + box.height <= viewport.y + viewport.height;
  }).toBe(true);
  await page.screenshot({ path: "../../build/relationship-graph/large-network-1440.png", fullPage: true });
  await page.getByRole("combobox", { name: "Example network", exact: true }).selectOption("small");
  await expect(select).toHaveValue("device-A");
  await expect(frame.getByRole("button", { name: "Gateway A", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(note).toHaveValue("Keep this note when the network changes.");
});

test("touch dragging pans the graph while a tap still selects a device", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 1000 } });
  try {
    const page = await context.newPage();
    await page.goto(new URL(address, process.env.LITTLEPRESS_PLAYGROUND_TEST_BASE_URL ?? "http://127.0.0.1:5185").href);
    await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
    const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
    const viewport = (await frame.locator("#viewport").boundingBox())!;
    const before = await frame.locator("#stage").evaluate(element => element.style.transform);
    const cdp = await context.newCDPSession(page);
    const origin = { x: Math.round(viewport.x + 20), y: Math.round(viewport.y + 20) };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [origin] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: origin.x + 50, y: origin.y + 30 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => frame.locator("#stage").evaluate(element => element.style.transform)).not.toBe(before);
    await frame.getByRole("button", { name: "Temperature sensor B", exact: true }).tap();
    await expect(page.getByRole("combobox", { name: "Selected device", exact: true })).toHaveValue("device-B");
    await page.screenshot({ path: "../../build/relationship-graph/touch-390.png", fullPage: true });
  } finally {
    await context.close();
  }
});

test("first-frame readiness survives a newer selection but not a replaced connection", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => {
    if (window !== top) return;
    const observed = window as unknown as { heldReady: { deliver: () => void }[] };
    observed.heldReady = [];
    const descriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage")!;
    Object.defineProperty(MessagePort.prototype, "onmessage", { ...descriptor, set(handler) {
      descriptor.set!.call(this, function(this: MessagePort, event: MessageEvent) {
        if (event.data?.kind === "ready") {
          observed.heldReady.push({ deliver: () => handler.call(this, event) });
          return;
        }
        return handler.call(this, event);
      });
    } });
  });
  await page.goto(address);
  await page.waitForFunction(() => (window as unknown as { heldReady: unknown[] }).heldReady.length === 1);
  const selected = page.getByRole("combobox", { name: "Selected device", exact: true });
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  await notes.fill("Keep note");
  await selected.focus();
  await selected.selectOption("device-C");
  const deliver = (index: number) => page.evaluate(index => (window as unknown as { heldReady: { deliver: () => void }[] }).heldReady[index].deliver(), index);
  await deliver(0);
  const state = page.locator("[data-relationship-graph-state]");
  await expect(state).toHaveAttribute("data-relationship-graph-state", "ready");
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveValue("device-C");
  await expect(notes).toHaveValue("Keep note");
  await expect(selected).toBeFocused();
  await page.screenshot({ path: "../../build/review-170/ready-race-fixed.png", fullPage: true });

  // A ready message from the retired connection must not reveal its replacement.
  await page.getByRole("combobox", { name: "Example network", exact: true }).selectOption("large");
  await page.waitForFunction(() => (window as unknown as { heldReady: unknown[] }).heldReady.length === 2);
  await deliver(0);
  await expect(state).toHaveAttribute("data-relationship-graph-state", "loading");
  await deliver(1);
  await expect(state).toHaveAttribute("data-relationship-graph-state", "ready");
  await expect(selected).toHaveValue("device-C");
  await expect(notes).toHaveValue("Keep note");
});

test("a terminal failure still offers retry after a newer Host selection", async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== top) return;
    const observed = window as unknown as { heldFailure?: { deliver: () => void } };
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function(data: any, ...args: any[]) {
      if (data?.kind === "initialize") data = { ...data, body: { ...data.body,
        sourceText: "lp.onState(s=>{if(s.selectedDeviceId==='device-B')throw Error('local fault');lp.graph.render(s.graph.nodes.map((n,i)=>({id:n.id,x:120+i*240,y:120})),s.state_revision);});lp.onSelect(e=>lp.setOutput('selectedDeviceId',e.id,e.state_revision));",
      } };
      return Reflect.apply(send, this, [data, ...args]);
    };
    const descriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage")!;
    Object.defineProperty(MessagePort.prototype, "onmessage", { ...descriptor, set(handler) {
      descriptor.set!.call(this, function(this: MessagePort, event: MessageEvent) {
        if (event.data?.kind === "failed" && !observed.heldFailure) {
          observed.heldFailure = { deliver: () => handler.call(this, event) };
          return;
        }
        return handler.call(this, event);
      });
    } });
  });
  await page.goto(address);
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  const selected = page.getByRole("combobox", { name: "Selected device", exact: true });
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  await notes.fill("Keep the newest choice and this draft.");
  await selected.selectOption("device-B");
  await page.waitForFunction(() => Boolean((window as unknown as { heldFailure?: unknown }).heldFailure));
  await selected.selectOption("device-C");
  const deliver = () => page.evaluate(() => (window as unknown as { heldFailure: { deliver: () => void } }).heldFailure.deliver());
  await deliver();
  await expect(page.locator('[data-relationship-graph-state="failed"]')).toBeVisible();
  await expect(selected).toHaveValue("device-C");
  await expect(notes).toHaveValue("Keep the newest choice and this draft.");
  await page.getByRole("button", { name: "Retry graph", exact: true }).click();
  const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
  await expect(frame.getByRole("button", { name: "Humidity sensor C", exact: true })).toHaveAttribute("aria-pressed", "true");
  // A late failure from the retired connection must not fail the replacement instance.
  await deliver();
  await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
  await expect(notes).toHaveValue("Keep the newest choice and this draft.");
});
