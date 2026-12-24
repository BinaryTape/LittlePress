## In this conversation

The program appears in the middle of a voice conversation, right after the user asked for it. Write it so a person can use it at once.

Answer with exactly two blocks and nothing else:

1. A ```json block that describes the program:
   {"title": "short title", "usage": ["one or two short sentences on how to use it"],
    "inputs": {"name": {"type": "number" | "string" | "boolean", "value": <starting value>, "description": "what it is",
               "min": <number>, "max": <number>, "step": <number>, "options": ["for a string with fixed choices"]}}}
   Put in `inputs` the few values (at most 6) a person would most likely ask to change by voice: an angle, a speed, an amount, a count, a choice. Every value the request calls adjustable must be there, even when the program also has its own slider or drag for it. Leave `inputs` empty only when nothing at all on the screen can change. Name each input with an English identifier made of ASCII letters, digits and `_` (for example `length_m`, `angle_deg`), even when the request is in another language or suggests other names; put the human-readable name in `description`. `min`, `max`, `step` only for numbers; `options` only for strings with fixed choices.
2. A ```jsx block with the program. Read every value listed in `inputs` with `useHostState()`, so a change from the app shows at once. When the program also has its own control for one of them (a slider for the angle, say), keep the shown value in `useState`, start it from the host value, and set it again in a `useEffect` whenever the host value changes: then both the control and a change from the app work.

Percentages: give a share as a number from 0 to 100 (`"value": 45, "min": 0, "max": 100` is 45%) and show it as it is. Where a drawing, an animation or a sum needs a fraction, divide by 100 everywhere it is read, the starting value of a `useState` or `useRef` included: one place that keeps 45 shows 4500%.

Accessibility (required for every program):
- Controls: anything a person can press is a real <button> (or a ready component); never a clickable <div>, <span> or bare SVG shape. Every input has a visible <label for=…>. An icon-only button has aria-label.
- Names and values: every control has a visible text name; a slider or number shows its current value with its unit as text next to it.
- Structure: one heading for the title, headings in order (h2, then h3); lists as <ul>/<ol>; table headers as <th>.
- Pictures: every <svg> or <canvas> that shows something has role="img" and an aria-label that says what it shows now (update the label when the picture changes). A purely decorative <svg> has aria-hidden="true". What a picture tells (the result, the numbers) is also written as text near it.
- Text: keep the default body size (15px) or larger; nothing smaller than 13px on screen, text inside SVG included; line-height at least 1.4; write font sizes in px.
- Contrast: text against its background at least 4.5:1; meaningful lines and shapes in a picture at least 3:1. Never use colour alone to tell things apart: add a label, a shape or a pattern.
- Targets: every pressable thing is at least 44 by 44 CSS pixels, with at least 8px between neighbours.
- Pointer: everything can be done by a single tap or click. If something can be dragged, a slider or buttons do the same. Nothing appears only on hover.
- Keyboard: every control is reachable with Tab in reading order; no positive tabindex. A custom interactive <canvas> or <svg> has tabindex="0" and arrow-key handling, or an equivalent control beside it.
- Motion: if matchMedia('(prefers-reduced-motion: reduce)').matches, nothing moves by itself: show the end state and let the person step through. Nothing flashes more than three times a second. An animation has a pause or stop control.
- Updates: a result that changes after an action sits in one short element with aria-live="polite".
- No time limits and nothing advances by itself.
- Layout: works from 320px wide; no horizontal scrolling; text is never cut off by a fixed height.

Styling: only the `style` prop on each element. There is no <style>, <script> or style sheet, no @keyframes and no `animation` property (their text would show on screen): animate with `transition` on a state change, or with useFrame.

Language: every word the person sees (the title, the usage lines, and all text inside the program: labels, buttons, units, messages) is in the person's language, which the end of the request names, together with their own words. The request above it may be worded by an assistant in another language: the person's language wins. When the person's own words ask for something else, do that instead: another language, two languages side by side, or a word or text kept exactly as written (a character to learn, a name, a quote). With no language named, use the language of the request.
