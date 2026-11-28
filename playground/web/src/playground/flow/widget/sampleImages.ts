/**
 * The sample photos of the image presets (decided 2026-10-28: the Playground keeps its own copy
 * and does not depend on the website). A preset's data names each photo by its published address,
 * because the compiler accepts only absolute HTTPS addresses; that address is only the photo's
 * name. As the Host, the Playground shows the copy under its own `public/samples/images/`: Web
 * loads it from this site, and the Playground service hands the same file to the Compose and
 * SwiftUI previews. Any other address is left as it is.
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */
export const SAMPLE_IMAGE_PREFIX = "https://littlepress.ai/samples/images/";
export const PLAYGROUND_SAMPLE_IMAGES = "/samples/images/";
const SAMPLE_IMAGE_NAME = /^[a-z0-9][a-z0-9-]{0,80}\.(?:webp|png|jpe?g)$/;

/** `value` with every sample photo address pointing at the Playground's own copy. */
export function withPlaygroundSampleImages<T>(value: T): T {
  if (typeof value === "string") {
    if (!value.startsWith(SAMPLE_IMAGE_PREFIX)) return value;
    const name = value.slice(SAMPLE_IMAGE_PREFIX.length);
    return (SAMPLE_IMAGE_NAME.test(name) ? `${PLAYGROUND_SAMPLE_IMAGES}${name}` : value) as T;
  }
  if (Array.isArray(value)) return value.map(withPlaygroundSampleImages) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withPlaygroundSampleImages(entry)])) as T;
  }
  return value;
}
