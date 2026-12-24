// The runtime a program was checked against, as an AegisArtifact names it.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';

/** `{ id, version, manifest_sha256 }` of `target`, or undefined when its manifest cannot be read. */
export async function runtimePin(target) {
  const candidates = [
    `@littlepress/aegis/assets/${target.runtimeId}/${target.runtimeVersion}/manifest.json`,
    ...(target.runtimeVersion === '2.0.0' ? [`@littlepress/aegis/assets/${target.runtimeId}/manifest.json`] : []),
  ];
  for (const specifier of candidates) {
    try {
      const url = import.meta.resolve(specifier);
      const bytes = await fs.readFile(new URL(url));
      const manifest = JSON.parse(bytes.toString('utf8'));
      if (manifest.runtime_id !== target.runtimeId || manifest.runtime_version !== target.runtimeVersion) continue;
      return { id: target.runtimeId, version: target.runtimeVersion, manifest_sha256: createHash('sha256').update(bytes).digest('hex') };
    } catch {
      // Try next candidate path.
    }
  }
  return undefined;
}
