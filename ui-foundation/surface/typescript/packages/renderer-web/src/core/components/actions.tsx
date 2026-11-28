import { actionHandler, type ComponentRenderer } from "../runtime.tsx";
import {
  ActionButton,
  printPart,
  text,
  withFallback,
} from "../component-support.tsx";

const renderStoryEndCard: ComponentRenderer = (component, context) => {
  const headline = text(component, "headline", context);
  const result = text(component, "result", context);
  const body = text(component, "body", context);
  const label = text(component, "label", context) ?? "Share";
  const share = actionHandler(component.shareAction, component, context);
  const replay = actionHandler(component.replayAction, component, context);

  return withFallback(
    component,
    Boolean(headline || result || body),
    <section className="lp-cta">
      {headline ? <p className="lp-title" {...printPart(component, "headline", "clamp")}>{headline}</p> : null}
      {result ? <strong className="lp-stat-num" {...printPart(component, "result", "clamp")}>{result}</strong> : null}
      {body ? <p className="lp-body" {...printPart(component, "sub")}>{body}</p> : null}
      <div className="lp-action-row">
        <ActionButton
          label={label}
          onClick={share} aria-disabled={share?.disabled} aria-busy={share?.pending}
          intent={component.intent ?? "accent"}
          printAttributes={printPart(component, "cta", "clamp")}
        />
        {replay ? <ActionButton label="Read again" onClick={replay} aria-disabled={replay?.disabled} aria-busy={replay?.pending} intent="ghost" /> : null}
      </div>
    </section>,
  );
};


const renderShareCta: ComponentRenderer = (component, context) => {
  const kicker = text(component, "kicker", context);
  const title = text(component, "title", context) ?? text(component, "headline", context);
  const note = text(component, "note", context) ?? text(component, "body", context) ?? text(component, "caption", context);
  const label = text(component, "label", context) ?? "Share";
  const share = actionHandler(component.shareAction, component, context);

  return withFallback(
    component,
    Boolean(title || share),
    <section className="lp-cta">
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      {title ? <p className="lp-title" {...printPart(component, "title", "clamp")}>{title}</p> : null}
      {note ? <p className="lp-caption" {...printPart(component, "note", "clamp")}>{note}</p> : null}
      <div className="lp-action-row">
        <ActionButton label={label} onClick={share} aria-disabled={share?.disabled} aria-busy={share?.pending} intent={component.intent ?? "accent"} />
      </div>
    </section>,
  );
};

export {
  renderStoryEndCard,
  renderShareCta,
};
