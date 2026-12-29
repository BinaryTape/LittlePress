import { parseAegisUiEnvelope as parseEnvelope, parseAegisState, AEGIS_UI_HOST_LIMITS as hostLimits } from '@littlepress/contracts/aegis-ui-runtime';
import { UI_LIMITS as limits, HTML_NS, SVG_NS, SCENE_MODULE, HOST_IMAGE_TAG, CANVAS_EXPORT_TAG, STAGE_TAG, STAGE_EVENT } from './catalog.js';
import { createProtocol, ProtocolError } from './protocol.js';
import { boardStylesheet, STAGE_STYLES, stylesheet } from './styles.js';
import { checkedAppearance } from './appearance.js';
import { createStages } from './stages.js';

// The fixed display. It owns the page: a program never touches it. Every change arrives
// as an operation from the QuickJS Worker, is checked by `protocol.js`, and only then
// becomes a real node, attribute, style or drawing command.
const stable = value => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? `[${value.map(stable).join(',')}]`
  : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
const MOVES = new Set(['pointermove', 'mousemove', 'touchmove', 'wheel']);
const MOUSE_FROM_POINTER = { mousedown: 'pointerdown', mousemove: 'pointermove', mouseup: 'pointerup', mouseenter: 'pointerenter', mouseleave: 'pointerleave' };
const NO_BUBBLE = new Set(['focus', 'blur', 'pointerenter', 'pointerleave', 'mouseenter', 'mouseleave']);
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown', 'Home', 'End']);
const PATH_METHODS = new Set(['closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect']);
const PROPERTY_ATTRIBUTES = new Set(['checked', 'selected', 'disabled', 'hidden', 'readonly', 'required', 'multiple']);

