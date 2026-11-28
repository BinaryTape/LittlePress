/** Scoped styles follow the DSH theme in both Desktop and browser hosts. */
export const connectionStyles = `
.littlepress-settings {
  --lp-ink: var(--dsw-alias-label-primary, #0f1115);
  --lp-secondary: var(--dsw-alias-label-secondary, #61666b);
  --lp-muted: var(--dsw-alias-label-tertiary, #81858c);
  --lp-line: var(--dsw-alias-border-l2, #e6e7e9);
  --lp-input-border: var(--dsw-alias-border-l4, #d6d9de);
  --lp-fill: var(--dsw-alias-bg-layer-1, #fff);
  --lp-soft: var(--dsw-alias-bg-module-platform, #f5f6f7);
  --lp-accent: var(--dsw-alias-state-business-primary, #4176e6);
  --lp-success: color-mix(in srgb, var(--dsw-alias-state-success-primary, #197552) 70%, var(--lp-ink));
  --lp-error: var(--dsw-alias-state-error-primary, #c93939);
  width: 100%; max-width: 700px; min-width: 0; color: var(--lp-ink);
  font: inherit; font-size: 13px; line-height: 1.6;
  container: littlepress-settings / inline-size;
}
.littlepress-settings *, .littlepress-settings *::before, .littlepress-settings *::after { box-sizing: border-box; }
.littlepress-settings :is(h2, p) { margin: 0; }
.littlepress-settings button, .littlepress-settings input { font: inherit; }
.littlepress-settings svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; }
.littlepress-settings .lp-settings-header { padding-bottom: 18px; }
.littlepress-settings .lp-settings-title { font-size: 17px; font-weight: 600; line-height: 1.45; letter-spacing: -.2px; }
.littlepress-settings .lp-settings-description { margin-top: 7px; color: var(--lp-secondary); font-size: 13px; }
.littlepress-settings .lp-settings-row { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 20px; padding: 14px 0; border-top: 1px solid var(--lp-line); }
.littlepress-settings .lp-settings-label { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; align-self: start; padding-top: 8px; font-weight: 550; line-height: 20px; }
.littlepress-settings .lp-settings-requirement { color: var(--lp-secondary); font-size: 11px; font-weight: 400; }
.littlepress-settings .lp-settings-control { min-width: 0; }
.littlepress-settings .lp-settings-input-wrap { position: relative; }
.littlepress-settings .lp-settings-input-wrap > svg { position: absolute; left: 12px; top: 10px; color: var(--lp-muted); pointer-events: none; }
.littlepress-settings .lp-settings-input { display: block; width: 100%; min-width: 0; height: 36px; border: 1px solid var(--lp-input-border); border-radius: 7px; padding: 8px 12px 8px 36px; background: var(--lp-fill); color: var(--lp-ink); outline: none; }
.littlepress-settings .lp-settings-input[type=password], .littlepress-settings .lp-settings-token { padding-right: 42px; }
.littlepress-settings .lp-settings-input::placeholder { color: var(--lp-muted); opacity: 1; }
.littlepress-settings .lp-settings-input:focus-visible { border-color: var(--lp-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--lp-accent) 14%, transparent); }
.littlepress-settings .lp-settings-input[aria-invalid=true] { border-color: var(--lp-error); }
.littlepress-settings .lp-settings-input:disabled { opacity: .55; }
.littlepress-settings .lp-settings-reveal { position: absolute; right: 3px; top: 3px; display: grid; place-items: center; height: 30px; width: 34px; padding: 0; color: var(--lp-muted); background: transparent; border: 0; border-radius: 5px; cursor: pointer; }
.littlepress-settings .lp-settings-reveal:hover { background: var(--lp-soft); }
.littlepress-settings button:focus-visible { outline: 2px solid var(--lp-accent); outline-offset: 3px; }
.littlepress-settings .lp-settings-hint { margin-top: 5px; color: var(--lp-muted); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
.littlepress-settings .lp-settings-error { margin-top: 7px; color: var(--lp-error); font-size: 12px; }
.littlepress-settings .lp-settings-token-state { display: flex; gap: 5px; align-items: center; margin-bottom: 10px; color: var(--lp-success); font-size: 12px; }
.littlepress-settings .lp-settings-token-state[data-unknown=true] { color: var(--lp-secondary); }
.littlepress-settings .lp-settings-token-state svg { width: 13px; height: 13px; }
.littlepress-settings .lp-settings-saved-inline { display: inline-flex; align-items: center; gap: 4px; margin-right: 8px; color: var(--lp-success); }
.littlepress-settings .lp-settings-saved-inline svg { width: 12px; height: 12px; }
.littlepress-settings .lp-settings-footer { display: flex; justify-content: space-between; align-items: center; gap: 20px; border-top: 1px solid var(--lp-line); padding: 13px 0; }
.littlepress-settings .lp-settings-footer-note { font-size: 12px; color: var(--lp-muted); }
.littlepress-settings .lp-settings-save { display: inline-flex; align-items: center; justify-content: center; flex: none; height: 34px; padding: 0 18px; color: var(--dsw-alias-label-on-color, #fff); background: var(--lp-accent); border: 1px solid transparent; border-radius: 7px; font-weight: 550; cursor: pointer; }
.littlepress-settings .lp-settings-save:hover:not(:disabled) { filter: brightness(.94); }
.littlepress-settings button:disabled { cursor: default; opacity: .55; }
.littlepress-settings .lp-settings-feedback { display: flex; align-items: flex-start; gap: 7px; margin-top: 12px; padding: 10px 12px; color: var(--lp-success); background: color-mix(in srgb, var(--lp-success) 8%, transparent); border-radius: 7px; font-size: 12px; }
.littlepress-settings .lp-settings-feedback[data-error=true] { color: var(--lp-error); background: color-mix(in srgb, var(--lp-error) 8%, transparent); }
.littlepress-settings .lp-settings-feedback svg { margin-top: 2px; width: 14px; height: 14px; }
.littlepress-settings .lp-settings-privacy { display: flex; gap: 7px; align-items: flex-start; margin-top: 7px; color: var(--lp-muted); font-size: 12px; }
.littlepress-settings .lp-settings-privacy svg { margin-top: 3px; width: 14px; height: 14px; }
.littlepress-settings fieldset.lp-settings-mode { display: block; margin: 0; padding: 14px 0 6px; min-width: 0; border-width: 1px 0 0; border-style: solid; border-color: var(--lp-line); }
.littlepress-settings .lp-settings-mode legend { float: left; width: 140px; padding: 8px 0 0; }
.littlepress-settings .lp-settings-mode .lp-settings-control { margin-left: 160px; display: grid; gap: 10px; }
.littlepress-settings .lp-settings-choice { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; }
.littlepress-settings .lp-settings-choice input { margin: 4px 0 0; flex: none; accent-color: var(--lp-accent); }
.littlepress-settings .lp-settings-choice input:focus-visible { outline: 2px solid var(--lp-accent); outline-offset: 3px; }
.littlepress-settings .lp-settings-choice-title { display: block; font-weight: 550; }
.littlepress-settings .lp-settings-choice .lp-settings-hint { display: block; margin-top: 0; }
.littlepress-settings .lp-settings-switch { display: inline-flex; align-items: center; gap: 10px; padding: 6px 2px; border: 0; background: transparent; color: var(--lp-ink); cursor: pointer; }
.littlepress-settings .lp-settings-switch-track { position: relative; display: inline-flex; align-items: center; width: 38px; height: 22px; border-radius: 999px; background: var(--lp-input-border); transition: background-color 140ms ease; }
.littlepress-settings .lp-settings-switch[aria-checked=true] .lp-settings-switch-track { background: var(--lp-accent); }
.littlepress-settings .lp-settings-switch-thumb { width: 16px; height: 16px; border-radius: 999px; background: var(--lp-fill); transform: translateX(3px); transition: transform 140ms ease; box-shadow: 0 1px 2px rgba(0, 0, 0, .18); }
.littlepress-settings .lp-settings-switch[aria-checked=true] .lp-settings-switch-thumb { transform: translateX(19px); }
.littlepress-settings .lp-settings-switch-state { font-size: 13px; color: var(--lp-secondary); }
@container littlepress-settings (max-width: 580px) {
  .littlepress-settings .lp-settings-row { grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 14px 0; }
  .littlepress-settings .lp-settings-label { padding-top: 0; }
  .littlepress-settings .lp-settings-mode legend { float: none; width: auto; padding: 0 0 8px; }
  .littlepress-settings .lp-settings-mode .lp-settings-control { margin-left: 0; }
  .littlepress-settings .lp-settings-footer { align-items: flex-start; gap: 14px; }
  .littlepress-settings .lp-settings-footer-note { font-size: 11px; }
}
.littlepress-settings .lp-settings-section { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--lp-line); }
.littlepress-settings .lp-settings-section .lp-settings-title { font-size: 15px; }
`;
