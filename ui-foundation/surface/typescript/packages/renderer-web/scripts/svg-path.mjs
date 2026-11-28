/**
 * Normalises Lucide SVG geometry into absolute move/line/cubic/close commands.
 *
 * Native renderers only ever replay `M`, `L`, `C` and `Z`, so arcs, quadratics,
 * relative commands, shorthand forms and the circle/rect/line/poly primitives
 * are all resolved here, once, at generation time. Doing it in one place keeps
 * every platform drawing the same curve rather than each shipping its own SVG
 * parser with its own rounding.
 */

const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/gu;
const PARAMS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
/** Cubic control distance for a quarter circle. */
const KAPPA = 0.552284749831;

function tokenize(d, name) {
  const tokens = d.match(TOKEN) ?? [];
  const consumed = tokens.join("").replace(/\s+/gu, "");
  if (consumed !== d.replace(/[\s,]+/gu, "")) {
    throw new Error(`${name}: path data contains characters the tokenizer did not consume: ${d}`);
  }
  return tokens;
}

/** Arc flags are single characters and may be packed ("01" or "1.5" -> 1 then .5). */
function takeFlag(tokens, index, name) {
  const token = tokens[index];
  if (token === undefined || !/^[01]/u.test(token)) throw new Error(`${name}: expected arc flag, got ${token}`);
  if (token.length === 1) return [Number(token), index + 1];
  tokens.splice(index, 1, token[0], token.slice(1));
  return [Number(token[0]), index + 1];
}

function vectorAngle([ux, uy], [vx, vy]) {
  const dot = ux * vx + uy * vy;
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  const sign = ux * vy - uy * vx < 0 ? -1 : 1;
  return sign * Math.acos(Math.min(1, Math.max(-1, dot / len)));
}

/** SVG 1.1 F.6.5 endpoint-to-centre conversion, then one cubic per <= 90 degree segment. */
function arcToCubics(x1, y1, rxIn, ryIn, phiDeg, largeArc, sweep, x2, y2) {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [["L", x2, y2]];
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const sign = largeArc === sweep ? -1 : 1;
  const numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coefficient = sign * Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = coefficient * ((rx * y1p) / ry);
  const cyp = coefficient * (-(ry * x1p) / rx);
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const start = [(x1p - cxp) / rx, (y1p - cyp) / ry];
  const end = [(-x1p - cxp) / rx, (-y1p - cyp) / ry];
  const theta1 = vectorAngle([1, 0], start);
  let delta = vectorAngle(start, end);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;

  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / segments;
  const t = (4 / 3) * Math.tan(step / 4);
  const point = (theta) => [
    cx + rx * cosPhi * Math.cos(theta) - ry * sinPhi * Math.sin(theta),
    cy + rx * sinPhi * Math.cos(theta) + ry * cosPhi * Math.sin(theta),
  ];
  const derivative = (theta) => [
    -rx * cosPhi * Math.sin(theta) - ry * sinPhi * Math.cos(theta),
    -rx * sinPhi * Math.sin(theta) + ry * cosPhi * Math.cos(theta),
  ];
  const commands = [];
  for (let index = 0; index < segments; index += 1) {
    const a = theta1 + index * step;
    const b = a + step;
    const [pax, pay] = point(a);
    const [pbx, pby] = point(b);
    const [dax, day] = derivative(a);
    const [dbx, dby] = derivative(b);
    const isLast = index === segments - 1;
    commands.push(["C", pax + t * dax, pay + t * day, pbx - t * dbx, pby - t * dby, isLast ? x2 : pbx, isLast ? y2 : pby]);
  }
  return commands;
}

