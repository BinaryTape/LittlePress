package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.number
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.DecayAnimationSpec
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.rememberSplineBasedDecay
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.snapping.SnapLayoutInfoProvider
import androidx.compose.foundation.gestures.snapping.snapFlingBehavior
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * `lp.pager` as a carousel, as Web draws it (`renderer-web/src/core/Carousel.tsx`): one row that
 * scrolls sideways and snaps to an item, the next item peeking at the edge, and below it the
 * count ("2 / 5") between previous and next buttons. The numbers and words are the shared ones in
 * `ui-foundation/surface/contracts/fixtures/renderer/carousel.json` `expect`.
 *
 * Every item is composed, so TalkBack reaches each in reading order and scrolls it into view; a
 * swipe never hides one. While the answer streams the buttons do nothing; the row still scrolls.
 */
internal object CarouselMetrics {
    /** `gap` tokens in dp, as `lp.stack` spaces its children. */
    val gaps = mapOf("xs" to 6, "sm" to 10, "md" to 16, "lg" to 24)
    /** No item is narrower; a narrow carousel shows fewer items side by side. */
    const val minItemWidth = 160f
    /** The share of the width the next item peeks into when more items follow. */
    const val peek = 0.1f
}

/** The words every renderer uses for a carousel (English, as the other built-in prompts). */
internal object CarouselCopy {
    const val roleDescription = "carousel"
    const val label = "Carousel"
    const val previous = "Previous item"
    const val next = "Next item"
    fun item(index: Int, count: Int) = "Item $index of $count"
}

internal data class CarouselLayout(val perView: Int, val itemWidth: Float, val peeking: Boolean)

/**
 * How many items fit side by side in [width], and how wide each is (Web `carouselLayout`). With
 * more items than fit, the row leaves [CarouselMetrics.peek] of the width for the next one; with
 * all of them in view they share the width. An item first takes [CarouselMetrics.minItemWidth]
 * (or the whole width, when the carousel is narrower): the next item peeks only into the room beyond.
 */
internal fun carouselLayout(width: Float, gap: Float, visibleItems: Int, count: Int): CarouselLayout {
    val wanted = maxOf(1, minOf(visibleItems, count))
    fun fits(perView: Int): Float {
        val peeking = count > perView
        val room = if (peeking) width * (1 - CarouselMetrics.peek) - gap * perView else width - gap * (perView - 1)
        return maxOf(0f, room / perView)
    }
    var perView = wanted
    while (perView > 1 && fits(perView) < CarouselMetrics.minItemWidth) perView -= 1
    val itemWidth = if (perView == 1) maxOf(fits(1), minOf(CarouselMetrics.minItemWidth, width)) else fits(perView)
    return CarouselLayout(perView, itemWidth, count > perView)
}

/** The first item in view at [scroll] (Web `carouselIndex`); at the end of the row, the last items. */
internal fun carouselIndex(scroll: Float, maxScroll: Float, step: Float, count: Int, perView: Int): Int {
    if (count <= 0 || step <= 0f) return 0
    val nearest = (scroll / step).roundToInt()
    val index = if (maxScroll > 0f && scroll >= maxScroll - 1f) maxOf(nearest, count - perView) else nearest
    return index.coerceIn(0, count - 1)
}

internal fun carouselGap(value: String?): String = if (value in CarouselMetrics.gaps) value!! else "sm"

internal fun carouselVisibleItems(value: Double?): Int = when (value) { 2.0 -> 2; 3.0 -> 3; else -> 1 }

/** Children whose `visible` is false are not items, so the count says how many can be seen. */
internal fun carouselItems(node: StaticNode): List<StaticNode> =
    node.children.filter { (it.props["visible"] as? JsonPrimitive)?.booleanOrNull != false }

/** Snaps a fling to the start of an item: every item is [step] apart, the last stop is the row's end. */
private class CarouselSnap(private val scroll: ScrollState, private val step: Float) : SnapLayoutInfoProvider {
    override fun calculateSnapOffset(velocity: Float): Float {
        if (step <= 0f) return 0f
        val position = scroll.value.toFloat()
        val exact = position / step
        val target = when {
            velocity > 0f -> ceil(exact)
            velocity < 0f -> floor(exact)
            else -> exact.roundToInt().toFloat()
        } * step
        return target.coerceIn(0f, scroll.maxValue.toFloat()) - position
    }

