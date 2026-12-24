// What a model is told before it writes a program into a conversation: the files beside the checker.
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const guideFile = (name) => fileURLToPath(new URL(`../src/aegis-ui/${name}`, import.meta.url));
const read = (name) => fs.readFile(guideFile(name), 'utf8');

/** `guide` with `section` in place of its own section under the same `## ` heading. */
export function withSection(guide, section) {
  const heading = section.split('\n', 1)[0];
  const start = guide.indexOf(`\n${heading}\n`) + 1;
  if (!heading.startsWith('## ') || start === 0) throw new Error(`the authoring guide has no section ${JSON.stringify(heading)}`);
  const end = guide.indexOf('\n## ', start);
  return guide.slice(0, start) + section.replace(/\n+$/, '') + (end >= 0 ? `\n${guide.slice(end)}` : '\n');
}

/** The authoring guide; for scene scripts with the three.js guide in place of its 3D section. */
export async function authoringGuide(sceneScripts) {
  const guide = await read('authoring-guide.md');
  return sceneScripts ? withSection(guide, await read('three-scene-guide.md')) : guide;
}

/** The texts `startLive` and `advanceLive` build their prompts from. */
export async function liveTexts(sceneScripts) {
  const [guide, rules, sceneRule] = await Promise.all([authoringGuide(sceneScripts), read('live-program-rules.md'), read('live-scene-rule.md')]);
  return { guide, rules, sceneRule };
}
