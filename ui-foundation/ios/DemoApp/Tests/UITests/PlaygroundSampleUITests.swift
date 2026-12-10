import XCTest

/// Opens the Answer and Report pages from the app's regular list on an iOS 18 Simulator.
final class PlaygroundSampleUITests: XCTestCase {
    private func keep(_ screenshot: XCUIScreenshot, named name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        // Review evidence only: `TEST_RUNNER_DEMO_SHOTS=<directory>` also saves the picture there.
        if let directory = ProcessInfo.processInfo.environment["DEMO_SHOTS"] {
            try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
        }
    }

    private func open(_ identifier: String, chinese: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += chinese ? ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
                                       : ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.openListRow(identifier)
        return app
    }

    private func wait(_ element: XCUIElement, _ format: String, timeout: TimeInterval = 10) {
        expectation(for: NSPredicate(format: format), evaluatedWith: element)
        waitForExpectations(timeout: timeout)
    }

    /// A section heading in the report body. A section entry is one button labelled
    /// "<n>. <title>", so the only text with the title alone is the body's heading.
    private func heading(_ text: String, in app: XCUIApplication) -> XCUIElement {
        let heading = app.scrollViews["report-sample-scroll"].staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 10), "No heading \(text) in the body")
        return heading
    }

    /// Wholly between the navigation bar and the bottom of the screen.
    private func visible(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        let frame = element.frame
        return frame.minY >= app.navigationBars.firstMatch.frame.maxY - 1 && frame.maxY <= app.windows.firstMatch.frame.maxY
    }

    func testTheAnswerPageStartsOnPlayAndFinishesTheAnswer() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        XCTAssertTrue(app.navigationBars["LP-MDX"].waitForExistence(timeout: 10))
        // As on the web page, nothing is drawn until Play.
        XCTAssertTrue(app.staticTexts["answer-placeholder"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Equal payments vs. equal principal"].exists)

        // Play streams the recording in; it ends with the answer done and Play offered again.
        // The status is checked once it is final, so the test does not depend on how long the
        // playback takes (about 4 s) or on catching the Stop button while it runs.
        app.buttons["answer-play"].tap()
        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label MATCHES '^Revision [0-9]+ · 1 snapshot · [0-9]+ updates · done$'", timeout: 30)
        XCTAssertTrue(app.buttons["answer-play"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["answer-stop"].exists)
        // Its heading comes from the Markdown `##`.
        XCTAssertTrue(app.staticTexts["Equal payments vs. equal principal"].exists)
        XCTAssertFalse(app.staticTexts["answer-placeholder"].exists)
        keep(app.screenshot(), named: "ios-answer")

        // Another sample clears what was drawn and waits for Play again.
        app.buttons["answer-sample-picker"].tap()
        app.buttons["Remove duplicates in Python"].tap()
        XCTAssertTrue(app.staticTexts["answer-placeholder"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Equal payments vs. equal principal"].exists)
        app.buttons["answer-play"].tap()
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH 'done'", timeout: 30)
        let item = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "keeps insertion order")).firstMatch
        XCTAssertTrue(item.exists)
    }

    func testADiagonalStrokeStaysWithTheAnswerCanvas() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        app.buttons["answer-sample-picker"].tap()
        app.buttons["Layered sketch"].tap()
        app.buttons["answer-play"].tap()
        let program = app.webViews.firstMatch
        let canvas = program.images["Layered sketch"]
        let undo = program.buttons["Undo stroke"]
        XCTAssertTrue(canvas.waitForExistence(timeout: 30))
        wait(undo, "exists == true AND enabled == false")
        let start = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.75))
        let end = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.2))
        start.press(forDuration: 0.05, thenDragTo: end)
        // An interrupted stroke is discarded and leaves Undo disabled.
        wait(undo, "exists == true AND enabled == true")
    }

    func testCanvasExportOpensShareSheetAndReExportsAfterUndo() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        app.buttons["answer-sample-picker"].tap()
        app.buttons["Layered sketch"].tap()
        app.buttons["answer-play"].tap()
        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH 'done'", timeout: 30)

        let program = app.webViews.firstMatch
        let canvas = program.images["Layered sketch"]
        let undo = program.buttons["Undo stroke"]
        let exportButton = program.buttons["Export PNG"]
        XCTAssertTrue(canvas.waitForExistence(timeout: 30))
        wait(undo, "exists == true AND enabled == false")
        wait(exportButton, "exists == true AND enabled == false")

        // Draw a Sketch (blue) stroke on layer 1.
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.45)))
        wait(undo, "exists == true AND enabled == true")
        wait(exportButton, "exists == true AND enabled == true")

        // Switch to Notes (orange) and draw two strokes.
        let notesButton = program.descendants(matching: .any)["Notes"].firstMatch
        XCTAssertTrue(notesButton.waitForExistence(timeout: 5))
        notesButton.tap()
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: 0.78))
            .press(forDuration: 0.05, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.62)))
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
            .press(forDuration: 0.05, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)))
        keep(app.screenshot(), named: "ios-c27-sketch")

        // Tap Export PNG -> iOS system share sheet opens with layered-sketch.png.
        exportButton.tap()
        let closeShare = app.buttons["Close"]
        let shareTitle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "layered-sketch")).firstMatch
        XCTAssertTrue(closeShare.waitForExistence(timeout: 15) || shareTitle.waitForExistence(timeout: 5),
                      "Expected iOS system share sheet to present for exported PNG")
        sleep(1)
        keep(app.screenshot(), named: "ios-c27-share-sheet")

        if closeShare.exists {
            closeShare.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
        }
        let notice = app.staticTexts["answer-export-notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "Expected Host save notice after dismissing share sheet")
        XCTAssertEqual(notice.label, "Save cancelled")

        // Undo one stroke, wait out the cooldown, and verify Export PNG opens the share sheet again.
        undo.tap()
        usleep(600_000)
        exportButton.tap()
        XCTAssertTrue(closeShare.waitForExistence(timeout: 15) || shareTitle.waitForExistence(timeout: 5),
                      "Expected iOS system share sheet on second export after undo")
        if closeShare.exists {
            closeShare.tap()
        }
    }

    func testTheReportPageShowsAReportAndJumpsToASection() {
        continueAfterFailure = false
        let app = open("sample-entry-report")
        let title = app.staticTexts["report-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(title.label, "Expected revenue is $20,000 this week, with $11,000 confirmed and $5,400 collected")
        let question = app.descendants(matching: .any)["report-question"]
        XCTAssertTrue(question.label.contains("How much revenue is expected this week?"), question.label)
        let firstSection = app.buttons["report-section-revenue-status"]
        XCTAssertEqual(firstSection.label, "1. Current Week Revenue Overview")
        XCTAssertGreaterThanOrEqual(firstSection.frame.height, 44)
        // The body's first section heading, drawn by the SDK under the section list.
        XCTAssertTrue(heading("Current Week Revenue Overview", in: app).exists)
        keep(app.screenshot(), named: "ios-report")

        app.buttons["report-sample-picker"].tap()
        app.buttons["Sales rose, but paid ads pulled contribution profit down"].tap()
        wait(title, "label BEGINSWITH 'Contribution profit fell by SGD 600'")

        // The last section entry brings its heading, far down the body, to the top of the screen.
        let last = heading("Channel refund and spend rates", in: app)
        XCTAssertFalse(visible(last, in: app))
        app.buttons["report-section-refund-shares"].tap()
        let deadline = Date().addingTimeInterval(5)
        while !visible(last, in: app), Date() < deadline { usleep(100_000) }
        XCTAssertTrue(visible(last, in: app), "The heading is at \(last.frame)")
        XCTAssertFalse(visible(title, in: app))
        keep(app.screenshot(), named: "ios-report-section")
    }

    /// The pages, their controls and the packaged files follow the interface language.
    func testBothPagesFollowChinese() {
        continueAfterFailure = false
        let app = open("sample-entry-answer", chinese: true)
        XCTAssertTrue(app.navigationBars["LP-MDX"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["answer-placeholder"].label, "点“播放”，看回答边写边画出来。")
        let play = app.buttons["answer-play"]
        XCTAssertEqual(play.label, "播放")
        play.tap()
        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH '已完成'", timeout: 30)
        XCTAssertTrue(app.staticTexts["等额本息还是等额本金？"].exists)
        keep(app.screenshot(), named: "ios-answer-zh")

        app.navigationBars.buttons.firstMatch.tap()
        let entry = app.buttons["sample-entry-report"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(app.navigationBars["报告样例"].waitForExistence(timeout: 10))
        let title = app.staticTexts["report-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(title.label, "本周预计收入 20,000 美元：已完工确定 11,000 美元，到账 5,400 美元")
        XCTAssertTrue(app.staticTexts["需要核实"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["report-question"].label.hasPrefix("问题"))
        keep(app.screenshot(), named: "ios-report-zh")
    }

    func testHostImageAnswerRendersAuthorizedPhotosAndFallback() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        XCTAssertTrue(app.navigationBars["LP-MDX"].waitForExistence(timeout: 10))

        app.buttons["answer-sample-picker"].tap()
        app.buttons["Hotel photo switcher"].tap()
        app.buttons["answer-play"].tap()

        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH 'done'", timeout: 30)

        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20), "Expected 2.1.0 Aegis WebView to mount")
        let lobbyButton = web.buttons["Lobby"]
        XCTAssertTrue(lobbyButton.waitForExistence(timeout: 20), "Expected Lobby button inside 2.1.0 program")
        // Give the authorized WebP blob a moment to paint inside WKWebView.
        sleep(1)
        keep(app.screenshot(), named: "ios-host-image-entrance")

        lobbyButton.tap()
        sleep(1)
        keep(app.screenshot(), named: "ios-host-image-lobby")

        let restrictedButton = web.buttons["Restricted"]
        XCTAssertTrue(restrictedButton.waitForExistence(timeout: 5))
        restrictedButton.tap()
        let fallback = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Private photo unavailable in this answer"))
            .firstMatch
        XCTAssertTrue(fallback.waitForExistence(timeout: 10), "Expected silent alt fallback for unauthorized key")
        keep(app.screenshot(), named: "ios-host-image-fallback")
    }

    func testPhysicsCanvasAnswerRendersLiveCanvasAndControls() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        XCTAssertTrue(app.navigationBars["LP-MDX"].waitForExistence(timeout: 10))

        app.buttons["answer-sample-picker"].tap()
        app.buttons["Bouncing ball physics lab"].tap()
        app.buttons["answer-play"].tap()

        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH 'done'", timeout: 30)

        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20), "Expected Aegis WebView for C26 physics canvas")
        let canvas = web.images["Bouncing ball physics arena"]
        XCTAssertTrue(canvas.waitForExistence(timeout: 20), "Expected physics canvas element")
        let pauseButton = web.buttons["Pause"]
        XCTAssertTrue(pauseButton.waitForExistence(timeout: 20), "Expected Pause button inside physics lab")
        let burstButton = web.buttons["Burst"]
        XCTAssertTrue(burstButton.waitForExistence(timeout: 20), "Expected Burst button inside physics lab")

        func particleCount() -> Int? {
            let texts = web.staticTexts.allElementsBoundByIndex.map(\.label)
            guard let index = texts.firstIndex(of: "Particles"), index + 1 < texts.count else { return nil }
            return Int(texts[index + 1].trimmingCharacters(in: .whitespacesAndNewlines))
        }

        // 1. Tapping the canvas (onClick) spawns particles immediately.
        pauseButton.tap()
        let resumeButton = web.buttons["Resume"]
        XCTAssertTrue(resumeButton.waitForExistence(timeout: 5), "Expected Resume button after pausing")
        let particlesBefore = particleCount() ?? -1
        XCTAssertGreaterThanOrEqual(particlesBefore, 0, "Expected readable Particles stat before tap")
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let tapDeadline = Date().addingTimeInterval(5)
        var particlesAfter = particlesBefore
        while particlesAfter <= particlesBefore, Date() < tapDeadline {
            usleep(100_000)
            particlesAfter = particleCount() ?? particlesBefore
        }
        XCTAssertGreaterThan(particlesAfter, particlesBefore, "Expected canvas tap to spawn particles (before=\(particlesBefore), after=\(particlesAfter))")

        // 2. Starting a vertical swipe inside the click-only canvas scrolls the surrounding Answer.
        let burstYBefore = burstButton.frame.minY
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.navigationBars["LP-MDX"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)))
        sleep(1)
        XCTAssertLessThan(burstButton.frame.minY, burstYBefore - 80, "Vertical swipe starting inside C26 canvas should scroll Answer")

        // Scroll back up, resume, trigger Burst, and capture representative screenshot.
        burstButton.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)))
        sleep(1)
        resumeButton.tap()
        burstButton.tap()
        sleep(1)
        keep(app.screenshot(), named: "ios-c26-physics")
    }

    func testScene3dAndForceGraphAnswerRendersLocally() {
        continueAfterFailure = false
        let app = open("sample-entry-answer")
        XCTAssertTrue(app.navigationBars["LP-MDX"].waitForExistence(timeout: 10))

        app.buttons["answer-sample-picker"].tap()
        app.buttons["3D cube & force-directed graph"].tap()
        app.buttons["answer-play"].tap()

        let status = app.staticTexts["answer-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        wait(status, "label ENDSWITH 'done'", timeout: 30)

        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20), "Expected Aegis WebView for C28 3D cube & graph")
        let pauseButton = web.buttons["Pause rotation"]
        XCTAssertTrue(pauseButton.waitForExistence(timeout: 20), "Expected Pause rotation button inside 3D cube panel")
        let restartButton = web.buttons["Restart simulation"]
        XCTAssertTrue(restartButton.waitForExistence(timeout: 20), "Expected Restart simulation button inside graph panel")
        let scene = web.images["Orbitable 3D cube"]
        XCTAssertTrue(scene.waitForExistence(timeout: 15), "Expected Orbitable 3D cube element")
        sleep(1)

        // 1. Pause auto-rotation, then verify diagonal orbit drag inside Scene3D actually rotates the cube
        // without scrolling the surrounding Answer.
        pauseButton.tap()
        let resumeButton = web.buttons["Resume rotation"]
        XCTAssertTrue(resumeButton.waitForExistence(timeout: 5), "Expected Resume rotation button after pausing")
        let pauseYBefore = resumeButton.frame.minY
        let cubeBefore = scene.screenshot().pngRepresentation
        scene.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.75))
            .press(forDuration: 0.05, thenDragTo: scene.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.25)))
        sleep(1)
        let cubeAfter = scene.screenshot().pngRepresentation
        XCTAssertLessThan(abs(resumeButton.frame.minY - pauseYBefore), 8, "Diagonal drag on Scene3D should not scroll Answer")
        XCTAssertNotEqual(cubeBefore, cubeAfter, "Diagonal orbit drag on paused Scene3D should visibly change the rendered cube")
        resumeButton.tap()
        XCTAssertTrue(pauseButton.waitForExistence(timeout: 5), "Expected Pause rotation button after resuming")
        keep(app.screenshot(), named: "ios-c28-cube")

        // 2. Swiping outside interactive regions scrolls down to the SVG force-directed graph.
        pauseButton.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.navigationBars["LP-MDX"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)))
        sleep(1)
        XCTAssertLessThan(pauseButton.frame.minY, pauseYBefore - 100, "Swipe outside Scene3D should scroll Answer")

        // 3. Diagonal drag inside the interactive SVG graph must visibly move the graph without scrolling the Answer.
        let graph = web.images["Interactive force-directed graph"]
        XCTAssertTrue(graph.waitForExistence(timeout: 10), "Expected Interactive force-directed graph SVG")
        // Let the initial force relaxation settle before capturing the baseline graph image.
        sleep(2)
        let restartYBefore = restartButton.frame.minY
        let graphBefore = graph.screenshot().pngRepresentation
        graph.coordinate(withNormalizedOffset: CGVector(dx: 0.52, dy: 0.50))
            .press(forDuration: 0.05, thenDragTo: graph.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.22)))
        usleep(300_000)
        let graphAfter = graph.screenshot().pngRepresentation
        XCTAssertLessThan(abs(restartButton.frame.minY - restartYBefore), 8, "Diagonal drag on SVG graph should not scroll Answer")
        XCTAssertNotEqual(graphBefore, graphAfter, "Dragging inside SVG force-directed graph should visibly move the graph")
        keep(app.screenshot(), named: "ios-c28-graph")
    }
}
