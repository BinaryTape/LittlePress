# Accessibility Verification Playbook

## Contents

1. Evidence rules
2. State matrix
3. Web verification
4. Native Mobile verification
5. Screenshot review
6. Release gates

## Evidence Rules

Match evidence to the claim:

| Claim | Acceptable evidence |
| --- | --- |
| no clipping/overlap | screenshot plus viewport/font setting |
| touch target | layout bounds, automated check, or inspector measurement |
| accessible name/role/state | accessibility tree/dump, test, or TalkBack/VoiceOver transcript |
| focus/reading order | keyboard path, manual screen-reader pass, or focused traversal test |
| reduced motion | setting enabled plus observed/tested no-motion path |
| contrast | resolved color pair and measured ratio; screenshot alone is insufficient over media |
| fallback | fixture/test that actually removes or corrupts the input |

Do not mark an item `Pass` when the required evidence was not collected. Record it under `Residual`.

## State Matrix

Select the smallest matrix that proves the changed behavior. The following dimensions are a checklist to choose from, not a required cross-product for every change:

Shared matrix:

1. Default text in each supported mode used by the affected style pack.
2. Long localized text: one CJK fixture and one longer-word fixture when the component is shared internationally.
3. Over-limit paragraphs/items/options to prove validation or accessible continuation; no silent renderer truncation.
4. Missing meaningful media/data and unsupported-component fallback.
5. Reduced motion for deck, gallery, animated chart, sticky transition, or loading state.

Web adds keyboard-only operation, visible focus, accessibility-tree inspection, browser zoom/reflow, responsive widths, Back/Forward restoration where state belongs in the URL, and relevant browser coverage.

Native Mobile adds Android 200% font scale, iOS Dynamic Type accessibility categories, TalkBack/VoiceOver names/roles/order/state/actions, and the relevant phone plus tablet/landscape placement.

For narrow code changes, test the affected cells. For a shared archetype, theme resolver, or presentation chrome change, choose representative components and boundary states for each distinct affected rendering path. Expand coverage when failures or differences show that a representative case is insufficient. A release review covers the affected release scope; it does not make that full matrix a prerequisite for every local fix.

## Web Verification

Select machine checks and escalation conditions using [scripts/README.md](../../../../scripts/README.md).

Then verify the affected runtime in a browser. Record the route, viewport and fixture, plus browser/version, zoom, mode, locale and reduced-motion setting when they affect the claim. Capture from a normal user entry point; a saved screenshot review can only report what those pixels establish.

Verify:

- the complete flow works with keyboard alone and every focused control has a visible indicator;
- dialogs/drawers move, contain, and return focus correctly without trapping the page after close;
- links remain links, buttons remain actions, headings are ordered, and icon-only controls have names;
- browser zoom remains enabled; content and primary actions survive 200% zoom and narrow reflow without two-dimensional scrolling for ordinary content;
- async errors, validation, loading completion, and action outcomes are exposed without replacing useful button labels;
- component forms retain labels, paste, autofill, entered values, and validation recovery;
- route-level state that users must share or revisit survives refresh and Back/Forward navigation;
- reduced motion, empty/error/dense content, and responsive layouts behave intentionally.

Inspect the browser accessibility tree and run an automated accessibility scanner where available, but keep a manual keyboard and screen-reader path for dialogs, custom widgets, live updates, drag interactions, and Surface previews.

## Native Mobile Verification

Android and iOS share the Native Mobile state/semantic contract. Use the platform-specific commands and evidence below because their runtimes and assistive technologies differ.

### Android

Run from the LittlePress workspace:

```bash
cd ui-foundation/android
./gradlew :sdk-export:testAndroidHostTest :demo-app:compileDebugKotlin --no-daemon
```

Record APK/renderer version, emulator/device, API level, resolution, orientation, font scale, display size, mode, locale, and fixture/release ID.

For semantics, inspect the accessibility/layout tree and manually traverse with TalkBack. Verify:

- only active deck content is focusable;
- every action has a clear role/name and state/value;
- compound cards are not noisy collections of duplicate children;
- headings and long content follow editorial order;
- poll/host-action state changes are understandable;
- 48dp hit regions are real and do not overlap.

Use Android Accessibility Test Framework/Scanner where practical, but keep manual TalkBack traversal for custom Views, charts, decks, and host boundaries.

Change font/display settings on an emulator or dedicated test device. Do not modify a user's personal device settings without explicit approval.

### iOS

Run the package tests:

```bash
cd ui-foundation/ios/LittlePressSDK
swift test
```

Build the simulator demo from the workspace root when integration changed:

```bash
./ui-foundation/ios/scripts/verify-ios-demo.sh
```

Record SDK/renderer version, simulator/device, OS, Dynamic Type category, orientation, mode, locale, fixture/release ID, and Reduce Motion setting.

Use Accessibility Inspector and a manual VoiceOver pass to verify:

- SwiftUI text actually responds to Dynamic Type; inspect UIKit text-scaling adapters only when the changed path uses them;
- custom controls expose correct traits, name, value, and hint;
- inactive deck pages use hidden accessibility descendants;
- VoiceOver order matches the article/deck order and returns to the host after dismissal;
- expanded hit regions reach 44pt without overlapping;
- state announcements are useful and not repeated on every render.

## Screenshot Review

Use screenshots for visible properties only:

- text overlap, clipping, truncation, and viewport-edge loss;
- sticky CTA or chrome covering content;
- resolved light/dark and brand-theme contrast;
- color-only state and chart legend clarity;
- missing-media and long-text fallback;
- density for Chinese/Japanese/English;
- modal/full-screen safe areas and host context.

Do not infer semantics or hit targets from pixels. Pair screenshots with browser evidence for Web claims and native evidence for Native Mobile claims. A Catalog/Web preview cannot prove Android/iOS renderer conformance.

## Release Gates

Apply these to a component or renderer release. See the [skill scope](../SKILL.md) for focused changes.

Do not merge a change that introduces the following failures or release an affected surface with them. Continue authorized investigation and repair:

- A primary action, dismiss/back control, poll option, media control, or disclosure is not operable or lacks an understandable accessible name and role.
- Focus enters hidden/offscreen deck pages, becomes trapped in a horizontal scroller, or does not return to the host after dismissal.
- Primary content or the only path to an action disappears, overlaps, or becomes unusable at the required large-text setting.
- Meaning depends only on color, motion, an unlabeled gesture zone, or an image with no text alternative.
- A missing/unsupported component, media failure, or invalid remote value crashes the surface instead of using a readable fallback.
- Sponsored status, financial disclosure, source/as-of information, or action outcome is visually present but unavailable to assistive technology.

Before production release, fix undersized hit areas, normal text below 4.5:1, large text or meaningful graphics below 3:1, ambiguous focus order, missing state announcements, motion that ignores system preference, and sticky chrome that obscures scaled content. Platform target sizes live in the Web/native references.
