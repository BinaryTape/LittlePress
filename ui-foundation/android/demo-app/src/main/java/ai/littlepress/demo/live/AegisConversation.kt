package ai.littlepress.demo.live

/** One thing in the Aegis conversation, top to bottom. */
internal sealed interface ConversationItem {
    /** Stable while the conversation grows, so the list keeps its place and the program its view. */
    val key: String

    data class Line(val line: ChatLine) : ConversationItem {
        override val key get() = "line-${line.id}"
    }

    /** The running program: only ever one, after the turn that last opened or changed it. */
    data object Program : ConversationItem {
        override val key get() = "program"
    }

    /** Where the program stood before a later turn changed it. */
    data class Moved(val turn: Int) : ConversationItem {
        override val key get() = "moved-$turn"
    }
}

/**
 * The conversation with its program in it. A turn is what the person said and everything up to the
 * next time they speak; the program closes the turn that last changed it ([programTurns], oldest
 * first), below the reply that describes it, and earlier turns it closed say it moved down.
 */
internal fun conversationItems(lines: List<ChatLine>, programTurns: List<Int>): List<ConversationItem> = buildList {
    var turn = 0
    fun close() {
        if (turn in programTurns) add(if (turn == programTurns.last()) ConversationItem.Program else ConversationItem.Moved(turn))
    }
    for (line in lines) {
        if (line.role == ChatRole.USER) {
            close()
            turn++
        }
        add(ConversationItem.Line(line))
    }
    close()
}

/** Something to ask for with a picture of what comes back ([picture] is a thumbnail of the examples). */
internal class LiveStarter(val picture: String, val name: String, val words: String)

/** What conversations on this phone offer to start with. */
internal fun localStarters(chinese: Boolean): List<LiveStarter> = if (chinese) {
    listOf(
        LiveStarter("projectile", "抛体实验", "做一个抛体实验，能调角度和速度"),
        LiveStarter("orbits", "太阳系", "做一个能转着看的太阳系"),
        LiveStarter("snake", "贪吃蛇", "做一个贪吃蛇小游戏"),
    )
} else {
    listOf(
        LiveStarter("projectile", "Projectile", "Make a projectile experiment with angle and speed to change"),
        LiveStarter("orbits", "Solar system", "Make a solar system I can turn around"),
        LiveStarter("snake", "Snake", "Make a snake game"),
    )
}
