# Native Mobile Accessibility: Android and iOS

## Contents

1. Product baseline
2. Shared Native Mobile gates
3. Implementation ownership
4. Localization and content density
5. Source links

## Product Baseline

LittlePress renders remotely authored, governed content inside an existing customer app. The renderer must remain safe when content is AI-generated, localized, unexpectedly long, incomplete, or paired with a customer brand theme.

Treat Android and iOS as one Native Mobile product contract. Split only where the operating systems require different APIs, units, accessibility trees, or verification tools. Browser-only rules such as HTML semantics, ARIA, `:focus-visible`, URL state, hydration, and browser zoom do not apply here.

Use these as LittlePress production gates:

- Android interactive focus/touch area: at least 48dp by 48dp.
- iOS interactive hit area: at least 44pt by 44pt. Apple documents 44pt as the default control size and 28pt as a platform minimum; LittlePress deliberately keeps the stricter 44pt product gate.
- Normal text contrast: at least 4.5:1.
- Large text and meaningful non-text graphics: at least 3:1.
- Text and primary actions must remain available at Android 200% font scaling and the required iOS Dynamic Type accessibility categories.
- Never use color as the only signal.

## Shared Native Mobile Gates

### Hit Areas and Gestures

- Measure the focusable/hit region, not the visible icon or text bounds.
- Expand small icons with padding, wrapper constraints, or platform hit-testing APIs without creating overlapping targets.
- Give close, back, share, info, poll option, gallery item, inline link, and sticky CTA controls explicit safe targets.
- Do not make left/right screen regions, swipes, long press, or drag the only path to an action. Provide labeled controls or an equivalent native accessibility action.
- Keep adjacent controls far enough apart that expanded hit regions do not overlap.

### Contrast and Color

- Evaluate resolved foreground/background pairs after style pack, mode, brand override, opacity, image scrim, disabled state, and selection state are combined.
- Treat text over media as a runtime combination. Clamp the treatment, add a renderer-owned scrim/surface, or fall back to a safe layout when contrast cannot be guaranteed.
- Pair state color with text, icon/shape, checkmark, underline, or selected state.
- Give charts labels, values, units, and a textual takeaway; color bands alone are insufficient.

### Large Text and Reflow

- Use scalable platform text roles. Do not freeze remotely selected pixel/point sizes into the renderer.
- Let titles, body, terms, captions, buttons, chips, and poll choices wrap.
- Avoid fixed-height text containers. Use max lines only when the complete value is reachable through an accessible expand/detail action.
- Reflow side-by-side actions, cards, and metadata vertically when scaling causes collision.
- Ensure sticky actions and presentation chrome do not cover the last lines of scrollable content.
- Preserve heading hierarchy and primary-versus-secondary emphasis after nonlinear scaling.

### Screen Reader Semantics

- Prefer real native controls. Use one accessible element for one logical compound control.
- Use visible text as the accessible name when it is already complete. Avoid duplicate `contentDescription`/labels on plain text.
- Expose role/trait, name, value/state, and action. Announce changed state for poll results, selection, expansion, loading completion, errors, and host action outcomes when the change is not otherwise focused/read.
- Hide decorative images, separators, visual progress bars, analytics markers, and duplicate child labels.
- Keep editorial reading order equal to content order. Do not use arbitrary remote sort values to repair a structurally wrong renderer.

### Media and Fallback

- Meaningful media needs alt text or a renderer-derived label from title/caption/product name.
- Decorative media must be hidden from accessibility.
- Video needs captions when speech or meaningful sound is present; audio-only meaning needs an equivalent transcript/summary when it is part of the surface task.
- Missing media must preserve the title, context, and action. Do not announce a blank placeholder as an image.
- Unknown components must fall back to readable content without exposing fake actions.

### Motion

- Respect the platform reduced-motion setting and disabled animator state.
- Stop autoplay and looping motion quickly; never require animation to reveal essential information.
- Replace parallax, zoom, large spatial translation, blur transitions, and bouncing springs with static state or a short fade when reduced motion is enabled.
- Keep deck transitions user-driven. Do not auto-advance remote content.

## Implementation Ownership

Follow [Surface Pipeline](../../../../docs/architecture/surface-pipeline.md):

- Android uses `sdk-renderer-compose`; shared rendering stays CMP-compatible. Verify Compose semantics and actual TalkBack behavior.
- iOS targets SwiftUI on iOS 18+. Foundation decoder tests do not prove a SwiftUI accessibility implementation.
- Keep platform-specific focus, state announcements and reduced-motion adapters inside the owning renderer/Host boundary. A Web test cannot substitute for native verification.

## Localization and Content Density

- Test Chinese and Japanese copy, not only English. Preserve readable line height and avoid clipping punctuation, ruby-like annotations, tall glyphs, and mixed Latin/CJK runs.
- Test at least one language with longer words and one CJK fixture for reusable components.
- Keep compact East Asian density through spacing and hierarchy, not by shrinking hit areas or freezing text height.
- Do not concatenate labels in a way that produces unnatural VoiceOver/TalkBack speech. Use localized punctuation and complete phrases.

## Source Links

- Apple HIG Accessibility: https://developer.apple.com/design/human-interface-guidelines/accessibility
- Apple Larger Text evaluation: https://developer.apple.com/help/app-store-connect/manage-app-accessibility/larger-text-evaluation-criteria
- Android accessibility testing: https://developer.android.com/guide/topics/ui/accessibility/testing
- Android 14 nonlinear font scaling: https://developer.android.com/about/versions/14/features#accessibility
- WCAG 2.2 contrast and text resize baseline: https://www.w3.org/TR/WCAG22/
