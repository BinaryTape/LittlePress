import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const base = process.argv[2] ?? 'http://127.0.0.1:48511/';
const output = path.resolve(process.argv[3] ?? 'build/compact-static');
if (fs.existsSync(output)) throw new Error('Use a new evidence directory');
fs.mkdirSync(output, {recursive:true});
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({headless:true, ...(chrome ? {executablePath:chrome} : {})});
const page = await browser.newPage({viewport:{width:1100, height:900}});
let metrics;
let error;
try {
  await page.goto(base);
  await page.waitForFunction(() => globalThis.acceptance?.snapshot().statuses.at(-1)?.status === 'ready');
  await page.frameLocator('iframe').getByRole('button', {name:'Zoom in', exact:true}).waitFor();
  // An immovable target does not imply that all valid drawing content fits in 92 px.
  await page.evaluate(() => acceptance.useSource(`(async () => {
    const {state} = await lp.ready();
    let clicked = false;
    function render() {
      const y = clicked ? 300 : 150;
      lp.present({
        state_revision:state.revision,
        summary:clicked ? 'Invoice reviewed' : 'Invoice total: 120',
        primitives:[
          {type:'text',x:150,y,text:'TOTAL: 120',size:20,color:'foreground'},
          {type:'circle',x:240,y,radius:20,color:'positive'}
        ],
        targets:[{id:'invoice',label:'Review invoice',x:100,y:130,width:100,height:44,selected:false,movable:false}]
      });
    }
    lp.onInput(event => {
      if (event.type === 'activate') clicked = true;
      render();
    });
    render();
  })()`));
  await page.waitForFunction(() => acceptance.snapshot().statuses.at(-1)?.status === 'ready');
  const frame = page.frameLocator('iframe');
  await frame.locator('#program[data-layout=compact]').waitFor();
  await frame.locator('canvas').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  metrics = await frame.locator('canvas').evaluate(canvas => {
    const {width, height} = canvas.getBoundingClientRect();
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let paintedPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== 255 || pixels[i+1] !== 255 || pixels[i+2] !== 255) paintedPixels++;
    }
    return {width, height, paintedPixels};
  });
  assert.ok(metrics.height >= 170, `Static content at y=150 is clipped: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.paintedPixels > 100, 'The static invoice content did not paint');
  // Scrolling a compact reply must not opt it into the diagram's zoom layout.
  await frame.locator('canvas').hover();
  await page.mouse.wheel(0, 120);
  await frame.getByRole('button', {name:'Review invoice', exact:true}).click();
  await frame.getByRole('status').filter({hasText:'Invoice reviewed'}).waitFor({state:'attached'});
  await frame.locator('canvas').evaluate(canvas => new Promise((resolve, reject) => {
    const until = performance.now() + 2000;
    function check() {
      if (canvas.getBoundingClientRect().height >= 320) resolve();
      else if (performance.now() >= until) reject(new Error(`A later static frame is clipped at ${canvas.getBoundingClientRect().height} px`));
      else requestAnimationFrame(check);
    }
    check();
  }));
  metrics.heightAfterAction = await frame.locator('canvas').evaluate(canvas => canvas.getBoundingClientRect().height);
  assert.equal(await frame.getByRole('button', {name:'Zoom in', exact:true}).isVisible(), false);
  await page.screenshot({path:path.join(output, 'static-content.png'), fullPage:true});

  // Fixed targets can still belong to a diagram that needs zoom. An offscreen
  // station must remain reachable, and zooming out must not remove the way back.
  await page.evaluate(() => acceptance.useSource(`(async () => {
    const {state} = await lp.ready();
    let scale = 1;
    function render() {
      lp.present({
        state_revision:state.revision,
        summary:'Two fixed stations. Zoom out to see EAST.',
        primitives:[
          {type:'circle',x:100*scale,y:60,radius:20,color:'accent'},
          {type:'text',x:100*scale,y:100,text:'WEST',size:20,color:'foreground'},
          {type:'circle',x:1500*scale,y:60,radius:20,color:'positive'},
          {type:'text',x:1500*scale,y:100,text:'EAST',size:20,color:'foreground'}
        ],
        targets:[
          {id:'west',label:'Inspect west station',x:80*scale,y:40,width:40,height:40,selected:false,movable:false},
          {id:'east',label:'Inspect east station',x:1480*scale,y:40,width:40,height:40,selected:false,movable:false}
        ]
      });
    }
    lp.onInput(event => {
      if (event.type === 'zoom') scale = event.dy < 0 ? scale/2 : scale*2;
      render();
    });
    render();
  })()`));
  await page.waitForFunction(() => acceptance.snapshot().statuses.at(-1)?.status === 'ready');
  await frame.getByRole('button', {name:'Inspect east station', exact:true}).waitFor();
  const greenPixels = () => frame.locator('canvas').evaluate(canvas => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 23 && data[i+1] === 107 && data[i+2] === 59) count++;
    }
    return count;
  });
  assert.equal(await greenPixels(), 0, 'EAST should start beyond the viewport');
  await frame.getByRole('button', {name:'Zoom out', exact:true}).click();
  await frame.locator('canvas').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const zoomedPixels = await greenPixels();
  assert.ok(zoomedPixels > 100, 'Zoom out did not reveal EAST');
  await page.screenshot({path:path.join(output, 'static-zoom-out.png'), fullPage:true});
  await frame.getByRole('button', {name:'Zoom in', exact:true}).click();
  await frame.locator('canvas').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await greenPixels(), 0, 'Zoom in did not restore the original view');
  assert.equal(await frame.getByRole('button', {name:'Zoom out', exact:true}).isVisible(), true);
  metrics.zoom = {zoomedPixels, returnedToOriginal:true};

  // Default program geometry must not be exposed before its initial resize is
  // consumed. Observe the real first-frame transport, including the CSS height.
  await page.context().addInitScript(() => {
    if (window === top) return;
    const original = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function(message, ...rest) {
      if (message?.kind === 'first_frame') {
        const root = document.getElementById('program');
        if (root?.querySelector('.lp-summary')?.textContent === 'Initial resize route') {
          parent.postMessage({type:'compact-first-paint', layout:root.dataset.layout,
            height:root.querySelector('canvas').getBoundingClientRect().height,
            zoomVisible:root.querySelector('.lp-tools').getBoundingClientRect().height > 0}, '*');
        }
      }
      return original.call(this, message, ...rest);
    };
  });
  await page.evaluate(() => {
    globalThis.compactFirstPaint = [];
    addEventListener('message', event => {
      if (event.data?.type === 'compact-first-paint'
        && event.source === document.querySelector('iframe')?.contentWindow)
        compactFirstPaint.push(event.data);
    });
  });
  await page.setViewportSize({width:360, height:900});
  await page.evaluate(() => acceptance.useSource(`(async () => {
    const {state} = await lp.ready();
    let width = 600;
    const render = () => lp.present({state_revision:state.revision,
      summary:'Initial resize route',
      primitives:[{type:'circle',x:width-24,y:48,radius:12,color:'accent'}],
      targets:[{id:'route',label:'Inspect route',x:24,y:24,width:44,height:44,selected:false,movable:false}]
    });
    lp.onInput(event => {
      if (event.type === 'resize') {
        // Stay below the 60 ms evaluation budget while exposing the RAF race.
        const until = Date.now() + 35;
        while (Date.now() < until) {}
        width = event.width;
      }
      render();
    });
    render();
  })()`));
  await page.waitForFunction(() => acceptance.snapshot().statuses.at(-1)?.status === 'ready');
  await page.waitForFunction(() => compactFirstPaint.length > 0);
  metrics.firstPaint = await page.evaluate(() => compactFirstPaint);
  assert.ok(metrics.firstPaint.every(value => value.layout === 'compact' && value.height === 92 && !value.zoomVisible),
    `First frame exposed the default viewport: ${JSON.stringify(metrics.firstPaint)}`);

  // Resize acknowledgement must also finish startup when no new frame is sent.
  await page.evaluate(() => acceptance.useSource(`(async () => {
    const {state} = await lp.ready();
    lp.onInput(() => {});
    lp.present({state_revision:state.revision, summary:'Resize without another frame',
      primitives:[], targets:[]});
  })()`));
  await page.waitForFunction(() => acceptance.snapshot().statuses.at(-1)?.status === 'ready');
  metrics.resizeWithoutPresent = true;
  await page.setViewportSize({width:1100, height:900});

  // Exercise actual text ink and stroke bounds, rather than just their anchor
  // coordinates. A clipped static drawing must retain the diagram controls.
  metrics.boundaries = [];
  for (const [name, primitive] of [
    ['text-left', {type:'text',x:5,y:60,text:'LEFT LABEL',size:20,color:'foreground'}],
    ['text-top', {type:'text',x:150,y:2,text:'TOP LABEL',size:20,color:'foreground'}],
    ['rect-left', {type:'rect',x:-5,y:30,width:40,height:40,color:'accent'}],
    ['circle-top', {type:'circle',x:50,y:5,radius:20,color:'accent'}],
    ['line-top', {type:'line',x1:20,y1:2,x2:150,y2:2,width:8,color:'accent'}],
    ['polyline-left', {type:'polyline',points:[{x:2,y:30},{x:2,y:80}],width:8,color:'accent'}],
    ['polyline-miter-top', {type:'polyline',points:[{x:30,y:100},{x:60,y:10},{x:90,y:100}],width:12,color:'accent'}],
  ]) {
    const source = `(async () => {
      const {state} = await lp.ready();
      const render = () => lp.present({
        state_revision:state.revision, summary:${JSON.stringify(name)},
        primitives:[${JSON.stringify(primitive)}],
        targets:[{id:'inspect',label:'Inspect boundary',x:100,y:130,width:100,height:44,selected:false,movable:false}]
      });
      lp.onInput(render); render();
    })()`;
    await page.evaluate(value => acceptance.useSource(value), source);
    await page.waitForFunction(() => acceptance.snapshot().statuses.at(-1)?.status === 'ready');
    await frame.getByRole('status').filter({hasText:name}).waitFor({state:'attached'});
    const zoomVisible = await frame.getByRole('button', {name:'Zoom out', exact:true}).isVisible();
    metrics.boundaries.push({name, zoomVisible});
    assert.equal(zoomVisible, true, `${name} is clipped but compact mode removed zoom`);
  }
  await page.screenshot({path:path.join(output, 'static-boundary.png'), fullPage:true});
} catch (failure) {
  error = String(failure);
  await page.screenshot({path:path.join(output, 'failure.png'), fullPage:true});
} finally {
  const result = {browser:browser.version(), base, metrics, passed:!error, ...(error ? {error} : {})};
  fs.writeFileSync(path.join(output, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
}
if (error) process.exitCode = 1;
