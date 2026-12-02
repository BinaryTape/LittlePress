import assert from "node:assert/strict";
import { openSync, readFileSync, readSync, statSync, closeSync } from "node:fs";
import test from "node:test";

const mediaDir = new URL("../public/media/", import.meta.url);
const speedProofSource = readFileSync(
  new URL("../components/home/SpeedProofSection.tsx", import.meta.url),
  "utf8",
);

function readTopLevelMp4Atoms(fileUrl) {
  const fd = openSync(fileUrl, "r");
  const size = statSync(fileUrl).size;
  const atoms = [];
  const buf = Buffer.alloc(16);
  let pos = 0;
  try {
    while (pos + 8 <= size) {
      readSync(fd, buf, 0, 8, pos);
      let boxSize = buf.readUInt32BE(0);
      const kind = buf.subarray(4, 8).toString("latin1");
      if (boxSize === 1) {
        readSync(fd, buf, 0, 16, pos);
        boxSize = Number(buf.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = size - pos;
      }
      atoms.push(kind);
      if (boxSize < 8) break;
      pos += boxSize;
    }
  } finally {
    closeSync(fd);
  }
  return atoms;
}

test("demo video has faststart moov atom before mdat and poster image exists", () => {
  const mp4Url = new URL("littlepress-demo-35s.mp4", mediaDir);
  const posterUrl = new URL("littlepress-demo-35s-poster.jpg", mediaDir);
  assert.ok(statSync(mp4Url).size > 1_000_000, "demo mp4 should exist");
  assert.ok(statSync(posterUrl).size > 5_000, "poster jpg should exist");

  const atoms = readTopLevelMp4Atoms(mp4Url);
  const moovIdx = atoms.indexOf("moov");
  const mdatIdx = atoms.indexOf("mdat");
  assert.ok(moovIdx !== -1 && mdatIdx !== -1, `expected moov and mdat atoms, got ${atoms.join(",")}`);
  assert.ok(moovIdx < mdatIdx, `expected moov before mdat for streaming playback, got ${atoms.join(",")}`);
});

test("SpeedProofSection configures mobile-safe video playback attributes", () => {
  assert.match(speedProofSource, /src=\{VIDEO_SRC\}/);
  assert.match(speedProofSource, /poster=\{POSTER_SRC\}/);
  assert.doesNotMatch(speedProofSource, /<source\b/);
  assert.doesNotMatch(speedProofSource, /<track\b/);
  assert.match(speedProofSource, /observer\.observe\(video\)/);
  assert.doesNotMatch(speedProofSource, /lp-reveal-card/);
});
