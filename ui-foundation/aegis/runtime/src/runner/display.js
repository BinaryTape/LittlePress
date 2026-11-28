import {
  PROGRAM_RUNTIME_LIMITS as limits,
  parseAegisEnvelope, parseAegisFrame, parseAegisInput, parseAegisState,
} from '@littlepress/ui-foundation-contracts/aegis-runtime';

const palettes = {
  light: {background:'#ffffff', foreground:'#17212b', muted:'#53657a', accent:'#155eaf', positive:'#176b3b', danger:'#b42318'},
  dark: {background:'#111821', foreground:'#f2f6fa', muted:'#a0b1c5', accent:'#78baff', positive:'#7bdca4', danger:'#ffaaa5'},
};
const stable = value => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? `[${value.map(stable).join(',')}]`
  : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;

function start(launch, transport) {
  const root = document.getElementById('program');
  const identity = launch.identity;
  const chinese = launch.environment.locale.startsWith('zh');
  document.documentElement.lang = chinese ? 'zh-Hans' : 'en';
  const text = chinese ? {in:'放大', out:'缩小', hint:'Tab 切换控件，Enter 操作，方向键移动。', region:'交互控件'}
    : {in:'Zoom in', out:'Zoom out', hint:'Tab reaches controls. Enter activates; arrows move.', region:'Interactive controls'};
  const colors = palettes[launch.environment.theme === 'dark' ? 'dark' : 'light'];
  let state = parseAegisState(launch.state), frame, ready = false, lastPaintedRevision = null, stopped = false;
  let hostPaused = false, paused = document.visibilityState === 'hidden';
  let sequence = 0, rpcSequence = 0, busy, busyTimer, heartbeat, paintTask, moveTask, resizeTask, resizeSent = false;
  let drag, pendingMove, cssWidth = 0, cssHeight = 0, firstFrameTask = null, firstFrameRevision = null;
  let zoomUsed = false;
  let tickTask = null, lastTick = null;
  const buttons = new Map(), queue = [], pendingCalls = new Map();
  const events = new AbortController();
  const eventOptions = {signal: events.signal};
  const style = document.createElement('style');
  style.textContent = `
    html,body{background:${colors.background};color:${colors.foreground};font:14px/1.5 system-ui,sans-serif;color-scheme:${launch.environment.theme === 'dark' ? 'dark' : 'light'}}
    /* Quick repeated taps on controls must not zoom the page; pinch zoom stays available. */
    html{touch-action:manipulation}
    *{box-sizing:border-box}#program{padding:12px;max-width:100%;overflow-wrap:anywhere}
    canvas{display:block;width:100%;border:1px solid ${colors.muted};border-radius:8px;touch-action:none}
    .lp-tools,.lp-targets{display:flex;gap:8px;flex-wrap:wrap;margin-block:8px}
    button{font:inherit;color:inherit;background:${colors.background};border:1px solid ${colors.muted};border-radius:6px;min-height:44px;padding:8px;max-width:100%;overflow-wrap:anywhere;text-align:start;cursor:pointer}
    button[aria-current=true]{border:2px solid ${colors.accent};padding:7px;font-weight:650}
    button:focus-visible{outline:3px solid ${colors.accent};outline-offset:3px}
    button[aria-disabled=true]{cursor:default}p{margin-block:8px}.lp-hint{color:${colors.muted}}
    #program[data-layout=compact]{padding:0}
    #program[data-layout=compact] canvas{border:0;border-radius:0;touch-action:pan-y}
    #program[data-layout=compact]>.lp-summary{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
    #program[data-layout=compact] .lp-targets{margin:0;gap:6px}
    #program[data-layout=compact] .lp-targets button{border-color:#dedede;font-size:.86rem;min-height:48px;flex:1 1 auto;text-align:center;padding:8px 10px;color:${colors.foreground}}
    #program[data-layout=compact] .lp-targets button[aria-current=true]{border-color:${colors.foreground};background:${colors.foreground};color:${colors.background};padding:7px 9px}
  `;
  document.head.append(style);
  const summary = document.createElement('p');
  summary.className = 'lp-summary';
  summary.setAttribute('role', 'status');
  summary.setAttribute('aria-live', 'polite');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d', {alpha:false});
  if (!context) throw new Error('canvas_unavailable');
  const tools = document.createElement('div');
  tools.className = 'lp-tools';
  const targetList = document.createElement('div');
  targetList.className = 'lp-targets';
  targetList.setAttribute('role', 'group');
  targetList.setAttribute('aria-label', text.region);
  const hint = document.createElement('p');
  hint.id = 'lp-keyboard-hint';
  hint.className = 'lp-hint';
  hint.textContent = text.hint;
  root.replaceChildren(summary, canvas, tools, targetList, hint);
  const notify = (kind, payload = {}, requestId = `runner-${++sequence}`) => {
    if (!stopped) transport(parseAegisEnvelope({...identity, request_id:requestId, kind, payload}));
  };
  const workerUrl = URL.createObjectURL(new Blob([launch.workerSource], {type:'text/javascript'}));
  const worker = new Worker(workerUrl, {name:'LittlePress program'});
  URL.revokeObjectURL(workerUrl);

  function stop() {
    if (stopped) return;
    stopped = true;
    events.abort();
    observer.disconnect();
    clearInterval(heartbeat);
    clearTimeout(busyTimer);
    for (const call of pendingCalls.values()) clearTimeout(call.timer);
    pendingCalls.clear();
    cancelAnimationFrame(paintTask);
    cancelAnimationFrame(moveTask);
    cancelAnimationFrame(resizeTask);
    cancelAnimationFrame(firstFrameTask);
    cancelAnimationFrame(tickTask);
    queue.length = 0;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    // Termination is a request; the Host measures resource exit separately.
  }
  function fail(code) { if (!stopped) { notify('failed', {code}); stop(); } }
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
    busy = {id:++rpcSequence, resize:item.type === 'input' && item.input.type === 'resize', remaining:item.type === 'boot' ? limits.first_frame_ms : limits.worker_timeout_ms, started:performance.now()};
    armBusy();
    worker.postMessage({...item, id:busy.id});
  }
  function enqueue(item, priority = false) {
    if (stopped) return;
    if (item.type === 'state') {
      const old = queue.findIndex(entry => entry.type === 'state');
      if (old >= 0) queue.splice(old, 1);
    }
    if (item.type === 'input' && ['pointermove', 'resize'].includes(item.input.type)) {
      const tail = queue.length - 1;
      const old = item.input.type === 'pointermove'
        ? tail >= 0 && queue[tail].type === 'input' && queue[tail].input.type === 'pointermove'
          && queue[tail].input.target_id === item.input.target_id && queue[tail].input.revision === item.input.revision ? tail : -1
        : queue.findIndex(entry => entry.type === 'input' && entry.input.type === 'resize');
      if (old >= 0) {
        if (item.input.type === 'pointermove') {
          try { item.input = parseAegisInput({...item.input, dx:item.input.dx+queue[old].input.dx, dy:item.input.dy+queue[old].input.dy}); }
          catch (_) { fail('invalid_input'); return; }
        }
        queue.splice(old, 1);
      }
    }
    if (queue.length >= limits.action_pending + 2) { fail('input_limit'); return; }
    if (priority) queue.unshift(item); else queue.push(item);
    pump();
  }
  function input(type, fields = {}) {
    if (paused || !ready || stopped || !frame || frame.state_revision !== state.revision) return false;
    let value;
    try { value = parseAegisInput({type, target_id:null, x:0, y:0, dx:0, dy:0, width:cssWidth, height:cssHeight, revision:state.revision, ...fields}); }
    catch (_) { fail('invalid_input'); return false; }
    if (value.target_id !== null && !frame.targets.some(target => target.id === value.target_id)) return false;
    if (type === 'zoom') zoomUsed = true;
    enqueue({type:'input', input:value});
    return !stopped;
  }
  function scheduleTick() {
    if (tickTask !== null || paused || stopped || !frame?.animate) return;
    tickTask = requestAnimationFrame(now => {
      tickTask = null;
      if (paused || stopped || !frame?.animate) { lastTick = null; return; }
      // Wait for the current callback and user inputs; never queue historical ticks.
      if (busy || queue.length) { scheduleTick(); return; }
      const elapsed = lastTick === null ? 0 : Math.min(250, Math.max(0, now - lastTick));
      lastTick = now;
      input('tick', {elapsed_ms:elapsed});
    });
  }
  function setPaused(value) {
    if (paused === value || stopped) return;
    paused = value;
    lastTick = null;
    cancelAnimationFrame(tickTask);
    tickTask = null;
    for (const button of root.querySelectorAll('button')) button.setAttribute('aria-disabled', String(paused));
    if (paused) {
      if (busy) busy.remaining = Math.max(1, busy.remaining - (performance.now() - busy.started));
      clearTimeout(busyTimer);
      cancelAnimationFrame(paintTask);
      cancelAnimationFrame(moveTask);
      pendingMove = null;
      drag = null;
      for (let index = queue.length - 1; index >= 0; index--) if (queue[index].type === 'input' || queue[index].type === 'ping') queue.splice(index, 1);
    } else {
      resizeSent = false;
      // A document first shown after mounting must boot before receiving state.
      const boot = queue.find(item => item.type === 'boot');
      if (boot) boot.state = state;
      else enqueue({type:'state', state}, true);
      armBusy();
      paint();
      pump();
    }
  }
  for (const [label, step] of [[text.out,-1], [text.in,1]]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => input('zoom', {dy:step}), eventOptions);
    tools.append(button);
  }
  function compactHeight() {
    if (!frame || zoomUsed || !frame.targets.length || frame.targets.some(target => target.movable)) return null;
    let bottom = 0;
    for (const primitive of frame.primitives) {
      let left, right, top, edge;
      if (primitive.type === 'rect') {
        left = primitive.x; right = primitive.x + primitive.width;
        top = primitive.y; edge = primitive.y + primitive.height;
      } else if (primitive.type === 'circle') {
        left = primitive.x - primitive.radius; right = primitive.x + primitive.radius;
        top = primitive.y - primitive.radius; edge = primitive.y + primitive.radius;
      } else if (primitive.type === 'text') {
        context.font = `${primitive.size}px system-ui,sans-serif`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        const metrics = context.measureText(primitive.text);
        left = primitive.x - metrics.actualBoundingBoxLeft;
        right = primitive.x + metrics.actualBoundingBoxRight;
        top = primitive.y - metrics.actualBoundingBoxAscent;
        edge = primitive.y + metrics.actualBoundingBoxDescent;
      } else {
        const points = primitive.type === 'line'
          ? [{x:primitive.x1,y:primitive.y1},{x:primitive.x2,y:primitive.y2}] : primitive.points;
        // A polyline's miter join can extend beyond half its stroke width.
        const stroke = primitive.width / 2 * (primitive.type === 'polyline' && context.lineJoin === 'miter' ? context.miterLimit : 1);
        left = Math.min(...points.map(point => point.x)) - stroke;
        right = Math.max(...points.map(point => point.x)) + stroke;
        top = Math.min(...points.map(point => point.y)) - stroke;
        edge = Math.max(...points.map(point => point.y)) + stroke;
      }
      // Static content may still need zoom to reach geometry outside the viewport.
      if (left < 0 || right > cssWidth || top < 0) return null;
      bottom = Math.max(bottom, edge);
    }
    // A nonmovable target does not imply a short drawing. Keep all content
    // within the compact canvas, or retain the original diagram viewport.
    const height = Math.max(92, Math.ceil(bottom + 12));
    return height <= 420 ? height : null;
  }
  function renderTargets() {
    const compact = compactHeight() !== null;
    root.dataset.layout = compact ? 'compact' : 'diagram';
    tools.hidden = compact;
    hint.hidden = compact;
    tools.style.display = compact ? 'none' : '';
    const ids = new Set(frame.targets.map(target => target.id));
    let removedFocus = false;
    for (const [id, button] of buttons) if (!ids.has(id)) {
      removedFocus ||= document.activeElement === button;
      button.remove(); buttons.delete(id);
    }
    let index = 0;
    for (const target of frame.targets) {
      let button = buttons.get(target.id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.onclick = () => input('activate', {target_id:target.id});
        button.onkeydown = event => {
          const current = frame?.targets.find(value => value.id === target.id);
          if (!current?.movable || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          const step = event.shiftKey ? 20 : 10;
          input('move', {target_id:target.id, dx:event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, dy:event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0});
        };
        buttons.set(target.id, button);
      }
      const label = `${target.selected ? '✓ ' : ''}${target.label}`;
      if (button.textContent !== label) button.textContent = label;
      button.setAttribute('aria-label', target.label);
      button.setAttribute('aria-current', String(target.selected));
      button.setAttribute('aria-disabled', String(paused));
      if (target.movable) button.setAttribute('aria-describedby', hint.id); else button.removeAttribute('aria-describedby');
      if (targetList.children[index] !== button) {
        const focused = document.activeElement === button;
        targetList.insertBefore(button, targetList.children[index] ?? null);
        if (focused) button.focus({preventScroll:true});
      }
      index++;
    }
    if (removedFocus) {
      const selected = frame.targets.find(target => target.selected) ?? frame.targets[0];
      const next = selected ? buttons.get(selected.id) : summary;
      if (next === summary) summary.tabIndex = -1;
      next?.focus();
    }
  }
  function paint() {
    cancelAnimationFrame(paintTask);
    if (paused || stopped || !frame || frame.state_revision !== state.revision) return;
    paintTask = requestAnimationFrame(() => {
      if (paused || stopped || !frame || frame.state_revision !== state.revision) return;
      const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(limits.canvas_pixels / Math.max(1, cssWidth * cssHeight)));
      const width = Math.max(1, Math.floor(cssWidth * ratio)), height = Math.max(1, Math.floor(cssHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      context.setTransform(width / cssWidth, 0, 0, height / cssHeight, 0, 0);
      context.fillStyle = colors.background;
      context.fillRect(0, 0, cssWidth, cssHeight);
      for (const primitive of frame.primitives) {
        context.fillStyle = context.strokeStyle = colors[primitive.color];
        if (primitive.type === 'rect') context.fillRect(primitive.x, primitive.y, primitive.width, primitive.height);
        else if (primitive.type === 'circle') { context.beginPath(); context.arc(primitive.x, primitive.y, primitive.radius, 0, Math.PI * 2); context.fill(); }
        else if (primitive.type === 'text') { context.font = `${primitive.size}px system-ui,sans-serif`; context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(primitive.text, primitive.x, primitive.y); }
        else {
          context.lineWidth = primitive.width;
          context.beginPath();
          const points = primitive.type === 'line' ? [{x:primitive.x1,y:primitive.y1},{x:primitive.x2,y:primitive.y2}] : primitive.points;
          points.forEach((point,index) => index ? context.lineTo(point.x,point.y) : context.moveTo(point.x,point.y));
          context.stroke();
        }
      }
      if (summary.textContent !== frame.summary) summary.textContent = frame.summary;
      renderTargets();
      resize();
      scheduleTick();
      if (lastPaintedRevision !== frame.state_revision) {
        const revision = frame.state_revision;
        // A program that animates from its first frame repaints every display frame. Cancelling
        // the pending acknowledgement on each repaint would starve it, so keep it unless the
        // revision changed; the callback still re-checks that this revision is current.
        if (firstFrameTask !== null && firstFrameRevision === revision) return;
        cancelAnimationFrame(firstFrameTask);
        firstFrameRevision = revision;
        firstFrameTask = requestAnimationFrame(() => {
          firstFrameTask = null;
          const resizing = busy?.resize || queue.some(item => item.type === 'input' && item.input.type === 'resize');
          if (!paused && !stopped && !resizing && lastPaintedRevision !== revision && frame?.state_revision === revision && state.revision === revision) {
            // A state update can overtake the first paint acknowledgement en route
            // to the Host. Confirm the first real paint of each newer revision too.
            lastPaintedRevision = revision;
            notify('first_frame', {state_revision:revision});
          }
        });
      }
    });
  }
  function resize() {
    const compact = root.dataset.layout === 'compact';
    const width = Math.max(1, root.clientWidth - (compact ? 0 : 24));
    const controlsHeight = root.getBoundingClientRect().height - canvas.getBoundingClientRect().height;
    const minimumHeight = frame && frame.targets.length > 11 ? 320 : 180;
    const height = compact ? compactHeight() ?? 180 : Math.max(minimumHeight, Math.min(420, Math.floor(window.innerHeight - controlsHeight - 4)));
    if (width === cssWidth && height === cssHeight) return;
    cssWidth = width;
    cssHeight = height;
    canvas.style.height = `${height}px`;
    paint();
    resizeSent = input('resize');
  }
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(resizeTask);
    resizeTask = requestAnimationFrame(resize);
  });
  observer.observe(root);
  resize();
  const point = event => {
    const rect = canvas.getBoundingClientRect();
    return {x:(event.clientX - rect.left) * cssWidth / rect.width, y:(event.clientY - rect.top) * cssHeight / rect.height};
  };
  canvas.addEventListener('pointerdown', event => {
    if (paused || stopped || !frame || frame.state_revision !== state.revision || !event.isPrimary) return;
    const p = point(event);
    const target = [...frame.targets].reverse().find(value => p.x >= value.x && p.x <= value.x + value.width && p.y >= value.y && p.y <= value.y + value.height);
    if (!target) return;
    canvas.setPointerCapture(event.pointerId);
    drag = {id:target.id, start:p, last:p, revision:state.revision, moved:false, movable:target.movable};
    input('pointerdown', {target_id:target.id, ...p});
  }, eventOptions);
  function flushMove() {
    if (!pendingMove) return;
    const value = pendingMove;
    pendingMove = null;
    input('pointermove', value);
  }
  canvas.addEventListener('pointermove', event => {
    if (!drag || drag.revision !== state.revision || !drag.movable) return;
    const p = point(event);
    drag.moved ||= Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 4;
    if (!drag.moved) return;
    pendingMove = {target_id:drag.id, ...p, dx:(pendingMove?.dx ?? 0)+p.x-drag.last.x, dy:(pendingMove?.dy ?? 0)+p.y-drag.last.y};
    drag.last = p;
    cancelAnimationFrame(moveTask);
    moveTask = requestAnimationFrame(flushMove);
  }, eventOptions);
  const endPointer = (event, cancelled) => {
    cancelAnimationFrame(moveTask);
    flushMove();
    if (drag && drag.revision === state.revision) {
      input('pointerup', {target_id:drag.id, ...point(event)});
      if (!cancelled && !drag.moved) input('activate', {target_id:drag.id});
    }
    drag = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerup', event => endPointer(event, false), eventOptions);
  canvas.addEventListener('pointercancel', event => endPointer(event, true), eventOptions);
  canvas.addEventListener('wheel', event => {
    if (root.dataset.layout === 'compact') return;
    event.preventDefault();
    input('zoom', {dy:event.deltaY < 0 ? 1 : -1});
  }, {...eventOptions, passive:false});
  document.addEventListener('visibilitychange', () => setPaused(hostPaused || document.visibilityState === 'hidden'), eventOptions);
  addEventListener('pagehide', event => event.persisted ? setPaused(true) : stop(), eventOptions);
  addEventListener('pageshow', () => setPaused(hostPaused || document.visibilityState === 'hidden'), eventOptions);
  addEventListener('resize', resize, eventOptions);
  // When focus moves to the Host page (for example its confirmation bar), the browser drops this
  // frame's focused element. When the Host gives focus back to the frame, return it to the target
  // control the user was on, so Enter and Tab continue from there. Tabbing in focuses a control
  // itself, and a pointer press into the frame decides focus by itself.
  let lastFocusedControl = null, lastPointerDown = -Infinity;
  document.addEventListener('focusin', event => {
    if (event.target instanceof HTMLButtonElement) lastFocusedControl = event.target;
  }, eventOptions);
  addEventListener('pointerdown', () => { lastPointerDown = performance.now(); }, {...eventOptions, capture:true});
  addEventListener('focus', () => setTimeout(() => {
    if (stopped || performance.now() - lastPointerDown < 500) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (lastFocusedControl?.isConnected) lastFocusedControl.focus({preventScroll:true});
  }, 0), eventOptions);
  worker.onerror = () => fail('worker_failed');
  worker.onmessageerror = () => fail('worker_failed');
  worker.onmessage = event => {
    if (stopped) return;
    const message = event.data;
    try {
      if (message.type === 'ready') {
        ready = true;
        if (busy) { busy.remaining = limits.worker_timeout_ms; armBusy(); }
        notify('ready');
      } else if (message.type === 'ack') {
        if (busy?.id !== message.id) return;
        const resized = busy.resize;
        clearTimeout(busyTimer);
        busy = null;
        pump();
        scheduleTick();
        if (frame && !resizeSent) resizeSent = input('resize');
        // A program may acknowledge resize without presenting another frame.
        if (resized && frame && lastPaintedRevision !== frame.state_revision) paint();
      } else if (message.type === 'frame') {
        const next = parseAegisFrame(message.frame);
        if (next.state_revision !== state.revision) return;
        frame = next;
        if (!frame.animate) { lastTick = null; cancelAnimationFrame(tickTask); tickTask = null; }
        paint();
      } else if (message.type === 'envelope') {
        const envelope = parseAegisEnvelope(message.envelope);
        if (!Object.keys(identity).every(key => envelope[key] === identity[key])) { fail('invalid_runtime_message'); return; }
        if (pendingCalls.has(envelope.request_id)) { fail('request_conflict'); return; }
        // Host actions have a total deadline of at most 60 seconds, including authorization.
        // 25 s out-of-frame confirmation plus a 60 s action budget, plus a margin.
        const waitMs = envelope.kind === 'invoke' ? 86000 : 30000;
        const call = {timer:setTimeout(() => {
          pendingCalls.delete(envelope.request_id);
          enqueue({type:'result', envelope:{...identity, request_id:envelope.request_id, kind:'result', payload:envelope.kind === 'invoke' ? {ok:true,value:{status:'unknown',code:'result_timeout'}} : {ok:false,error:{code:'result_timeout'}}}});
        }, waitMs)};
        pendingCalls.set(envelope.request_id, call);
        transport(envelope);
      } else if (message.type === 'local-result') {
        enqueue(message);
      } else if (message.type === 'failed') fail(message.code);
      else fail('invalid_runtime_message');
    } catch (_) { fail('invalid_runtime_message'); }
  };
  heartbeat = setInterval(() => { if (ready && !paused && !busy && !queue.length) enqueue({type:'ping'}); }, 1000);
  enqueue({type:'boot', identity, sourceText:launch.sourceText, state, environment:launch.environment});
  return raw => {
    if (stopped) return;
    try {
      const message = parseAegisEnvelope(raw);
      if (!Object.keys(identity).every(key => message[key] === identity[key])) return;
      if (message.kind === 'state') {
        const next = parseAegisState(message.payload);
        if (next.revision < state.revision) return;
        if (next.revision === state.revision && stable(next.inputs) !== stable(state.inputs)) { fail('state_conflict'); return; }
        state = next;
        const boot = queue.find(item => item.type === 'boot');
        if (boot) boot.state = state;
        else enqueue({type:'state', state}, true);
      } else if (message.kind === 'result') {
        const call = pendingCalls.get(message.request_id);
        if (!call) return;
        clearTimeout(call.timer);
        pendingCalls.delete(message.request_id);
        enqueue({type:'result', envelope:message});
      } else if (message.kind === 'pause') { hostPaused = true; setPaused(true); }
      else if (message.kind === 'resume') { hostPaused = false; setPaused(document.visibilityState === 'hidden'); }
      else if (message.kind === 'dispose') stop();
      else fail('invalid_runtime_message');
    } catch (_) { fail('invalid_runtime_message'); }
  };
}
globalThis.__littlepressStart = start;
