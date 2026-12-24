package ai.littlepress.answers.aegis

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/** Writes programs with a scripted model, the real loop and the real checker in the device's WebView. */
@RunWith(AndroidJUnit4::class)
class AegisProgramWriterTest {
    private val writer = AegisProgramWriter(WebAegisScriptChecker(InstrumentationRegistry.getInstrumentation().targetContext))

    /** The prompts sent, and the answers given in order. */
    private class Model(vararg answers: String) {
        val systems = mutableListOf<String>()
        val prompts = mutableListOf<String>()
        private val left = answers.toMutableList()

        suspend fun answer(system: String, prompt: String, maxTokens: Int): String {
            assertEquals(32_000, maxTokens)
            systems += system
            prompts += prompt
            return left.removeAt(0)
        }
    }

    private fun answer(source: String, title: String = "Counter") =
        "```json\n{\"title\": \"$title\", \"usage\": \"Look.\", \"inputs\": {\"count\": {\"type\": \"number\", \"value\": 2, \"max\": 9}}}\n```\n```jsx\n$source\n```"

    private val counter = "function App() {\n  const { count } = useHostState();\n  return <p>{count}</p>;\n}"

    @Test
    fun aBrokenProgramIsRepairedOnceAndHandedOverPinned() = runBlocking {
        val model = Model(answer("function App() { return <p>{missing}</p>; }"), answer(counter))
        val program = writer.write(AegisProgramWriter.Request("a counter", words = "数到二", language = "zh"), model::answer)
        assertTrue(model.systems[0].contains("useHostState") && model.systems[0].contains("## In this conversation"))
        assertTrue(model.prompts[0].startsWith("a counter\n\nThe person's language: Chinese. Their own words: \"数到二\""))
        assertTrue(model.prompts[1].contains("'missing' is not defined"))
        assertEquals("Counter", program.title)
        assertEquals(listOf("Look."), program.usage)
        assertEquals(2, program.inputs.getJSONObject(0).getInt("value"))
        assertEquals(2, program.hostMeta.getJSONObject("state").getJSONObject("inputs").getInt("count"))
        assertEquals(counter, program.source)
        assertFalse(program.compiled.isEmpty())
        assertEquals("aegis-quickjs-ui", program.runtime.id)
        assertEquals(64, program.runtime.manifestSha256.length)
        assertFalse(program.sceneScripts)
    }

    @Test
    fun aChangeCarriesTheProgramOnScreenInItsOwnOrder() = runBlocking {
        val model = Model(answer(counter, title = "Blue"))
        val base = AegisProgramWriter.Base(JSONObject("""{"title":"T","inputs":{},"about":"z"}"""), counter, false)
        assertEquals("Blue", writer.write(AegisProgramWriter.Request("make it blue", base = base), model::answer).title)
        assertTrue(model.prompts[0].contains(counter))
        val order = listOf("\"title\"", "\"inputs\"", "\"about\"").map(model.prompts[0]::indexOf)
        assertEquals(order.sorted(), order)
    }

    @Test
    fun aThreeJsSceneIsWrittenWithItsGuideOnlyWhenTheHostAllowsIt() = runBlocking {
        val scene = "function scene() {\n  const stage = createStage();\n  stage.add(new THREE.Mesh(shape.box(1, 1, 1), material('metal')));\n  stage.start();\n}\nfunction App() { return <ThreeScene draw={scene} label=\"A box\" />; }"
        val allowed = Model(answer(scene))
        val program = writer.write(AegisProgramWriter.Request("a box", sceneScripts = true), allowed::answer)
        assertTrue(allowed.systems[0].contains("createStage"))
        assertTrue(program.sceneScripts)
        assertEquals("2.3.0", program.runtime.version)
        try {
            writer.write(AegisProgramWriter.Request("a box"), Model(answer(scene), answer(scene))::answer)
            fail("a scene needs the Host's permission")
        } catch (error: AegisProgramException) {
            assertTrue(error.message!!.startsWith("the program did not pass the check: "))
        }
    }

    @Test
    fun anAnswerWithoutAProgramSaysSo() = runBlocking {
        try {
            writer.write(AegisProgramWriter.Request("a counter"), Model("Sorry.")::answer)
            fail("there is no program")
        } catch (error: AegisProgramException) {
            assertEquals("the model wrote no program", error.message)
        }
    }
}
