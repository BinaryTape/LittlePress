## 3D

Draw 3D with three.js in a `<ThreeScene>`. A digital twin, a control-room or monitoring board of a plant, machine or site is a `SceneBoard` round a `ThreeScene`, also when the request does not say 3D. The `draw` function runs in a place of its own, apart from the React code:

- **Everything the scene uses is written inside that one function**: colours, sizes, helper functions, data. It cannot see anything outside it, and no React, `lp` or JSX. A list that both sides need, such as the names of the units, is written twice or sent in `values`; a constant at the top of the file does not exist in the scene.
- The global names `THREE` (all of three.js r187) and the kit below are ready in it. Nothing is imported. It has no page: no `document`, `window` listeners, HTML or network.
- React holds the state and does the simulation. `values` go in, taps come out:

```jsx
function scene({ values, onValues, send }) {
  const stage = createStage({ mood: 'night', floor: 'grid', lens: 45 });
  const steel = material('metal', { color: '#8d99a6' }), blue = material('paint', { color: '#1f5fa8' }), dark = material('metal', { color: '#3a434d' });
  const plant = new THREE.Group(), wheels = [], pumps = [-2, 0, 2].map((x, i) => {
    const g = new THREE.Group(); g.position.set(x, 0.3, 0.8); plant.add(g);
    part(g, shape.box(1.5, 0.16, 0.7, 0.03), dark, [0, 0.08, 0]);
    part(g, shape.lathe([[0.08, -0.2], [0.34, -0.17], [0.38, 0], [0.34, 0.17], [0.08, 0.2]]), blue, [-0.4, 0.55, 0], [0, 0, Math.PI / 2]);
    part(g, shape.cylinder(0.24, 0.8, { bevel: 0.03 }), blue, [0.35, 0.55, 0], [0, 0, Math.PI / 2]);
    for (let k = 0; k < 10; k++) part(g, shape.box(0.74, 0.02, 0.54), steel, [0.35, 0.55, 0], [k * 0.314, 0, 0]);
    wheels.push(part(g, shape.cylinder(0.05, 0.3), steel, [-0.1, 0.55, 0], [0, 0, Math.PI / 2])); part(g, shape.cylinder(0.08, 0.9), steel, [-0.4, 1.1, 0]);
    stage.onTap(g, () => send('pick', i)); return g;
  });
  trim(part(plant, shape.box(6.4, 0.3, 3.8, 0.06), material('polished', { color: '#1a222d' }), [0, 0.15, 0]));   // a dark base with a lit edge
  const tank = part(plant, shape.cylinder(0.7, 2.4, { bevel: 0.12 }), steel, [0, 1.5, -1.1]);
  const flows = pumps.map(g => createFlow([[g.position.x - 0.4, 1.8, 0.8], [g.position.x - 0.4, 2.2, 0.8], [g.position.x - 0.4, 2.2, -1.1], [0, 2.2, -1.1]], { radius: 0.06, pipe: true }));
  const names = pumps.map((g, i) => stage.label(g, `P-10${i + 1}`, { value: '0 Hz' }));
  const lamp = createLight('#ffcf94', { reach: 5 }); lamp.position.set(-2.6, 3, 1.6); stage.add(plant, lamp, ...flows);
  onValues(({ pumps: state, picked, open }) => {               // now, and after every change
    state.forEach((p, i) => { flows[i].speed = p.hz / 25; flows[i].amount = p.hz > 1 ? 1 : 0.12; names[i].value = p.fault ? 'FAULT' : `${p.hz.toFixed(0)} Hz`; names[i].accent = p.fault ? '#ff5c61' : p.hz > 1 ? '#3ddc97' : '#93a6bb'; });
    stage.select(picked == null ? null : pumps[picked]); stage.explode(pumps[0], open ? 1 : 0);
  });
  stage.tick(delta => wheels.forEach((w, i) => { w.rotation.x += delta * values.pumps[i].hz * 0.6; }));
  stage.onTap(null, () => send('pick', null));                 // a tap beside everything
  stage.frame(plant, { from: [0.7, 0.45, 1] }); stage.start();
}
function App() {
  const [hz, setHz] = useState(40), [picked, setPicked] = useState(null), [open, setOpen] = useState(false), [trend, setTrend] = useState([]), [events, setEvents] = useState([]);
  const [plant, setPlant] = useState({ time: 0, tripped: null, pumps: [{ hz: 40 }, { hz: 40 }, { hz: 0 }] }), goal = useRef(40); goal.current = hz;
  const say = (text, tone) => setEvents(list => [{ time: new Date().toTimeString().slice(0, 8), text, tone }, ...list].slice(0, 6));
  useEffect(() => { const t = setInterval(() => setPlant(p => {                                  // one step of the whole plant
    const since = p.tripped == null ? -1 : p.time - p.tripped, to = [since >= 0 ? 0 : goal.current, goal.current, since > 3 ? goal.current : 0];
    return { ...p, time: p.time + 0.25, pumps: p.pumps.map((one, i) => ({ fault: i === 0 && since >= 0, hz: Math.max(0, one.hz + (to[i] - one.hz) * 0.15 + (to[i] ? (Math.random() - 0.5) * 0.6 : 0)) })) };
  }), 250); return () => clearInterval(t); }, []);
  const total = plant.pumps.reduce((sum, p) => sum + p.hz * 6, 0), since = plant.tripped == null ? -1 : plant.time - plant.tripped, backup = since > 3;
  useEffect(() => { setTrend(list => [...list.slice(-80), total]); }, [plant.time]);
  useEffect(() => { if (since >= 0) say(backup ? 'P-103 took over' : 'P-101 tripped, flow is falling', backup ? 'positive' : 'danger'); }, [plant.tripped, backup]);
  return (
    <SceneBoard title="Pump station" subtitle="River intake, line 1" clock alert={since >= 0 && !backup ? 'danger' : backup ? 'warning' : null}
      figures={[{ label: 'Flow', value: total.toFixed(0), unit: 'm³/h' }, { label: 'Pressure', value: (total / 150).toFixed(2), unit: 'bar', tone: total < 330 ? 'danger' : 'positive' }, { label: 'Power', value: (total * 0.19).toFixed(0), unit: 'kW' }, { label: 'Running', value: `${plant.pumps.filter(p => p.hz > 5).length} / 3` }]}
      top={<Badge tone={since < 0 ? 'positive' : backup ? 'warning' : 'danger'}>{since < 0 ? 'Normal' : backup ? 'On standby pump' : 'P-101 tripped'}</Badge>}
      scene={<ThreeScene draw={scene} label="Pump station" values={{ pumps: plant.pumps, picked, open }} onEvent={(name, data) => { if (name === 'pick') setPicked(data); }} />}
      left={<><Card title="Flow"><Gauge value={total} max={600} unit="m³/h" tone="positive" /><Gauge value={hz} max={50} unit="Hz" /><Sparkline data={trend} /></Card><Card title="Events"><EventList items={events} empty="Nothing to report" /></Card></>}
      right={picked != null && <Card title={`P-10${picked + 1}`}><Stat label="Speed" value={plant.pumps[picked].hz.toFixed(1)} unit="Hz" /><Stat label="Flow" value={(plant.pumps[picked].hz * 6).toFixed(0)} unit="m³/h" /></Card>}
      bottom={<Card><Slider label="Speed" min={10} max={50} value={hz} onChange={setHz} unit=" Hz" /><Button onClick={() => setOpen(!open)}>{open ? 'Put together' : 'Take P-101 apart'}</Button><Button variant="danger" onClick={() => setPlant(p => ({ ...p, tripped: p.tripped == null ? p.time : null }))}>{since >= 0 ? 'Repair P-101' : 'Trip P-101'}</Button></Card>} />
  );
}
```

