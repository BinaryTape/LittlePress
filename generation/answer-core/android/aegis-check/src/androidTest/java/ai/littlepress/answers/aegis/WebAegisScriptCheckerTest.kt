package ai.littlepress.answers.aegis

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs the real browser checker in the device's WebView: the Swift package's cases. */
@RunWith(AndroidJUnit4::class)
class WebAegisScriptCheckerTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val checker = WebAegisScriptChecker(context)

    @Test
    fun aProgramThatRendersPassesAndIsPinned() = runBlocking {
        assertTrue(checker.prepare())
        val verdict = checker.check("function App() {\n  const [n, setN] = useState(0);\n  return <Button onClick={() => setN(n + 1)}>Tapped {n}</Button>;\n}")
        assertEquals(verdict.code, "ok", verdict.status)
        assertEquals("aegis-quickjs-ui", verdict.runtime?.id)
        assertEquals(64, verdict.runtime?.manifestSha256?.length)
        assertFalse(verdict.compiled.isNullOrEmpty())
    }

    @Test
    fun aProgramThatUsesTheNetworkIsRefused() = runBlocking {
        val verdict = checker.check("function App() { fetch('https://example.com'); return <Text>x</Text>; }")
        assertEquals("invalid", verdict.status)
        assertFalse(verdict.code.isEmpty())
    }

    @Test
    fun aThreeDSceneIsPinnedToTheSceneRuntime() = runBlocking {
        val verdict = checker.check(
            """
            function App() {
              return (
                <Scene3D height={240} camera={{ position: [0, 1.5, 4] }}>
                  <Mesh geometry="box" color="#4f8ef7" rotation={[0.4, 0.6, 0]} />
                </Scene3D>
              );
            }
            """.trimIndent(),
        )
        assertEquals(verdict.code, "ok", verdict.status)
        assertNotNull(verdict.runtime)
    }

    @Test
    fun aWrittenProgramReadsItsStartingValues() = runBlocking {
        val source = "function App() {\n  const { angle_deg: angle } = useHostState();\n  return <h2>Angle: {angle.toFixed(0)}°</h2>;\n}"
        val state = JSONObject().put("revision", 0).put("inputs", JSONObject().put("angle_deg", 30))
        val ok = checker.checkProgram(source, state)
        assertEquals(ok.problems.joinToString("\n"), "ok", ok.status)
        assertFalse(ok.compiled.isNullOrEmpty())
        assertNotNull(ok.runtime)
    }

    @Test
    fun aFailingProgramComesBackWithProblemsForARepair() = runBlocking {
        val broken = checker.checkProgram("function App() {\n  fetch('https://example.com');\n  return <p>Hi</p>;\n}")
        assertEquals("invalid", broken.status)
        assertFalse(broken.problems.isEmpty())
        assertNull(broken.compiled)
    }

    @Test
    fun aThreeJsSceneNeedsTheHostsPermissionAndItsRuntime() = runBlocking {
        val source = "function scene() {\n  const stage = createStage();\n  stage.add(new THREE.Mesh(shape.box(1, 1, 1), material('metal')));\n  stage.start();\n}\nfunction App() { return <ThreeScene draw={scene} label=\"A box\" />; }"
        assertEquals("invalid", checker.checkProgram(source).status)
        val ok = checker.checkProgram(source, sceneScripts = true)
        assertEquals(ok.problems.joinToString("\n"), "ok", ok.status)
        assertTrue(ok.sceneScripts)
        assertEquals("2.3.0", ok.runtime?.version)
    }

    @Test
    fun theGuideAndRulesShipWithTheChecker() {
        val scenes = WebAegisScriptChecker.authoringGuide(context, sceneScripts = true)
        assertTrue(scenes?.contains("useHostState") == true && scenes.contains("createStage"))
        assertFalse(WebAegisScriptChecker.authoringGuide(context)?.contains("createStage") == true)
        assertTrue(WebAegisScriptChecker.authoringGuide(context)?.contains("useHostState") == true)
        assertTrue(WebAegisScriptChecker.liveProgramRules(context)?.startsWith("## In this conversation") == true)
        assertTrue(WebAegisScriptChecker.liveSceneRule(context)?.contains("<ThreeScene>") == true)
    }
}
