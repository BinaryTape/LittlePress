package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp

/** Reveal content groups together, keeping each section's heading and body in one group. */
internal fun surfaceEntranceDelays(root: StaticNode): Map<String, Int> {
    fun isColumn(node: StaticNode) = canonicalStaticName(node.component) == "lp.stack" && node.props.string("axis") != "horizontal"
    var content = root
    // Compiled Widgets often add a one-child column around the actual content.
    // Peel only that outer chain, never split the sections within a populated column.
    while (isColumn(content) && content.children.size == 1) content = content.children.single()
    val groups = if (canonicalStaticName(content.component) == "lp.grid" || isColumn(content))
        content.children else listOf(content)
    return groups.mapIndexed { index, node -> node.id to (160 + minOf(index, 4) * 80) }.toMap()
}

internal val LocalSurfaceEntrance = staticCompositionLocalOf<Map<String, Int>> { emptyMap() }

/** A draw-only entrance keeps layout, semantics and input state in place. */
@Composable
internal fun Modifier.surfaceEntrance(id: String): Modifier {
    val delay = LocalSurfaceEntrance.current[id] ?: return this
    val animationsEnabled = (rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f) > 0f
    val progress = remember(id) { Animatable(if (animationsEnabled) 0f else 1f) }
    var focused by remember(id) { mutableStateOf(false) }
    LaunchedEffect(id, focused, animationsEnabled) {
        if (focused || !animationsEnabled) progress.snapTo(1f)
        // Compose applies the system animator duration scale to both delay and duration.
        else progress.animateTo(1f, tween(320, delay, CubicBezierEasing(0.2f, 0.7f, 0.2f, 1f)))
    }
    return onFocusChanged { if (it.hasFocus) focused = true }.graphicsLayer {
        alpha = if (focused || !animationsEnabled) 1f else progress.value
        translationY = if (focused || !animationsEnabled) 0f else (1f - progress.value) * 6.dp.toPx()
    }
}
