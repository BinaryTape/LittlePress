package ai.littlepress.demo

import ai.littlepress.demo.live.LiveClient
import ai.littlepress.demo.live.LiveTokenStore
import ai.littlepress.demo.live.usableOrigin
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

/**
 * The live screen's address from `--es aegisLiveOrigin <address>`, or the emulator's development
 * service when none or no usable one is passed. Only a token kept for this exact address goes to it.
 */
private fun requestedLiveOrigin(intent: Intent?): String =
    intent?.getStringExtra("aegisLiveOrigin")?.let(::usableOrigin) ?: LiveClient.EMULATOR_DEV_ORIGIN

/**
 * The demo app. For device checks, `adb shell am start -n ai.littlepress.demo/.MainActivity` takes:
 * - `--es example <kind>/<id>` opens one example (`program/orbits`, `widget/flight-status`,
 *   `answer/mortgage`, `report/field-ops-1`)
 * - `--ez aegisLive true` opens Aegis; `--es aegisLiveOrigin <address>` names its Playground service
 *   and `--es aegisLiveToken <token>` that service's token
 * - `--ei aegisUiCards 12` opens the program scroll test with at least that many programs
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A token passed at launch is kept like one typed in the settings, for the address passed
        // with it (or the default one); only on a fresh start, so a rotation does not undo a token
        // changed since.
        if (savedInstanceState == null) {
            intent?.getStringExtra(LiveTokenStore.LAUNCH_EXTRA)?.let {
                LiveTokenStore.write(applicationContext, requestedLiveOrigin(intent), it)
            }
        }
        val example = ExampleRef.parse(intent?.getStringExtra("example"))
        val launch = DemoLaunch(
            section = when {
                example != null -> DemoSection.EXAMPLES
                intent?.getBooleanExtra("aegisLive", false) == true -> DemoSection.AEGIS
                else -> DemoSection.CHAT
            },
            example = example,
            scrollTestCards = intent?.getIntExtra("aegisUiCards", 0) ?: 0,
            liveOrigin = requestedLiveOrigin(intent),
        )
        setContent { DemoApp(launch) }
    }
}

/** Light, dark, or whichever the system is in. */
internal enum class ThemeMode { SYSTEM, LIGHT, DARK }

/**
 * The status and navigation bars in [color], with dark icons on a light colour and light icons on a
 * dark one. Android 15 and later draw the app behind the bars and ignore the colour; the icons
 * still follow it.
 */
@Composable
internal fun DemoSystemBars(color: Color) {
    val view = LocalView.current
    SideEffect {
        val activity = view.context as? Activity ?: return@SideEffect
        activity.window.statusBarColor = color.toArgb()
        activity.window.navigationBarColor = color.toArgb()
        val light = wantsDarkBarIcons(color)
        WindowCompat.getInsetsController(activity.window, view).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }
}

/**
 * Whether icons on a bar of [color] should be dark: black contrasts more with it than white does.
 * The two contrasts are equal at a luminance of about 0.18, so mid greys (#9A9A9A) take dark icons.
 */
internal fun wantsDarkBarIcons(color: Color): Boolean {
    val luminance = color.luminance()
    val againstBlack = (luminance + 0.05f) / 0.05f
    val againstWhite = 1.05f / (luminance + 0.05f)
    return againstBlack >= againstWhite
}
