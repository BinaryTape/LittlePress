package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisModuleFailure
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.aegis.AegisViewStore
import android.app.Activity
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonObject
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A board whose scene is drawn with three.js, in a real WebView: with `sceneScripts` the scene draws
 * in its own Worker, follows the program and shares its touches with the list; without it three.js is
 * never read, the scene is a note and the rest of the board works.
 */
@RunWith(AndroidJUnit4::class)
class AegisSceneScriptTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val statuses = Collections.synchronizedList(ArrayList<String>())
    private val failures = Collections.synchronizedList(ArrayList<AegisModuleFailure>())
    private val reads = Collections.synchronizedList(ArrayList<String>())
    private var scenario: ActivityScenario<MainActivity>? = null

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(
        instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    private fun <T> main(block: () -> T): T { var out: Any? = null; instrumentation.runOnMainSync { out = block() }; @Suppress("UNCHECKED_CAST") return out as T }
    private fun waitFor(ms: Long, done: () -> Boolean): Boolean {
        val until = SystemClock.uptimeMillis() + ms
        while (SystemClock.uptimeMillis() < until) { if (done()) return true; SystemClock.sleep(200) }
        return done()
    }
    /** Fails with what was last seen, so the message is made after the wait. */
    private fun expect(ms: Long, seen: () -> String, done: () -> Boolean) { if (!waitFor(ms, done)) throw AssertionError(seen()) }

    private fun activity(): Activity {
        shell("input keyevent KEYCODE_WAKEUP")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        var activity: Activity? = null
        scenario!!.onActivity { activity = it }
        return activity!!
    }

    @Before fun setUp() = forgetVerifiedRuntimes()

    @After fun tearDown() { scenario?.close() }

    private fun board(activity: Activity, sceneScripts: Boolean, program: UiProgram = loadUiPrograms(activity).first { it.name == "pump-station" }): AegisViewOptions {
        val options = uiProgramOptions(activity, program) {}
        assertTrue("the demo turns scene scripts on for this example", options.sceneScripts)
        val packaged = options.runtimeReader
        return options.copy(
            runtimeReader = AegisRuntimeReader { key, max, cancellation -> reads.add(key); packaged.read(key, max, cancellation) },
            onStatus = { statuses.add(it) },
            onModuleFailure = { failures.add(it) },
            sceneScripts = sceneScripts,
        )
    }

    private fun show(sceneScripts: Boolean, program: UiProgram? = null): ScrollView {
        val activity = activity()
        return main {
            val options = if (program == null) board(activity, sceneScripts) else board(activity, sceneScripts, program)
            val container = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                addView(AegisView(activity, options), LinearLayout.LayoutParams(-1, -2))
                addView(View(activity), LinearLayout.LayoutParams(-1, 2400))
            }
            ScrollView(activity).apply {
                fitsSystemWindows = true
                addView(container, FrameLayout.LayoutParams(-1, -2))
                activity.setContentView(this)
            }
        }
    }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }

    private fun evaluate(root: View, script: String): String {
        val latch = CountDownLatch(1)
        var out = "null"
        instrumentation.runOnMainSync {
            val web = webView(root)
            if (web == null) latch.countDown() else web.evaluateJavascript(script) { out = it; latch.countDown() }
        }
        check(latch.await(10, TimeUnit.SECONDS)) { "the page did not answer" }
        return out
    }

    /** What the page shows. The scene's own report comes back later, so the previous one is read. */
    private fun facts(root: View): JSONObject = evaluate(root, """
        (() => {
          const stages = globalThis.__lpStages, canvas = document.querySelector('lp-three-scene > .lp-stage-canvas');
          if (canvas) stages.report().then(all => { globalThis.__testReport = all[0]; });
          return { settled: stages?.settled === true, canvas: !!canvas, note: !!document.querySelector('lp-three-scene > .lp-scene-note'),
                   log: (stages?.log ?? []).map(entry => entry.code + ' ' + (entry.message ?? '')),
                   meshes: globalThis.__testReport?.meshes ?? 0, text: document.body?.innerText ?? '' };
        })()
    """.trimIndent()).let { if (it == "null") JSONObject() else JSONObject(it) }

    private fun press(root: View, label: String) = assertEquals("no button '$label'", "true", evaluate(root,
        "(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.includes('$label')); b?.click(); return !!b; })()"))

    /** Saves the screen to the app's files for review, when run with `-e sceneShots true`. */
    private fun keep(name: String) {
        if (InstrumentationRegistry.getArguments().getString("sceneShots") != "true") return
        val folder = instrumentation.targetContext.getExternalFilesDir("scene-shots") ?: return
        val picture = instrumentation.uiAutomation.takeScreenshot() ?: return
        java.io.File(folder, "$name.png").outputStream().use { picture.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun aThreeJsBoardDrawsFollowsTheProgramAndSharesTouchesWithTheList() {
        val list = show(sceneScripts = true)
        var last = JSONObject()
        // An emulator draws WebGL in software: the first frame may take a while.
        expect(60_000, { "statuses $statuses failures $failures page $last" }) {
            last = facts(list); last.optBoolean("settled") && last.optInt("meshes") > 0
        }
        assertTrue(last.toString(), last.getBoolean("canvas"))
        assertFalse(last.toString(), last.getBoolean("note"))
        assertEquals("[]", last.getJSONArray("log").toString())
        assertTrue("reads $reads", "three-stage.js" in reads)
        assertEquals(emptyList<AegisModuleFailure>(), failures.toList())
        keep("pump-station-on")

        press(list, "Trip P-101")
        expect(30_000, { "$last" }) { last = facts(list); "P-103 took over" in last.optString("text") }

        // A sideways drag turns the scene and leaves the list where it is; a vertical one scrolls it.
        evaluate(list, """
            (() => { const drag = globalThis.__drag = { downs: 0, cancels: 0, share: 0 }, c = document.querySelector('.lp-stage-canvas'); let from = 0;
              c.addEventListener('pointerdown', event => { drag.downs += 1; from = event.clientX; });
              c.addEventListener('pointermove', event => { if (event.buttons) drag.share = Math.max(drag.share, (event.clientX - from) / c.clientWidth); });
              c.addEventListener('pointercancel', () => { drag.cancels += 1; }); return 1; })()
        """.trimIndent())
        val box = JSONArray(evaluate(list, "(() => { const r = document.querySelector('.lp-stage-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height, window.devicePixelRatio]; })()"))
        val origin = IntArray(2)
        val display = main { checkNotNull(webView(list)).let { it.getLocationOnScreen(origin); it.display.displayId } }
        val scale = box.getDouble(4)
        fun x(share: Double) = (origin[0] + (box.getDouble(0) + box.getDouble(2) * share) * scale).toInt()
        fun y(share: Double) = (origin[1] + (box.getDouble(1) + box.getDouble(3) * share) * scale).toInt()
        shell("input -d $display swipe ${x(0.25)} ${y(0.85)} ${x(0.75)} ${y(0.87)} 600")
        var drag = JSONObject()
        expect(10_000, { "the scene did not follow the finger: $drag" }) { drag = JSONObject(evaluate(list, "globalThis.__drag")); drag.getDouble("share") > 0.3 }
        assertEquals("a sideways drag was taken from the scene: $drag", 0, drag.getInt("cancels"))
        assertEquals("a sideways drag scrolled the list", 0, main { list.scrollY })
        shell("input -d $display swipe ${x(0.5)} ${y(0.85)} ${x(0.5)} ${y(0.05)} 500")
        expect(5_000, { "a vertical drag on the scene did not scroll the list" }) { main { list.scrollY } > 100 }
        last = facts(list)
        assertEquals("[]", last.getJSONArray("log").toString())
        assertTrue("statuses $statuses", statuses.none { it.startsWith("failed") })
    }

    @Test fun withoutSceneScriptsTheSceneIsANoteAndTheBoardWorks() {
        val list = show(sceneScripts = false)
        var last = JSONObject()
        expect(30_000, { "statuses $statuses page $last" }) { last = facts(list); last.optBoolean("note") }
        assertFalse(last.toString(), last.getBoolean("canvas"))
        assertEquals("""["not_allowed "]""", last.getJSONArray("log").toString())
        assertFalse("reads $reads", "three-stage.js" in reads)
        press(list, "Trip P-101")
        expect(30_000, { "$last" }) { last = facts(list); "P-103 took over" in last.optString("text") }
        keep("pump-station-off")
        assertTrue("statuses $statuses", statuses.none { it.startsWith("failed") })
    }

    /** The page has an origin of its own here, not the opaque one of the Web's sandboxed frame. */
    @Test fun aSceneReachesNoNetworkStorageOrNewCode() {
        val list = show(sceneScripts = true, UiProgram("escape", ESCAPE.toByteArray(), JsonObject(emptyMap()), "2.3.0", sceneScripts = true))
        var last = JSONObject()
        expect(60_000, { "statuses $statuses page $last" }) { last = facts(list); "ran " in last.optString("text") }
        assertEquals("ran control; names ; device constructor,hardwareConcurrency,language,languages,platform,userAgent", last.getString("text").trim())
    }

    /** A program started with scene scripts must not live on once the Host takes them away. */
    @Test fun aKeptViewIsReplacedWhenSceneScriptsChange() {
        val activity = activity()
        main {
            val store = AegisViewStore()
            val allowed = board(activity, sceneScripts = true)
            val first = store.view("board", activity, allowed)
            assertSame(first, store.view("board", activity, allowed))
            assertNotSame(first, store.view("board", activity, allowed.copy(sceneScripts = false)))
            store.clear()
        }
    }

    private companion object {
        /** Everything a scene could try to reach the network, storage or new code with. The first must work. */
        val ESCAPE = """
            async function scene({ send }) {
              const ran = [], attempt = async (name, run) => { try { await run(); ran.push(name); } catch (_) { /* refused */ } };
              await attempt('control', () => 1);
              await attempt('import', () => import('https://example.com/leak.js'));
              await attempt('font', () => new FontFace('x', 'url(https://example.com/leak.woff)').load());
              await attempt('eval', () => (0, eval)('1'));
              await attempt('function', () => new Function('return 1')());
              await attempt('files', () => navigator.storage.getDirectory());
              await attempt('locks', () => navigator.locks.request('x', () => 1));
              await attempt('database', () => indexedDB.open('x'));
              const names = ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts', 'Worker', 'BroadcastChannel', 'indexedDB', 'caches', 'cookieStore', 'postMessage'].filter(name => typeof self[name] !== 'undefined');
              const device = [];
              for (let at = Object.getPrototypeOf(navigator); at !== Object.prototype; at = Object.getPrototypeOf(at)) device.push(...Object.getOwnPropertyNames(at));
              send('tried', 'ran ' + ran.join() + '; names ' + names.join() + '; device ' + device.sort().join());
            }
            function App() {
              const [tried, setTried] = useState('waiting');
              return React.createElement('div', null, React.createElement(ThreeScene, { draw: scene, onEvent: (name, data) => setTried(data) }), React.createElement('p', null, tried));
            }
            globalThis.__lpMount(App);
        """.trimIndent()
    }
}
