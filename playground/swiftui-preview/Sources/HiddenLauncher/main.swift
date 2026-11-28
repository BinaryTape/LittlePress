import AppKit

let env = ProcessInfo.processInfo.environment
guard env["LITTLEPRESS_PLAYGROUND_ENV"] == "local-debug", env["LITTLEPRESS_LOCAL_NATIVE_PREVIEW"] == "1",
      CommandLine.arguments.count == 2 else {
    fputs("Requires explicit local-debug opt-in and the preview app path\n", stderr); exit(78)
}
let configuration = NSWorkspace.OpenConfiguration()
configuration.activates = false
configuration.hides = true
configuration.createsNewApplicationInstance = true
configuration.addsToRecentItems = false
configuration.promptsUserIfNeeded = false
let keys: Set<String> = ["LITTLEPRESS_PLAYGROUND_ENV", "LITTLEPRESS_LOCAL_NATIVE_PREVIEW", "LITTLEPRESS_SWIFTUI_PREVIEW_PORT"]
configuration.environment = env.filter { keys.contains($0.key) }
var finished = false
var failed = false
NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: CommandLine.arguments[1]), configuration: configuration) { app, error in
    DispatchQueue.main.async {
        if let app { print(app.processIdentifier); fflush(stdout) }
        else { fputs("Hidden preview launch failed: \(String(describing: error))\n", stderr); failed = true }
        finished = true
    }
}
let deadline = Date(timeIntervalSinceNow: 15)
while !finished && Date() < deadline { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02)) }
exit(finished && !failed ? 0 : 1)
