// Downloads the CJK font `\text{}` is typeset with, Noto Sans CJK SC Regular (SIL OFL 1.1), and
// checks it against a pinned SHA-256. The API image runs this at build time; locally, point
// LITTLEPRESS_MATH_CJK_FONT at the file it writes. The font is never stored in the repository.
//   node scripts/fetch-cjk-font.mjs <output.otf>
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const NAME = 'NotoSansCJKsc-Regular.otf';
const SHA256 = '2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b';
// The Sans2.004 release; jsDelivr first because it also answers from mainland China.
const MIRRORS = [
  `https://fastly.jsdelivr.net/gh/notofonts/noto-cjk@Sans2.004/Sans/OTF/SimplifiedChinese/${NAME}`,
  `https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTF/SimplifiedChinese/${NAME}`,
];

const output = process.argv[2];
if (!output) {
  console.error('Usage: node scripts/fetch-cjk-font.mjs <output.otf>');
  process.exit(2);
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (fs.existsSync(output) && digest(fs.readFileSync(output)) === SHA256) {
  console.log(`${output} is already there`);
  process.exit(0);
}
for (const url of MIRRORS) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = digest(bytes);
    if (actual !== SHA256) throw new Error(`checksum mismatch (${actual})`);
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, bytes);
    console.log(`wrote ${output} (${bytes.length} bytes)`);
    process.exit(0);
  } catch (error) {
    console.error(`${url}: ${error.message}`);
  }
}
console.error('every mirror failed');
process.exit(1);
