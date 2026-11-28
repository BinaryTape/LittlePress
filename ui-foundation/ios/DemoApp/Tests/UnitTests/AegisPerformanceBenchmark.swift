import XCTest
import SwiftUI
@testable import LittlePressAegis
@testable import LittlePressDemo

/// Time from mount to the first drawn frame for consecutive city-walk programs.
///
/// Not part of the regular suite: run it alone in a fresh process so the first instance pays the
/// WebKit start-up, for example
/// `xcodebuild test ... -only-testing:LittlePressDemoTests/AegisPerformanceBenchmark`.
/// Set `TEST_RUNNER_AEGIS_PERF=1` to enable it and `TEST_RUNNER_AEGIS_PREWARM=1` to call
/// `AegisPrewarm.prepare` first. Results are printed as one `AEGIS-PERF` line.
@MainActor
final class AegisPerformanceBenchmark: XCTestCase {
    func testConsecutiveMounts() async throws {
        let environment = ProcessInfo.processInfo.environment
        try XCTSkipUnless(environment["AEGIS_PERF"] == "1", "Benchmark runs only on request")
        let prewarm = environment["AEGIS_PREWARM"] == "1"
        let count = Int(environment["AEGIS_INSTANCES"] ?? "") ?? 10
        let bundle = try AegisExampleBundle.load()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        var hosts: [AegisExampleHost] = []
        defer {
            for host in hosts { host.controller.dispose() }
            window.isHidden = true
            previousKey?.makeKey()
        }
        if prewarm {
            preparePrewarm(bundle)
            try await Task.sleep(nanoseconds: 3_000_000_000)
        }

        var times: [Int] = []
        for _ in 0..<count {
            let host = try AegisExampleHost(bundle: bundle)
            hosts.append(host)
            let hosting = UIHostingController(rootView: AegisSurface(controller: host.controller).frame(height: 260))
            hosting.view.frame = CGRect(x: 0, y: 80, width: window.bounds.width, height: 260)
            let started = DispatchTime.now().uptimeNanoseconds
            window.rootViewController?.addChild(hosting)
            window.rootViewController?.view.addSubview(hosting.view)
            hosting.didMove(toParent: window.rootViewController)
            let deadline = Date().addingTimeInterval(20)
            while host.controller.phase == .loading, Date() < deadline {
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            XCTAssertEqual(host.controller.phase, .ready)
            times.append(Int((DispatchTime.now().uptimeNanoseconds - started) / 1_000_000))
            // Let the next spare, if any, be prepared as an app would between programs.
            try await Task.sleep(nanoseconds: 1_500_000_000)
        }
        let later = times.dropFirst().sorted()
        let median = later.isEmpty ? 0 : later[later.count / 2]
        let p90 = later.isEmpty ? 0 : later[min(later.count - 1, Int(Double(later.count) * 0.9))]
        print("AEGIS-PERF prewarm=\(prewarm) first=\(times.first ?? 0) later_median=\(median) later_p90=\(p90) all=\(times)")
    }

    private func preparePrewarm(_ bundle: AegisExampleBundle) {
        // The sample list skips its own prepare while AEGIS_PERF is set.
        try? prepareDemoPrograms()
    }
}
