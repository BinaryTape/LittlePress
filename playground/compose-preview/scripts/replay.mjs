import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const input = option('--input-dir');
if (!input) throw new Error('Pass --input-dir=/absolute/path as two arguments: --input-dir /absolute/path');
const endpoint = option('--endpoint', 'http://127.0.0.1:8210');
if (new URL(endpoint).hostname !== '127.0.0.1') throw new Error('Replay is loopback-only');
const output = resolve(fileURLToPath(new URL('../build/replay/', import.meta.url)), option('--name', 'current'));
const build = resolve(fileURLToPath(new URL('../build/', import.meta.url)));
if (!output.startsWith(build + '/')) throw new Error('Evidence must stay in this worker build directory');
await mkdir(output, { recursive: true });
const widths = option('--widths', '320,440,640').split(',').map(Number);
const records = [];
for (const filename of (await readdir(input)).filter(f => f.endsWith('.json')).sort()) {
  const value = JSON.parse(await readFile(join(input, filename), 'utf8'));
  const section = value.result?.a2ui ?? value.a2ui;
  const surface = section ? { a2ui: section } : value;
  // Only canonical surface bytes are sent; private provider traces are never copied.
  for (const width of widths) {
    const response = await fetch(`${endpoint}/render`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surface, width_dp: width, height_dp: 1600, density: 2 }),
    });
    if (!response.ok) throw new Error(`${filename}/${width}: ${response.status} ${await response.text()}`);
    const png = Buffer.from(await response.arrayBuffer());
    const widthPx = Number(response.headers.get('X-LittlePress-Preview-Width'));
    const heightPx = Number(response.headers.get('X-LittlePress-Preview-Height'));
    if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a' || png.readUInt32BE(16) !== widthPx || png.readUInt32BE(20) !== heightPx) throw new Error('Invalid PNG or dimension headers');
    const diagnostics = JSON.parse(response.headers.get('X-LittlePress-Preview-Diagnostics') ?? '[]');
    const name = `${filename.slice(0, -5)}-${width}.png`;
    await writeFile(join(output, name), png);
    records.push({ case: filename.slice(0, -5), width_dp: width, width: widthPx, height: heightPx, diagnostics, png: name });
    console.log(`${name}: ${widthPx}x${heightPx}, ${diagnostics.length} diagnostics`);
  }
}
await writeFile(join(output, 'manifest.json'), JSON.stringify(records, null, 2) + '\n');
