package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisModuleFailure
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisView
import android.os.ParcelFileDescriptor
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.json.JSONArray
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class AnswerCanvasGestureTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command))
            .use { it.readBytes().decodeToString() }

    private fun scrollY(): Float =
        compose.onNodeWithTag("answer-sample-scroll")
            .fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].value()

    private fun screenRect(arr: JSONArray): Pair<Int, DoubleArray> {
        val location = IntArray(2)
        var display = 0
        instrumentation.runOnMainSync {
            val web = checkNotNull(webView(compose.activity.window.decorView))
            web.getLocationOnScreen(location)
            display = web.display.displayId
        }
        val density = arr.getDouble(4)
        return display to doubleArrayOf(
            location[0] + arr.getDouble(0) * density,
            location[1] + arr.getDouble(1) * density,
            arr.getDouble(2) * density,
            arr.getDouble(3) * density,
        )
    }

    @Test fun aDiagonalStrokeStaysWithTheCanvas() {
        val chinese = instrumentation.targetContext.resources.configuration.locales[0].language == "zh"
        val entry = hasContentDescription("Open LP-MDX")
        compose.openExamples()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(entry)
        compose.onNode(entry).performClick()
        compose.onNodeWithTag("answer-sample-picker").performScrollTo().performClick()
        compose.onNodeWithText(if (chinese) "分层画板" else "Layered sketch").performClick()
        compose.onNodeWithTag("answer-play").performClick()
        compose.waitUntil(timeoutMillis = 30_000) {
            val status = compose.onNodeWithTag("answer-status").fetchSemanticsNode().config[SemanticsProperties.Text]
            status.joinToString("") { it.text }.endsWith(if (chinese) "已完成" else "done")
        }

        val boundsScript = """
            (() => {
              const rect = document.querySelector('canvas')?.getBoundingClientRect();
              return rect && rect.bottom <= window.innerHeight + 1
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
            })()
        """.trimIndent()
        var bounds = ""
        compose.waitUntil(timeoutMillis = 25_000) {
            bounds = evaluate(boundsScript)
            bounds.startsWith("[")
        }
        val (display, rect) = screenRect(JSONArray(bounds))
        val start = "${(rect[0] + rect[2] * .2).toInt()} ${(rect[1] + rect[3] * .75).toInt()}"
        val end = "${(rect[0] + rect[2] * .75).toInt()} ${(rect[1] + rect[3] * .2).toInt()}"
        shell("input -d $display swipe $start $end 450")

        val label = if (chinese) "撤销一笔" else "Undo stroke"
        compose.waitUntil(timeoutMillis = 10_000) {
            // An interrupted stroke is discarded and leaves Undo disabled.
            evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$label')?.disabled === false") == "true"
        }
    }

    @Test fun physicsCanvasTapSpawnsParticlesAndVerticalSwipeScrollsAnswer() {
        val chinese = instrumentation.targetContext.resources.configuration.locales[0].language == "zh"
        val entry = hasContentDescription("Open LP-MDX")
        compose.openExamples()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(entry)
        compose.onNode(entry).performClick()
        compose.onNodeWithTag("answer-sample-picker").performScrollTo().performClick()
        compose.onNodeWithText(if (chinese) "弹球物理实验" else "Bouncing ball physics lab").performClick()
        compose.onNodeWithTag("answer-play").performClick()
        compose.waitUntil(timeoutMillis = 30_000) {
            val status = compose.onNodeWithTag("answer-status").fetchSemanticsNode().config[SemanticsProperties.Text]
            status.joinToString("") { it.text }.endsWith(if (chinese) "已完成" else "done")
        }

        var bounds = ""
        compose.waitUntil(timeoutMillis = 25_000) {
            bounds = evaluate("""
                (() => {
                  const c = document.querySelector('canvas[data-lp-on="click"]');
                  const rect = c?.getBoundingClientRect();
                  return rect && rect.height > 120
                    ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
                })()
            """.trimIndent())
            bounds.startsWith("[")
        }
        val touchAction = evaluate("getComputedStyle(document.querySelector('canvas')).touchAction").trim('"')
        check(touchAction != "none") { "Expected C26 click-only canvas not to set touch-action: none, got $touchAction" }

        // Pause and reset so particle count starts at 24 (well below cap), then tap canvas to spawn sparks.
        val pauseLabel = if (chinese) "暂停" else "Pause"
        val resumeLabel = if (chinese) "继续" else "Resume"
        val resetLabel = if (chinese) "重置小球" else "Reset balls"
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$pauseLabel')?.click()")
        compose.waitUntil(timeoutMillis = 10_000) {
            evaluate("[...document.querySelectorAll('button')].some(b => b.textContent === '$resumeLabel')") == "true"
        }
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$resetLabel')?.click()")
        Thread.sleep(350)
        bounds = evaluate("""
            (() => {
              const c = document.querySelector('canvas[data-lp-on="click"]');
              const rect = c?.getBoundingClientRect();
              return rect && rect.height > 120
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
            })()
        """.trimIndent())
        check(bounds.startsWith("[")) { "Expected C26 canvas bounds, got $bounds" }
        val particlesBefore = evaluate("Number(document.querySelectorAll('.lp-stat-value')[1]?.textContent ?? -1)").toInt()
        check(particlesBefore >= 0) { "Expected readable Particles stat, got $particlesBefore" }

        val (display, canvas) = screenRect(JSONArray(bounds))
        val cx = (canvas[0] + canvas[2] * 0.5).toInt()
        val cy = (canvas[1] + canvas[3] * 0.5).toInt()
        shell("input -d $display tap $cx $cy")
        var particlesAfter = particlesBefore
        check(waitFor(10_000) {
            particlesAfter = evaluate("Number(document.querySelectorAll('.lp-stat-value')[1]?.textContent ?? -1)").toInt()
            particlesAfter > particlesBefore
        }) { "Expected C26 canvas tap at ($cx,$cy) to spawn particles (before=$particlesBefore, after=$particlesAfter, bounds=$bounds)" }

        // Starting a vertical swipe inside the click-only canvas must scroll the surrounding Answer.
        val scrollBefore = scrollY()
        shell("input -d $display swipe $cx $cy $cx 260 400")
        Thread.sleep(600)
        val scrollAfter = scrollY()
        check(scrollAfter > scrollBefore + 200f) {
            "Expected vertical swipe starting inside C26 canvas to scroll Answer (before=$scrollBefore, after=$scrollAfter)"
        }
    }

    @Test fun diagonalDragsOnScene3dAndSvgGraphDoNotScrollAnswer() {
        val chinese = instrumentation.targetContext.resources.configuration.locales[0].language == "zh"
        val entry = hasContentDescription("Open LP-MDX")
        compose.openExamples()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(entry)
        compose.onNode(entry).performClick()
        compose.onNodeWithTag("answer-sample-picker").performScrollTo().performClick()
        compose.onNodeWithText(if (chinese) "3D 立方体与力导向图" else "3D cube & force-directed graph").performClick()
        compose.onNodeWithTag("answer-play").performClick()
        compose.waitUntil(timeoutMillis = 30_000) {
            val status = compose.onNodeWithTag("answer-status").fetchSemanticsNode().config[SemanticsProperties.Text]
            status.joinToString("") { it.text }.endsWith(if (chinese) "已完成" else "done")
        }

        val sceneBoundsScript = """
            (() => {
              const canvas = document.querySelector('lp-scene3d[orbit] > canvas.lp-scene-canvas');
              const rect = canvas?.getBoundingClientRect();
              const hasSvg = Boolean(document.querySelector('svg[data-lp-on] circle'));
              return rect && rect.height > 120 && hasSvg
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
            })()
        """.trimIndent()
        var bounds = ""
        compose.waitUntil(timeoutMillis = 25_000) {
            bounds = evaluate(sceneBoundsScript)
            bounds.startsWith("[")
        }
        Thread.sleep(600)

        // 1. Pause auto-rotation, then verify diagonal orbit drag inside mounted Scene3D actually rotates
        // the cube (visible pixel diff inside the Scene3D canvas) without scrolling the page.
        val pauseRotLabel = if (chinese) "暂停旋转" else "Pause rotation"
        val resumeRotLabel = if (chinese) "继续旋转" else "Resume rotation"
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$pauseRotLabel')?.click()")
        compose.waitUntil(timeoutMillis = 10_000) {
            evaluate("[...document.querySelectorAll('button')].some(b => b.textContent === '$resumeRotLabel')") == "true"
        }
        Thread.sleep(300)
        val scrollBeforeCube = scrollY()
        val (display, cube) = screenRect(JSONArray(bounds))
        val cubeShotBefore = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
        shell("input -d $display swipe ${(cube[0] + cube[2] * .2).toInt()} ${(cube[1] + cube[3] * .75).toInt()} ${(cube[0] + cube[2] * .8).toInt()} ${(cube[1] + cube[3] * .25).toInt()} 450")
        Thread.sleep(450)
        val cubeShotAfter = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
        val scrollAfterCube = scrollY()
        check(kotlin.math.abs(scrollAfterCube - scrollBeforeCube) < 5f) {
            "Expected diagonal drag on Scene3D not to scroll Answer (before=$scrollBeforeCube, after=$scrollAfterCube)"
        }
        val changedPixels = countChangedPixels(cubeShotBefore, cubeShotAfter, cube)
        cubeShotBefore.recycle()
        cubeShotAfter.recycle()
        check(changedPixels > 200) {
            "Expected diagonal orbit drag on paused Scene3D to visibly rotate the cube (changedPixels=$changedPixels)"
        }
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$resumeRotLabel')?.click()")

        // 2. When WebGL is unavailable (`.lp-scene-note` covers Scene3D), swiping over Scene3D scrolls the Answer.
        evaluate("""
            (() => {
              const s = document.querySelector('lp-scene3d[orbit]');
              const note = document.createElement('p');
              note.className = 'lp-scene-note';
              note.textContent = 'The 3D view is not available on this device.';
              s.append(note);
            })();
        """.trimIndent())
        Thread.sleep(300)
        shell("input -d $display swipe ${(cube[0] + cube[2] * .5).toInt()} ${(cube[1] + cube[3] * .6).toInt()} ${(cube[0] + cube[2] * .5).toInt()} 260 400")
        Thread.sleep(600)
        val scrollWhenLost = scrollY()
        check(scrollWhenLost > scrollBeforeCube + 200f) {
            "Expected swipe over WebGL-unavailable Scene3D to scroll Answer (before=$scrollBeforeCube, after=$scrollWhenLost)"
        }

        // 3. When WebGL recovers (`.lp-scene-note` removed), scrolling back and dragging Scene3D owns gestures again.
        evaluate("document.querySelector('lp-scene3d[orbit] > .lp-scene-note')?.remove();")
        shell("input -d $display swipe ${(cube[0] + cube[2] * .5).toInt()} 320 ${(cube[0] + cube[2] * .5).toInt()} 2000 350")
        Thread.sleep(600)
        val scrollRecoveredBefore = scrollY()
        val recoveredBounds = evaluate(sceneBoundsScript)
        check(recoveredBounds.startsWith("[")) { "Expected recovered Scene3D bounds, got $recoveredBounds" }
        val (_, recoveredCube) = screenRect(JSONArray(recoveredBounds))
        shell("input -d $display swipe ${(recoveredCube[0] + recoveredCube[2] * .25).toInt()} ${(recoveredCube[1] + recoveredCube[3] * .75).toInt()} ${(recoveredCube[0] + recoveredCube[2] * .75).toInt()} ${(recoveredCube[1] + recoveredCube[3] * .25).toInt()} 450")
        Thread.sleep(400)
        val scrollRecoveredAfter = scrollY()
        check(kotlin.math.abs(scrollRecoveredAfter - scrollRecoveredBefore) < 5f) {
            "Expected diagonal drag on recovered Scene3D not to scroll Answer (before=$scrollRecoveredBefore, after=$scrollRecoveredAfter)"
        }

        // 4. Swiping outside interactive regions (below the 3D scene) still scrolls the Answer to the SVG graph.
        val outsideStartY = (recoveredCube[1] + recoveredCube[3] + 180).toInt()
        shell("input -d $display swipe ${(recoveredCube[0] + recoveredCube[2] * .5).toInt()} $outsideStartY ${(recoveredCube[0] + recoveredCube[2] * .5).toInt()} 320 400")
        Thread.sleep(700)
        val scrollBeforeGraph = scrollY()
        check(scrollBeforeGraph > scrollRecoveredAfter + 400f) {
            "Expected swipe outside Scene3D to scroll Answer (before=$scrollRecoveredAfter, after=$scrollBeforeGraph)"
        }

        // 5. Diagonal drag on node 0 inside the interactive SVG force-directed graph must move node 0
        // and must not scroll the Answer.
        Thread.sleep(600)
        val svgBounds = evaluate("""
            (() => {
              const svg = document.querySelector('svg[data-lp-on]');
              const rect = svg?.getBoundingClientRect();
              const c = svg?.querySelector('circle');
              return rect && c
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio, Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]
                : null;
            })()
        """.trimIndent())
        check(svgBounds.startsWith("[")) { "Expected interactive SVG bounds, got $svgBounds" }
        val svgArr = JSONArray(svgBounds)
        val (graphDisplay, graphRect) = screenRect(svgArr)
        val beforeCx = svgArr.getDouble(5)
        val beforeCy = svgArr.getDouble(6)
        val node0X = graphRect[0] + (beforeCx / 560.0) * graphRect[2]
        val node0Y = graphRect[1] + (beforeCy / 280.0) * graphRect[3]
        val dragEndX = graphRect[0] + graphRect[2] * (if (beforeCx > 280.0) 0.18 else 0.82)
        val dragEndY = graphRect[1] + graphRect[3] * (if (beforeCy > 140.0) 0.18 else 0.82)
        shell("input -d $graphDisplay swipe ${node0X.toInt()} ${node0Y.toInt()} ${dragEndX.toInt()} ${dragEndY.toInt()} 450")
        val afterPosRaw = evaluate("""
            (() => {
              const c = document.querySelector('svg[data-lp-on] circle');
              return c ? [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))] : null;
            })()
        """.trimIndent())
        check(afterPosRaw.startsWith("[")) { "Expected node 0 position after drag, got $afterPosRaw" }
        val afterPos = JSONArray(afterPosRaw)
        val movedDist = kotlin.math.hypot(afterPos.getDouble(0) - beforeCx, afterPos.getDouble(1) - beforeCy)
        val scrollAfterGraph = scrollY()
        check(kotlin.math.abs(scrollAfterGraph - scrollBeforeGraph) < 5f) {
            "Expected diagonal drag on SVG graph not to scroll Answer (before=$scrollBeforeGraph, after=$scrollAfterGraph)"
        }
        check(movedDist > 25.0) {
            "Expected diagonal drag on SVG node 0 to move it (before=($beforeCx,$beforeCy), after=(${afterPos.getDouble(0)},${afterPos.getDouble(1)}), dist=$movedDist)"
        }

        // 6. Dynamically toggling SVG `pointer-events="none"` attribute on the mounted root <svg> must
        // release scroll immediately without needing an intervening scroll, and removing it restores drag ownership.
        evaluate("document.querySelector('svg[data-lp-on]').setAttribute('pointer-events', 'none');")
        Thread.sleep(300)
        val scrollBeforeSvgOff = scrollY()
        shell("input -d $graphDisplay swipe ${(graphRect[0] + graphRect[2] * .5).toInt()} ${(graphRect[1] + graphRect[3] * .4).toInt()} ${(graphRect[0] + graphRect[2] * .5).toInt()} ${(graphRect[1] + graphRect[3] * .95 + 350).toInt()} 400")
        Thread.sleep(500)
        val scrollAfterSvgOff = scrollY()
        check(scrollAfterSvgOff < scrollBeforeSvgOff - 120f) {
            "Expected swipe inside mounted root SVG with pointer-events=\"none\" attribute to scroll Answer (before=$scrollBeforeSvgOff, after=$scrollAfterSvgOff)"
        }

        evaluate("document.querySelector('svg[data-lp-on]').removeAttribute('pointer-events');")
        Thread.sleep(300)
        val restoredSvgRaw = evaluate("""
            (() => {
              const rect = document.querySelector('svg[data-lp-on]')?.getBoundingClientRect();
              return rect && rect.height > 100
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
            })()
        """.trimIndent())
        check(restoredSvgRaw.startsWith("[")) { "Expected restored SVG bounds, got $restoredSvgRaw" }
        val (_, restoredSvgRect) = screenRect(JSONArray(restoredSvgRaw))
        val scrollBeforeSvgRestored = scrollY()
        shell("input -d $graphDisplay swipe ${(restoredSvgRect[0] + restoredSvgRect[2] * .25).toInt()} ${(restoredSvgRect[1] + restoredSvgRect[3] * .75).toInt()} ${(restoredSvgRect[0] + restoredSvgRect[2] * .75).toInt()} ${(restoredSvgRect[1] + restoredSvgRect[3] * .25).toInt()} 450")
        Thread.sleep(400)
        val scrollAfterSvgRestored = scrollY()
        check(kotlin.math.abs(scrollAfterSvgRestored - scrollBeforeSvgRestored) < 5f) {
            "Expected removing pointer-events=\"none\" attribute on root SVG to restore gesture ownership (before=$scrollBeforeSvgRestored, after=$scrollAfterSvgRestored)"
        }
    }

    @Test fun gesturePriorityNonHittableSvgAndOrbitOffScene3d() {
        val statuses = Collections.synchronizedList(ArrayList<String>())
        // Program with:
        // 1) A real eligible draggable root <svg> BEFORE 16 real draggable <canvas> elements
        //    -> Canvas priority must keep all 16 canvases registered so canvas #16 still owns its drag.
        // 2) A non-hittable root <svg> (pointer-events: none) with drag listeners -> must allow outer scroll.
        // 3) A non-orbit <Scene3D onPointerDown> (even with container pointer listener) -> must allow outer scroll.
        val source = """
            function App() {
              const [done, setDone] = useState(false);
              const canvases = [];
              for (let i = 0; i < 15; i++) {
                canvases.push(globalThis.React.createElement("canvas", {
                  key: "c" + i, width: 320, height: 14,
                  style: { width: "100%", height: "14px", background: "#334155" },
                  onPointerDown: () => {},
                }));
              }
              return globalThis.React.createElement(Column, { gap: 4 },
                globalThis.React.createElement("svg", {
                  viewBox: "0 0 360 36", width: "100%",
                  style: { display: "block", height: "36px", background: "#0f172a" },
                  onPointerDown: () => {},
                  onPointerMove: () => {},
                }),
                globalThis.React.createElement("svg", {
                  viewBox: "0 0 360 90", width: "100%",
                  style: { display: "block", height: "90px", pointerEvents: "none", background: "#1e293b" },
                  onPointerDown: () => {},
                  onPointerMove: () => {},
                }),
                globalThis.React.createElement(Scene3D, {
                  height: 110, orbit: false, label: "Non-orbit cube",
                  onPointerDown: () => {},
                  onPointerMove: () => {},
                }, globalThis.React.createElement(Sphere, { radius: 0.6, color: "#e8590c" })),
                ...canvases,
                globalThis.React.createElement("canvas", {
                  width: 320, height: 150,
                  style: { width: "100%", height: "150px", background: "#1e293b" },
                  onPointerDown: () => {},
                  onPointerMove: () => {},
                  onPointerUp: () => setDone(true),
                }),
                globalThis.React.createElement(Text, null, done ? "canvas-16-ok" : "canvas-16-wait")
              );
            }
            ;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
        """.trimIndent()
        val meta = buildJsonObject {
            put("inputs", JsonObject(emptyMap())); put("outputs", JsonObject(emptyMap())); put("actions", JsonObject(emptyMap()))
            put("state", buildJsonObject { put("revision", JsonPrimitive(0)); put("inputs", JsonObject(emptyMap())) })
        }
        lateinit var scrollView: ScrollView
        instrumentation.runOnMainSync {
            val activity = compose.activity
            val options = uiProgramOptions(activity, UiProgram("priority-regression", source.toByteArray(), meta)) {}
                .copy(onStatus = { statuses.add(it) })
            val container = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                addView(AegisView(activity, options), LinearLayout.LayoutParams(-1, -2))
                addView(View(activity), LinearLayout.LayoutParams(-1, 2400))
            }
            scrollView = ScrollView(activity).apply {
                fitsSystemWindows = true
                addView(container, ViewGroup.LayoutParams(-1, -2))
            }
            activity.setContentView(scrollView)
        }

        // Wait for all 16 canvases, the non-hittable SVG, and the mounted non-orbit Scene3D canvas.
        var rects = ""
        check(waitFor(25_000) {
            rects = evaluate("""
                (() => {
                  const svgs = document.querySelectorAll('svg[data-lp-on]');
                  const canvases = document.querySelectorAll('canvas[data-lp-on]');
                  const sc = document.querySelector('lp-scene3d:not([orbit]) > canvas.lp-scene-canvas');
                  if (svgs.length < 2 || canvases.length !== 16 || !sc) return null;
                  const nh = svgs[1].getBoundingClientRect();
                  const scr = sc.getBoundingClientRect();
                  const c16 = canvases[15].getBoundingClientRect();
                  return nh.height > 60 && scr.height > 80 && c16.height > 100
                    ? [c16.left, c16.top, c16.width, c16.height, window.devicePixelRatio,
                       nh.left, nh.top, nh.width, nh.height,
                       scr.left, scr.top, scr.width, scr.height]
                    : null;
                })()
            """.trimIndent())
            rects.startsWith("[")
        }) { "Timed out waiting for priority regression layout: statuses=$statuses eval=$rects" }
        Thread.sleep(500)
        val arr = JSONArray(rects)
        val (display, c16Rect) = screenRect(arr)

        // 1. Diagonal drag on the 16th <canvas> (despite an eligible root <svg> earlier in DOM) must NOT scroll & MUST finish.
        var scrollBefore = 0
        instrumentation.runOnMainSync { scrollBefore = scrollView.scrollY }
        shell("input -d $display swipe ${(c16Rect[0] + c16Rect[2] * .2).toInt()} ${(c16Rect[1] + c16Rect[3] * .75).toInt()} ${(c16Rect[0] + c16Rect[2] * .8).toInt()} ${(c16Rect[1] + c16Rect[3] * .25).toInt()} 450")
        check(waitFor(10_000) {
            evaluate("document.body.textContent.includes('canvas-16-ok')") == "true"
        }) { "Expected 16th canvas drag to complete ahead of earlier root SVG (body=${evaluate("document.body.textContent")})" }
        var scrollAfterCanvas = 0
        instrumentation.runOnMainSync { scrollAfterCanvas = scrollView.scrollY }
        check(kotlin.math.abs(scrollAfterCanvas - scrollBefore) < 10) {
            "Expected 16th canvas not to scroll ScrollView (before=$scrollBefore, after=$scrollAfterCanvas)"
        }

        // 2. Vertical swipe starting inside the pointer-events:none root <svg> must scroll ScrollView.
        val nhArr = JSONArray(listOf(arr.getDouble(5), arr.getDouble(6), arr.getDouble(7), arr.getDouble(8), arr.getDouble(4)))
        val (_, nhRect) = screenRect(nhArr)
        shell("input -d $display swipe ${(nhRect[0] + nhRect[2] * .5).toInt()} ${(nhRect[1] + nhRect[3] * .7).toInt()} ${(nhRect[0] + nhRect[2] * .5).toInt()} 80 400")
        Thread.sleep(500)
        var scrollAfterNh = 0
        instrumentation.runOnMainSync { scrollAfterNh = scrollView.scrollY }
        check(scrollAfterNh > scrollAfterCanvas + 80) {
            "Expected swipe on pointer-events:none root SVG to scroll ScrollView (before=$scrollAfterCanvas, after=$scrollAfterNh)"
        }

        // 3. Scroll back to top, then verify vertical swipe starting inside the non-orbit <Scene3D onPointerDown> scrolls ScrollView.
        instrumentation.runOnMainSync { scrollView.scrollTo(0, 0) }
        Thread.sleep(300)
        val scArr = JSONArray(listOf(arr.getDouble(9), arr.getDouble(10), arr.getDouble(11), arr.getDouble(12), arr.getDouble(4)))
        val (_, scRect) = screenRect(scArr)
        shell("input -d $display swipe ${(scRect[0] + scRect[2] * .5).toInt()} ${(scRect[1] + scRect[3] * .7).toInt()} ${(scRect[0] + scRect[2] * .5).toInt()} 80 400")
        Thread.sleep(500)
        var scrollAfterNonOrbit = 0
        instrumentation.runOnMainSync { scrollAfterNonOrbit = scrollView.scrollY }
        check(scrollAfterNonOrbit > 80) {
            "Expected swipe on non-orbit Scene3D (even with pointer listeners) to scroll ScrollView (after=$scrollAfterNonOrbit)"
        }
    }

    private fun countChangedPixels(before: android.graphics.Bitmap, after: android.graphics.Bitmap, rect: DoubleArray): Int {
        val x0 = (rect[0] + rect[2] * 0.1).toInt().coerceIn(0, before.width - 1)
        val y0 = (rect[1] + rect[3] * 0.1).toInt().coerceIn(0, before.height - 1)
        val x1 = (rect[0] + rect[2] * 0.9).toInt().coerceIn(x0 + 1, before.width)
        val y1 = (rect[1] + rect[3] * 0.9).toInt().coerceIn(y0 + 1, before.height)
        var changed = 0
        var y = y0
        while (y < y1) {
            var x = x0
            while (x < x1) {
                if (before.getPixel(x, y) != after.getPixel(x, y)) changed++
                x += 4
            }
            y += 4
        }
        return changed
    }

    private fun waitFor(ms: Long, done: () -> Boolean): Boolean {
        val until = android.os.SystemClock.uptimeMillis() + ms
        while (android.os.SystemClock.uptimeMillis() < until) {
            if (done()) return true
            android.os.SystemClock.sleep(100)
        }
        return done()
    }

    private fun webView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) webView(view.getChildAt(index))?.let { return it }
        return null
    }

    private fun evaluate(script: String): String {
        val finished = CountDownLatch(1)
        var value = ""
        instrumentation.runOnMainSync {
            val web = webView(compose.activity.window.decorView)
            if (web == null) finished.countDown()
            else web.evaluateJavascript(script) { value = it; finished.countDown() }
        }
        check(finished.await(5, TimeUnit.SECONDS))
        return value
    }
}
