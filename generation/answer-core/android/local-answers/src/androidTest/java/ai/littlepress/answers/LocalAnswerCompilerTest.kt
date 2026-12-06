package ai.littlepress.answers

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/** The Rust core through JNI, on the device: the same cases as the Swift package's tests. */
@RunWith(AndroidJUnit4::class)
class LocalAnswerCompilerTest {
    @Test
    fun theGuideIsTheCompilersOwn() {
        assertTrue(LocalAnswerCompiler.authoringGuide.contains("LP-MDX"))
        assertEquals(64, LocalAnswerCompiler.authoringGuideSha256.length)
    }

    @Test
    fun aSessionWritesConsecutiveRevisionsOfOneSurface() {
        val session = LocalAnswerSession(surfaceId = "answer.test")
        val first = JSONObject(session.artifact("# Title\n\nHalf a **sen", done = false))
        val last = JSONObject(session.artifact("# Title\n\nHalf a **sentence**.", done = true))
        assertEquals(1, first.getInt("revision"))
        assertEquals(2, last.getInt("revision"))
        assertEquals("answer.test", last.getString("surface_id"))
        assertEquals("1.0", last.getString("contract_version"))
        assertNotNull(last.getJSONArray("messages").getJSONObject(0).optJSONObject("createSurface"))
    }

    @Test
    fun aRefusalBecomesATypedError() {
        try {
            LocalAnswerCompiler.compileArtifact("x", "s", revision = 0, done = true)
            fail("expected a refusal")
        } catch (error: LocalAnswerException) {
            assertEquals("/revision", error.path)
        }
    }

    @Test
    fun aCheckedProgramShipsWithTheFinishedAnswer() = runBlocking {
        val text = "Intro.\n\n<script-block fallback=\"A greeting.\">\nfunction App() { return <Text>Hi</Text>; }\n</script-block>\n"
        assertEquals(1, LocalAnswerCompiler.scriptPrograms(text, finalFrame = true).size)
        var checked = 0
        val checker = LocalScriptChecker {
            checked += 1
            LocalScriptVerdict("ok", "", "globalThis.App = 1;", LocalScriptVerdict.Runtime("aegis-quickjs-ui", "2.0.0", "a".repeat(64)))
        }
        val session = LocalAnswerSession("answer.test", checker = checker, scope = CoroutineScope(Dispatchers.Default))
        val last = JSONObject(session.finalArtifact(text))
        assertEquals(1, last.getJSONArray("scripts").length())
        assertEquals(1, checked)
        // Without a checker the same answer runs nothing.
        val plain = JSONObject(LocalAnswerSession("answer.plain").artifact(text, done = true))
        assertFalse(plain.has("scripts"))
    }
}
