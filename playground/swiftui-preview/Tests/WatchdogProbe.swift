import Foundation

// Dedicated test process: simulate an unresponsive native main thread without UIKit.
@main enum WatchdogProbe {
    static func main() throws {
        let server = PreviewHTTPServer(releaseVersion: "0.0.0")
        if let override = ProcessInfo.processInfo.environment["LITTLEPRESS_SWIFTUI_WATCHDOG_DEADLINE_SECONDS"],
           let seconds = TimeInterval(override) {
            server.watchdogDeadline = seconds
        }
        server.render = { _, _ in DispatchQueue.main.async { Thread.sleep(forTimeInterval: 60) } }
        // Report the port only after this listener owns it, so parallel probes cannot race.
        try server.start(port: 0) { port in
            FileHandle.standardOutput.write(Data("\(port)\n".utf8))
        }
        DispatchQueue.global().async {
            if readLine() == "ready" { server.markReady() }
        }
        RunLoop.main.run()
    }
}
