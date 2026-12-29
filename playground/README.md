# LittlePress Playground

`playground` is the local developer Playground for generating, inspecting, and validating LittlePress surfaces. It also hosts the partner integration documentation at `/docs` (see [Partner Docs](web/README.md#integration-docs)) and the interactive component catalog at `/atlas/` (see [Atlas Catalog](web/README.md#atlas-catalog)). It is not a production API or customer admin console.

Run `./scripts/dev.sh` from the repository root and open the loopback HTTP Playground URL printed in the terminal (pass `--list` to inspect running checkouts, or `--portless` for optional named HTTP routes; see [scripts/README.md](../scripts/README.md)). Individual services use their default ports when started directly.

## Playground Token

The default loopback address opens directly. Use the token printed by
`dev.sh` for demo apps or the token prompt on Portless and hosted sessions.
See the [local Playground setup](../scripts/README.md#running-local-playground-devsh).

## Generation and testing

Widget and Report use the same service API through the Playground relay.
Playground can supply question-only material in live mode and marks generated
sample data. The relay forwards user-selected model IDs and can cancel
upstream work after a browser disconnect. Saved local history reopens
without running a model. Widget demo actions use separate in-memory state,
and history cards open read-only. See the [server diagnostics](../server/README.md#internal-diagnostics)
for inspecting a generation.

Run `./playground/scripts/check.sh` for module tests, package checks, and the
Web build. The [Web README](web/README.md) describes the workspace contract,
how to test the web package, and how to update packaged renderer dependencies.

## Model keys

Under `./scripts/dev.sh`, Settings → Model keys
(`web/src/shared/ApiKeySettings.tsx`) configures the chat endpoint that Widget,
Report and the Aegis assistant use: an OpenAI-compatible base URL, its API key
(empty for a local endpoint) and the model (`web/src/shared/EndpointForm.tsx`).
An endpoint from `.env` is listed read-only as `env-model`; the last endpoint
selected is used, and a change takes effect without a restart. `Test` asks the
endpoint's `GET /models` without storing anything. On a page with no live
models, `web/src/shared/ApiKeyPrompt.tsx` asks for the same three fields, so an
empty `.env` still gives live generation. The Aegis voice and search keys
(`OPENAI_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`) stay in `.env`.

The service relays `/api/settings/keys` to the server's `/internal/local-keys`
(`service/src/littlepress_playground/local_keys.py`) with the service
token, never browser headers, and answers `Cache-Control: no-store`. `404`,
`409` and `422` keep the server's sentence as `detail`. Aegis reads
`/internal/local-keys/selected` at most once a second and takes the whole
endpoint, key included, from it. See
[local key management](../server/README.md#local-key-management).

## Aegis assistant: runtime versions

The generator checks every program with
`generation/aegis-check/scripts/ui-check.mjs`, which names the runtime it ran
the program on (`runtime` in its JSON: `id`, `version`, `manifest_sha256`), for
example `2.3.0` for a 3D scene with `InstancedMesh3D`.
`GET /api/aegis/live/artifacts/{job_id}` returns it with the program, and the
Web page (`web/src/playground/aegis/live/surface.ts`) loads that version from
`/program-assets/aegis-quickjs-ui/<version>/` and refuses files whose manifest
digest differs; a program without one runs on the default `2.0.0`. The Android
and iOS demo apps do the same with the runtimes they package (`2.0.0` to `2.3.0`),
so an app built from other runtime files than the service has refuses the program.

## Aegis assistant: checks and repairs

The generator (`service/src/littlepress_playground/aegis_live/generation.py`)
checks every program with `generation/aegis-check/scripts/ui-check.mjs`. A
program that fails the check gets one repair. A working program that needed no
repair gets one polish rewrite when it breaks a rule of the screen, with the
problems listed: the profile's source rules, tags the display does not have, the
checker's 3D scene warnings (`phase: "scene"`), and a request that names 3D
(`3D`, `三维`, `立体`, `three-dimensional`) answered without a `Scene3D`. When
that rewrite brings scene warnings the first program did not have (a flat
canvas drawing made into a `Scene3D`), they go back in one more polish. A
polish that gets no answer, fails the check, drops the program's `Scene3D` or
starts to write `<style>` or `<script>` is discarded and the program before it
is kept. `AEGIS_LIVE_SCENE_FEEDBACK=0` leaves the scene
warnings and the 3D request check out.

## Aegis assistant: 3D scenes with three.js

Options → "Draw 3D with three.js" lets the model write the code of a screen's 3D
scene itself (`<ThreeScene>`) instead of describing it with the 3D components. It
is off by default. The page keeps the choice in `localStorage` and sends it with
every `POST /api/aegis/live/turn` as `scene_scripts`; the generator then

1. puts `generation/aegis-check/src/aegis-ui/three-scene-guide.md` in place of
   the authoring guide's 3D section,
2. checks the program with `ui-check.mjs --scene-scripts`, and
3. marks the artifact `scene_scripts: true` when the program has such a scene.

The page mounts exactly the marked programs with `sceneScripts: true`, on runtime
`2.3.0`; the scene runs in a Worker of the sandboxed frame without network access
([limits](../ui-foundation/aegis/runtime/README.md#scene-scripts)). A change to
a screen keeps the kind of 3D it has, whatever the option says now. The Android and
iOS demo apps have the same option in Settings, also for screens written on the
phone, and mount marked programs with the SDKs' `sceneScripts`. A service that
cannot read the guide (`VOICE_UI_SCENE_GUIDE` names another path) refuses these
requests and still writes other screens.

The check finds names a scene cannot see, not every mistake: an error while the
scene runs leaves the panels working and what was drawn so far, and does not come
back to the generator.

## Aegis assistant: changing a screen

When a program is on screen and the request changes it ("add a 6-hour
forecast", "make it blue"), the text agent calls `revise_ui` instead of
`generate_ui` (`service/src/littlepress_playground/aegis_live/brain.py`). The
generator sends the model the program's JSON description and source with the
change and `EDIT_RULES`: the model answers with the new description and
`SEARCH`/`REPLACE` edits, which `apply_edits` applies in order (each must match
whole lines in one place, as written or line by line with surrounding spaces
ignored; markers count only as whole lines). Edits that do not fit, are written
wrong, change nothing or leave a marker behind raise `EditError`, and the model
writes the program whole under `REVISE_RULES`; a failed or cut-off model call
fails the build instead. Inputs the edits' description leaves out are kept while
the program still names them.
Either way the new version goes through the same check and repairs as a new
program (`aegis_live/generation.py`). Inputs of the same name
and type keep the values set on the old version (`keep_values`), also values
set while the new version is built.

While a new version is built, no other screen starts in that session, and a
new version waits for every screen in progress; the agent is told to ask the
user to wait. The screen on display is the latest asked for that is ready
(`Session.latest_program`), as on the page, not the latest to finish. Values
set on a program are kept only in its input's declared type and range
(`fits_input`). One answer
may use `MAX_TOKENS` (32000) tokens, thinking included, and `MAX_TOKENS_REVISION`
(32000) for a new version; an answer cut off at that limit fails with that
reason instead of being checked.

The Thinking chip beside the composer (default, off, low, high) sets how
much the model thinks before writing a screen. The page keeps the choice in
`localStorage` and sends it with `POST /api/aegis/live/session` and
`POST /api/aegis/live/session/thinking`; the generator sends it as
`reasoning_effort` (`"none"` turns thinking off on DeepSeek and OpenAI), over
the endpoint's own setting. It does not change the text agent. With
`deepseek-flash`, thinking off wrote new screens in 15 to 28 s instead of 60
to 155 s, with more programs needing one repair; an endpoint that rejects
`reasoning_effort` fails the screen with its HTTP error. The Android and iOS
demo apps offer the same choice under Settings → Thinking and keep it on the
device. On all three, choices go to the service one at a time; one made while a
session starts is sent once it has started; one the service refuses is undone,
with a line in the conversation. The default is the model's own setting (thinking on for `deepseek-flash`).

Each `ui` event on `/api/aegis/live/events` reports a build:

- `started`: for a new version, also `base` (the program changed) and `version`.
- `progress`: `step` (`write`, `revise`, `rewrite_whole`, `rewrite`, `check`,
  `fix`, `polish`),
  `ms` since the job started and `output_tokens` so far.
- `ready`: `version` and `output_tokens`; for a new version, `base` and up to
  four `changes` lines written by the model.

A request to set one of the adjustable inputs of the screen on display ("make
the length 2 m") makes the text agent call `set_ui_value`: the service checks
the value against the declared input (`coerce_input_value`), records it, and
sends `{"type": "set", "job_id", "name", "value"}`. The Web page and both demo
apps push it into the running program through the same check as a value the
voice model sets, and only when `job_id` is the program on screen.

The Web page shows each build as a card in the conversation
(`web/src/playground/aegis/live/BuildCard.tsx`) and the version beside the
stage title. The Android and iOS demo apps ignore `progress` and mount a new
version like any new program. The service keeps the last 20 programs per
session; asking to change a forgotten one fails with a message to make a new one.

## Native previews

`./scripts/dev.sh` starts supported preview workers as part of Playground.
To run one independently, use `./playground/compose-preview/scripts/dev-compose-preview.sh` or, on
macOS, `./playground/swiftui-preview/scripts/dev-swiftui-preview.sh`. Compose needs the Android SDK and
pinned JDK. SwiftUI needs Xcode and a local Mac Catalyst Debug worker.
The SwiftUI worker binds loopback and requires the service's local-debug and
native preview flags, which the launcher sets automatically. The wrappers
validate their listen ports and keep the workers isolated from other
checkouts. See [local Playground setup](../scripts/README.md#running-local-playground-devsh).

The workers render static PNGs from an artifact. They never invoke actions.
The live UI can display device frames, but downloaded images contain only
the rendered surface. The Fold frame uses upstream image dimensions to
avoid stretching, and Compose renders the folded screen at the display
height rather than expanding to the taller frame cutout.

## Optional CJK Preview Font

Latin glyphs follow each style pack; for consistent CJK line wrapping in Compose Desktop previews (matching Android's Noto Sans CJK), download the subsetted CJK font once:

```bash
./playground/scripts/fetch-preview-fonts.sh
```

This writes `build/preview-fonts/NotoSansCJKsc-CJK.otf` (untracked in Git, SHA-256 verified, Latin glyphs stripped so Latin falls back to platform/pack fonts). The Compose worker loads it automatically (override via `LITTLEPRESS_PREVIEW_CJK_FONT`). Web uses the renderer's system font stack, and SwiftUI Catalyst uses macOS PingFang.
