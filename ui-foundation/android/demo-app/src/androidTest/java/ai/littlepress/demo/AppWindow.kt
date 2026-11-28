package ai.littlepress.demo

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Instrumentation
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.Display
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * The demo app's window root, on whichever display shows the app.
 *
 * On a phone that is `rootInActiveWindow`. Where the app runs on a second display (Android
 * desktop windows, or AndroMeld, which shows each app window as its own virtual display), the
 * active window can be another app's on the default display; then the app's window is found
 * among the windows of every display.
 */
internal fun Instrumentation.appRoot(): AccessibilityNodeInfo? {
    val automation = uiAutomation
    val active = automation.rootInActiveWindow
    val app = targetContext.packageName
    if (active?.packageName == app || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return active
    val info = automation.serviceInfo ?: return active
    if (info.flags and AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS == 0) {
        automation.serviceInfo = info.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
    }
    val byDisplay = automation.windowsOnAllDisplays
    val windows = (0 until byDisplay.size()).flatMap { byDisplay.valueAt(it) }
    // Prefer the app's focused window (a dialog over the activity), then any of its windows.
    val ours = windows.filter { it.root?.packageName == app }
    return (ours.firstOrNull { it.isFocused } ?: ours.firstOrNull())?.root ?: active
}

/**
 * A real tap through the input system at screen coordinates of [displayId].
 *
 * On the default display it is two injected touch events, as before. A [MotionEvent] cannot name
 * another display through public API, so there the shell's `input -d` taps, which also goes through
 * the window like a finger and returns once the tap is delivered.
 */
internal fun Instrumentation.tapOnDisplay(x: Float, y: Float, displayId: Int) {
    if (displayId == Display.DEFAULT_DISPLAY) {
        val time = SystemClock.uptimeMillis()
        sendPointerSync(MotionEvent.obtain(time, time, MotionEvent.ACTION_DOWN, x, y, 0))
        sendPointerSync(MotionEvent.obtain(time, time + 50, MotionEvent.ACTION_UP, x, y, 0))
        return
    }
    ParcelFileDescriptor.AutoCloseInputStream(
        uiAutomation.executeShellCommand("input -d $displayId tap ${x.toInt()} ${y.toInt()}"),
    ).use { it.readBytes() }
    waitForIdleSync()
}
