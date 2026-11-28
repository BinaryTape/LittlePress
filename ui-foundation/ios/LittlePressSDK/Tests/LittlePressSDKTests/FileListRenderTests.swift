#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor
final class FileListRenderTests: XCTestCase {
    private final class PreviewHostHandler: WidgetActionHandler {
        func canHandle(_ action: WidgetAction) throws -> Bool {
            action.name == "openFile" || action.name == "openUrl"
        }

        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            .succeeded(message: "ok")
        }
    }

    func testFileListSwiftUIRendersAndCapturesOptionalScreenshot() throws {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "file-list", withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: "file-list", withExtension: "json"),
            "Missing synced file-list.json fixture"
        )
        let data = try Data(contentsOf: url)
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let msgs = try XCTUnwrap(root["messages"] as? [[String: Any]])
        let surfaceId = try XCTUnwrap((msgs[0]["createSurface"] as? [String: Any])?["surfaceId"] as? String)
        let answerState = try XCTUnwrap((msgs[1]["updateDataModel"] as? [String: Any])?["value"] as? String)
        let files = try XCTUnwrap((msgs[2]["updateDataModel"] as? [String: Any])?["value"])
        let components = try XCTUnwrap((msgs[3]["updateComponents"] as? [String: Any])?["components"])

        let bundle: [String: Any] = [
            "surface_id": surfaceId,
            "catalog": ["id": "https://littlepress.dev/catalogs/base/v1"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": [[
                "version": "v1.0",
                "createSurface": [
                    "surfaceId": surfaceId,
                    "catalogId": "https://littlepress.dev/catalogs/base/v1",
                    "components": components,
                    "dataModel": [
                        "runtimeState": ["answerState": answerState],
                        "data": ["files": files],
                    ],
                ],
            ]],
        ]
        let bundleData = try JSONSerialization.data(withJSONObject: bundle)
        let bundleJSON = try XCTUnwrap(String(data: bundleData, encoding: .utf8))

        let view = LittlePressWidgetSurface(
            bundleJson: bundleJSON,
            actionHandler: PreviewHostHandler()
        )
        .frame(width: 390)
        .background(Color.white)

        let controller = UIHostingController(rootView: view)
        let targetSize = controller.sizeThatFits(in: CGSize(width: 390, height: 1200))
        let renderHeight = max(620, min(1100, ceil(targetSize.height) + 24))
        let frame = CGRect(x: 0, y: 0, width: 390, height: renderHeight)

        let window = UIWindow(frame: frame)
        window.backgroundColor = .white
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = frame
        controller.view.setNeedsLayout()
        controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))

        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: frame.size, format: format)
        let image = renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(frame)
            window.layer.render(in: ctx.cgContext)
        }
        let png = try XCTUnwrap(image.pngData())
        XCTAssertGreaterThan(png.count, 10_000)

        if let outPath = ProcessInfo.processInfo.environment["LITTLEPRESS_FILE_LIST_IOS_SCREENSHOT"], !outPath.isEmpty {
            let outURL = URL(fileURLWithPath: outPath)
            try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try png.write(to: outURL)
        }
    }
}
#endif
