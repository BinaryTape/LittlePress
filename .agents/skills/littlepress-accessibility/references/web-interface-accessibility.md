# LittlePress Web Interface Accessibility

## Contents

1. Shared Web gates
2. Interaction and focus
3. Forms, state, and feedback
4. Layout, content, and motion
5. Sources

## Shared Web Gates

- Prefer native HTML semantics: `<button>` for actions, `<a>` for navigation, associated `<label>` elements for controls, real headings/lists/tables where the content has that structure.
- Add ARIA only when native semantics are insufficient. Remote Surface Spec metadata may provide names or summaries but may not inject arbitrary roles, focus behavior, or live regions.
- Keep every flow keyboard-operable. Show a visible `:focus-visible` indicator and use `:focus-within` where a compound control needs a grouped cue.
- Keep browser zoom enabled. Use responsive/intrinsic layout so content survives 200% text zoom and narrow reflow.
- Use WCAG 2.2 AA contrast as the production release floor: 4.5:1 for normal text and 3:1 for large text and meaningful non-text graphics. APCA may be supplementary design evidence, not a replacement gate.
- Do not rely on color, hover, pointer precision, animation, or an unlabeled gesture as the only way to understand or operate content.
- Give interactive targets at least 24 by 24 CSS px on desktop Web and 44 by 44 CSS px for touch-first/mobile Web, with enough spacing to prevent overlap.

CSS pixels are Web units. Do not reinterpret these values as Android `dp` or iOS `pt`.

## Interaction and Focus

- Keep DOM order equal to visual and reading order. Do not repair structural order with positive `tabindex`.
- Move focus into a modal/drawer, contain it while open, and return it to the invoking control after close.
- Mark hidden and inactive content so it is neither focusable nor exposed. For paged decks, use an implementation such as `inert` plus correct visibility semantics; do not rely on offscreen CSS alone.
- Preserve standard link behavior, including new-tab and context-menu actions. Do not use a button or clickable `div` for navigation.
- Provide controls for swipe, drag, hover, or pointer-only interactions. During drag, prevent accidental selection and expose an equivalent keyboard operation.
- Do not autofocus on mobile Web. On desktop, use it only for a single obvious primary input and verify that focus is not stolen after hydration or rerender.
- Never block paste. Keep browser and password-manager behavior intact.

## Forms, State, and Feedback

- Associate every field with a persistent accessible label. Placeholder text is an example/hint, not the label.
- Use appropriate `type`, `inputmode`, `autocomplete`, `name`, and selective `spellcheck`.
- Keep mobile text inputs at 16 CSS px or larger to avoid focus zoom; never solve this by disabling browser zoom.
- Allow submission to reveal validation, put errors next to their fields, summarize when useful, and focus the first invalid field after submit.
- During submission, preserve the action label, expose loading state, and prevent duplicate requests. On failure, retain entered values and provide retry/recovery.
- Announce important asynchronous updates with a restrained `aria-live` region. Do not announce every render.
- Protect unsaved admin work before navigation.
- Put shareable/revisitable filters, tabs, pagination, and expanded state in the URL when practical; verify refresh and Back/Forward behavior.

## Layout, Content, and Motion

- Prefer CSS grid/flex/intrinsic sizing over JavaScript measurement. Reserve media dimensions and keep loading placeholders geometrically stable.
- Select affected states from empty, sparse, dense, error, loading, missing-media, long CJK, long-word, mobile, laptop, and wide layouts using the verification playbook. Shared layout changes need representative widths and extreme content; a label-only change needs the affected control and its surrounding flow.
- Preserve a single readable scroll axis for ordinary content. Avoid nested scroll traps and accidental horizontal overflow.
- Respect safe-area insets on mobile browsers and keep sticky actions from obscuring zoomed content.
- Keep headings hierarchical and provide a skip link in production document/application shells with repeated navigation.
- Give meaningful images alt text; hide decorative images. Charts require a takeaway and readable values/table when values matter.
- Honor `prefers-reduced-motion`. Prefer CSS motion, keep it interruptible, and replace essential spatial animation with a static state or short fade.
- Keep async loading indicators stable: avoid flashing a spinner for very fast work, and never let a skeleton misrepresent the final layout.

## Sources

- Vercel Web Interface Guidelines: https://vercel.com/design/guidelines
- WCAG 2.2: https://www.w3.org/TR/WCAG22/
- WAI-ARIA Authoring Practices: https://www.w3.org/WAI/ARIA/apg/
- MDN Accessibility: https://developer.mozilla.org/docs/Web/Accessibility
