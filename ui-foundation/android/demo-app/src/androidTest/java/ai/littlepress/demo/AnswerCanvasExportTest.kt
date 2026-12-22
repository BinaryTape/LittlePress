package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisImageSaver
import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisStateBinding
import ai.littlepress.sdk.aegis.AegisStateSnapshot
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import android.graphics.BitmapFactory
import android.graphics.Color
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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.json.JSONArray
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class AnswerCanvasExportTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command))
            .use { it.readBytes().decodeToString() }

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

    private fun saveScreenshot(name: String) {
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        val dir = File(instrumentation.targetContext.externalCacheDir ?: instrumentation.targetContext.cacheDir, "export-shots")
        dir.mkdirs()
        File(dir, "$name.png").outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }

    /**
     * C27 Layered sketch end-to-end on Android:
     * 1. Draw blue Sketch stroke + two orange Notes strokes.
     * 2. Tap Export PNG -> Android system DocumentsUI "Create document" picker opens.
     * 3. Capture picker screenshot, tap Save -> verify Host Snackbar confirms "Saved layered-sketch.png".
     * 4. Undo one stroke, wait cooldown, tap Export PNG -> system picker opens again, cancel -> "Save cancelled".
     */
    @Test fun c27LayeredSketchExportsThroughSystemSavePicker() {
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

        val canvasBoundsScript = """
            (() => {
              const rect = document.querySelector('canvas#u-sketch')?.getBoundingClientRect();
              const btn = document.querySelector('lp-canvas-export button');
              return rect && rect.height > 100 && btn
                ? [rect.left, rect.top, rect.width, rect.height, window.devicePixelRatio] : null;
            })()
        """.trimIndent()
        var bounds = ""
        compose.waitUntil(timeoutMillis = 25_000) {
            bounds = evaluate(canvasBoundsScript)
            bounds.startsWith("[")
        }
        Thread.sleep(400)
        bounds = evaluate(canvasBoundsScript)
        check(evaluate("document.querySelector('lp-canvas-export button')?.disabled === true") == "true") {
            "Expected Export PNG to start disabled before drawing"
        }

        // Draw Layer 1 (Sketch - blue)
        val (display, rect) = screenRect(JSONArray(bounds))
        shell("input -d $display swipe ${(rect[0] + rect[2] * 0.15).toInt()} ${(rect[1] + rect[3] * 0.30).toInt()} ${(rect[0] + rect[2] * 0.85).toInt()} ${(rect[1] + rect[3] * 0.45).toInt()} 350")
        val notesLabel = if (chinese) "标注" else "Notes"
        compose.waitUntil(timeoutMillis = 10_000) {
            evaluate("document.querySelector('lp-canvas-export button')?.disabled === false") == "true"
        }

        // Switch to Layer 2 (Notes - orange) and draw two strokes
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$notesLabel')?.click()")
        Thread.sleep(200)
        shell("input -d $display swipe ${(rect[0] + rect[2] * 0.18).toInt()} ${(rect[1] + rect[3] * 0.78).toInt()} ${(rect[0] + rect[2] * 0.82).toInt()} ${(rect[1] + rect[3] * 0.62).toInt()} 350")
        Thread.sleep(150)
        shell("input -d $display swipe ${(rect[0] + rect[2] * 0.42).toInt()} ${(rect[1] + rect[3] * 0.20).toInt()} ${(rect[0] + rect[2] * 0.58).toInt()} ${(rect[1] + rect[3] * 0.85).toInt()} 350")
        Thread.sleep(250)
        saveScreenshot("android-c27-sketch")

        // Tap Export PNG using real touch input so `event.isTrusted === true`.
        val btnBounds = evaluate("""
            (() => {
              const btn = document.querySelector('lp-canvas-export button');
              if (!btn) return null;
              const r = btn.getBoundingClientRect();
              return [r.left, r.top, r.width, r.height, window.devicePixelRatio];
            })()
        """.trimIndent())
        check(btnBounds.startsWith("[")) { "Expected Export PNG button bounds, got $btnBounds" }
        val (_, btnRect) = screenRect(JSONArray(btnBounds))
        val tapX = (btnRect[0] + btnRect[2] * 0.5).toInt()
        val tapY = (btnRect[1] + btnRect[3] * 0.5).toInt()
        shell("input -d $display tap $tapX $tapY")

        // Wait for Android system DocumentsUI picker (different package from demo app) to appear.
        // Use compose.waitUntil so Compose pumps rememberCoroutineScope() to launch the ActivityResult picker.
        compose.waitUntil(timeoutMillis = 15_000) {
            val pkg = instrumentation.uiAutomation.rootInActiveWindow?.packageName?.toString().orEmpty()
            pkg.isNotEmpty() && pkg != instrumentation.targetContext.packageName
        }
        Thread.sleep(1200)
        saveScreenshot("android-c27-save-picker")

        // Find and tap the system SAVE button in DocumentsUI via accessibility tree.
        val saveCoords = findUiNodeCenter("SAVE", "保存")
        check(saveCoords != null) { "Could not locate SAVE button in Android DocumentsUI picker" }
        shell("input -d $display tap ${saveCoords.first} ${saveCoords.second}")

        // Wait until DemoApp resumes and shows the Host Saved feedback snackbar.
        val expectedSaved = if (chinese) "已保存 layered-sketch.png" else "Saved layered-sketch.png"
        compose.waitUntil(timeoutMillis = 15_000) {
            runCatching { compose.onNodeWithText(expectedSaved).fetchSemanticsNode(); true }.getOrDefault(false)
        }
        saveScreenshot("android-c27-saved-snackbar")

        // Undo one stroke, wait out the 400ms cooldown, tap Export PNG, then press Back to cancel.
        val undoLabel = if (chinese) "撤销一笔" else "Undo stroke"
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '$undoLabel')?.click()")
        Thread.sleep(600)
        shell("input -d $display tap $tapX $tapY")
        compose.waitUntil(timeoutMillis = 15_000) {
            val pkg = instrumentation.uiAutomation.rootInActiveWindow?.packageName?.toString().orEmpty()
            pkg.isNotEmpty() && pkg != instrumentation.targetContext.packageName
        }
        Thread.sleep(500)
        shell("input -d $display keyevent KEYCODE_BACK")
        val expectedCancelled = if (chinese) "已取消保存" else "Save cancelled"
        compose.waitUntil(timeoutMillis = 15_000) {
            runCatching { compose.onNodeWithText(expectedCancelled).fetchSemanticsNode(); true }.getOrDefault(false)
        }
    }

    /**
     * Direct `AegisView` regression tests on Android WebView:
     * 1. `saveImage == null` hides `<lp-canvas-export>` and renders no button.
     * 2. With `saveImage` provided, trusted tap delivers real opaque two-layer PNG bytes + sanitized filename,
     *    untrusted JS `.click()` is ignored, and post-undo export produces a visibly different PNG.
     * 3. Calling `pause()` mid-encoding drops the export silently (never invokes `saveImage`).
     */
    @Test fun canvasExportHiddenWithoutSaverVerifiesRealPngPixelsAndDropsOnPause() {
        val source = """
            function App() {
              const [showSecond, setShowSecond] = useState(true);
              function draw(ctx) {
                ctx.clearRect(0, 0, 200, 120);
                ctx.fillStyle = "#1d4ed8";
                ctx.fillRect(10, 10, 70, 90);
                if (showSecond) {
                  ctx.fillStyle = "#ea580c";
                  ctx.fillRect(100, 10, 80, 90);
                }
              }
              return globalThis.React.createElement(Column, { gap: 8 },
                globalThis.React.createElement(Canvas, {
                  id: "sketch", width: 200, height: 120, draw,
                  style: { width: "200px", height: "120px", background: "#f8fafc" },
                }),
                globalThis.React.createElement(Row, { gap: 8 },
                  globalThis.React.createElement(Button, { onClick: () => setShowSecond(false) }, "Undo second"),
                  globalThis.React.createElement(CanvasExport, {
                    target: "sketch", filename: "../secret/layer-test.png", label: "Export PNG",
                  })
                )
              );
            }
            ;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
        """.trimIndent()

        // Part 1: saveImage == null -> hidden with 0 buttons.
        mountProgram210(source, saveImage = null)
        check(waitFor(20_000) {
            evaluate("(() => { const el = document.querySelector('lp-canvas-export'); return el ? el.hidden && el.querySelectorAll('button').length === 0 : false; })()") == "true"
        }) { "Expected <lp-canvas-export> to be hidden with no button when saveImage == null" }

        // Part 2: saveImage provided -> untrusted click blocked, trusted tap delivers valid two-layer PNG, then post-undo PNG differs.
        val saved = Collections.synchronizedList(ArrayList<Pair<String, ByteArray>>())
        val pendingSave = AtomicReference<CompletableFuture<Unit>?>(null)
        val viewRef = AtomicReference<AegisView>()
        mountProgram210(source, saveImage = AegisImageSaver { filename, mediaType, bytes ->
            check(mediaType == "image/png") { "Expected image/png, got $mediaType" }
            saved.add(filename to bytes)
            pendingSave.get() ?: CompletableFuture.completedFuture(Unit)
        }, viewRef = viewRef)

        var btnBounds = ""
        check(waitFor(20_000) {
            btnBounds = evaluate("""
                (() => {
                  const btn = document.querySelector('lp-canvas-export button');
                  if (!btn || btn.disabled) return null;
                  const r = btn.getBoundingClientRect();
                  return r.width > 20 ? [r.left, r.top, r.width, r.height, window.devicePixelRatio] : null;
                })()
            """.trimIndent())
            btnBounds.startsWith("[")
        }) { "Timed out waiting for Export PNG button" }

        // Untrusted JS click must NOT invoke saveImage.
        evaluate("document.querySelector('lp-canvas-export button')?.click()")
        Thread.sleep(450)
        check(saved.isEmpty()) { "Untrusted click() must not trigger saveImage" }

        // Trusted tap #1 -> two-layer PNG with opaque light background + blue + orange.
        val (display, btnRect) = screenRect(JSONArray(btnBounds))
        val tapX = (btnRect[0] + btnRect[2] * 0.5).toInt()
        val tapY = (btnRect[1] + btnRect[3] * 0.5).toInt()
        shell("input -d $display tap $tapX $tapY")
        check(waitFor(10_000) { saved.size == 1 }) {
            "Expected trusted tap #1 at ($tapX,$tapY) to invoke saveImage"
        }
        val (name1, bytes1) = saved[0]
        check(name1 == "secret.layer-test.png" || name1.endsWith(".png") && !name1.contains('/')) {
            "Expected sanitized PNG filename, got $name1"
        }
        val (blue1, orange1, alpha1) = inspectPng(bytes1)
        check(alpha1 == 255) { "Expected opaque composited background, got corner alpha=$alpha1" }
        check(blue1 > 500 && orange1 > 500) { "Expected both blue and orange layers in PNG #1 (blue=$blue1, orange=$orange1)" }

        // Undo second layer, wait cooldown, trusted tap #2 -> orange disappears, blue remains.
        evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Undo second')?.click()")
        Thread.sleep(600)
        shell("input -d $display tap ${(btnRect[0] + btnRect[2] * 0.5).toInt()} ${(btnRect[1] + btnRect[3] * 0.5).toInt()}")
        check(waitFor(10_000) { saved.size == 2 }) { "Expected trusted tap #2 to invoke saveImage" }
        val (blue2, orange2, alpha2) = inspectPng(saved[1].second)
        check(alpha2 == 255 && blue2 > 500 && orange2 == 0) {
            "Expected post-undo PNG to keep blue and remove orange (blue=$blue2, orange=$orange2, alpha=$alpha2)"
        }

        // Part 3: Pause during async toBlob encoding drops the export silently even after resume.
        Thread.sleep(600)
        evaluate("""
            (() => {
              const orig = HTMLCanvasElement.prototype.toBlob;
              HTMLCanvasElement.prototype.toBlob = function(cb, type) {
                HTMLCanvasElement.prototype.toBlob = orig;
                setTimeout(() => orig.call(this, cb, type), 450);
              };
            })();
        """.trimIndent())
        shell("input -d $display tap ${(btnRect[0] + btnRect[2] * 0.5).toInt()} ${(btnRect[1] + btnRect[3] * 0.5).toInt()}")
        Thread.sleep(120)
        instrumentation.runOnMainSync { viewRef.get()?.controller?.pause() }
        Thread.sleep(150)
        instrumentation.runOnMainSync { viewRef.get()?.controller?.resume() }
        Thread.sleep(700)
        check(saved.size == 2) { "Expected export paused mid-encoding to be dropped silently, got count=${saved.size}" }

        // Part 4: Pause + resume while a Host save is still pending must keep single-flight locked until completion.
        check(waitFor(5_000) {
            evaluate("document.querySelector('lp-canvas-export button')?.getAttribute('aria-busy') == null && document.querySelector('.lp-root')?.inert === false") == "true"
        }) { "Expected export button to become idle after Part 3 resume" }
        val held = CompletableFuture<Unit>()
        pendingSave.set(held)
        shell("input -d $display tap $tapX $tapY")
        check(waitFor(10_000) { saved.size == 3 }) { "Expected delayed save #3 to start" }
        instrumentation.runOnMainSync { viewRef.get()?.controller?.pause() }
        Thread.sleep(100)
        instrumentation.runOnMainSync { viewRef.get()?.controller?.resume() }
        Thread.sleep(600)
        shell("input -d $display tap $tapX $tapY")
        Thread.sleep(600)
        check(saved.size == 3) { "Expected pause+resume during in-flight Host save not to permit duplicate save, got count=${saved.size}" }
        pendingSave.set(null)
        held.complete(Unit)
        Thread.sleep(600)
        shell("input -d $display tap $tapX $tapY")
        check(waitFor(10_000) { saved.size == 4 }) { "Expected export to unlock after pending Host save completed" }
    }

    private fun inspectPng(bytes: ByteArray): Triple<Int, Int, Int> {
        val bmp = checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size)) { "Invalid PNG bytes" }
        try {
            val cornerAlpha = Color.alpha(bmp.getPixel(0, 0))
            var blue = 0
            var orange = 0
            for (y in 0 until bmp.height) {
                for (x in 0 until bmp.width) {
                    val p = bmp.getPixel(x, y)
                    val r = Color.red(p); val g = Color.green(p); val b = Color.blue(p)
                    if (b > 170 && r < 90 && b - r > 100) blue++
                    if (r > 180 && b < 80 && r - b > 120) orange++
                }
            }
            return Triple(blue, orange, cornerAlpha)
        } finally {
            bmp.recycle()
        }
    }

    private fun findUiNodeCenter(vararg labels: String): Pair<Int, Int>? {
        val root = instrumentation.uiAutomation.rootInActiveWindow ?: return null
        val rect = android.graphics.Rect()
        for (label in labels) {
            val matches = root.findAccessibilityNodeInfosByText(label).orEmpty()
            val hit = matches.firstOrNull { node ->
                node.text?.toString()?.equals(label, ignoreCase = true) == true && node.isClickable
            } ?: matches.firstOrNull { node ->
                node.text?.toString()?.equals(label, ignoreCase = true) == true
            }
            if (hit != null) {
                hit.getBoundsInScreen(rect)
                if (!rect.isEmpty) return rect.centerX() to rect.centerY()
            }
        }
        return null
    }

    private fun mountProgram210(source: String, saveImage: AegisImageSaver?, viewRef: AtomicReference<AegisView>? = null) {
        val ctx = instrumentation.targetContext
        val manifestBytes = readPackaged(ctx, "2.1.0/manifest.json", AegisUiRuntimeLimits.manifestBytes)
        val manifest = AegisUiRuntimeDecoder.decodeManifest(manifestBytes)
        val sha = { b: ByteArray -> MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) } }
        val pin = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, sha(manifestBytes))
        val sourceBytes = source.toByteArray()
        val artifact = buildJsonObject {
            put("schema_version", "1.0")
            put("artifact_id", "canvas-export-android-test")
            put("artifact_revision", 1)
            put("bridge_version", 1)
            put("runtime", buildJsonObject { put("id", pin.id); put("version", pin.version); put("manifest_sha256", pin.manifestSha256) })
            put("source", buildJsonObject {
                put("asset_key", "program.js"); put("media_type", "text/javascript")
                put("size_bytes", sourceBytes.size); put("sha256", sha(sourceBytes))
            })
            put("dependencies", JsonArray(emptyList()))
            put("inputs", JsonObject(emptyMap()))
            put("outputs", JsonObject(emptyMap()))
            put("required_actions", JsonArray(emptyList()))
            put("client_effects", JsonArray(emptyList()))
            put("fallback", buildJsonObject { put("text", "Unavailable") })
        }
        val moduleKeys = manifest.modules.mapTo(HashSet<String>()) { it.assetKey }
        val allowed = setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js") + moduleKeys
        val binding = object : AegisStateBinding {
            override fun current() = AegisStateSnapshot(0, JsonObject(emptyMap()))
            override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
            override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletableFuture<AegisStateSnapshot> =
                CompletableFuture.failedFuture(IllegalStateException("none"))
        }
        val options = AegisViewOptions(
            rawArtifact = artifact.toString().toByteArray(),
            policy = AegisPolicy(
                enabled = true,
                runtimes = listOf(pin),
                surfaceActions = emptySet(),
                registeredActions = emptySet(),
                clientEffects = emptySet(),
                fallbackText = "Unavailable",
            ),
            sourceReader = AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(sourceBytes) },
            runtimeReader = AegisRuntimeReader { key, maximum, cancellation ->
                CompletableFuture.supplyAsync {
                    require(key in allowed)
                    readPackaged(ctx, "2.1.0/$key", maximum, cancellation)
                }
            },
            state = binding,
            actions = emptyMap(),
            allowedOpenUrlOrigins = emptySet(),
            openUrl = { false },
            environment = AegisEnvironment(locale = "en"),
            saveImage = saveImage,
        )
        instrumentation.runOnMainSync {
            val activity = compose.activity
            val aegis = AegisView(activity, options)
            viewRef?.set(aegis)
            val container = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                addView(aegis, LinearLayout.LayoutParams(-1, -2))
            }
            val scroll = ScrollView(activity).apply {
                fitsSystemWindows = true
                addView(container, ViewGroup.LayoutParams(-1, -2))
            }
            activity.setContentView(scroll)
        }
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
