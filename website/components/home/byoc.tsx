"use client";

import type { HomeCopy } from "./copy";
import { SectionHeader } from "./margins";
import { useReducedMotion } from "./motion";

/*
 * Bring your own cloud: everything LittlePress touches runs inside the customer's own cloud
 * account or data centre. The diagram draws that boundary with the customer's app, agent, model
 * service and database inside it, and LittlePress as one container among them. A question travels
 * from the app through the agent to LittlePress and the model, and a widget travels back; nothing
 * crosses the boundary except the image and its updates coming in. The traffic loops with SVG
 * animation and is left out with reduced motion.
 */

/** The same edge walked the other way: a straight line or one cubic curve, as the layouts draw them. */
function reverse(path: string): string {
  const numbers = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
  const points: [number, number][] = [];
  for (let i = 0; i < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
  const [start, ...rest] = points.reverse();
  return rest.length === 1 ? `M${start[0]} ${start[1]} L ${rest[0][0]} ${rest[0][1]}` : `M${start[0]} ${start[1]} C ${rest.map((p) => p.join(" ")).join(", ")}`;
}

type Node = { x: number; y: number; w: number; h: number; label: string; strong?: boolean; outside?: boolean };

const CYCLE = 4.8;

/** A dot (or a small widget, on the way back) that travels one edge during part of each cycle. */
function Packet({ path, from, to, widget = false }: { path: string; from: number; to: number; widget?: boolean }) {
  const start = (from / CYCLE).toFixed(3);
  const end = (to / CYCLE).toFixed(3);
  const fadeIn = ((from + 0.08) / CYCLE).toFixed(3);
  const fadeOut = ((to - 0.08) / CYCLE).toFixed(3);
  const motion = (
    <animateMotion dur={`${CYCLE}s`} repeatCount="indefinite" path={path} keyPoints="0;0;1;1" keyTimes={`0;${start};${end};1`} calcMode="linear" />
  );
  const fade = <animate attributeName="opacity" dur={`${CYCLE}s`} repeatCount="indefinite" values="0;0;1;1;0;0" keyTimes={`0;${start};${fadeIn};${fadeOut};${end};1`} />;
  return widget ? (
    <rect x={-7} y={-5} width={14} height={10} rx={2} fill="var(--ink)" opacity={0}>
      {motion}
      {fade}
    </rect>
  ) : (
    <circle r={4} fill="var(--ink)" opacity={0}>
      {motion}
      {fade}
    </circle>
  );
}

function Box({ node, shadow }: { node: Node; shadow: string }) {
  return (
    <g>
      <rect
        x={node.x}
        y={node.y}
        width={node.w}
        height={node.h}
        rx={12}
        fill={node.strong ? "var(--ink)" : node.outside ? "transparent" : "#fff"}
        stroke={node.strong ? "none" : node.outside ? "var(--ink-faint)" : "var(--rule)"}
        strokeDasharray={node.outside ? "5 5" : undefined}
        filter={node.strong || node.outside ? undefined : `url(#${shadow})`}
      />
      <text
        x={node.x + node.w / 2}
        y={node.y + node.h / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={15}
        fontWeight={node.strong ? 600 : 400}
        fill={node.strong ? "#fff" : node.outside ? "var(--ink-muted)" : "var(--ink-soft)"}
      >
        {node.label}
      </text>
    </g>
  );
}

function Diagram({ copy, wide, moving }: { copy: HomeCopy["byoc"]; wide: boolean; moving: boolean }) {
  // Two layouts of the same diagram: across on wide screens, down on narrow ones.
  const layout = wide
    ? {
        view: "0 0 1000 440",
        boundary: { x: 24, y: 40, w: 736, h: 376 },
        label: { x: 48, y: 76 },
        app: { x: 64, y: 184, w: 170, h: 72 },
        agent: { x: 300, y: 104, w: 180, h: 72 },
        littlepress: { x: 300, y: 264, w: 180, h: 72 },
        model: { x: 548, y: 104, w: 186, h: 72 },
        database: { x: 548, y: 264, w: 186, h: 72 },
        image: { x: 808, y: 184, w: 170, h: 72 },
        edges: {
          ask: "M234 210 C 268 210, 266 140, 300 140",
          hand: "M390 176 L 390 264",
          call: "M480 288 C 516 288, 512 140, 548 140",
          keep: "M480 318 L 548 318",
          back: "M300 300 C 262 300, 268 236, 234 236",
          image: "M808 220 L 766 220",
        },
      }
    : {
        view: "0 0 360 660",
        boundary: { x: 10, y: 34, w: 340, h: 520 },
        label: { x: 28, y: 66 },
        app: { x: 90, y: 92, w: 180, h: 64 },
        agent: { x: 90, y: 204, w: 180, h: 64 },
        littlepress: { x: 90, y: 316, w: 180, h: 64 },
        model: { x: 26, y: 440, w: 148, h: 64 },
        database: { x: 186, y: 440, w: 148, h: 64 },
        image: { x: 95, y: 586, w: 170, h: 56 },
        edges: {
          ask: "M180 156 L 180 204",
          hand: "M180 268 L 180 316",
          call: "M150 380 L 100 440",
          keep: "M210 380 L 260 440",
          back: "M90 348 C 44 348, 44 124, 90 124",
          image: "M180 586 L 180 560",
        },
      };
  const nodes: Node[] = [
    { ...layout.app, label: copy.app },
    { ...layout.agent, label: copy.agent },
    { ...layout.littlepress, label: copy.littlepress, strong: true },
    { ...layout.model, label: copy.model },
    { ...layout.database, label: copy.database },
    { ...layout.image, label: copy.image, outside: true },
  ];
  const { edges, boundary } = layout;
  const answer = reverse(edges.call);
  // Both layouts are in the page at once (one hidden), so their ids must differ.
  const shadow = `byoc-shadow-${wide ? "wide" : "narrow"}`;
  const arrow = `byoc-arrow-${wide ? "wide" : "narrow"}`;
  return (
    <svg viewBox={layout.view} className="h-auto w-full" role="img" aria-label={`${copy.boundary}: ${copy.app}, ${copy.agent}, ${copy.littlepress}, ${copy.model}, ${copy.database}`}>
      <defs>
        <filter id={shadow} x="-20%" y="-20%" width="140%" height="160%">
          <feDropShadow dx="0" dy="6" stdDeviation="9" floodColor="rgb(60 50 30)" floodOpacity="0.1" />
        </filter>
        <marker id={arrow} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--ink-faint)" />
        </marker>
      </defs>
      <rect x={boundary.x} y={boundary.y} width={boundary.w} height={boundary.h} rx={22} fill="rgb(255 255 255 / 0.45)" stroke="var(--ink-faint)" strokeDasharray="6 6" />
      <text x={layout.label.x} y={layout.label.y} fontSize={14} fill="var(--ink-muted)">{copy.boundary}</text>
      {Object.entries(edges).map(([name, path]) => (
        <path
          key={name}
          d={path}
          fill="none"
          stroke={name === "image" ? "var(--ink-faint)" : "var(--bar-muted)"}
          strokeWidth={1.5}
          strokeDasharray={name === "image" ? "5 5" : undefined}
          markerEnd={`url(#${arrow})`}
          markerStart={name === "call" ? `url(#${arrow})` : undefined}
        />
      ))}
      {nodes.map((node) => <Box key={node.label} node={node} shadow={shadow} />)}
      {moving ? (
        <g>
          <Packet path={edges.ask} from={0} to={0.7} />
          <Packet path={edges.hand} from={0.7} to={1.3} />
          <Packet path={edges.call} from={1.3} to={2.1} />
          <Packet path={answer} from={2.2} to={3} />
          <Packet path={edges.keep} from={3} to={3.5} />
          <Packet path={edges.back} from={3.3} to={4.4} widget />
        </g>
      ) : null}
    </svg>
  );
}

export function ByocScene({ copy }: { copy: HomeCopy["byoc"] }) {
  const reduced = useReducedMotion();
  return (
    <section className="relative px-6 py-[clamp(96px,16vh,160px)] max-md:px-3">
      <SectionHeader heading={copy.heading} lead={copy.lead} />
      <div className="mx-auto mt-[clamp(40px,7vh,72px)] max-w-[1240px]">
        <div className="max-md:hidden"><Diagram copy={copy} wide moving={!reduced} /></div>
        <div className="mx-auto max-w-[420px] md:hidden"><Diagram copy={copy} wide={false} moving={!reduced} /></div>
      </div>
    </section>
  );
}
