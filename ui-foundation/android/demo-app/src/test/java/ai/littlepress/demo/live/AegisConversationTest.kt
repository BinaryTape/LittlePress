package ai.littlepress.demo.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisConversationTest {
    private var nextId = 0L
    private fun line(role: ChatRole, text: String = role.name) = ChatLine(id = nextId++, role = role, text = text)

    private fun shape(lines: List<ChatLine>, turns: List<Int>) = conversationItems(lines, turns).joinToString(" ") { item ->
        when (item) {
            is ConversationItem.Line -> if (item.line.role == ChatRole.USER) "you" else "it"
            is ConversationItem.Program -> "PROGRAM"
            is ConversationItem.Moved -> "moved${item.turn}"
        }
    }

    @Test
    fun theProgramClosesTheTurnThatChangedItLast() {
        val lines = listOf(ChatRole.USER, ChatRole.AGENT, ChatRole.USER, ChatRole.AGENT, ChatRole.USER).map { line(it) }
        assertEquals("you it you it you", shape(lines, emptyList()))
        // Made in the first turn: it stays there while the conversation goes on.
        assertEquals("you it PROGRAM you it you", shape(lines, listOf(1)))
        // Changed in the second: it moves down, and the first says so.
        assertEquals("you it moved1 you it PROGRAM you", shape(lines, listOf(1, 2)))
        assertEquals("you it moved1 you it you PROGRAM", shape(lines, listOf(1, 3)))
    }

    @Test
    fun aProgramOpenedBeforeAnyoneSpokeComesAfterWhatWasSaid() {
        assertEquals("PROGRAM", shape(emptyList(), listOf(0)))
        assertEquals("it PROGRAM you", shape(listOf(line(ChatRole.AGENT), line(ChatRole.USER)), listOf(0)))
    }

    @Test
    fun everyItemKeepsItsOwnKey() {
        val lines = listOf(ChatRole.USER, ChatRole.AGENT, ChatRole.USER, ChatRole.USER).map { line(it) }
        val keys = conversationItems(lines, listOf(1, 2, 3)).map { it.key }
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test
    fun aChangeInTheSameTurnIsCountedOnce() {
        val spoken = AegisLiveUiState(lines = listOf(line(ChatRole.USER)))
        assertFalse(spoken.hasProgram)
        val shown = spoken.withProgramChanged().withProgramChanged()
        assertTrue(shown.hasProgram)
        assertEquals(listOf(1), shown.programTurns)
        assertEquals(listOf(1, 2), shown.copy(lines = shown.lines + line(ChatRole.USER)).withProgramChanged().programTurns)
    }

    @Test
    fun aCallShowsTheLastQuestionAndOnlyTheReplyToIt() {
        assertEquals(null to null, callCaptions(emptyList()))
        val asked = listOf(line(ChatRole.USER, "a"), line(ChatRole.ASSISTANT, "b"), line(ChatRole.USER, "c"))
        assertEquals("c" to null, callCaptions(asked))
        assertEquals("c" to "d", callCaptions(asked + line(ChatRole.ASSISTANT, "d")))
    }
}
