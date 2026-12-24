import XCTest
@testable import LittlePressDemo

/// The shared example index against what the app packages. Android's `ExampleCatalogTest` checks the same file.
@available(iOS 18.0, *)
final class ExampleIndexTests: XCTestCase {
    private func examples() throws -> Examples { try Examples.packaged.get() }

    func testEverySavedWidgetIsInExactlyOneGroup() throws {
        // A widget added to the export has to be given a group and a Chinese title here too.
        let examples = try examples()
        XCTAssertEqual(examples.index.presetGroups.flatMap { $0.presets.map(\.id) }.sorted(), examples.presets.entries.map(\.id).sorted())
        for group in examples.index.presetGroups {
            for preset in group.presets { XCTAssertEqual(examples.index.group(of: preset.id), group) }
        }
        XCTAssertNil(examples.index.group(of: "no-such-widget"))
    }

    func testEveryProgramAndPictureHasAThumbnail() throws {
        let index = try examples().index
        for entry in index.programs + index.picturePresets {
            XCTAssertNotNil(Bundle.main.url(forResource: "examples/thumbnails/\(entry.id)", withExtension: "webp"), entry.id)
        }
        for picture in index.picturePresets { XCTAssertNotNil(index.group(of: picture.id), picture.id) }
        let pictures = Set(index.programs.map(\.id))
        for starter in LiveStarter.local { XCTAssertTrue(pictures.contains(starter.picture), "\(starter.picture) has no picture") }
    }

    func testEveryPackagedProgramCanBeOpened() async throws {
        for entry in try examples().index.programs where entry.id != "kyoto" {
            try await MainActor.run {
                if programRuntimes[entry.id] == "1.0.0" {
                    try makeGameController(entry.id).dispose()
                } else {
                    try AegisUiExampleHost(example: entry.id, runtime: programRuntimes[entry.id] ?? "2.0.0").controller.dispose()
                }
            }
        }
    }

    func testAnExampleIsNamedByKindAndId() throws {
        XCTAssertEqual(ExampleRef("program/orbits"), ExampleRef(kind: .program, id: "orbits"))
        for bad in [nil, "", "orbits", "game/orbits"] { XCTAssertNil(ExampleRef(bad), bad ?? "nil") }
        XCTAssertNotNil(try examples().title(of: ExampleRef(kind: .answer, id: "mortgage")))
        XCTAssertNil(try examples().title(of: ExampleRef(kind: .answer, id: "orbits")))
    }

    /// Back from an example opened on the empty Chat returns to Chat; from the list, to the list.
    @MainActor func testGoingBackLeadsWhereTheExampleWasOpened() {
        let navigator = DemoNavigator()
        navigator.openProgram("orbits")
        XCTAssertEqual(navigator.section, .examples)
        XCTAssertEqual(navigator.examplePath, [ExampleRef(kind: .program, id: "orbits")])
        navigator.examplePath = []
        XCTAssertEqual(navigator.section, .chat)

        navigator.openAllExamples()
        navigator.examplePath = [ExampleRef(kind: .answer, id: "mortgage")]
        navigator.examplePath = []
        XCTAssertEqual(navigator.section, .examples)

        // Leaving through the menu forgets where it came from.
        navigator.show(.aegis)
        navigator.openProgram("snake")
        navigator.show(.examples)
        navigator.examplePath = []
        XCTAssertEqual(navigator.section, .examples)
    }
}
