import XCTest

/// Launch arguments that also show what Settings → Developer → "Show generation details" adds.
let showingDetails = ["-demo.showDetails", "YES"]

/// The groups of saved widgets, each with its first widget, as `examples/index.json` lists them.
let widgetGroups = [
    ("travel", "flight-status"), ("charts", "revenue-snapshot"), ("forms", "multi-select-handoff"), ("compare", "plan-recommendation"),
    ("work", "task-queue"), ("support", "support-multi-issue"), ("knowledge", "sourced-answer"),
]

extension XCUIApplication {
    private func openMenu(file: StaticString, line: UInt) {
        let menu = buttons["side-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 15), "No menu button", file: file, line: line)
        menu.tap()
    }

    /// Switches to Examples through the side menu; the app opens on Chat.
    func showExamples(file: StaticString = #filePath, line: UInt = #line) {
        openMenu(file: file, line: line)
        let examples = buttons["menu-examples"]
        XCTAssertTrue(examples.waitForExistence(timeout: 5), "No Examples in the menu", file: file, line: line)
        examples.tap()
        XCTAssertTrue(scrollViews["examples-list"].waitForExistence(timeout: 10), "The examples did not appear", file: file, line: line)
    }

    /// Opens `ref` (`answer/mortgage`) the way a person does: the menu, the kind's chip, its group, its row.
    /// A widget without a picture needs its `group`, which starts collapsed.
    func openExample(_ ref: String, group: String? = nil, file: StaticString = #filePath, line: UInt = #line) {
        let parts = ref.split(separator: "/").map(String.init)
        showExamples(file: file, line: line)
        buttons["filter-\(parts[0])s"].tap()
        let example = buttons["example-\(parts[1])"].firstMatch
        if let group, !example.exists {
            let row = buttons["group-\(group)"]
            scrollToExample(row, file: file, line: line)
            row.tap()
        }
        scrollToExample(example, file: file, line: line)
        example.tap()
        XCTAssertTrue(scrollViews["examples-list"].waitForNonExistence(timeout: 10), "\(ref) did not open", file: file, line: line)
    }

    /// The list keeps its place, so what is looked for can be above as well as below.
    private func scrollToExample(_ element: XCUIElement, file: StaticString, line: UInt) {
        let list = scrollViews["examples-list"]
        _ = element.waitForExistence(timeout: 5)
        for swipe in 0..<20 {
            if element.exists && element.isHittable && element.frame.maxY < frame.maxY - 20 { return }
            if swipe < 10 { list.swipeUp(velocity: .slow) } else { list.swipeDown(velocity: .slow) }
        }
        XCTAssertTrue(element.exists && element.isHittable, "Not in the list: \(element)", file: file, line: line)
    }

    /// Opens every saved widget, group by group, with the pager between the widgets of one group.
    /// `check` gets the title of the one on screen.
    func forEachWidget(_ check: (String) throws -> Void) rethrows {
        for (group, first) in widgetGroups {
            openExample("widget/\(first)", group: group)
            let position = staticTexts["position"]
            XCTAssertTrue(position.waitForExistence(timeout: 10))
            let count = Int(position.label.components(separatedBy: " / ").last ?? "") ?? 0
            XCTAssertGreaterThan(count, 1, "\(group) has no pager: \(position.label)")
            for page in 1...max(count, 1) {
                let there = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label ENDSWITH %@", " \(page) / \(count)"), object: position)
                XCTAssertEqual(XCTWaiter.wait(for: [there], timeout: 10), .completed, "\(group) \(page) did not open")
                XCTAssertTrue(scrollViews["example-page"].staticTexts.firstMatch.waitForExistence(timeout: 10), "\(group) \(page) shows nothing")
                try check(navigationBars.firstMatch.identifier)
                if page < count { buttons["next"].tap() }
            }
            goBack()
        }
    }

    /// Goes back from an open example to the list.
    func goBack() { navigationBars.buttons.element(boundBy: 0).tap() }

    /// Chooses `title` in an example's "…" menu.
    func chooseMore(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
        let more = buttons["more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10), "No … button", file: file, line: line)
        more.tap()
        let item = descendants(matching: .any)[title].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5), "No \(title) in the … menu", file: file, line: line)
        item.tap()
    }

    /// Opens Generate with Playground from the end of the settings.
    func openStudio(file: StaticString = #filePath, line: UInt = #line) {
        openMenu(file: file, line: line)
        buttons["open-settings"].tap()
        let studio = descendants(matching: .any)["open-studio"].firstMatch
        for _ in 0..<10 {
            if studio.exists && studio.isHittable { break }
            swipeUp()
        }
        XCTAssertTrue(studio.exists && studio.isHittable, "No Playground page in the settings", file: file, line: line)
        studio.tap()
    }
}