/** Absolute M/L/C/Z commands for one SVG path `d` string. */
export function pathToCommands(d, name = "path") {
  const tokens = tokenize(d, name);
  const commands = [];
  let index = 0;
  let command = null;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let lastControl = null; // [x, y] of the previous C/S or Q/T control point, for S/T reflection
  let lastCommand = "";

  const number = () => {
    const token = tokens[index];
    if (token === undefined || /^[A-Za-z]$/u.test(token)) throw new Error(`${name}: missing coordinate in ${d}`);
    index += 1;
    const value = Number(token);
    if (!Number.isFinite(value)) throw new Error(`${name}: non-finite coordinate ${token}`);
    return value;
  };

  while (index < tokens.length) {
    const token = tokens[index];
    if (/^[A-Za-z]$/u.test(token)) {
      command = token;
      index += 1;
      if (command.toUpperCase() === "Z") {
        commands.push(["Z"]);
        x = startX;
        y = startY;
        lastCommand = "Z";
        lastControl = null;
        continue;
      }
    } else if (command === null) {
      throw new Error(`${name}: path data must start with a command`);
    } else if (command === "M") {
      command = "L"; // implicit lineto after moveto
    } else if (command === "m") {
      command = "l";
    }
    const relative = command === command.toLowerCase();
    const upper = command.toUpperCase();
    if (!(upper in PARAMS)) throw new Error(`${name}: unsupported path command ${command}`);
    const ox = relative ? x : 0;
    const oy = relative ? y : 0;
    switch (upper) {
      case "M": {
        x = ox + number(); y = oy + number();
        startX = x; startY = y;
        commands.push(["M", x, y]);
        lastControl = null;
        break;
      }
      case "L": {
        x = ox + number(); y = oy + number();
        commands.push(["L", x, y]);
        lastControl = null;
        break;
      }
      case "H": {
        x = ox + number();
        commands.push(["L", x, y]);
        lastControl = null;
        break;
      }
      case "V": {
        y = oy + number();
        commands.push(["L", x, y]);
        lastControl = null;
        break;
      }
      case "C": {
        const c1x = ox + number(); const c1y = oy + number();
        const c2x = ox + number(); const c2y = oy + number();
        x = ox + number(); y = oy + number();
        commands.push(["C", c1x, c1y, c2x, c2y, x, y]);
        lastControl = [c2x, c2y];
        break;
      }
      case "S": {
        const reflected = lastControl && /[CS]/u.test(lastCommand) ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
        const c2x = ox + number(); const c2y = oy + number();
        x = ox + number(); y = oy + number();
        commands.push(["C", reflected[0], reflected[1], c2x, c2y, x, y]);
        lastControl = [c2x, c2y];
        break;
      }
      case "Q": {
        const qx = ox + number(); const qy = oy + number();
        const nx = ox + number(); const ny = oy + number();
        commands.push(["C", x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny]);
        x = nx; y = ny;
        lastControl = [qx, qy];
        break;
      }
      case "T": {
        const [qx, qy] = lastControl && /[QT]/u.test(lastCommand) ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
        const nx = ox + number(); const ny = oy + number();
        commands.push(["C", x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny]);
        x = nx; y = ny;
        lastControl = [qx, qy];
        break;
      }
      case "A": {
        const rx = number(); const ry = number(); const rotation = number();
        let largeArc; let sweep;
        [largeArc, index] = takeFlag(tokens, index, name);
        [sweep, index] = takeFlag(tokens, index, name);
        const nx = ox + number(); const ny = oy + number();
        commands.push(...arcToCubics(x, y, rx, ry, rotation, largeArc, sweep, nx, ny));
        x = nx; y = ny;
        lastControl = null;
        break;
      }
      default:
        throw new Error(`${name}: unreachable command ${command}`);
    }
    lastCommand = upper;
  }
  return commands;
}