| Component | Props |
| --- | --- |
| `ThreeScene` | `draw`, `values` (plain data, small; send a new object to change it), `onEvent(name, data)`, `label` (says what it shows), `height` |
| `SceneBoard` | `scene`, `title`, `subtitle`, `figures` (3 to 6 headline readings `{ label, value, unit, tone }`, shown large along the top), `clock`, `top` (a status Badge), `left`, `right`, `bottom`, `alert` (`'danger'` or `'warning'` lights the whole edge), `accent`. For a light board give the stage `mood: 'studio', floor: 'grid'`; the panels follow. It is the whole page: 16:9, with its own title, so put nothing round it. Panels lie over the edges of the scene and the camera keeps the subject in what is left free; on a phone they follow below. Fill the slots with `Card`s; give them no size or position. In a Card, put `Gauge`s in a `Row` and `Stat`s in a `Grid` |
| `Gauge` | `value`, `min`, `max`, `unit`, `label`, `tone`, `digits` |
| `Sparkline` | `data`, `tone` or `color`, `height`; it scales itself to the data |
| `EventList` | `items` (`[{ time, text, tone }]`, newest first), `max`, `empty` |

### The kit

Units are metres, y is up, the ground is y = 0; things that move have their nose toward -z. Anything made with `THREE` can be added too.

