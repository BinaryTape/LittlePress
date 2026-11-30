package ai.littlepress.sdk.aegis

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisCanvasGesturesTest {
    @Test fun aFifthValueOfOneMarksASceneWhoseTouchIsDecidedByItsMovement() {
        val rows = AegisCanvasGestures.parseRegions("[[0,0,1,0.5],[0,0.5,1,1,1]]")
        assertEquals(listOf(false, true), rows.map { it.second })
        assertEquals(listOf(0f, 0.5f, 1f, 1f), rows[1].first.toList())
    }

    @Test fun malformedOrEmptyRowsYieldNothing() {
        assertTrue("only 1 marks a scene", AegisCanvasGestures.parseRegions("[[0,0,1,0.5,2]]").isEmpty())
        assertTrue(AegisCanvasGestures.parseRegions("[[0,0,1]]").isEmpty())
        assertTrue(AegisCanvasGestures.parseRegions("[[0,0,\"a\",1]]").isEmpty())
        assertTrue("an empty rectangle is dropped", AegisCanvasGestures.parseRegions("[[0.5,0,0.5,1]]").isEmpty())
        assertTrue(AegisCanvasGestures.parseRegions("[" + List(17) { "[0,0,1,1]" }.joinToString(",") + "]").isEmpty())
    }
}
