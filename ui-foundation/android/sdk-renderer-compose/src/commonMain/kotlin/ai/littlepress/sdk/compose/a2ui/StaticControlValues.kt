package ai.littlepress.sdk.compose.a2ui

import kotlin.math.abs
import kotlin.math.round
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

internal data class StaticControlOption(
    val value: String,
    val label: String,
    val disabled: Boolean,
)

internal data class StaticSliderMark(
    val value: Double,
    val label: String?,
    val fraction: Float,
)

internal fun staticControlOptions(props: JsonObject): List<StaticControlOption> =
    (props["options"] as? JsonArray).orEmpty().mapNotNull { entry ->
        val option = entry as? JsonObject ?: return@mapNotNull null
        val value = (option["value"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return@mapNotNull null
        val label = (option["label"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return@mapNotNull null
        StaticControlOption(
            value = value,
            label = label,
            disabled = (option["disabled"] as? JsonPrimitive)?.booleanOrNull == true,
        )
    }

internal fun staticStringValue(props: JsonObject): String =
    (props["value"] as? JsonPrimitive)?.takeIf { it.isString || it.doubleOrNull?.isFinite() == true }?.content.orEmpty()

internal fun staticBooleanValue(props: JsonObject): Boolean =
    (props["value"] as? JsonPrimitive)?.booleanOrNull == true

internal fun staticStringValues(props: JsonObject): Set<String> =
    (props["value"] as? JsonArray).orEmpty().mapNotNullTo(linkedSetOf()) { value ->
        (value as? JsonPrimitive)?.takeIf { it.isString }?.content
    }

internal fun staticNumberValue(props: JsonObject, key: String, fallback: Double): Double =
    (props[key] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() } ?: fallback

internal fun staticNumberLabel(props: JsonObject, key: String, fallback: String): String =
    (props[key] as? JsonPrimitive)?.takeUnless { it.isString }?.content ?: fallback

/** Material 3 reports Float positions. Write the corresponding decimal stop to the data model. */
internal fun staticSliderStepValue(position: Float, minimum: Double, maximum: Double, step: Double): JsonPrimitive? {
    if (!position.isFinite() || minimum >= maximum || step <= 0) return null
    val stop = round((position.toDouble().coerceIn(minimum, maximum) - minimum) / step)
    if (!stop.isFinite()) return null

    // The origin can carry more decimal places than the step, for example -0.45 with step 0.1.
    val places = maxOf(sliderDecimalPlaces(minimum), sliderDecimalPlaces(step))
    val scale = "1e$places".toDouble()
    fun at(index: Double): Double {
        val value = minimum + index * step
        val scaled = value * scale
        return if (scaled.isFinite()) round(scaled) / scale else value
    }

    val snapped = at(stop)
    // An upper bound between two stops leaves the lower one as the last valid value.
    val result = if (snapped > maximum) at(stop - 1) else snapped
    if (result !in minimum..maximum) return null
    // Preserve a whole stop as a whole JSON number so charts and host callbacks see the same value.
    val integer = result.toLong()
    return if (result < Long.MAX_VALUE.toDouble() && integer.toDouble() == result) {
        JsonPrimitive(integer)
    } else {
        JsonPrimitive(result)
    }
}

private fun sliderDecimalPlaces(value: Double): Int {
    val parts = value.toString().split('e', 'E', limit = 2)
    val fraction = parts.first().substringAfter('.', "").trimEnd('0').length
    val exponent = parts.getOrNull(1)?.toIntOrNull() ?: 0
    return (fraction - exponent).coerceAtLeast(0)
}

internal fun staticSliderMarks(props: JsonObject, minimum: Double, maximum: Double): List<StaticSliderMark> {
    if (!minimum.isFinite() || !maximum.isFinite() || maximum <= minimum) return emptyList()
    val span = maximum - minimum
    val parsed = (props["marks"] as? JsonArray).orEmpty().mapNotNull { entry ->
        val obj = entry as? JsonObject ?: return@mapNotNull null
        val value = (obj["value"] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
            ?: return@mapNotNull null
        if (value < minimum || value > maximum) return@mapNotNull null
        val label = (obj["label"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val fraction = ((value - minimum) / span).toFloat().coerceIn(0f, 1f)
        StaticSliderMark(value = value, label = label, fraction = fraction)
    }.sortedBy { it.value }
    val deduped = ArrayList<StaticSliderMark>(parsed.size)
    for (mark in parsed) {
        val prev = deduped.lastOrNull()
        if (prev != null && abs(prev.value - mark.value) <= 1e-9) {
            if (prev.label == null && mark.label != null) deduped[deduped.lastIndex] = mark
            continue
        }
        deduped += mark
    }
    return deduped
}

internal fun staticSliderValueLabel(value: Double, marks: List<StaticSliderMark>): String {
    marks.firstOrNull { abs(it.value - value) <= 1e-9 && !it.label.isNullOrEmpty() }?.label?.let { return it }
    if (value.isFinite() && abs(value) < 1e15 && value == value.toLong().toDouble()) {
        return value.toLong().toString()
    }
    return value.toString()
}

internal data class StaticSliderMarkPlacement(
    val visible: Set<Int>,
    val lefts: Map<Int, Int>,
)

/**
 * Selects which slider mark labels fit below the track with zero horizontal overlap.
 * Matches Web's `selectVisibleSliderMarkLabels` and SwiftUI's `selectVisibleSliderMarkLabels`.
 */
internal fun selectVisibleSliderMarkLabels(
    marks: List<StaticSliderMark>,
    labelWidths: List<Int>,
    containerWidth: Int,
    gapPx: Int,
    currentValue: Double,
): StaticSliderMarkPlacement {
    val labeled = marks.indices.filter { it < labelWidths.size && labelWidths[it] > 0 && !marks[it].label.isNullOrEmpty() }
    if (labeled.isEmpty()) return StaticSliderMarkPlacement(emptySet(), emptyMap())
    if (containerWidth <= 0) return StaticSliderMarkPlacement(labeled.toSet(), emptyMap())

    val spans = HashMap<Int, Pair<Int, Int>>(labeled.size)
    for (index in labeled) {
        val mark = marks[index]
        val w = labelWidths[index]
        val rawLeft = when {
            mark.fraction <= 0.01f -> 0
            mark.fraction >= 0.99f -> containerWidth - w
            else -> kotlin.math.round(containerWidth * mark.fraction - w / 2f).toInt()
        }
        val left = rawLeft.coerceIn(0, (containerWidth - w).coerceAtLeast(0))
        spans[index] = left to (left + w)
    }

    fun fits(indices: List<Int>): Boolean {
        for (index in indices) {
            if (labelWidths[index] > containerWidth) return false
        }
        for (i in 1 until indices.size) {
            val prevRight = spans.getValue(indices[i - 1]).second
            val currLeft = spans.getValue(indices[i]).first
            if (prevRight + gapPx > currLeft) return false
        }
        return true
    }

    fun build(indices: List<Int>): StaticSliderMarkPlacement =
        StaticSliderMarkPlacement(
            visible = indices.toSet(),
            lefts = indices.associateWith { spans.getValue(it).first },
        )

    if (fits(labeled)) return build(labeled)

    val first = labeled.first()
    val last = labeled.last()
    val active = labeled.firstOrNull { abs(marks[it].value - currentValue) <= 1e-9 }

    val candidates = buildList {
        add(first)
        if (active != null && active != first && active != last) add(active)
        if (last != first) add(last)
    }
    if (fits(candidates)) return build(candidates)

    val endpoints = if (last != first) listOf(first, last) else listOf(first)
    if (fits(endpoints)) return build(endpoints)

    if (active != null && fits(listOf(active))) return build(listOf(active))
    if (fits(listOf(first))) return build(listOf(first))
    return StaticSliderMarkPlacement(emptySet(), emptyMap())
}

internal fun staticInitialTabIndex(props: JsonObject, childCount: Int): Int {
    if (childCount <= 0) return 0
    val requested = (props["initialIndex"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 0
    return requested.takeIf { it in 0 until childCount } ?: 0
}

internal fun staticTabLabels(props: JsonObject): List<String> =
    (props["labels"] as? JsonArray).orEmpty().mapNotNull { label ->
        (label as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