**Stage.** `createStage({ mood, floor, floorColor, lens: 40 })` makes the renderer, sky, light, shadows, ground, reflections, exposure, film look and orbit camera. Do not create a renderer, sun, ambient light, fog, composer, animation loop or controls.
- `mood`: 'night' (dark, control rooms, boards), 'studio' (light backdrop, products), 'day', 'sunset', 'overcast', 'rain', 'space'. `floor`: 'grid' (shiny with fine lines, dark with 'night' and light with 'studio', for boards), a material name ('water' for the sea), or `null`; it has no end, so do not draw ground or sea yourself. `lens`: millimetres, 24 wide to 85 long.
- `stage.add(object, ...)`, then `stage.start()` once at the end. `stage.tick((delta, time) => {})` runs before each frame, in seconds. `stage.paused = true` stops time.
- `stage.frame(object, { from: [1, 0.42, 1.3], fill: 0.92, seconds: 0 })`, at the start for the group that holds everything, moves the camera to show an object as large as fits, from that direction; with `seconds` it flies there. Never set the camera's position yourself.
- `stage.follow(object, { eye: [0, 2.5, 7], look: [0, 1, -6], ease: 0 })` goes along with it; `ease: 0` is a seat inside. `stage.follow(null)` lets go.
- `stage.label(object, text, { value, accent })` → an object whose `text`, `value`, `accent` and `visible` can be set later; `object` may also be a point `[x, y, z]`. `stage.onTap(object, hit => {})`; on `repeat` copies `hit.instanceId` says which.
- `stage.select(object, { color, dim: 0.5, index })` rings it with light and dims the rest; `stage.select(null)` ends it.
- `stage.explode(machine, amount)` takes a machine apart for an exploded view, 0 together to 1 wide apart, and eases there by itself. Each direct child of the group is one piece, so give each assembly a group of its own.
- Walls and roofs as wide as the whole scene open by themselves on the side of the camera, so a hall may have them; a body that covers most of the things with a label or a tap is cut open at the start.

**Materials.** `material(name, { color, roughness, metalness, map, emissive, emissiveIntensity, opacity, cut, tint })`. Names: asphalt concrete tiles metal paint plastic rubber leather fabric wood brick rock soil grass sand snow polished water matte glass glow (gives light). Make each once and share it.
- `ghost(object, on)` turns a casing into a see-through shell, so what moves inside shows. `section(object, [1, 0, 0], { at: 0.5 })` cuts it open on the side facing +x, half way in, as in a drawing; `section(object, null)` closes it. Use it for ground round a tunnel, vessels, furnaces, buildings. What is to be seen inside belongs to another group. `heat(value, low, high)` → a colour from blue to red.

**Shapes**, all centred on the origin. `part(parent, geometry, material, [x, y, z], [rx, ry, rz])` adds a mesh to a group and returns it.
- `shape.box(width, height, depth, bevel?)`, `shape.cylinder(radius, height, { top, bevel })` upright.
- `shape.lathe([[radius, y], ...])` a profile turned round y: vessels, casings, flanges, wheels. `shape.loft([{ z, y, x, width, height, round }, ...])` a closed hull through cross-sections along z, `round` 1 an ellipse, 0 a box.
- `shape.extrude([[x, y], ...], depth, { bevel, holes })`, `shape.tube([[x, y, z], ...], radius, { closed })`, `shape.ribbon(path, width)`, `shape.land(size, (x, z) => height)`.

