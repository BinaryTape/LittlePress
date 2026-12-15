#if canImport(UIKit)
import UIKit

/// Runs the main loop until `condition` holds, for at most `timeout` seconds. A CI Mac can take many
/// times longer than usual to draw a view or run a task, so a test waits for what it is about to
/// check instead of a fixed time. On a timeout it just returns: the test's own assertion then says
/// what is missing.
@MainActor func runMainLoop(timeout: TimeInterval = 10, until condition: () -> Bool) {
    let deadline = Date().addingTimeInterval(timeout)
    while !condition(), Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
}

/// Reads what VoiceOver reaches in a hosted SwiftUI view, on the iOS Simulator.
enum TestAccessibility {
    /// SwiftUI builds its accessibility tree only while an assistive technology is on.
    static func automation(_ enabled: Bool) {
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return }
        typealias SetEnabled = @convention(c) (Int32) -> Void
        unsafeBitCast(symbol, to: SetEnabled.self)(enabled ? 1 : 0)
    }

    /// Every accessibility element under `root`, in reading order.
    static func elements(_ root: NSObject) -> [NSObject] {
        var found: [NSObject] = []
        func walk(_ object: NSObject, _ depth: Int) {
            guard depth < 64 else { return }
            if object.isAccessibilityElement { found.append(object); return }
            if let elements = object.accessibilityElements as? [NSObject] { elements.forEach { walk($0, depth + 1) }; return }
            let count = object.accessibilityElementCount()
            if count != NSNotFound, count > 0 {
                for index in 0..<count { if let element = object.accessibilityElement(at: index) as? NSObject { walk(element, depth + 1) } }
                return
            }
            (object as? UIView)?.subviews.forEach { walk($0, depth + 1) }
        }
        walk(root, 0)
        return found
    }
}
#endif
