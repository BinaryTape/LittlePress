import type { AegisUiImageLimits } from "@littlepress/ui-foundation-contracts/aegis-ui-runtime";

export const HOST_IMAGE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const HOST_IMAGE_READ_TIMEOUT_MS = 10_000;

export type VerifiedHostImage = {
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp";
  readonly width: number;
  readonly height: number;
};

export type HostImageReader = (
  imageKey: string,
  options: { signal: AbortSignal; maxBytes: number },
) => Promise<Uint8Array | null>;

/**
 * Reads and verifies one Host-authorized raster image under a hard deadline and parent
 * cancellation signal. If the Host's reader ignores `AbortSignal` and never settles, the race
 * settles to `null` at the deadline and any late return is discarded.
 */
export async function readHostImageBounded(
  reader: HostImageReader,
  imageKey: string,
  limits: AegisUiImageLimits,
  signal: AbortSignal,
  timeoutMs: number = HOST_IMAGE_READ_TIMEOUT_MS,
): Promise<{ readonly mediaType: VerifiedHostImage["mediaType"]; readonly bytes: Uint8Array } | null> {
  if (signal.aborted) return null;
  const readController = new AbortController();
  let resolveStop!: (value: null) => void;
  const stopped = new Promise<null>((resolve) => { resolveStop = resolve; });
  const stop = () => {
    resolveStop(null);
    readController.abort();
  };
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  try {
    const rawBytes = await Promise.race([
      Promise.resolve()
        .then(() => reader(imageKey, { signal: readController.signal, maxBytes: limits.max_bytes }))
        .catch(() => null),
      stopped,
    ]);
    if (signal.aborted || readController.signal.aborted || !(rawBytes instanceof Uint8Array)) return null;
    const owned = new Uint8Array(rawBytes);
    const checked = inspectHostImage(owned, limits);
    if (!checked) return null;
    return { mediaType: checked.mediaType, bytes: owned };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

function u32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

function parsePng(bytes: Uint8Array): VerifiedHostImage | null {
  if (bytes.byteLength < 24) return null;
  if (
    bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47
    || bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) return null;
  // IHDR must be the first chunk, 13 bytes long, at bytes 12..15.
  if (u32be(bytes, 8) !== 13 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  if (width < 1 || height < 1) return null;
  return { mediaType: "image/png", width, height };
}

function parseJpeg(bytes: Uint8Array): VerifiedHostImage | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.byteLength) return null;
    const marker = bytes[offset++]!;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > bytes.byteLength) return null;
    const length = u16be(bytes, offset);
    if (length < 2 || offset + length > bytes.byteLength) return null;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (length < 7 || offset + 7 > bytes.byteLength) return null;
      const height = u16be(bytes, offset + 3);
      const width = u16be(bytes, offset + 5);
      if (width < 1 || height < 1) return null;
      return { mediaType: "image/jpeg", width, height };
    }
    offset += length;
  }
  return null;
}

function parseWebp(bytes: Uint8Array): VerifiedHostImage | null {
  if (bytes.byteLength < 30) return null;
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46
    || bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) return null;
  const c0 = bytes[12], c1 = bytes[13], c2 = bytes[14], c3 = bytes[15];
  // VP8  (lossy)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = u16le(bytes, 26) & 0x3fff;
    const height = u16le(bytes, 28) & 0x3fff;
    return width >= 1 && height >= 1 ? { mediaType: "image/webp", width, height } : null;
  }
  // VP8L (lossless)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes.byteLength < 25 || bytes[20] !== 0x2f) return null;
    const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width >= 1 && height >= 1 ? { mediaType: "image/webp", width, height } : null;
  }
  // VP8X (extended)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    if (bytes.byteLength < 30) return null;
    const width = u24le(bytes, 24) + 1;
    const height = u24le(bytes, 27) + 1;
    return width >= 1 && height >= 1 ? { mediaType: "image/webp", width, height } : null;
  }
  return null;
}

/**
 * Sniffs raster magic bytes and header dimensions without decoding pixels, rejecting SVG,
 * unsupported formats, malformed headers and decompression bombs against the verified manifest limits.
 */
export function inspectHostImage(bytes: Uint8Array, limits: AegisUiImageLimits): VerifiedHostImage | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > limits.max_bytes) return null;
  const parsed = parsePng(bytes) ?? parseJpeg(bytes) ?? parseWebp(bytes);
  if (!parsed) return null;
  if (!limits.media_types.includes(parsed.mediaType)) return null;
  if (parsed.width > limits.max_side || parsed.height > limits.max_side) return null;
  if (parsed.width * parsed.height > limits.max_pixels) return null;
  return parsed;
}

const SAFE_ASCII_FILENAME = /^[A-Za-z0-9 ._\-()]$/;

function keptFilenameChar(character: string): boolean {
  if (SAFE_ASCII_FILENAME.test(character)) return true;
  const point = character.codePointAt(0)!;
  if (point < 0xa0 || (point >= 0xd800 && point <= 0xdfff)) return false;
  return !(point === 0x2028 || point === 0x2029 || point === 0xfeff || (point >= 0x200b && point <= 0x200f)
    || (point >= 0x202a && point <= 0x202e) || (point >= 0x2066 && point <= 0x2069));
}

function trimFilenameEdges(name: string, leading: boolean): string {
  let start = 0;
  let end = name.length;
  while (leading && start < end && (name[start] === " " || name[start] === ".")) start += 1;
  while (end > start && (name[end - 1] === " " || name[end - 1] === ".")) end -= 1;
  return name.slice(start, end);
}

/**
 * Sanitises a suggested PNG filename from the page: strips path separators, control and bidi
 * characters, caps the base name at 80 code points, and always forces a `.png` suffix.
 */
export function sanitizeExportPngFilename(raw: unknown): string {
  let base = [...(typeof raw === "string" ? raw : "")].filter(keptFilenameChar).join("");
  if (base.slice(-4).toLowerCase() === ".png") base = base.slice(0, -4);
  base = trimFilenameEdges([...trimFilenameEdges(base, true)].slice(0, 80).join(""), false);
  return `${base || "image"}.png`;
}

/**
 * Verifies a Host-bound exported canvas image: strictly PNG (`image/png`) magic bytes and IHDR
 * dimensions within the verified manifest `image_limits`.
 */
export function inspectExportPng(bytes: Uint8Array, limits: AegisUiImageLimits): VerifiedHostImage | null {
  const parsed = inspectHostImage(bytes, limits);
  if (!parsed || parsed.mediaType !== "image/png") return null;
  return parsed;
}
