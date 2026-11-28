// Hand-authored acceptance example. This program has no browser or Native objects.
(async () => {
  const context = await lp.ready();
  const chinese = context.environment.locale.startsWith('zh');
  let state = context.state, width = 600, height = 240, zoom = 1, actionSequence = 0;
  let feedback = '', opening = false;
  const offsets = new Map();
  const words = chinese
    ? {title:'设备按列表顺序依次相连', selected:'已选择', none:'未选择设备', open:'打开所选设备的详情', opening:'正在打开详情', succeeded:'详情已打开', cancelled:'已取消打开', failed:'打开失败，请重试', unknown:'尚未确认是否打开，请先检查详情窗口', zoom:'缩放'}
    : {title:'Devices connect in list order', selected:'Selected', none:'No device selected', open:'Open selected device details', opening:'Opening details', succeeded:'Details opened', cancelled:'Opening cancelled', failed:'Could not open details. Try again', unknown:'Opening could not be confirmed. Check the detail window first', zoom:'Zoom'};
  const devices = () => Array.isArray(state.inputs.devices) ? state.inputs.devices.slice(0, 20) : [];
  const name = device => String(device.label || device.name || device.id);
  function render() {
    const items = devices();
    const chosen = items.find(device => device.id === state.inputs.selectedDeviceId);
    const primitives = [], targets = [];
    const positions = items.map((device, index) => {
      const local = offsets.get(device.id) || {x:0, y:0};
      const count = Math.min(items.length, 5);
      const column = index % 5;
      const row = Math.floor(index / 5);
      const plotHeight = Math.max(1, height - 64);
      const rows = Math.max(1, Math.ceil(items.length / 5));
      return {device, x:width / 2 + ((column + 0.5) * width / count - width / 2 + local.x) * zoom,
        y:plotHeight / 2 + ((row + 0.5) * plotHeight / rows - plotHeight / 2 + local.y) * zoom};
    });
    for (let index = 1; index < positions.length; index++) {
      primitives.push({type:'line', x1:positions[index - 1].x, y1:positions[index - 1].y, x2:positions[index].x, y2:positions[index].y, width:2, color:'muted'});
    }
    for (const {device, x, y} of positions) {
      const selected = device.id === state.inputs.selectedDeviceId;
      const radius = Math.min(28, Math.max(16, width / Math.max(1, items.length) / 4)) * zoom;
      primitives.push({type:'circle', x, y, radius, color:selected ? 'accent' : 'muted'});
      primitives.push({type:'text', x, y, text:selected ? '✓' : String(device.id).replace(/^device-/, '').slice(0, 3), size:18, color:'background'});
      const label = Array.from(name(device));
      const max = Math.max(5, Math.min(28, Math.floor(width / Math.min(5, items.length) / 9)));
      primitives.push({type:'text', x, y:y + radius + 18, text:label.length > max ? `${label.slice(0, max).join('')}…` : name(device), size:14, color:'foreground'});
      targets.push({id:device.id, label:name(device), x:x-radius, y:y-radius, width:radius*2, height:radius*2, selected, movable:true});
    }
    if (chosen) {
      const label = opening ? words.opening : words.open;
      primitives.push({type:'rect', x:8, y:height-42, width:Math.max(1,width-16), height:36, color:'accent'});
      primitives.push({type:'text', x:width/2, y:height-24, text:label, size:14, color:'background'});
      targets.push({id:'action.open-details', label, x:8, y:height-42, width:Math.max(1,width-16), height:36, selected:false, movable:false});
    }
    lp.present({state_revision:state.revision,
      summary:`${words.title}. ${chosen ? `${words.selected}: ${name(chosen)}` : words.none}. ${words.zoom}: ${Math.round(zoom*100)}%. ${feedback}`,
      primitives, targets});
  }
  lp.onState(next => {
    state = next;
    const ids = new Set(devices().map(device => device.id));
    for (const id of offsets.keys()) if (!ids.has(id)) offsets.delete(id);
    render();
  });
  lp.onInput(async event => {
    if (event.type === 'resize') { width = event.width; height = event.height; render(); return; }
    if (event.type === 'zoom') { zoom = Math.max(0.5, Math.min(2, zoom * (event.dy > 0 ? 1.1 : 1/1.1))); render(); return; }
    if (['move','pointermove'].includes(event.type) && devices().some(device => device.id === event.target_id)) {
      const offset = offsets.get(event.target_id) || {x:0,y:0};
      offsets.set(event.target_id, {x:Math.max(-2000,Math.min(2000,offset.x+event.dx/zoom)), y:Math.max(-2000,Math.min(2000,offset.y+event.dy/zoom))});
      render();
      return;
    }
    if (event.type !== 'activate') return;
    if (event.target_id === 'action.open-details') {
      if (opening || !state.inputs.selectedDeviceId) return;
      const deviceId = state.inputs.selectedDeviceId;
      opening = true;
      feedback = '';
      render();
      try {
        const outcome = await lp.invoke('device.open', {deviceId}, {invocationId:`open-${Date.now().toString(36)}-${++actionSequence}`});
        feedback = words[outcome.status] || words.failed;
      } catch (_) { feedback = words.failed; }
      opening = false;
      render();
    } else if (devices().some(device => device.id === event.target_id)) {
      try { await lp.setOutput('selectedDeviceId', event.target_id, {expectedRevision:state.revision}); }
      catch (_) { /* The Host keeps the newer selection after a racing update. */ }
    }
  });
  render();
})();
