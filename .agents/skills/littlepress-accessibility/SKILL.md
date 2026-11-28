---
name: littlepress-accessibility
description: "Design, implement, or verify accessibility for LittlePress Surface components and their Web, Compose, or SwiftUI renderers, including real components shown in previews. For Playground, Atlas Lab, and other auxiliary interfaces, review interaction usability without mandatory accessibility testing. Not for backend-only or unrelated documentation work."
---

# LittlePress Accessibility

Preserve accessible content, controls, and fallback under remote content and theme changes. Strict accessibility verification applies only to real components delivered to Hosts and their Web, Compose, or SwiftUI renderers, including those displayed inside Playground or Atlas Lab. Select checks for the affected behavior and platform; a focused fix does not require an unrelated platform audit or production-release review.

For auxiliary interfaces such as Playground and Atlas Lab, check that users can complete the affected flow, understand feedback, and recover from errors. Do not require accessibility scanners, screen-reader passes, measured contrast, or a large-text test matrix for these interfaces. A change to an auxiliary page does not itself require rechecking the real components it displays.

## Load only relevant references

| Task | Reference |
| --- | --- |
| Surface contract, component, placement, or presentation behavior | [Component gates](references/littlepress-component-gates.md) |
| Web renderer components; auxiliary Web interaction review | [Web gates](references/web-interface-accessibility.md) |
| Compose / SwiftUI renderer or native Host integration | [Native gates](references/mobile-surface-accessibility.md) |
| Screenshot QA, behavior verification, or renderer review | [Verification playbook](references/verification-playbook.md) |

Read the sections for the changed behavior. Product direction and implementation status live in the repository README and owning module; these references define requirements, not proof that a runtime implements them.

## Work at the owner

Locate the defect in content/authoring, compiler/validation, theme resolution, renderer, or Host integration. Fix that owner rather than shortening a fixture or adding a showcase-only override. Share meaning and state contracts across platforms; keep DOM/ARIA on Web and native semantics in Compose / SwiftUI.

- Use visible content as the accessible name when sufficient. Add metadata only when the renderer cannot derive useful meaning.
- Treat remote accessibility flags as claims. Remote input may supply content hints, not arbitrary roles, focus behavior, or executable logic.
- Preserve full valid content through reflow, pagination, or accessible continuation. Validate typed limits before delivery instead of silently slicing content in the renderer.
- Keep unknown-component fallback readable, safely noninteractive unless an action is known, and observable through the canonical failure event. Hide analytics/debug nodes and inactive pages from accessibility.

## Verify and report

Choose representative cases for the affected rendering paths using the [verification playbook](references/verification-playbook.md#state-matrix). Select machine checks using [scripts/README.md](../../../scripts/README.md). Add a regression case when remote content or theme input can reproduce the defect. Do not rerun completed checks without a relevant change or unresolved concern.

Screenshots support layout claims; names, roles, state, focus, hit bounds, and reduced motion need the corresponding tree, interaction, measurement, or platform test. Web evidence does not prove native conformance, and a static Compose image does not prove TalkBack behavior.

For a component release review, evaluate the [release gates](references/verification-playbook.md#release-gates). These gates do not apply to auxiliary interfaces. During implementation, fix affected failures within scope and report unrelated findings without turning them into new prerequisites. Missing tools limit the claims you can make; continue the checks and fixes that are possible.

Lead with actionable findings and file/line references for reviews. Otherwise report the change, evidence, and relevant remaining gaps concisely. The playbook's full reporting template is optional for a comprehensive audit.

## Keep affected component documentation current

Follow the repository's [documentation rules](../../../AGENTS.md#documentation). When a component's accessibility behavior changes, update existing documentation that describes the affected behavior or limitation. Report verification only for the platforms and behaviors checked; do not expand the task into a Web, Compose, and SwiftUI audit.

Update this skill's references only when their requirements, commands, or verification steps change. Auxiliary interface changes do not require a separate accessibility documentation checklist. For review-only work, report relevant gaps without claiming implementation or verification.
