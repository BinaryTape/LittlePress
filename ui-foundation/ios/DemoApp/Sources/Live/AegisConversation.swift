import Foundation

/// One thing in the Aegis conversation, top to bottom.
enum ConversationItem: Identifiable, Equatable {
    case line(LiveChatLine)
    /// The running program: only ever one, after the turn that last opened or changed it.
    case program
    /// Where the program stood before a later turn changed it.
    case moved(turn: Int)

    /// Stable while the conversation grows, so the list keeps its place and the program its view.
    var id: String {
        switch self {
        case .line(let line): "line-\(line.id)"
        case .program: "program"
        case .moved(let turn): "moved-\(turn)"
        }
    }
}

/// The conversation with its program in it. A turn is what the person said and everything up to the
/// next time they speak; the program closes the turn that last changed it (`programTurns`, oldest
/// first), below the reply that describes it, and earlier turns it closed say it moved down.
func conversationItems(_ lines: [LiveChatLine], programTurns: [Int]) -> [ConversationItem] {
    var items: [ConversationItem] = []
    var turn = 0
    func close() {
        guard programTurns.contains(turn) else { return }
        items.append(turn == programTurns.last ? .program : .moved(turn: turn))
    }
    for line in lines {
        if line.role == .user {
            close()
            turn += 1
        }
        items.append(.line(line))
    }
    close()
    return items
}

/// What a call shows of the conversation: the person's last words, and the reply to them if there is one.
func callCaptions(_ lines: [LiveChatLine]) -> (asked: String?, reply: String?) {
    let asked = lines.lastIndex { $0.role == .user }
    let after = lines[(asked.map { $0 + 1 } ?? 0)...]
    return (asked.map { lines[$0].text }, after.last?.text)
}

/// Something to ask for with a picture of what comes back (`picture` is a thumbnail of the examples).
struct LiveStarter: Identifiable {
    let picture: String
    let name: String
    let words: String

    var id: String { picture }

    /// What conversations on this phone offer to start with.
    static var local: [LiveStarter] {
        [
            LiveStarter(picture: "projectile", name: cityWalkText("Projectile", "抛体实验"),
                        words: cityWalkText("Make a projectile experiment with angle and speed to change", "做一个抛体实验，能调角度和速度")),
            LiveStarter(picture: "orbits", name: cityWalkText("Solar system", "太阳系"),
                        words: cityWalkText("Make a solar system I can turn around", "做一个能转着看的太阳系")),
            LiveStarter(picture: "snake", name: cityWalkText("Snake", "贪吃蛇"),
                        words: cityWalkText("Make a snake game", "做一个贪吃蛇小游戏")),
        ]
    }
}
