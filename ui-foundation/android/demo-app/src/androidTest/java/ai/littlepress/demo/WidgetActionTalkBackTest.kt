package ai.littlepress.demo

import android.app.UiAutomation
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.core.app.ActivityScenario
import org.junit.Assert.*
import org.junit.Test
import org.junit.Before
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.runner.RunWith
import java.io.File

/** Drives the installed TalkBack service; Compose semantics alone cannot prove this flow. */
@RunWith(AndroidJUnit4::class)
class WidgetActionTalkBackTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val automation get() = instrumentation.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
    private val evidence get() = File(instrumentation.targetContext.cacheDir, "talkback-acceptance.txt")

    private var originalServices: String? = null
    private var originalEnabled: String? = null
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun requireExplicitEmulatorRun() {
        assumeTrue("Run explicitly on an isolated emulator with -e talkbackAcceptance true",
            InstrumentationRegistry.getArguments().getString("talkbackAcceptance") == "true")
        assumeTrue("This test changes only an isolated emulator's accessibility settings",
            shell("getprop ro.kernel.qemu").trim() == "1")
        originalServices = shell("settings get secure enabled_accessibility_services").trim()
        originalEnabled = shell("settings get secure accessibility_enabled").trim()
    }

    @After fun restoreAccessibilitySettings() {
        try {
            if (scenario != null) capture("talkback-end.png")
        } finally {
            originalServices?.let { restoreSetting("enabled_accessibility_services", it) }
            originalEnabled?.let { restoreSetting("accessibility_enabled", it) }
            if (originalEnabled != null) automation.setOnAccessibilityEventListener(null)
            scenario?.close()
        }
    }

    private fun restoreSetting(key: String, value: String) {
        if (value == "null") shell("settings delete secure $key")
        else shell("settings put secure $key '${value.replace("'", "'\"'\"'")}'")
    }

    @Test fun queryTransfersTalkBackFocusToOriginalResult() {
        queryOriginalResult(moveFocusAway = false)
    }

    @Test fun queryDoesNotPullTalkBackFocusBackFromAnotherElement() {
        queryOriginalResult(moveFocusAway = true)
    }

    private fun queryOriginalResult(moveFocusAway: Boolean) {
        evidence.writeText("")
        val ui = automation
        ui.setOnAccessibilityEventListener { event ->
            if (event.eventType == 32768 || event.eventType == 16384) {
                evidence.appendText("EVENT ${event.eventType} ${event.text} ${event.contentDescription}\n")
            }
        }
        shell("settings put secure enabled_accessibility_services null")
        shell("settings put secure accessibility_enabled 0")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitNode("Open Flight status")
        click("Open Flight status")
        click("Simulate a lost action response")
        click("Open boarding pass")
        click("Done")
        waitNode("Check result")
        shell("settings put secure enabled_accessibility_services com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService")
        shell("settings put secure accessibility_enabled 1")
        // Wait for the real service, not merely its enabled setting.
        val until = SystemClock.uptimeMillis() + 15000
        while (SystemClock.uptimeMillis() < until) {
            if (shell("dumpsys accessibility").contains("Bound services:{Service[label=TalkBack")) break
            SystemClock.sleep(250)
        }
        assertTrue(shell("dumpsys accessibility").contains("Bound services:{Service[label=TalkBack"))
        val readyUntil = SystemClock.uptimeMillis() + 10000
        while (SystemClock.uptimeMillis() < readyUntil && ui.rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY) == null) SystemClock.sleep(200)
        evidence.appendText("INITIAL_FOCUS ${ui.rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)}\n")
        var query = waitNode("Check result")
        evidence.appendText("QUERY_NODE $query\n")
        while (!query.isClickable && query.parent != null) query = query.parent
        evidence.appendText("QUERY_CLICK_NODE $query\n")
        assertTrue("Query must expose accessibility focus", query.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS))
        SystemClock.sleep(1000)
        val queryFocus = ui.rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
        val queryLabel = accessibleText(queryFocus)
        evidence.appendText("QUERY_FOCUS $queryLabel\n")
        assertTrue("Query accessibility focus was not established: $queryLabel", queryLabel.contains("Check result") || (query.refresh() && query.isAccessibilityFocused))
        capture("talkback-query.png")
        assertTrue("Query must expose an accessibility click", query.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        if (moveFocusAway) {
            assertTrue(waitNode("Flight status").performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS))
        }
        waitNode("The demo Host recorded this action.")
        val expectedFocus = if (moveFocusAway) "Flight status" else "The demo Host recorded this action."
        val focusUntil = SystemClock.uptimeMillis() + 5000
        var resultFocus = ""
        while (SystemClock.uptimeMillis() < focusUntil) {
            val focus = ui.rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
            resultFocus = accessibleText(focus)
            if (resultFocus.contains(expectedFocus)) break
            SystemClock.sleep(100)
        }
        evidence.appendText("RESULT_FOCUS $resultFocus\n")
        ui.waitForIdle(500, 5000)
        capture(if (moveFocusAway) "talkback-focus-away.png" else "talkback-result.png")
        assertTrue("Unexpected TalkBack result focus: $resultFocus", resultFocus.contains(expectedFocus))
    }

    private fun accessibleText(node: AccessibilityNodeInfo?): String {
        if (node == null) return ""
        val own = listOfNotNull(node.text?.toString(), node.contentDescription?.toString())
        return (own + (0 until node.childCount).map { accessibleText(node.getChild(it)) }).joinToString(" ")
    }

    private fun shell(command: String): String = automation.executeShellCommand(command).use {
        android.os.ParcelFileDescriptor.AutoCloseInputStream(it).bufferedReader().use { reader -> reader.readText() }
    }

    private fun find(label: String, node: AccessibilityNodeInfo? = automation.rootInActiveWindow): AccessibilityNodeInfo? {
        if (node == null) return null
        if ((node.text?.toString() == label || node.contentDescription?.toString() == label) && node.isVisibleToUser) return node
        for (index in 0 until node.childCount) find(label, node.getChild(index))?.let { return it }
        return null
    }

    private fun waitNode(label: String): AccessibilityNodeInfo {
        val until = SystemClock.uptimeMillis() + 10000
        while (SystemClock.uptimeMillis() < until) {
            find(label)?.let { return it }
            SystemClock.sleep(200)
        }
        error("Missing $label")
    }

    private fun click(label: String) {
        var node = find(label)
        for (attempt in 0 until 8) {
            if (node != null) break
            shell("input swipe 600 2050 600 600 300")
            SystemClock.sleep(300)
            node = find(label)
        }
        var target = node ?: waitNode(label)
        while (!target.isClickable && target.parent != null) target = target.parent
        assertTrue("Disabled control: $label", target.isEnabled)
        assertTrue("Cannot click $label", target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        SystemClock.sleep(400)
    }

    private fun capture(name: String) {
        val bitmap = automation.takeScreenshot()
        File(instrumentation.targetContext.cacheDir, name).outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }
}
