# LittlePress Component and Placement Gates

## Contents

1. Contract ownership
2. Placement and presentation chrome
3. Renderer archetypes
4. Semantic families
5. Theme and spec validation
6. Host integration

## Contract Ownership

Widget, Report, and Answer use the component and presentation contracts
defined by the current schema and Atlas catalog. Web, Compose, and SwiftUI
share content meaning and state. Each renderer owns its accessible controls
and reading order.

The compiler may provide content hints such as image alt text, chart summary, disclosure copy, or an action label. The renderer must infer safe defaults from the semantic family and reject or fall back when required information is absent.

## Placement and Presentation Chrome

### Embedded Placement

- Keep the LittlePress subtree identifiable without announcing redundant placement/container labels.
- Do not steal initial focus from the host unless the host intentionally presents a modal/full-screen surface.
- Return focus to the invoking host control after dismissal or host-action completion.
- Respect host safe areas, navigation bars, keyboard/insets, and existing screen-reader traversal.
- Do not expose customer analytics/debug overlays as content.

### Reports

- Preserve section order and keep supporting media, data, and disclosures next to the content they explain.
- Expose real headings so screen-reader users can navigate a report.
- Allow continuous vertical reflow at large text. Avoid fixed-height body regions and nested vertical scroll traps.
- Keep sources, captions, sponsored labels, and terms adjacent to the content/action they qualify.

### `paged_deck`

- Expose only the active page to accessibility; inactive pages must not receive focus or visibility impressions.
- Provide a labeled next/previous or equivalent accessibility action when swipe/tap zones exist.
- Announce the new page title and position, for example "3 of 5", after a user-driven page change; do not announce decorative progress segments separately.
- Keep dismiss/back at the target size required by the active platform and in a predictable focus position.
- Do not auto-advance. Respect reduced motion and preserve the final state without animation.
- Ensure sticky CTA and terms remain reachable without covering page content at large text.

## Renderer Archetype Examples

The following archetypes and semantic families describe editorial behaviors to recognize, not an exhaustive list of current catalog components. Use the owning module's schema/catalog for actual names and capabilities; map a new Widget component by behavior rather than forcing it into this list.

| Archetype | Required behavior | Required fallback |
| --- | --- | --- |
| `hero` | readable title/subtitle, media meaning, safe overlay contrast, labeled overlay action | move copy onto safe surface or render text-first hero |
| `text_section` | heading structure, natural reading order, full text/reflow | readable plain text section |
| `media` | alt versus decorative semantics, caption/credit, gallery position and controls | title/caption placeholder; omit optional decorative media |
| `card_group` | one focus unit per action card, complete label/value, safe horizontal traversal | vertical readable cards or plain list |
| `data_viz` | chart title, takeaway, values/units/source/as-of as needed, non-color encoding | text summary plus list/table of important values |
| `action` | platform-native role, name, state, safe target size, deterministic outcome/announcement | safe labeled button/list; disable unknown action |

Never use renderer-side `prefix`, fixed item counts, or silent array slicing to drop valid remote paragraphs, sections, options, or cards. Enforce a typed limit in compiler validation, paginate/reflow safely, or expose an accessible continuation.

## Semantic Family Examples

| Family | Accessibility contract |
| --- | --- |
| `PageHero` | Treat title as the first content heading. Hide decorative art; describe meaningful product/editorial media. Keep close/back separate from hero semantics. |
| `LedeParagraph` | Read once as text after the title. Do not duplicate it in the hero label. Allow unrestricted wrapping. |
| `BodySection` | Preserve heading and list semantics. Disclosure variant must identify itself and remain fully readable. |
| `PullQuote` | Read the quote and attribution once. Do not insert decorative quote marks into spoken text. Never make it the only copy of a required claim/disclosure. |
| `EditorialImage` | Require alt or a renderer-derived caption/title label for meaningful media; expose credit/caption in reading order. |
| `MediaGallery` | Announce item label and position. Avoid focus traps and autoplay; provide controls or accessibility actions in addition to swipe. |
| `MetricStrip` | Speak label, value, unit, timeframe, and source/as-of when relevant. Reflow to a vertical list at large text. |
| `InsightChart` | Provide a concise takeaway and accessible values. Encode positive/risk/selected state with text or shape as well as color. |
| `BenefitList` | Preserve list semantics and item status text. Do not use check/cross color alone. |
| `CtaBlock` | Use native controls for primary/secondary actions. Terms and disclosure remain reachable. Sticky variant must not obscure content or safe area. Announce host action failure/success when focus does not move to an explanatory screen. |

## Theme and Spec Validation

- Validate resolved token combinations on affected rendering paths, using representative style packs, modes, and brand overrides plus relevant boundary values. Do not validate isolated hex values. At runtime, validate each supplied brand override; sampling during development does not replace that validation.
- Reject or replace arbitrary text sizes, alpha, spacing, motion, and media overlays that can defeat platform gates.
- Require content metadata only when the renderer cannot derive a safe name. Do not require authors to repeat visible button text as an accessibility label.
- Require alt/caption for meaningful media and chart summary/source metadata for data-viz content.
- Clamp node depth, text length, option count, gallery count, and sticky chrome so large-text and focus behavior remain bounded.
- Reject over-limit authoring before release; do not make the renderer silently discard otherwise valid content.
- Choose relevant happy, long-text, missing-data/media, low-contrast-brand, large-text, or reduced-motion fixtures using the [state matrix](verification-playbook.md#state-matrix).

## Host Integration

- A host action is not complete when LittlePress dispatches a callback. Track and expose requested, success, failure, cancellation, and retry state.
- Let the host own purchase, authentication, system share, navigation, and permission semantics. LittlePress owns the accessible label and pre-action context inside its surface.
- Do not send raw assistive-technology status or disability inference through analytics.
- Keep accessibility behavior functional when LittlePress telemetry is disabled.