    override fun calculateApproachOffset(velocity: Float, decayOffset: Float): Float =
        // Coast at most one item past the nearest stop, then snap.
        decayOffset.coerceIn(-step, step).let { if (abs(it) < step / 2) 0f else it }
}

@Composable
internal fun StaticCarousel(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val items = carouselItems(node)
    val count = items.size
    val gapDp = CarouselMetrics.gaps.getValue(carouselGap(p.string("gap")))
    val wanted = carouselVisibleItems(p.number("visibleItems"))
    val label = p.text("label")?.takeIf { it.isNotBlank() } ?: CarouselCopy.label
    val locked = !context.interactive || context.answerStreaming || node.answerStreaming()
    val reducedMotion = LocalLittlePressAppearance.current?.reducedMotion == true
    val colors = LocalLittlePressColors.current
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val layout = carouselLayout(maxWidth.value, gapDp.toFloat(), wanted, count)
        // With every item in view nothing scrolls: no count, no arrows, nothing to announce.
        val scrolls = layout.peeking
        val arrows = (p["showArrows"] as? JsonPrimitive)?.booleanOrNull != false && scrolls
        val density = LocalDensity.current
        val step = with(density) { (layout.itemWidth + gapDp).dp.toPx() }
        val index by remember(step, count, layout.perView) {
            derivedStateOf { carouselIndex(scroll.value.toFloat(), scroll.maxValue.toFloat(), step, count, layout.perView) }
        }
        val atEnd by remember { derivedStateOf { scroll.maxValue <= 1 || scroll.value >= scroll.maxValue - 1 } }
        val decay: DecayAnimationSpec<Float> = rememberSplineBasedDecay()
        val snapSpec: AnimationSpec<Float> = if (reducedMotion) snap() else spring()
        val fling = remember(scroll, step, decay, snapSpec) { snapFlingBehavior(CarouselSnap(scroll, step), decay, snapSpec) }
        fun go(target: Int) {
            if (locked || count == 0) return
            val next = target.coerceIn(0, count - 1)
            val offset = (next * step).roundToInt().coerceIn(0, scroll.maxValue)
            scope.launch { if (reducedMotion) scroll.scrollTo(offset) else scroll.animateScrollTo(offset) }
        }
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // The row is the carousel: TalkBack says its label and "carousel", then each item in turn.
            Row(
                Modifier.fillMaxWidth()
                    .semantics { contentDescription = "$label, ${CarouselCopy.roleDescription}" }
                    .horizontalScroll(scroll, flingBehavior = fling),
                horizontalArrangement = Arrangement.spacedBy(gapDp.dp),
            ) {
                items.forEachIndexed { position, child ->
                    key(child.id) {
                        Box(Modifier.width(layout.itemWidth.dp).semantics { contentDescription = CarouselCopy.item(position + 1, count) }) {
                            context.RenderNode(child, Modifier.fillMaxWidth())
                        }
                    }
                }
            }
            if (scrolls) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                if (arrows) CarouselArrow("chevron-left", CarouselCopy.previous, enabled = !locked && index > 0, node, context) { go(index - 1) }
                // Read as "Item 2 of 5" and announced when it changes, as Web's live region does: both come
                // from where the row is, so at the end of a wide row it names the first item in view.
                LpText("${index + 1} / $count", Modifier.padding(horizontal = 12.dp).semantics {
                    contentDescription = CarouselCopy.item(index + 1, count)
                    liveRegion = LiveRegionMode.Polite
                }, sizeSp = 12, color = colors.secondaryText)
                if (arrows) CarouselArrow("chevron-right", CarouselCopy.next, enabled = !locked && !atEnd, node, context) { go(index + 1) }
            }
        }
    }
}

@Composable
private fun CarouselArrow(icon: String, label: String, enabled: Boolean, node: StaticNode, context: StaticRenderContext, onClick: () -> Unit) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(50)
    Box(
        Modifier.size(StaticControlMetrics.minHeight).clip(shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                role = Role.Button
                if (!enabled) disabled()
            }
            .alpha(if (enabled) 1f else 0.35f),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(32.dp).clip(shape).background(colors.mutedSurface), contentAlignment = Alignment.Center) {
            StaticIcon(icon, node.id, context, size = "sm", color = colors.primaryText, decorative = true)
        }
    }
}