function ellipseCommands(cx, cy, rx, ry) {
  const kx = KAPPA * rx;
  const ky = KAPPA * ry;
  return [
    ["M", cx + rx, cy],
    ["C", cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
    ["C", cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
    ["C", cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
    ["C", cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy],
    ["Z"],
  ];
}

function rectCommands(x, y, width, height, rxIn, ryIn) {
  let rx = Math.min(Math.abs(rxIn ?? ryIn ?? 0), width / 2);
  let ry = Math.min(Math.abs(ryIn ?? rxIn ?? 0), height / 2);
  if (rx === 0 || ry === 0) {
    return [["M", x, y], ["L", x + width, y], ["L", x + width, y + height], ["L", x, y + height], ["Z"]];
  }
  const kx = KAPPA * rx;
  const ky = KAPPA * ry;
  const right = x + width;
  const bottom = y + height;
  return [
    ["M", x + rx, y],
    ["L", right - rx, y],
    ["C", right - rx + kx, y, right, y + ry - ky, right, y + ry],
    ["L", right, bottom - ry],
    ["C", right, bottom - ry + ky, right - rx + kx, bottom, right - rx, bottom],
    ["L", x + rx, bottom],
    ["C", x + rx - kx, bottom, x, bottom - ry + ky, x, bottom - ry],
    ["L", x, y + ry],
    ["C", x, y + ry - ky, x + rx - kx, y, x + rx, y],
    ["Z"],
  ];
}

function pointsCommands(points, close, name) {
  const values = String(points).trim().split(/[\s,]+/u).map(Number);
  if (values.length < 4 || values.length % 2 !== 0 || values.some((value) => !Number.isFinite(value))) {
    throw new Error(`${name}: invalid points list ${points}`);
  }
  const commands = [["M", values[0], values[1]]];
  for (let index = 2; index < values.length; index += 2) commands.push(["L", values[index], values[index + 1]]);
  if (close) commands.push(["Z"]);
  return commands;
}

/** One Lucide `__iconNode` element -> { fill, commands }. */
export function elementToCommands([tag, attributes], name = "icon") {
  const numeric = (key, fallback) => {
    if (!(key in attributes)) {
      if (fallback === undefined) throw new Error(`${name}: <${tag}> is missing ${key}`);
      return fallback;
    }
    const value = Number(attributes[key]);
    if (!Number.isFinite(value)) throw new Error(`${name}: <${tag}> ${key} is not a number`);
    return value;
  };
  const fill = attributes.fill === "currentColor";
  if ("fill" in attributes && attributes.fill !== "currentColor") {
    throw new Error(`${name}: unexpected fill value ${attributes.fill}`);
  }
  switch (tag) {
    case "path": return { fill, commands: pathToCommands(String(attributes.d), name) };
    case "circle": return { fill, commands: ellipseCommands(numeric("cx"), numeric("cy"), numeric("r"), numeric("r")) };
    case "ellipse": return { fill, commands: ellipseCommands(numeric("cx"), numeric("cy"), numeric("rx"), numeric("ry")) };
    case "rect": return {
      fill,
      commands: rectCommands(numeric("x", 0), numeric("y", 0), numeric("width"), numeric("height"),
        "rx" in attributes ? numeric("rx") : undefined, "ry" in attributes ? numeric("ry") : undefined),
    };
    case "line": return { fill, commands: [["M", numeric("x1"), numeric("y1")], ["L", numeric("x2"), numeric("y2")]] };
    case "polyline": return { fill, commands: pointsCommands(attributes.points, false, name) };
    case "polygon": return { fill, commands: pointsCommands(attributes.points, true, name) };
    default: throw new Error(`${name}: unsupported element <${tag}>`);
  }
}

/** Three decimals is 1/1000 of a 24-unit viewBox; avoids exponent notation and negative zero. */
export function formatNumber(value) {
  const rounded = Math.round(value * 1000) / 1000;
  const normalised = rounded === 0 ? 0 : rounded;
  const text = normalised.toString();
  if (/e/iu.test(text)) throw new Error(`Unexpected exponent formatting for ${value}`);
  return text;
}

/** "s M 1 2 L 3 4 Z" per element, elements joined with "|". */
function cubicPoint([x0, y0], [x1, y1], [x2, y2], [x3, y3], t) {
  const u = 1 - t;
  return [
    u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
    u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
  ];
}

/** Points on the drawn curve (endpoints plus eight samples per cubic); control points are excluded. */
export function samplePoints(commands) {
  const points = [];
  let current = null;
  for (const [op, ...n] of commands) {
    if (op === "M" || op === "L") {
      current = [n[0], n[1]];
      points.push(current);
    } else if (op === "C") {
      for (let step = 1; step <= 8; step += 1) points.push(cubicPoint(current, [n[0], n[1]], [n[2], n[3]], [n[4], n[5]], step / 8));
      current = [n[4], n[5]];
    }
  }
  return points;
}

const VIEW_BOX = 24;

/**
 * Elements a native renderer should draw. An SVG viewport clips anything outside
 * the 24-unit box, but a SwiftUI `Path` does not, so elements that lie entirely
 * outside it (an upstream drafting leftover, e.g. in `save-off`) are dropped here.
 */
export function nativeElements(iconNode, name) {
  const elements = [];
  const dropped = [];
  for (const element of iconNode) {
    const resolved = elementToCommands(element, name);
    const outside = samplePoints(resolved.commands).every(([x, y]) => x < 0 || x > VIEW_BOX || y < 0 || y > VIEW_BOX);
    (outside ? dropped : elements).push(resolved);
  }
  return { elements, dropped };
}

export function encodeIcon(iconNode, name) {
  return nativeElements(iconNode, name)
    .elements.map(({ fill, commands }) => {
      const body = commands.map(([op, ...numbers]) => [op, ...numbers.map(formatNumber)].join(" ")).join(" ");
      return `${fill ? "f" : "s"} ${body}`;
    })
    .join("|");
}
