// LittlePress kit for three.js: light, film, framing and materials that look right by default, and tools to model with.
export { createStage } from './stage.js';
export { material, MATERIALS } from './materials.js';
export { MOODS } from './sky.js';
export { shape, part } from './shapes.js';
export { repeat, scatter } from './repeat.js';
export { trim } from './lines.js';
export { createPath } from './path.js';
export { createParticles, PARTICLES } from './particles.js';
export { createLight } from './light.js';
export { createFlow } from './flow.js';
export { ghost, heat, section } from './ghost.js';
export { createPicture } from './picture.js';
export { createWetGlass } from './wet-glass.js';
export { random } from './noise.js';
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const lerp = (from, to, share) => from + (to - from) * share;
