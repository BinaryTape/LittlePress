// A picture drawn with canvas, for labels, screens, signs, windows, leaves or patterns.
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';

/** `draw(context, width, height)` paints it; `picture.redraw()` paints it again. `repeat` is `[across, up]` tiles. */
export function createPicture(width, height, draw, { repeat } = {}) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.min(2048, width)), Math.max(1, Math.min(2048, height))), context = canvas.getContext('2d');
  const texture = new CanvasTexture(canvas); texture.colorSpace = SRGBColorSpace; texture.anisotropy = 8;
  if (repeat) { texture.wrapS = texture.wrapT = RepeatWrapping; texture.repeat.set(repeat[0], repeat[1]); }
  texture.redraw = (next = draw) => { context.save(); context.clearRect(0, 0, canvas.width, canvas.height); next(context, canvas.width, canvas.height); context.restore(); texture.needsUpdate = true; return texture; };
  return texture.redraw();
}
