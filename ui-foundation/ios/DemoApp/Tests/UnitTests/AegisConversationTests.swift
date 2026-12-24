import XCTest
@testable import LittlePressDemo

/// Where the program stands in the conversation. Android's `AegisConversationTest` has the same cases.
final class AegisConversationTests: XCTestCase {
    private var nextId: Int64 = 0

    private func line(_ role: LiveChatRole, _ text: String = "text") -> LiveChatLine {
        nextId += 1
        return LiveChatLine(id: nextId, role: role, text: text)
    }

    private func shape(_ lines: [LiveChatLine], _ turns: [Int]) -> String {
        conversationItems(lines, programTurns: turns).map { item in
            switch item {
            case .line(let line): line.role == .user ? "you" : "it"
            case .program: "PROGRAM"
            case .moved(let turn): "moved\(turn)"
            }
        }.joined(separator: " ")
    }

    func testTheProgramClosesTheTurnThatChangedItLast() {
        let lines = [LiveChatRole.user, .agent, .user, .agent, .user].map { line($0) }
        XCTAssertEqual(shape(lines, []), "you it you it you")
        // Made in the first turn: it stays there while the conversation goes on.
        XCTAssertEqual(shape(lines, [1]), "you it PROGRAM you it you")
        // Changed in the second: it moves down, and the first says so.
        XCTAssertEqual(shape(lines, [1, 2]), "you it moved1 you it PROGRAM you")
        XCTAssertEqual(shape(lines, [1, 3]), "you it moved1 you it you PROGRAM")
    }

    func testAProgramOpenedBeforeAnyoneSpokeComesAfterWhatWasSaid() {
        XCTAssertEqual(shape([], [0]), "PROGRAM")
        XCTAssertEqual(shape([line(.agent), line(.user)], [0]), "it PROGRAM you")
    }

    func testEveryItemKeepsItsOwnId() {
        let lines = [LiveChatRole.user, .agent, .user, .user].map { line($0) }
        let ids = conversationItems(lines, programTurns: [1, 2, 3]).map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testAChangeInTheSameTurnIsCountedOnce() {
        var state = AegisLiveUiState()
        state.lines = [line(.user)]
        XCTAssertFalse(state.hasProgram)
        state.programChanged()
        state.programChanged()
        XCTAssertTrue(state.hasProgram)
        XCTAssertEqual(state.programTurns, [1])
        state.lines.append(line(.user))
        state.programChanged()
        XCTAssertEqual(state.programTurns, [1, 2])
    }

    func testACallShowsTheLastQuestionAndOnlyTheReplyToIt() {
        XCTAssertTrue(callCaptions([]) == (nil, nil))
        let asked = [line(.user, "a"), line(.assistant, "b"), line(.user, "c")]
        XCTAssertTrue(callCaptions(asked) == ("c", nil))
        XCTAssertTrue(callCaptions(asked + [line(.assistant, "d")]) == ("c", "d"))
    }
}