function start(launch, transport) {
  const host = document.getElementById('program');
  const identity = launch.identity;
  const stats = { firstPaintMs: null, turns: 0, turnMs: [], paintMs: [], dropped: [], appearance: null };
  const style = document.createElement('style');
  /** Applies the Host's theme, language and appearance to the page. The program hears of it separately. */
  function applyEnvironment(environment) {
    const look = checkedAppearance(environment);
    style.textContent = stylesheet(environment.theme === 'dark', look.appearance) + STAGE_STYLES + boardStylesheet(look.appearance);
    document.documentElement.lang = environment.locale.startsWith('zh') ? 'zh-Hans' : environment.locale;
    // The bootstrap may have painted the Host's background before this stylesheet existed.
    document.documentElement.style.removeProperty('background-color');
    // Why a Host appearance was not used, for tools and tests (`__lpStats.appearance.reason`).
    stats.appearance = look.status;
  }
  applyEnvironment(launch.environment);
  document.head.append(style);
  const rootElement = document.createElement('div');
  rootElement.className = 'lp-root';
  host.replaceChildren(rootElement);

  let state = parseAegisState(launch.state), ready = false, stopped = false, mounted = false;
  let hostPaused = false, paused = document.visibilityState === 'hidden';
  let sequence = 0, rpcSequence = 0, busy = null, busyTimer;
  let frameTask = null, timerTask = null, wants = { frame: false, timer: -1 }, epoch = performance.now();
  let pausedAt = paused ? epoch : null;
  let paintedRevision = null, pendingRevision = null, firstFrameTask = null, sizeTask = null, lastHeight = -1, lastReport = 0, growth = 0;
  const queue = [], pendingCalls = new Map(), pendingMoves = new Map();
  let moveTask = null;
  const events = new AbortController();
  const eventOptions = { signal: events.signal };
  const started = performance.now();
  globalThis.__lpStats = stats;

  const notify = (kind, payload = {}, requestId = `runner-${++sequence}`) => {
    if (!stopped) transport(parseEnvelope({ ...identity, request_id: requestId, kind, payload }));
  };
  // A native Host serves the verified worker beside this page; the Web Host sends its text.
  const inlineWorker = typeof launch.workerSource === 'string';
  const workerUrl = inlineWorker ? URL.createObjectURL(new Blob([launch.workerSource], { type: 'text/javascript' })) : new URL('worker.js', location.href).href;
  const worker = new Worker(workerUrl, { name: 'LittlePress program' });
  if (inlineWorker) URL.revokeObjectURL(workerUrl);

  // ---- Checked operations become real nodes -------------------------------------------
  const elements = new Map([[1, rootElement]]), ids = new WeakMap([[rootElement, 1]]);
  const listening = new Map(), canvases = new Map(), globalTypes = new Set(), scenes = new Map();
  const hostImages = new Map(), imageAssets = new Map(), canvasExports = new Map();
  let exportBusy = false, lastExportAt = -Infinity, exportGeneration = 0;
  const resizeObserver = new ResizeObserver(entries => {
    const nodes = {};
    for (const entry of entries) { const id = ids.get(entry.target); if (id) nodes[id] = rectOf(entry.target, id); }
    if (ready && !paused && Object.keys(nodes).length) enqueue({ type: 'layout', nodes, viewport: viewport() });
  });
  // A Host usually sizes the frame to the content. If a program then sized its content from
  // the frame's height, each would keep making the other taller. The height a program sees is
  // therefore fixed when it starts; only the width follows the frame.
  const nominalHeight = Math.max(560, Math.round(window.innerHeight));
  const viewport = () => ({ width: Math.max(1, Math.round(host.clientWidth)), height: nominalHeight });
  function rectOf(element, id) {
    const rect = element.getBoundingClientRect();
    const canvas = canvases.get(id);
    // A canvas reports its drawing size, so pointer positions match what the program drew
    // even when the page shows the canvas smaller than that.
    if (canvas) return { left: rect.left, top: rect.top, width: canvas.width, height: canvas.height };
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }
  function resizeCanvas(id) {
    const canvas = canvases.get(id), element = elements.get(id);
    const width = Math.max(1, Math.min(limits.canvas_side, canvas.width)), height = Math.max(1, Math.min(limits.canvas_side, canvas.height));
    const ratio = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(limits.canvas_pixels / (width * height)));
    canvas.ratio = ratio;
    element.width = Math.max(1, Math.round(width * ratio));
    element.height = Math.max(1, Math.round(height * ratio));
    element.style.aspectRatio = `${width} / ${height}`;
    if (!canvas.sized) element.style.width = `${width}px`;
    canvas.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    canvas.gradients.clear();
    canvas.path = null;
  }
  function draw(canvas, command) {
    const context = canvas.context, [name, ...args] = command;
    if (name === '=') {
      const value = args[1];
      if (value !== null && typeof value === 'object') { const gradient = canvas.gradients.get(value.g); if (gradient) context[args[0]] = gradient; }
      else context[args[0]] = value;
    } else if (name === 'G') {
      if (canvas.gradients.size >= limits.gradients) canvas.gradients.delete(canvas.gradients.keys().next().value);
      const [id, kind, ...numbers] = args;
      canvas.gradients.set(id, kind === 'linear' ? context.createLinearGradient(...numbers) : kind === 'radial' ? context.createRadialGradient(...numbers) : context.createConicGradient(...numbers));
    } else if (name === 'S') {
      try { canvas.gradients.get(args[0])?.addColorStop(args[1], args[2]); } catch (_) { /* an unknown colour leaves the gradient as it was */ }
    } else if (name === 'D') {
      try { canvas.path = new Path2D(args[0]); } catch (_) { canvas.path = new Path2D(); }
    } else if (name === 'beginPath') { canvas.path = null; context.beginPath(); }
    else if (PATH_METHODS.has(name)) (canvas.path ?? context)[name](...args);
    else if (name === 'fill' || name === 'stroke' || name === 'clip') { if (canvas.path) context[name](canvas.path, ...args); else context[name](...args); }
    else if (name === 'setTransform') context.setTransform(canvas.ratio * args[0], canvas.ratio * args[1], canvas.ratio * args[2], canvas.ratio * args[3], canvas.ratio * args[4], canvas.ratio * args[5]);
    else if (name === 'resetTransform') context.setTransform(canvas.ratio, 0, 0, canvas.ratio, 0, 0);
    else if (name === 'reset') resizeCanvas(canvas.id);
    else context[name](...args);
  }
  // ---- 3D scenes: the fixed scene module is fetched once, when a program first needs it ---
  const chinese = launch.environment.locale.startsWith('zh');
  let sceneModule = null;
  function loadScenes() {
    sceneModule ??= Promise.resolve().then(() => launch.loadModule(SCENE_MODULE)).then(source => new Promise((resolve, reject) => {
      const script = document.createElement('script'), url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      script.src = url;
      script.onload = () => { URL.revokeObjectURL(url); const module = globalThis.__lpScene3d; delete globalThis.__lpScene3d; if (module) resolve(module); else reject(new Error('module_invalid')); };
      script.onerror = () => { URL.revokeObjectURL(url); reject(new Error('module_failed')); };
      document.head.append(script);
    }));
    return sceneModule;
  }
  function unavailable(scene) {
    if (scene.note) return;
    scene.note = document.createElement('p');
    scene.note.className = 'lp-scene-note';
    scene.note.textContent = chinese ? '这台设备暂时无法显示 3D 画面。' : 'The 3D view is not available on this device.';
    scene.element.append(scene.note);
  }
  function mountScene(id) {
    const scene = scenes.get(id);
    loadScenes().then(module => {
      if (stopped || scenes.get(id) !== scene || !scene.element.isConnected) return;
      scene.controller = module.mount(scene.element, { signal: events.signal, onLost: () => unavailable(scene), onRestored: () => { scene.note?.remove(); scene.note = null; } });
      if (!scene.controller) { unavailable(scene); return; }
      scene.controller.setPaused(paused);
      scene.controller.sync();
    }, () => { if (!stopped && scenes.get(id) === scene) unavailable(scene); });
  }
  function syncScenes() {
    for (const [id, scene] of scenes) {
      if (scene.element.isConnected) { if (scene.controller) scene.controller.sync(); else if (!scene.requested) { scene.requested = true; mountScene(id); } }
      else if (!elements.has(id)) { scene.controller?.dispose(); scenes.delete(id); }
    }
  }
  // ---- A program's own three.js scenes (`<ThreeScene>`), each in a Worker of its own ---------
  const stages = createStages({
    launch, limits, root: rootElement, signal: events.signal, unavailable, waiting: () => queue.length,
    deliver(id, name, data) {
      if (!mounted || !listening.get(id)?.has(STAGE_EVENT)) return;
      enqueue({ type: 'event', event: STAGE_EVENT, path: [id], data: { name, data }, nodes: {}, viewport: viewport() });
    },
  });
  // For tools and tests: what went wrong in a scene, and what it says about its own picture.
  globalThis.__lpStages = { log: stages.log, report: stages.report, get settled() { return stages.settled; } };
  // ---- Host-authorized raster images (`2.1.0+`): bytes and Blob URLs stay in display ----
  function imageFallbackText(entry) {
    return entry.alt || (chinese ? '图片暂不可用' : 'Image unavailable');
  }
  function showImageFallback(entry) {
    if (entry.img) { entry.img.remove(); entry.img = null; }
    if (!entry.fallback) {
      entry.fallback = document.createElement('span');
      entry.fallback.className = 'lp-host-image-fallback';
      entry.fallback.setAttribute('role', 'img');
      entry.element.replaceChildren(entry.fallback);
    }
    const label = imageFallbackText(entry);
    entry.fallback.textContent = label;
    entry.fallback.setAttribute('aria-label', label);
  }
  function releaseImageKey(key) {
    if (!key) return;
    const asset = imageAssets.get(key);
    if (!asset) return;
    asset.refs = Math.max(0, asset.refs - 1);
    if (asset.refs === 0 && asset.url) {
      URL.revokeObjectURL(asset.url);
      asset.url = null;
    }
  }
  function mountHostImage(id, entry) {
    const key = entry.key;
    if (!key || !launch.imageLimits || typeof launch.loadImage !== 'function') {
      showImageFallback(entry);
      return;
    }
    let asset = imageAssets.get(key);
    if (!asset) {
      asset = { promise: null, bytes: null, mediaType: null, url: null, refs: 0, failed: false };
      imageAssets.set(key, asset);
    }
    asset.refs++;
    entry.heldKey = key;
    if (asset.failed) { showImageFallback(entry); return; }
    const renderImg = url => {
      if (stopped || hostImages.get(id) !== entry || entry.heldKey !== key || !entry.element.isConnected) return;
      if (entry.fallback) { entry.fallback.remove(); entry.fallback = null; }
      const img = document.createElement('img');
      img.className = 'lp-host-image-img';
      img.draggable = false;
      img.decoding = 'async';
      img.alt = entry.alt;
      img.style.objectFit = entry.fit;
      img.onerror = () => {
        if (stopped || hostImages.get(id) !== entry || entry.heldKey !== key) return;
        // Silent visual degradation only; never report decode errors back to QuickJS.
        showImageFallback(entry);
      };
      img.src = url;
      entry.img = img;
      entry.element.replaceChildren(img);
    };
    if (asset.url) { renderImg(asset.url); return; }
    if (asset.bytes && asset.mediaType) {
      asset.url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mediaType }));
      renderImg(asset.url);
      return;
    }
    showImageFallback(entry);
    asset.promise ??= Promise.resolve().then(() => launch.loadImage(key)).then(result => {
      if (stopped) return null;
      asset.bytes = result.bytes;
      asset.mediaType = result.mediaType;
      return asset;
    }, () => {
      asset.failed = true;
      return null;
    });
    asset.promise.then(loaded => {
      if (stopped || hostImages.get(id) !== entry || entry.heldKey !== key || !entry.element.isConnected) return;
      if (!loaded || !loaded.bytes || !loaded.mediaType) { showImageFallback(entry); return; }
      if (!loaded.url) loaded.url = URL.createObjectURL(new Blob([loaded.bytes], { type: loaded.mediaType }));
      renderImg(loaded.url);
    });
  }
  function syncImages() {
    for (const [id, entry] of hostImages) {
      if (entry.element.isConnected) {
        if (entry.heldKey !== entry.key) {
          releaseImageKey(entry.heldKey);
          entry.heldKey = null;
          mountHostImage(id, entry);
        } else if (entry.img) {
          entry.img.alt = entry.alt;
          entry.img.style.objectFit = entry.fit;
        } else if (entry.fallback) {
          const label = imageFallbackText(entry);
          entry.fallback.textContent = label;
          entry.fallback.setAttribute('aria-label', label);
        }
      } else if (!elements.has(id)) {
        releaseImageKey(entry.heldKey);
        entry.heldKey = null;
        hostImages.delete(id);
      }
    }
  }
  // ---- Host-mediated canvas PNG export (`2.1.0+`): trusted display owns button & bytes ----
  const safeAsciiName = /^[A-Za-z0-9 ._\-()]$/;
  function keepNameChar(ch) {
    if (safeAsciiName.test(ch)) return true;
    const cp = ch.codePointAt(0);
    if (cp < 0xa0 || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    return !(cp === 0x2028 || cp === 0x2029 || cp === 0xfeff || (cp >= 0x200b && cp <= 0x200f)
      || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069));
  }
  function sanitizeExportFilename(raw) {
    let base = [...(typeof raw === 'string' ? raw : '')].filter(keepNameChar).join('');
    if (base.slice(-4).toLowerCase() === '.png') base = base.slice(0, -4);
    let start = 0, end = base.length;
    while (start < end && (base[start] === ' ' || base[start] === '.')) start++;
    while (end > start && (base[end - 1] === ' ' || base[end - 1] === '.')) end--;
    base = [...base.slice(start, end)].slice(0, 80).join('');
    end = base.length;
    while (end > 0 && (base[end - 1] === ' ' || base[end - 1] === '.')) end--;
    base = base.slice(0, end);
    return `${base || 'image'}.png`;
  }
  function resolveExportCanvas(targetId) {
    if (!targetId) return null;
    for (const [id, entry] of canvases) {
      const element = elements.get(id);
      if (element && element.isConnected && rootElement.contains(element) && element.id === targetId) {
        return { id, entry, element };
      }
    }
    return null;
  }
  function updateExportButtonsDisabled() {
    for (const entry of canvasExports.values()) {
      if (!entry.button) continue;
      entry.button.disabled = entry.disabled;
      if (exportBusy) {
        entry.button.setAttribute('aria-busy', 'true');
        entry.button.setAttribute('aria-disabled', 'true');
      } else {
        entry.button.removeAttribute('aria-busy');
        entry.button.removeAttribute('aria-disabled');
      }
    }
  }
  function clearExportNote(entry) {
    if (entry.note) { entry.note.remove(); entry.note = null; }
  }
  function showExportNote(entry, message) {
    if (!entry.note) {
      entry.note = document.createElement('p');
      entry.note.className = 'lp-canvas-export-note';
      entry.note.setAttribute('role', 'status');
      entry.note.setAttribute('aria-live', 'polite');
      entry.element.append(entry.note);
    }
    entry.note.textContent = message;
  }
  function handleCanvasExport(id, entry, event) {
    event.stopPropagation();
    if (!event.isTrusted || stopped || paused || !mounted || exportBusy || entry.disabled
      || !launch.canSaveImage || !launch.imageLimits || typeof launch.saveImage !== 'function') return;
    const now = performance.now();
    if (now - lastExportAt < 400) return;
    const resolved = resolveExportCanvas(entry.target);
    if (!resolved) return;
    const { id: canvasId, entry: canvasEntry, element: canvasEl } = resolved;
    const generation = exportGeneration;
    clearExportNote(entry);
    exportBusy = true;
    updateExportButtonsDisabled();
    const finishExport = () => {
      exportBusy = false;
      updateExportButtonsDisabled();
    };
    const stillValid = () =>
      !stopped && !paused && mounted && exportGeneration === generation
      && canvasExports.get(id) === entry && entry.element.isConnected && !entry.disabled && !entry.hidden
      && canvases.get(canvasId) === canvasEntry && elements.get(canvasId) === canvasEl
      && canvasEl.isConnected && canvasEl.id === entry.target;
    try {
      const srcW = Math.max(1, canvasEl.width | 0);
      const srcH = Math.max(1, canvasEl.height | 0);
      const maxSide = launch.imageLimits.max_side;
      const maxPixels = launch.imageLimits.max_pixels;
      let scale = 1;
      if (srcW > maxSide) scale = Math.min(scale, maxSide / srcW);
      if (srcH > maxSide) scale = Math.min(scale, maxSide / srcH);
      if (srcW * srcH * scale * scale > maxPixels) {
        scale = Math.min(scale, Math.sqrt(maxPixels / (srcW * srcH)));
      }
      let outW = Math.max(1, Math.min(maxSide, Math.floor(srcW * scale)));
      let outH = Math.max(1, Math.min(maxSide, Math.floor(srcH * scale)));
      while (outW * outH > maxPixels) {
        if (outW >= outH && outW > 1) outW--;
        else if (outH > 1) outH--;
        else break;
      }
      const offscreen = document.createElement('canvas');
      offscreen.width = outW;
      offscreen.height = outH;
      const ctx = offscreen.getContext('2d');
      if (!ctx) { finishExport(); return; }
      const bg = getComputedStyle(canvasEl).backgroundColor;
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, outW, outH);
      }
      ctx.drawImage(canvasEl, 0, 0, outW, outH);
      offscreen.toBlob(blob => {
        if (!blob || !stillValid()) { finishExport(); return; }
        blob.arrayBuffer().then(buffer => {
          if (!stillValid()) { finishExport(); return; }
          const bytes = new Uint8Array(buffer);
          if (bytes.byteLength < 1) { finishExport(); return; }
          if (bytes.byteLength > launch.imageLimits.max_bytes) {
            showExportNote(entry, chinese ? '图片超过 2 MB 上限，无法导出。' : 'Image exceeds the 2 MB export limit.');
            finishExport();
            return;
          }
          lastExportAt = performance.now();
          launch.saveImage({ filename: sanitizeExportFilename(entry.filename), mediaType: 'image/png', bytes });
          finishExport();
        }, () => finishExport());
      }, 'image/png');
    } catch (_) {
      finishExport();
    }
  }
  function renderCanvasExport(id, entry) {
    if (!launch.canSaveImage || !launch.imageLimits) {
      entry.element.hidden = true;
      entry.element.replaceChildren();
      entry.button = null;
      entry.note = null;
      return;
    }
    entry.element.hidden = entry.hidden;
    if (!entry.button) {
      const button = document.createElement('button');
      button.type = 'button';
      button.addEventListener('click', event => handleCanvasExport(id, entry, event), eventOptions);
      entry.button = button;
      entry.element.replaceChildren(button);
    }
    entry.button.className = `lp-btn lp-btn-${entry.variant}`;
    entry.button.textContent = entry.label || (chinese ? '导出 PNG' : 'Export PNG');
    entry.button.disabled = entry.disabled;
    if (exportBusy) {
      entry.button.setAttribute('aria-busy', 'true');
      entry.button.setAttribute('aria-disabled', 'true');
    } else {
      entry.button.removeAttribute('aria-busy');
      entry.button.removeAttribute('aria-disabled');
    }
    if (entry.ariaLabel) entry.button.setAttribute('aria-label', entry.ariaLabel);
    else entry.button.removeAttribute('aria-label');
    if (entry.title) entry.button.setAttribute('title', entry.title);
    else entry.button.removeAttribute('title');
  }
  function syncCanvasExports() {
    for (const [id, entry] of canvasExports) {
      if (entry.element.isConnected) renderCanvasExport(id, entry);
      else if (!elements.has(id)) canvasExports.delete(id);
    }
  }
  const sink = {
    element(id, tag, svg) {
      const element = document.createElementNS(svg ? SVG_NS : HTML_NS, tag);
      if (tag === 'button') element.type = 'button';
      elements.set(id, element);
      ids.set(element, id);
      if (tag === 'lp-scene3d') scenes.set(id, { element, controller: null, requested: false, note: null });
      if (tag === STAGE_TAG) stages.add(id, element);
      if (tag === HOST_IMAGE_TAG) {
        const entry = { element, key: null, heldKey: undefined, alt: '', fit: 'contain', img: null, fallback: null };
        hostImages.set(id, entry);
        // Always paint the placeholder inside the fixed container first so a missing or
        // invalid initial key still shows its `alt` fallback on frame 1.
        showImageFallback(entry);
      }
      if (tag === CANVAS_EXPORT_TAG) {
        const entry = {
          element, target: null, filename: 'canvas.png', label: '', variant: 'secondary',
          disabled: false, hidden: false, ariaLabel: '', title: '', button: null, note: null,
        };
        canvasExports.set(id, entry);
        renderCanvasExport(id, entry);
      }
      // A program converts pointer positions with the drawing's box, also outside an event.
      if (tag === 'svg') resizeObserver.observe(element);
      if (tag === 'canvas') {
        canvases.set(id, { id, width: 300, height: 150, ratio: 1, sized: false, context: element.getContext('2d'), gradients: new Map(), path: null });
        resizeCanvas(id);
        resizeObserver.observe(element);
      }
    },
    text(id, value) { const node = document.createTextNode(value); elements.set(id, node); },
    data(id, value) { elements.get(id).data = value; },
    insert(parent, child, before) { elements.get(parent).insertBefore(elements.get(child), before === null ? null : elements.get(before)); },
    remove(id) {
      const node = elements.get(id);
      node.remove();
      const forget = current => {
        const key = current.nodeType === 1 ? ids.get(current) : null;
        if (key) {
          elements.delete(key);
          listening.delete(key);
          if (canvases.delete(key) || current.localName === 'svg') resizeObserver.unobserve(current);
          const image = hostImages.get(key);
          if (image) { releaseImageKey(image.heldKey); image.heldKey = null; hostImages.delete(key); }
          canvasExports.delete(key);
          stages.remove(key);
        }
        for (const child of current.childNodes) forget(child);
      };
      forget(node);
      elements.delete(id);
    },
    attribute(id, name, value) {
      const element = elements.get(id), canvas = canvases.get(id);
      const image = hostImages.get(id);
      if (image) {
        if (name === 'image-key') { image.key = value; return; }
        if (name === 'alt') { image.alt = value ?? ''; return; }
        if (name === 'fit') { image.fit = value ?? 'contain'; return; }
      }
      if (stages.has(id) && (name === 'source' || name === 'values' || name === 'label')) { stages.attribute(id, name, value); return; }
      const exporter = canvasExports.get(id);
      if (exporter) {
        if (name === 'target') { exporter.target = value; return; }
        if (name === 'filename') { exporter.filename = value ?? 'canvas.png'; return; }
        if (name === 'label') { exporter.label = value ?? ''; return; }
        if (name === 'variant') { exporter.variant = value ?? 'secondary'; return; }
        if (name === 'disabled') { exporter.disabled = value !== null; return; }
        if (name === 'hidden') { exporter.hidden = value !== null; return; }
        if (name === 'aria-label') { exporter.ariaLabel = value ?? ''; return; }
        if (name === 'title') { exporter.title = value ?? ''; return; }
      }
      if (canvas && (name === 'width' || name === 'height')) {
        const size = Math.floor(Number(value));
        canvas[name] = Number.isFinite(size) && size > 0 ? size : name === 'width' ? 300 : 150;
        resizeCanvas(id);
        return;
      }
      if (name === 'value' && 'value' in element && element.localName !== 'option' && element.localName !== 'progress') {
        const text = value === null ? '' : value;
        if (element.value !== text) element.value = text;
        return;
      }
      if (PROPERTY_ATTRIBUTES.has(name) && name in element) element[name === 'readonly' ? 'readOnly' : name] = value !== null;
      if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);
    },
    style(id, name, value) {
      const element = elements.get(id);
      if (value === null) element.style.removeProperty(name); else element.style.setProperty(name, value);
      if (canvases.has(id) && (name === 'width' || name === 'height')) canvases.get(id).sized = true;
    },
    listen(id, type, on) {
      if (id === 0) { if (on) globalTypes.add(type); else globalTypes.delete(type); attach(type); return; }
      let set = listening.get(id);
      if (!set) listening.set(id, set = new Set());
      if (on) set.add(type); else set.delete(type);
      if (stages.has(id)) return;
      const element = elements.get(id);
      // Both attributes are for tools that drive a program: which events an element handles,
      // and the id `__lpInspect()` reports for it.
      if (set.size) { element.setAttribute('data-lp-on', [...set].join(' ')); element.setAttribute('data-lp-id', String(id)); }
      else { element.removeAttribute('data-lp-on'); element.removeAttribute('data-lp-id'); }
      // Dragging on a drawing must not scroll the page under the finger.
      if ((canvases.has(id) || element.namespaceURI === SVG_NS) && [...set].some(name => /^(pointer|mouse|touch)(down|move|start)/.test(name))) element.style.touchAction = 'none';
      attach(type);
    },
    canvas(id, commands) {
      const canvas = canvases.get(id);
      for (const command of commands) { try { draw(canvas, command); } catch (_) { /* a value the page rejects is skipped */ } }
    },
    focus(id, on) {
      const element = elements.get(id);
      // A program may move focus only within its own frame. While the user works in the Host
      // page, `focus()` would take the keyboard away from the Host, so it is dropped.
      if (on && !document.hasFocus()) { protocol.note('focus', 'outside the program'); return; }
      try { if (on) element.focus({ preventScroll: true }); else element.blur(); } catch (_) { /* not focusable */ }
    },
  };
  const protocol = createProtocol(sink, limits, launch.imageLimits ?? null);
  // A scene object the scene does not draw (beyond its first 500) is left out: it has no box to aim at.
  globalThis.__lpInspect = () => [...listening].filter(entry => entry[1].size && elements.get(entry[0])?.isConnected).flatMap(([id, types]) => {
    const element = elements.get(id);
    const tag = element.localName, type = element.getAttribute('type');
    const scene = tag.startsWith('lp-') && tag !== 'lp-scene3d' ? [...scenes.values()].find(entry => entry.element.contains(element)) : null;
    const rect = scene?.controller ? scene.controller.rect(element) : element.getBoundingClientRect();
    if (!rect) return [];
    const kind = scene ? 'object3d' : tag === 'lp-scene3d' ? 'scene3d' : tag === 'button' ? 'button' : tag === 'select' ? 'select' : tag === 'canvas' ? 'canvas' : tag === 'input' ? (type === 'range' ? 'slider' : type === 'checkbox' || type === 'radio' ? 'checkbox' : 'input') : tag === 'textarea' ? 'input' : element.namespaceURI === SVG_NS ? 'shape' : 'element';
    return [{ id, kind, events: [...types], rect: { x: rect.left ?? rect.x, y: rect.top ?? rect.y, width: rect.width, height: rect.height } }];
  });

  // ---- Page events travel to the program ---------------------------------------------
  const attached = new Set(), handled = new WeakSet();
  const nativeType = type => MOUSE_FROM_POINTER[type] ?? type;
  function attach(type) {
    const native = nativeType(type);
    if (attached.has(native)) return;
    attached.add(native);
    const options = { ...eventOptions, capture: NO_BUBBLE.has(native), passive: false };
    rootElement.addEventListener(native, event => forward(event, false), options);
    window.addEventListener(native, event => forward(event, true), { ...eventOptions, passive: false });
  }
  const wantsType = (set, native, pointerType) => {
    const types = [];
    if (!set) return types;
    if (set.has(native)) types.push(native);
    for (const [mouse, pointer] of Object.entries(MOUSE_FROM_POINTER)) {
      // A finger also produces touch events; a program that handles those must not see the
      // same gesture a second time as mouse events.
      if (pointer === native && set.has(mouse) && !(pointerType === 'touch' && [...set].some(name => name.startsWith('touch')))) types.push(mouse);
    }
    return types;
  };
  function forward(event, fromWindow) {
    if (handled.has(event) || paused || stopped || !mounted) return;
    // Never leak activation, pointer or focus events on trusted export controls into QuickJS.
    if (event.target instanceof Element && event.target.closest?.(CANVAS_EXPORT_TAG)) return;
    handled.add(event);
    const native = event.type, chain = [];
    if (!fromWindow) {
      const nodes = NO_BUBBLE.has(native) ? [event.target] : event.composedPath();
      for (const node of nodes) { if (node === rootElement) break; const id = node.nodeType === 1 ? ids.get(node) : null; if (id) chain.push({ id, node }); }
    }
    const programTypes = new Set();
    const pathFor = type => chain.filter(entry => listening.get(entry.id)?.has(type)).map(entry => entry.id);
    for (const entry of chain) for (const type of wantsType(listening.get(entry.id), native, event.pointerType)) programTypes.add(type);
    for (const type of wantsType(globalTypes, native, event.pointerType)) programTypes.add(type);
    if (!programTypes.size) return;
    const target = chain[0]?.node ?? null, targetId = chain[0]?.id ?? 0;
    const interactive = target && /^(input|textarea|select|button)$/.test(target.localName);
    if (native === 'keydown' && SCROLL_KEYS.has(event.key) && !interactive) event.preventDefault();
    if (native === 'wheel') event.preventDefault();
    if (native === 'touchmove' && event.cancelable) event.preventDefault();
    if (native === 'pointerdown' && target && !interactive && event.isTrusted) { try { target.setPointerCapture(event.pointerId); } catch (_) { /* pointer already gone */ } }
    for (const type of programTypes) {
      const path = pathFor(type);
      if (globalTypes.has(type)) path.push(0);
      if (!path.length) continue;
      const message = { type: 'event', event: type, path, data: payload(event, type, target, targetId), nodes: {}, viewport: viewport() };
      for (const entry of chain) message.nodes[entry.id] = describe(entry.node, entry.id);
      if (MOVES.has(type)) { pendingMoves.set(type, message); moveTask ??= requestAnimationFrame(flushMoves); }
      else { flushMoves(); enqueue(message); }
    }
  }
  function flushMoves() {
    if (moveTask !== null) cancelAnimationFrame(moveTask);
    moveTask = null;
    for (const message of pendingMoves.values()) enqueue(message);
    pendingMoves.clear();
  }
  function describe(node, id) {
    const out = { rect: rectOf(node, id) };
    if ('value' in node && node.localName !== 'button' && node.localName !== 'option') out.value = node.value;
    if (node.localName === 'input' && (node.type === 'checkbox' || node.type === 'radio')) out.checked = node.checked;
    return out;
  }
  function point(source, target, targetId) {
    let clientX = source.clientX, clientY = source.clientY, offsetX = 0, offsetY = 0;
    if (target) {
      const rect = target.getBoundingClientRect(), canvas = canvases.get(targetId);
      const scaleX = canvas && rect.width ? canvas.width / rect.width : 1, scaleY = canvas && rect.height ? canvas.height / rect.height : 1;
      offsetX = (clientX - rect.left) * scaleX; offsetY = (clientY - rect.top) * scaleY;
      clientX = rect.left + offsetX; clientY = rect.top + offsetY;
    }
    return { clientX, clientY, pageX: clientX, pageY: clientY, screenX: clientX, screenY: clientY, x: clientX, y: clientY, offsetX, offsetY };
  }
  function payload(event, type, target, targetId) {
    const data = { timeStamp: event.timeStamp, shiftKey: !!event.shiftKey, ctrlKey: !!event.ctrlKey, altKey: !!event.altKey, metaKey: !!event.metaKey };
    if (type.startsWith('key')) return { ...data, key: String(event.key).slice(0, 32), code: String(event.code).slice(0, 32), repeat: !!event.repeat, keyCode: event.keyCode, which: event.keyCode };
    if (type.startsWith('touch')) {
      const touches = list => Array.from(list).slice(0, 5).map(touch => ({ identifier: touch.identifier, ...point(touch, target, targetId) }));
      return { ...data, touches: touches(event.touches), changedTouches: touches(event.changedTouches), targetTouches: touches(event.targetTouches) };
    }
    if (type === 'wheel') return { ...data, ...point(event, target, targetId), deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode };
    if (type.startsWith('pointer') || type.startsWith('mouse') || type === 'click' || type === 'dblclick') {
      // The scene module adds where the pointer's ray met a picked 3D object, in scene units.
      const at = event.lpPoint;
      if (Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)) data.point = at.map(Number);
      return { ...data, ...point(event, target, targetId), button: event.button ?? 0, buttons: event.buttons ?? 0, detail: event.detail ?? 0, movementX: event.movementX ?? 0, movementY: event.movementY ?? 0, pointerId: event.pointerId ?? 1, pointerType: event.pointerType ?? 'mouse', isPrimary: event.isPrimary ?? true, pressure: event.pressure ?? 0 };
    }
    return data;
  }

  // ---- One message at a time to the Worker, with a watchdog ---------------------------
  function stop() {
    if (stopped) return;
    stopped = true;
    events.abort();
    resizeObserver.disconnect();
    sizeObserver.disconnect();
    for (const scene of scenes.values()) scene.controller?.dispose();
    scenes.clear();
    stages.stop();
    for (const asset of imageAssets.values()) if (asset.url) URL.revokeObjectURL(asset.url);
    imageAssets.clear();
    hostImages.clear();
    exportGeneration++;
    canvasExports.clear();
    clearTimeout(busyTimer);
    clearTimeout(timerTask);
    for (const call of pendingCalls.values()) clearTimeout(call.timer);
    pendingCalls.clear();
    cancelAnimationFrame(frameTask);
    cancelAnimationFrame(moveTask);
    cancelAnimationFrame(firstFrameTask);
    cancelAnimationFrame(sizeTask);
    queue.length = 0;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    // Termination is a request; the Host measures resource exit separately.
  }
  function fail(code) { if (!stopped) { notify('failed', { code }); stop(); } }
  function armBusy() {
    clearTimeout(busyTimer);
    if (busy && !paused) {
      busy.started = performance.now();
      busyTimer = setTimeout(() => fail('worker_timeout'), busy.remaining);
    }
  }
  function pump() {
    if (stopped || paused || busy || !queue.length) return;
    const item = queue.shift();
    busy = { id: ++rpcSequence, type: item.type, revision: item.type === 'state' || item.type === 'boot' ? item.state.revision : null, remaining: item.type === 'boot' ? hostLimits.first_frame_ms : hostLimits.worker_timeout_ms, started: performance.now() };
    armBusy();
    worker.postMessage({ ...item, id: busy.id });
  }
  function enqueue(item, priority = false) {
    if (stopped) return;
    if (item.type === 'state' || item.type === 'layout' || item.type === 'frame' || item.type === 'environment') {
      const old = queue.findIndex(entry => entry.type === item.type);
      if (old >= 0) queue.splice(old, 1);
    }
    if (queue.length >= 64) {
      // Input arriving faster than the program handles it: keep the newest, drop moves first.
      const move = queue.findIndex(entry => entry.type === 'event' && MOVES.has(entry.event));
      if (move >= 0) queue.splice(move, 1); else { fail('input_limit'); return; }
    }
    if (priority) queue.unshift(item); else queue.push(item);
    pump();
  }
  function schedule() {
    if (paused || stopped || !mounted) return;
    if (wants.frame) {
      clearTimeout(timerTask); timerTask = null;
      frameTask ??= requestAnimationFrame(now => {
        frameTask = null;
        if (paused || stopped) return;
        // Wait for the current turn and user input; never queue frames that are already late.
        if (busy || queue.length) { schedule(); return; }
        enqueue({ type: 'frame', now: now - epoch, animate: true, viewport: viewport() });
      });
    } else if (wants.timer >= 0 && timerTask === null) {
      timerTask = setTimeout(() => { timerTask = null; if (!paused && !stopped) enqueue({ type: 'frame', now: performance.now() - epoch, animate: false, viewport: viewport() }); }, Math.min(wants.timer, 60000));
    }
  }
  function setPaused(value) {
    if (paused === value || stopped) return;
    paused = value;
    cancelAnimationFrame(frameTask); frameTask = null;
    clearTimeout(timerTask); timerTask = null;
    rootElement.inert = paused;
    for (const scene of scenes.values()) scene.controller?.setPaused(paused);
    stages.setPaused(paused);
    if (paused) {
      exportGeneration++;
      pausedAt = performance.now();
      if (busy) busy.remaining = Math.max(1, busy.remaining - (performance.now() - busy.started));
      clearTimeout(busyTimer);
      pendingMoves.clear();
      for (let index = queue.length - 1; index >= 0; index--) if (['event', 'frame', 'layout'].includes(queue[index].type)) queue.splice(index, 1);
    } else {
      // Time spent hidden is not animation time: the program's clock resumes where it stopped.
      if (pausedAt !== null) epoch += performance.now() - pausedAt;
      pausedAt = null;
      const boot = queue.find(item => item.type === 'boot');
      if (boot) boot.state = state;
      else enqueue({ type: 'state', state }, true);
      armBusy();
      pump();
      schedule();
    }
  }
  function acknowledge(revision) {
    // Confirm the first real paint of each state revision the program has rendered.
    if (revision === null || paintedRevision === revision) return;
    pendingRevision = revision;
    if (firstFrameTask !== null) return;
    firstFrameTask = requestAnimationFrame(() => {
      firstFrameTask = null;
      const current = pendingRevision;
      if (paused || stopped || current !== state.revision || paintedRevision === current) return;
      paintedRevision = current;
      stats.firstPaintMs ??= performance.now() - started;
      notify('first_frame', { state_revision: current });
    });
  }
  const sizeObserver = new ResizeObserver(() => {
    sizeTask ??= requestAnimationFrame(() => {
      sizeTask = null;
      const height = Math.ceil(rootElement.getBoundingClientRect().height);
      if (stopped || height === lastHeight) return;
      // Content sized in viewport units can still chase the frame. After a run of quick,
      // ever larger reports the height stops growing; it may still shrink.
      const now = performance.now();
      growth = height > lastHeight && now - lastReport < 400 ? growth + 1 : 0;
      lastReport = now;
      if (growth > 10) return;
      lastHeight = height;
      notify('content_size', { width: Math.ceil(host.clientWidth), height: Math.min(height, 100000) });
    });
  });
  sizeObserver.observe(rootElement);

  document.addEventListener('visibilitychange', () => setPaused(hostPaused || document.visibilityState === 'hidden'), eventOptions);
  addEventListener('pagehide', event => (event.persisted ? setPaused(true) : stop()), eventOptions);
  addEventListener('pageshow', () => setPaused(hostPaused || document.visibilityState === 'hidden'), eventOptions);
  addEventListener('resize', () => { if (ready && !paused && mounted) enqueue({ type: 'layout', nodes: {}, viewport: viewport() }); }, eventOptions);

  worker.onerror = () => fail('worker_failed');
  worker.onmessageerror = () => fail('worker_failed');
  worker.onmessage = event => {
    if (stopped) return;
    const message = event.data;
    try {
      if (message.type === 'ready') {
        ready = true;
        notify('ready');
      } else if (message.type === 'turn') {
        if (busy?.id !== message.id) return;
        const revision = busy.revision, kind = busy.type;
        clearTimeout(busyTimer);
        busy = null;
        const painting = performance.now();
        protocol.applyAll(message.ops);
        if (scenes.size && message.ops.length) syncScenes();
        if (message.ops.length) stages.sync();
        if (hostImages.size && message.ops.length) syncImages();
        if (canvasExports.size && message.ops.length) syncCanvasExports();
        if (kind === 'boot') mounted = true;
        if (message.wants) wants = message.wants;
        stats.turns++;
        stats.turnMs.push(message.ms); if (stats.turnMs.length > 120) stats.turnMs.shift();
        stats.paintMs.push(performance.now() - painting); if (stats.paintMs.length > 120) stats.paintMs.shift();
        stats.dropped = protocol.unsupported();
        if (message.logs?.length) (stats.logs ??= []).push(...message.logs.slice(0, 50 - (stats.logs?.length ?? 0)));
        acknowledge(revision);
        pump();
        schedule();
      } else if (message.type === 'envelope') {
        const envelope = parseEnvelope(message.envelope);
        if (!Object.keys(identity).every(key => envelope[key] === identity[key])) { fail('invalid_runtime_message'); return; }
        if (envelope.kind === 'report') { transport(envelope); return; }
        if (pendingCalls.has(envelope.request_id)) { fail('request_conflict'); return; }
        // Host actions have a total deadline of at most 60 seconds, including authorization:
        // a 25 s out-of-frame confirmation plus a 60 s action budget, plus a margin.
        const waitMs = envelope.kind === 'invoke' ? 86000 : 30000;
        const call = { timer: setTimeout(() => {
          pendingCalls.delete(envelope.request_id);
          enqueue({ type: 'result', envelope: { ...identity, request_id: envelope.request_id, kind: 'result', payload: envelope.kind === 'invoke' ? { ok: true, value: { status: 'unknown', code: 'result_timeout' } } : { ok: false, error: { code: 'result_timeout' } } } });
        }, waitMs) };
        pendingCalls.set(envelope.request_id, call);
        transport(envelope);
      } else if (message.type === 'local-result') {
        enqueue(message);
      } else if (message.type === 'failed') {
        stats.failure = { code: message.code, detail: message.detail, logs: message.logs };
        fail(message.code);
      } else fail('invalid_runtime_message');
    } catch (error) {
      if (error instanceof ProtocolError) stats.failure = { code: error.code, operation: error.operation };
      fail(error instanceof ProtocolError ? error.code : 'invalid_runtime_message');
    }
  };
  enqueue({ type: 'boot', identity, sourceText: launch.sourceText, state, environment: launch.environment, viewport: viewport() });

  return raw => {
    if (stopped) return;
    try {
      const message = parseEnvelope(raw);
      if (!Object.keys(identity).every(key => message[key] === identity[key])) return;
      if (message.kind === 'state') {
        const next = parseAegisState(message.payload);
        if (next.revision < state.revision) return;
        if (next.revision === state.revision && stable(next.inputs) !== stable(state.inputs)) { fail('state_conflict'); return; }
        state = next;
        const boot = queue.find(item => item.type === 'boot');
        if (boot) boot.state = state;
        else enqueue({ type: 'state', state }, true);
      } else if (message.kind === 'result') {
        const call = pendingCalls.get(message.request_id);
        if (!call) return;
        clearTimeout(call.timer);
        pendingCalls.delete(message.request_id);
        enqueue({ type: 'result', envelope: message });
      } else if (message.kind === 'environment') {
        // A new look without a restart: the page changes now, the program redraws on its next turn.
        applyEnvironment(message.payload);
        const boot = queue.find(item => item.type === 'boot');
        if (boot) boot.environment = message.payload;
        else enqueue({ type: 'environment', environment: message.payload }, true);
      } else if (message.kind === 'pause') { hostPaused = true; setPaused(true); }
      else if (message.kind === 'resume') { hostPaused = false; setPaused(document.visibilityState === 'hidden'); }
      else if (message.kind === 'dispose') stop();
      else fail('invalid_runtime_message');
    } catch (_) { fail('invalid_runtime_message'); }
  };
}
globalThis.__littlepressStart = start;
