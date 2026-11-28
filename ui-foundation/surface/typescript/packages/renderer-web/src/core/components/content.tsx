import { useState } from "react";
import type { CSSProperties } from "react";
import {
  isRecord,
  type A2uiJsonObject,
  readPointer,
  resolveRecordList,
  resolveStringList,
  resolveValue,
} from "../foundation.ts";
import { actionHandler, type ComponentRenderer } from "../runtime.tsx";
import { AtlasIcon, isRendererIconName } from "../AtlasIcon.tsx";
import { AtlasMedia, readMediaValue } from "../AtlasMedia.tsx";
import {
  ActionButton,
  EmptyComponent,
  accessibilityLabel,
  flag,
  numberFromRecord,
  numberValue,
  printPart,
  recordValue,
  records,
  renderChildren,
  stringFromRecord,
  text,
  withFallback,
} from "../component-support.tsx";

const renderArticleHeader: ComponentRenderer = (component, context) => {
  const title = text(component, "title", context);
  const kicker = text(component, "kicker", context);
  const dek = text(component, "dek", context);
  const byline = text(component, "byline", context);
  const audioLabel = text(component, "audioLabel", context);
  const media = readMediaValue(resolveValue(component.media, context.binding, context.valueFunctions));
  const play = actionHandler(component.playAction, component, context);
  const share = actionHandler(component.shareAction, component, context);

  return withFallback(
    component,
    Boolean(title),
    <header className="lp-hero lp-hero-masthead" aria-label={accessibilityLabel(component, context)}>
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      <div className="lp-hero-rules" aria-hidden="true" />
      <h1 className="lp-display" {...printPart(component, "title", "clamp")}>{title}</h1>
      {dek ? <p className="lp-dek" {...printPart(component, "dek", "clamp")}>{dek}</p> : null}
      {byline || audioLabel ? (
        <div className="lp-hero-byline">
          {byline ? <span className="lp-meta" {...printPart(component, "byline")}>{byline}</span> : null}
          {audioLabel ? (
            <span className="lp-audio-pill">
              <i aria-hidden="true">▶</i>
              {audioLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      {media ? <AtlasMedia media={media} ratio="feature" className="lp-hero-media" context={context} /> : null}
      {play || share ? (
        <div className="lp-action-row">
          {play ? <ActionButton label="Play episode" onClick={play} aria-disabled={play?.disabled} aria-busy={play?.pending} intent="accent" /> : null}
          {share ? <ActionButton label="Share" onClick={share} aria-disabled={share?.disabled} aria-busy={share?.pending} intent="ghost" /> : null}
        </div>
      ) : null}
    </header>,
  );
};

const renderStoryCover: ComponentRenderer = (component, context) => {
  const title = text(component, "title", context);
  const kicker = text(component, "kicker", context);
  const dek = text(component, "dek", context);
  const cta = text(component, "cta", context) ?? "Start reading";
  const media = readMediaValue(resolveValue(component.art ?? component.media, context.binding, context.valueFunctions));
  // `primaryAction` is the catalog contract's start action; `startAction` and
  // `action` are older spellings kept for stored surfaces.
  const start = actionHandler(
    component.startAction ?? component.primaryAction ?? component.action,
    component,
    context,
  );
  const share = actionHandler(component.shareAction, component, context);

  // Atlas three-second rule: name, one line, one action. The action is whichever
  // the surface actually declared — a dead button would break the rule.
  return withFallback(
    component,
    Boolean(title),
    <header className="lp-hero lp-hero-cover" aria-label={accessibilityLabel(component, context)}>
      {media ? <AtlasMedia media={media} ratio="portrait" className="lp-hero-art" context={context} /> : null}
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      <h1 className="lp-display" {...printPart(component, "title", "clamp")}>{title}</h1>
      {dek ? <p className="lp-dek" {...printPart(component, "sub", "clamp")}>{dek}</p> : null}
      {start || share ? (
        <div className="lp-action-row">
          {start ? (
            <ActionButton
              label={cta}
              onClick={start} aria-disabled={start?.disabled} aria-busy={start?.pending}
              intent="accent"
              block
              printAttributes={printPart(component, "cta", "clamp")}
            />
          ) : null}
          {share ? <ActionButton label="Share" onClick={share} aria-disabled={share?.disabled} aria-busy={share?.pending} intent={start ? "ghost" : "accent"} /> : null}
        </div>
      ) : null}
    </header>,
  );
};

/* ------------------------------------------------------------------- text */

const renderLede: ComponentRenderer = (component, context) => {
  const value = text(component, "text", context);
  // A drop cap on a digit or punctuation reads as a typo ("2026年" becomes a
  // giant 2 over "026年"); only a letter or CJK ideograph may drop.
  const dropcapWorthy = typeof value === "string" && /^[\p{L}\p{Script=Han}]/u.test(value);
  const dropcap = (flag(component, "dropcap", context) ?? false) && dropcapWorthy;
  return withFallback(
    component,
    Boolean(value),
    <p className={`lp-body lp-lede ${dropcap ? "lp-dropcap" : ""}`.trim()} {...printPart(component, "text")}>{value}</p>,
  );
};

const renderBodyProse: ComponentRenderer = (component, context) => {
  // Defensive decoding (ADR 0004, N1 disposition 3): the catalog describes prose
  // as `paragraphs[]` with an optional `crosshead`, but the compiler also emits a
  // single `body`/`text` string with the crosshead under `heading`/`title`.
  // Accept both rather than drop the content.
  const heading =
    text(component, "crosshead", context) ??
    text(component, "heading", context) ??
    text(component, "title", context);
  const paragraphs = resolveStringList(component.paragraphs, context.binding, context.valueFunctions);
  const single = text(component, "text", context) ?? text(component, "body", context);
  const blocks = paragraphs.length > 0 ? paragraphs : single ? [single] : [];

  return withFallback(
    component,
    blocks.length > 0,
    <section className="lp-section">
      {heading ? (
        <p className="lp-crosshead" {...printPart(component, "heading", "clamp")}>
          <em>{heading}</em>
        </p>
      ) : null}
      {blocks.map((paragraph, index) => (
        <p key={`p-${index}`} className="lp-body" {...printPart(component, `paragraph-${index}`)}>
          {paragraph}
        </p>
      ))}
    </section>,
  );
};

const renderPullQuote: ComponentRenderer = (component, context) => {
  const quote = text(component, "text", context);
  const attribution = text(component, "attribution", context);
  const share = actionHandler(component.shareAction, component, context);

  return withFallback(
    component,
    Boolean(quote),
    <figure className="lp-pullquote">
      <blockquote {...printPart(component, "quote", "clamp")}>{quote}</blockquote>
      {attribution ? <cite {...printPart(component, "attribution", "clamp")}>{attribution}</cite> : null}
      {share ? (
        <div className="lp-action-row">
          <ActionButton label="Share quote" onClick={share} aria-disabled={share?.disabled} aria-busy={share?.pending} intent="ghost" />
        </div>
      ) : null}
    </figure>,
  );
};

/* ------------------------------------------------------------------ media */

const renderFeatureImage: ComponentRenderer = (component, context) => {
  const bound = readMediaValue(resolveValue(component.media ?? component.src, context.binding, context.valueFunctions));
  // The component-level `alt` covers a bare image URL; `media.alt` stays the more
  // specific text when both are present.
  const alt = text(component, "alt", context);
  const media = bound && !bound.alt && alt ? { ...bound, alt } : bound;
  const caption = text(component, "caption", context) ?? media?.caption ?? null;
  const credit = text(component, "credit", context) ?? media?.credit ?? null;

  return withFallback(
    component,
    Boolean(media),
    <figure className="lp-figure lp-figure-feature">
      {media ? <AtlasMedia media={media} ratio="feature" context={context} /> : null}
      {caption || credit ? (
        <figcaption className="lp-caption">
          {caption ? <span {...printPart(component, "caption", "clamp")}>{caption}</span> : null}
          {credit ? <b className="lp-meta" {...printPart(component, "credit", "clamp")}>{credit}</b> : null}
        </figcaption>
      ) : null}
    </figure>,
  );
};

const renderNumberedSection: ComponentRenderer = (component, context) => {
  const number = text(component, "number", context);
  const kicker = text(component, "kicker", context);
  const title = text(component, "title", context);
  const body = text(component, "body", context);
  if (!title && !body) return <EmptyComponent component={component} />;

  return (
    <section className="lp-numbered-section" aria-label={accessibilityLabel(component, context)}>
      <header className="lp-numbered-head">
        {number ? <span className="lp-numbered-index">{number}</span> : null}
        <div>
          {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
          {title ? <h3 className="lp-title" {...printPart(component, "heading", "clamp")}>{title}</h3> : null}
        </div>
      </header>
      {body ? <p className="lp-body" {...printPart(component, "body")}>{body}</p> : null}
    </section>
  );
};

/** card_group: term cards with kicker, heading, and items[{title, body}]. */

const renderQuoteWall: ComponentRenderer = (component, context) => {
  const items = records(component, context, "items", "quotes");
  return withFallback(
    component,
    items.length > 0,
    <section className="lp-quote-wall" aria-label={accessibilityLabel(component, context)}>
      {items.map((item, index) => {
        const quote = stringFromRecord(item, "text", "quote");
        const source = stringFromRecord(item, "source", "attribution", "speaker");
        const timestamp = stringFromRecord(item, "timestamp");
        const play = actionHandler(component.itemAction ?? component.playAction, component, context, { index });
        return (
          <figure key={`quote-${index}`} className="lp-card lp-quote-tile">
            {quote ? <blockquote {...printPart(component, "text", "clamp")}>{quote}</blockquote> : null}
            <figcaption>
              {source ? <span className="lp-meta" {...printPart(component, "source", "clamp")}>{source}</span> : null}
              {timestamp ? (
                <button type="button" className="lp-link-button" onClick={play} aria-disabled={play?.disabled} aria-busy={play?.pending} disabled={!play || play.disabled}>{timestamp}</button>
              ) : null}
            </figcaption>
          </figure>
        );
      })}
    </section>,
  );
};

const renderMediaGallery: ComponentRenderer = (component, context) => {
  const items = records(component, context, "items", "images", "media");
  return withFallback(
    component,
    items.length > 0,
    <figure className="lp-gallery" aria-label={accessibilityLabel(component, context)}>
      <div className="lp-gallery-track">
        {items.slice(0, 4).map((item, index) => {
          const media = readMediaValue(item.media ?? item.image ?? item.src ?? item);
          const caption = stringFromRecord(item, "caption");
          return (
            <div key={`gallery-${index}`} className="lp-gallery-item">
              {media ? <AtlasMedia media={media} ratio="feature" context={context} /> : null}
              {caption ? <p className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</p> : null}
            </div>
          );
        })}
      </div>
      <figcaption className="lp-meta" {...printPart(component, "counter", "clamp")}>
        1 / {items.length}
      </figcaption>
    </figure>,
  );
};


const renderTranscriptExcerpt: ComponentRenderer = (component, context) => {
  const turns = records(component, context, "items", "turns");
  return withFallback(
    component,
    turns.length > 0,
    <section className="lp-transcript" aria-label={accessibilityLabel(component, context)}>
      {turns.map((turn, index) => {
        const timestamp = stringFromRecord(turn, "timestamp", "time");
        const speaker = stringFromRecord(turn, "speaker", "author");
        const body = stringFromRecord(turn, "text", "body");
        const play = actionHandler(component.itemAction ?? component.playAction, component, context, { index });
        return (
          <article key={`turn-${index}`} className="lp-transcript-turn">
            <header>
              {timestamp ? (
                <button
                  type="button"
                  className="lp-link-button lp-meta"
                  onClick={play} aria-disabled={play?.disabled} aria-busy={play?.pending}
                  disabled={!play || play.disabled}
                  {...printPart(component, "timestamp", "clamp")}
                >
                  {timestamp}
                </button>
              ) : null}
              {speaker ? <span className="lp-heading" {...printPart(component, "speaker", "clamp")}>{speaker}</span> : null}
            </header>
            {body ? <p className="lp-body" {...printPart(component, "text", "clamp")}>{body}</p> : null}
          </article>
        );
      })}
    </section>,
  );
};

export {
  renderArticleHeader,
  renderStoryCover,
  renderLede,
  renderBodyProse,
  renderPullQuote,
  renderFeatureImage,
  renderNumberedSection,
  renderQuoteWall,
  renderMediaGallery,
  renderTranscriptExcerpt,
};