**Many, moving, in the air.**
- `repeat(object, places, { sway })` draws copies at almost no cost; places are `[x, y, z]` or `{ x, y, z, turn, tilt: [x, z], size, color }`. `.set(i, place)` changes one, `.anchor(i)` is an object on it for a label. `color` tints parts whose material has `tint: true`. Use it for everything there are more than about 8 of.
- `scatter(count, { area: [width, depth], center, keep: (x, z) => true, gap, size: [0.8, 1.2], y, seed })` → random places.
- `createPath([[x, y, z], ...], { closed, corner })` → `{ length, at(distance), place(object, distance, { side, up }) }`; `at` gives `{ position, tangent, right }` as vectors and `heading` in radians.
- `createFlow(points, { radius, color, speed, gap, pipe })`: light running through a line, for liquid, power, air or goods. `speed`, `amount` (0 to 1) and `color` can be set at any time; `pipe: true` adds a glass pipe round it. An opaque tube along the same line would hide it, so leave that out.
- `createParticles(kind, { from, count, velocity, size, color })`: 'rain', 'snow', 'dust' fill the air; 'smoke', 'steam', 'fire', 'sparks', 'bubbles' leave `from` (an object or a point). `.amount` 0 to 1.
- `createLight(color, { reach, power, angle })` a lamp; with `angle` a beam toward its `.target`. At most 6.
- `createPicture(width, height, (c, w, h) => {})` a canvas picture for `map`: screens, signs, windows. `.redraw()` paints it again. `random(seed)` → a function giving 0 to 1. `clamp(value, low, high)`, `lerp(a, b, share)`.

### Design it first

Begin the scene with a comment of 12 to 25 lines that settles, before any code:
1. The presentation. *A fine model*: everything stands on one dark base (`'#1a222d'`, never pale) that reaches only 5 to 10 % beyond the equipment, with `trim(base)`, a thin line of light round its foot; best for plants, sites, machines, boards. *A place*: the camera near eye height, `lens` 28 to 35, things close by, further off and far away. *An object*: one thing large in view, `lens` 60 to 85, built down to its screws.
2. The layout as a small table: each main thing, its real size in metres, its x and z, and what it connects to. Things in a line keep 1.5 times their width between them; nothing overlaps.
3. Palette: three dull colours, one accent, and the status colours (green runs, amber warns, red fails, grey stands still).
4. The parts of each main thing, 15 to 40, from large to small.
5. Five or more kinds of secondary things that belong there, with counts: stairs, railings, cabinets, cable trays, valves, lamps, signs, people-sized doors.
6. What moves, and which value drives it.

### What makes a board impressive

- **One simulation drives everything.** Keep the state of the plant in one object, step it 4 times a second in `App`, and let every number, colour, flow, wheel and curve come from it. Values approach their goal gradually, with small noise; nothing jumps.
- **The scene shows the data**: flows run as fast as the flow rate, wheels turn at their speed, hot things glow with `heat()`, levels rise in glass, labels carry live readings. A reader could follow the process with the panels hidden.
- **A fault is a story of several steps**, spread over about 10 seconds: the cause, what it does downstream, the alarm, the safeguard that takes over, the new balance. Show each step in the scene and in an event list with times. A second button puts it right.
- **Tapping a thing** selects it, flies to it with `stage.frame(thing, { seconds: 1 })` and opens a Card with its own 4 to 6 readings and a curve; tapping beside it goes back to the overview.
- **Operating modes** (steady, peak load, night, cleaning, a drill) as `Tabs` in `bottom`: each sets new goals and the whole plant moves there over some seconds.
- **A look inside**: a button for `ghost()` casings or `stage.explode()` on the main machine.
- Panels: `figures` the 3 to 6 numbers that matter most, `left` what runs (a Gauge or two, a curve, a compact list of units with their state), `right` the selected thing, otherwise the events and advice, `bottom` one Card with the controls. At most 3 Cards on a side, short labels, units on everything. The scene stays the largest thing.

### What makes it look real

- The kit does light and film: spend the code on parts. A good scene function has 350 to 700 lines, most of them models; under 300 it looks empty. Write a helper for what recurs (`flange`, `valve`, `ladder`, `cabinet`, `railing`), then use it everywhere.
- Large level surfaces are dark at night and in the background; the machines are lighter than what they stand on.
- Give a night scene 3 to 5 lamps: warm ones over the machines, one cold or coloured where something happens.
- Three sizes of detail: big masses, then panels, frames, flanges, joints, then handles, bolts, lamps, cables, lettering. One plain box or cylinder never stands for a whole machine.
- Nothing that matters is hidden: basins are open at the top, tanks with something moving inside are glass, ghosted or cut open, and the tall things stand at the back.
- Check that things meet: position is the centre, so a part of height h standing on y = 0 has y = h / 2. Pipes start and end inside what they connect.
- Mix materials on one thing: painted body, dark feet, bright metal edges, a glowing display. Use mid-tones; nearly black machines vanish at night.
- Never copy without change: vary state, turn, colour.
- Glow is for small things: lamps, screens, edges, hot metal.
