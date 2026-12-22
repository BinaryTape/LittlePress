// The look of every tag and ready-made component. A program can add inline styles from
// the allowed list, but it cannot add rules, classes of its own, fonts or images.
//
// Every colour, text size, corner, gap and control height is a CSS variable. Without a Host
// appearance the variables hold the built-in values, which are exactly the values these rules
// used to spell out; a checked Host appearance replaces them with its own CSS px.
import { PALETTES } from './appearance.js';

const px = value => `${Math.round(value * 100) / 100}px`;
// Weights the stylesheet sets, and what bold text turns them into: 300 more, at most 800.
const WEIGHTS = { semibold: 600, bold: 650 };
const bolder = weight => Math.min(800, weight + 300);

/**
 * @param isDark The Host's theme is dark.
 * @param appearance A Host appearance that passed `appearanceProblem`, or null for the built-in look.
 */
export function stylesheet(isDark, appearance = null) {
  const c = appearance ? appearance.color : PALETTES[isDark ? 'dark' : 'light'];
  const a = appearance;
  const vars = {
    'text-body': a ? px(a.text.body) : '15px', 'text-title': a ? px(a.text.title) : '1.25rem',
    'text-heading': a ? px(a.text.heading) : '1.05rem', 'text-caption': a ? px(a.text.caption) : '.85rem',
    'radius-control': a ? px(a.radius.control) : '8px', 'radius-card': a ? px(a.radius.card) : '12px', 'radius-pill': a ? px(a.radius.pill) : '999px',
    'space-gap': a ? px(a.space.gap) : '12px', 'space-card-padding': a ? px(a.space.cardPadding) : '14px', 'space-card-gap': a ? px(a.space.cardGap) : '10px',
    'min-touch': a ? px(a.minTouchTarget) : '40px', 'control-height': a ? px(a.controlHeight) : '40px',
    'control-min-height': a ? px(Math.max(a.controlHeight, a.minTouchTarget)) : '40px',
    'weight-semibold': a?.boldText ? bolder(WEIGHTS.semibold) : WEIGHTS.semibold, 'weight-bold': a?.boldText ? bolder(WEIGHTS.bold) : WEIGHTS.bold,
  };
  const sizes = Object.entries(vars).map(([name, value]) => `--lp-${name}:${value};`).join('');
  return `
:root{--lp-bg:${c.bg};--lp-surface:${c.surface};--lp-border:${c.border};--lp-text:${c.text};--lp-muted:${c.muted};--lp-accent:${c.accent};--lp-accent-text:${c.accentText};--lp-positive:${c.positive};--lp-danger:${c.danger};--lp-warning:${c.warning};--lp-track:${c.track};${sizes}color-scheme:${isDark ? 'dark' : 'light'}}
html{touch-action:manipulation;-webkit-text-size-adjust:100%}
html,body{margin:0;background:var(--lp-bg);color:var(--lp-text);font:var(--lp-text-body)/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Noto Sans CJK SC",sans-serif}
*,*::before,*::after{box-sizing:border-box}
#program{max-width:100%;overflow-wrap:anywhere}
.lp-root{padding:var(--lp-space-gap);display:flex;flex-direction:column;gap:var(--lp-space-gap);min-width:0}
.lp-root[inert]{opacity:.6}
h1,h2,h3,h4,p{margin:0}
h1{font-size:1.5rem;line-height:1.25}h2{font-size:var(--lp-text-title);line-height:1.3}h3{font-size:var(--lp-text-heading);line-height:1.35}h4{font-size:.95rem}
small{font-size:.82em;color:var(--lp-muted)}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
pre{margin:0;padding:10px;background:var(--lp-surface);border-radius:var(--lp-radius-control);overflow:auto}
ul,ol{margin:0;padding-inline-start:1.4em}
hr{border:0;border-top:1px solid var(--lp-border);margin:0;width:100%}
table{border-collapse:collapse;max-width:100%}th,td{padding:6px 10px;border-bottom:1px solid var(--lp-border);text-align:start}th{color:var(--lp-muted);font-weight:var(--lp-weight-semibold);font-size:var(--lp-text-caption)}
svg{max-width:100%;height:auto;overflow:visible}svg text{fill:currentColor;font-family:inherit}
canvas{display:block;max-width:100%;height:auto;border-radius:var(--lp-radius-control)}
button{font:inherit;color:var(--lp-text);background:var(--lp-bg);border:1px solid var(--lp-border);border-radius:var(--lp-radius-control);min-height:var(--lp-control-min-height);padding:8px 14px;cursor:pointer;max-width:100%;line-height:1.3}
button:hover:not(:disabled){background:var(--lp-surface)}
button:active:not(:disabled){transform:translateY(1px)}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,canvas:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--lp-accent);outline-offset:2px}
input,select,textarea{font:inherit;color:var(--lp-text);max-width:100%}
input[type=text],input[type=number],input[type=search],input[type=date],input[type=time],input:not([type]),select,textarea{background:var(--lp-bg);border:1px solid var(--lp-border);border-radius:var(--lp-radius-control);min-height:var(--lp-control-min-height);padding:8px 10px}
input[type=range]{width:100%;min-height:28px;margin:0;accent-color:var(--lp-accent)}
input[type=checkbox],input[type=radio]{width:20px;height:20px;margin:0;accent-color:var(--lp-accent);flex:none}
input[type=color]{width:44px;height:var(--lp-control-min-height);padding:2px;border:1px solid var(--lp-border);border-radius:var(--lp-radius-control);background:var(--lp-bg)}
progress{width:100%;height:10px;accent-color:var(--lp-accent)}
label{color:var(--lp-text)}
.lp-col{display:flex;flex-direction:column;gap:var(--lp-space-gap);min-width:0}
.lp-row{display:flex;flex-direction:row;align-items:center;gap:var(--lp-space-gap);min-width:0}
.lp-grid{display:grid;gap:var(--lp-space-gap);min-width:0}
.lp-card{display:flex;flex-direction:column;gap:var(--lp-space-card-gap);padding:var(--lp-space-card-padding);background:var(--lp-surface);border:1px solid var(--lp-border);border-radius:var(--lp-radius-card);min-width:0}
.lp-card-title{font-weight:var(--lp-weight-bold)}
.lp-spacer{flex:none}
.lp-text-title{font-size:var(--lp-text-title);line-height:1.3;font-weight:var(--lp-weight-bold)}
.lp-text-heading{font-size:var(--lp-text-heading);font-weight:var(--lp-weight-bold)}
.lp-text-caption{font-size:var(--lp-text-caption);color:var(--lp-muted)}
.lp-text-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.lp-text-label{font-size:.9rem}
.lp-tone-muted{color:var(--lp-muted)}.lp-tone-accent{color:var(--lp-accent)}.lp-tone-positive{color:var(--lp-positive)}.lp-tone-danger{color:var(--lp-danger)}.lp-tone-warning{color:var(--lp-warning)}
.lp-badge{display:inline-flex;align-items:center;padding:2px 10px;border-radius:var(--lp-radius-pill);border:1px solid currentColor;font-size:.82rem;font-weight:var(--lp-weight-semibold);white-space:nowrap}
.lp-stat{display:flex;flex-direction:column;gap:2px;min-width:0}
.lp-stat-label{font-size:.82rem;color:var(--lp-muted)}
.lp-stat-value{font-size:1.4rem;font-weight:var(--lp-weight-bold);font-variant-numeric:tabular-nums;line-height:1.2}
.lp-btn-primary{background:var(--lp-accent);border-color:var(--lp-accent);color:var(--lp-accent-text);font-weight:var(--lp-weight-semibold)}
.lp-btn-primary:hover:not(:disabled){background:var(--lp-accent);filter:brightness(1.08)}
.lp-btn-danger{color:var(--lp-danger);border-color:var(--lp-danger)}
.lp-btn-ghost{border-color:transparent;background:transparent}
.lp-field{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 auto}
.lp-field-head{display:flex;justify-content:space-between;gap:8px;font-size:.9rem}
.lp-field-head label{color:var(--lp-muted)}
.lp-field-value{font-variant-numeric:tabular-nums;font-weight:var(--lp-weight-semibold)}
.lp-input,.lp-select{width:100%}
.lp-check{display:inline-flex;align-items:center;gap:8px;min-height:var(--lp-control-min-height);cursor:pointer}
.lp-switch{appearance:none;-webkit-appearance:none;width:42px!important;height:24px!important;border-radius:999px;background:var(--lp-track);position:relative;cursor:pointer;transition:background .15s}
.lp-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);transition:transform .15s}
.lp-switch:checked{background:var(--lp-accent)}.lp-switch:checked::after{transform:translateX(18px)}
.lp-tabs{display:flex;gap:4px;padding:4px;background:var(--lp-surface);border-radius:10px;overflow-x:auto}
.lp-tab{border:0;background:transparent;min-height:36px;flex:1 1 auto;white-space:nowrap}
.lp-tab-on{background:var(--lp-bg);box-shadow:0 1px 2px rgba(0,0,0,.15);font-weight:var(--lp-weight-semibold)}
lp-scene3d{display:block;position:relative;width:100%;height:300px;border-radius:var(--lp-radius-card);overflow:hidden;background:var(--lp-surface)}
lp-group3d,lp-mesh,lp-light,lp-line3d,lp-label3d,lp-surface3d{display:none}
.lp-scene-canvas{display:block;width:100%;height:100%;border-radius:0;max-width:none}
.lp-scene-labels{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.lp-scene-label{position:absolute;left:0;top:0;white-space:nowrap;font-size:13px;font-weight:var(--lp-weight-semibold);line-height:1.2;padding:1px 5px;border-radius:5px;color:var(--lp-text);text-shadow:0 0 3px var(--lp-bg),0 0 3px var(--lp-bg)}
.lp-scene-note{position:absolute;inset:0;margin:0;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;color:var(--lp-muted)}
lp-image{display:block;position:relative;width:100%;aspect-ratio:16/9;max-width:100%;overflow:hidden;border-radius:var(--lp-radius-control);background:var(--lp-surface)}
.lp-host-image-img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;user-select:none;-webkit-user-drag:none}
.lp-host-image-fallback{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;width:100%;height:100%;padding:var(--lp-space-gap);text-align:center;font-size:var(--lp-text-caption);color:var(--lp-muted);border:1px dashed var(--lp-border);border-radius:inherit}
lp-canvas-export{display:inline-flex;flex-direction:column;align-items:flex-start;gap:4px;max-width:100%}
lp-canvas-export[hidden]{display:none!important}
.lp-canvas-export-note{margin:0;font-size:var(--lp-text-caption);color:var(--lp-danger);line-height:1.35}
.lp-chart{display:flex;flex-direction:column;gap:6px;min-width:0}
.lp-chart-title{font-weight:var(--lp-weight-semibold);font-size:.9rem}
.lp-chart-grid{stroke:var(--lp-border);stroke-width:1}
.lp-chart-tick{font-size:11px;fill:var(--lp-muted)}
.lp-chart-slice{stroke:var(--lp-bg);stroke-width:2}
.lp-chart-slice-label{font-size:12px;font-weight:var(--lp-weight-semibold);fill:#fff}
.lp-chart-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:.82rem;color:var(--lp-muted)}
.lp-chart-legend>span{display:inline-flex;align-items:center;gap:6px}
.lp-chart-swatch{width:10px;height:10px;border-radius:2px;display:inline-block}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
${a?.boldText ? 'html,body{font-weight:700}\n' : ''}`;
}

/** `ThreeScene`. It follows the rules every program had before it. */
export const STAGE_STYLES = `lp-three-scene{display:block;position:relative;width:100%;height:360px;border-radius:var(--lp-radius-card);overflow:hidden;background:#0a0f17}
.lp-stage-canvas{position:absolute;inset:0;touch-action:pan-y;user-select:none;-webkit-user-select:none}
`;
