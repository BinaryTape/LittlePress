package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleTextStyle
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

const val MAX_MAP_PLACES = 50

data class MapPlace(
    val id: String,
    val name: String,
    val lat: Double,
    val lng: Double,
    val address: String? = null,
    val day: String? = null,
    val dayNumber: Int? = null,
    val order: Int? = null,
    val url: String? = null,
)

data class MapPlaceGroup(
    val key: String,
    val label: String?,
    val places: List<MapPlace>,
)

data class MapAdapterState(
    val componentId: String,
    val title: String?,
    val places: List<MapPlace>,
    val groups: List<MapPlaceGroup>,
    val connectRoute: Boolean,
    val selectedPlaceId: String?,
    val onSelectPlace: (String?) -> Unit,
    val onOpenUrl: (MapPlace) -> Unit,
    val onFail: (String?) -> Unit,
)

internal fun isSafeMapUrl(value: String?): Boolean = validLinkUrl(value) != null

internal fun parseMapPlaces(raw: JsonArray?): List<MapPlace> {
    if (raw == null || raw.isEmpty() || raw.size > MAX_MAP_PLACES) return emptyList()
    val seenNfcIds = mutableSetOf<String>()
    val result = ArrayList<MapPlace>(raw.size)
    for (element in raw) {
        val obj = element as? JsonObject ?: return emptyList()
        val id = validStableId((obj["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content, maxLen = 120)
            ?: return emptyList()
        val rawName = validDisplayText((obj["name"] as? JsonPrimitive)?.takeIf { it.isString }?.content, maxLen = 200)
            ?: return emptyList()
        val name = rawName.trim()
        val latPrim = obj["lat"] as? JsonPrimitive ?: return emptyList()
        val lngPrim = obj["lng"] as? JsonPrimitive ?: return emptyList()
        if (latPrim.isString || latPrim.booleanOrNull != null || lngPrim.isString || lngPrim.booleanOrNull != null) return emptyList()
        val lat = latPrim.doubleOrNull ?: return emptyList()
        val lng = lngPrim.doubleOrNull ?: return emptyList()
        if (!seenNfcIds.add(nfcKey(id))) return emptyList()
        if (!lat.isFinite() || lat < -90.0 || lat > 90.0) return emptyList()
        if (!lng.isFinite() || lng < -180.0 || lng > 180.0) return emptyList()

        val address = validDisplayText((obj["address"] as? JsonPrimitive)?.takeIf { it.isString }?.content, maxLen = 300)
            ?.trim()
        val dayPrim = obj["day"] as? JsonPrimitive
        val dayNumber = dayPrim?.takeIf { !it.isString && it.booleanOrNull == null }?.intOrNull?.takeIf { it in 1..365 }
        val dayLabel = if (dayNumber == null) {
            validDisplayText(dayPrim?.takeIf { it.isString }?.content, maxLen = 80)?.trim()
        } else null
        val orderPrim = obj["order"] as? JsonPrimitive
        val order = orderPrim?.takeIf { !it.isString && it.booleanOrNull == null }?.intOrNull?.takeIf { it in 1..1000 }
        val url = validLinkUrl((obj["url"] as? JsonPrimitive)?.takeIf { it.isString }?.content)

        result.add(
            MapPlace(
                id = id,
                name = name,
                lat = lat,
                lng = lng,
                address = address,
                day = dayLabel,
                dayNumber = dayNumber,
                order = order,
                url = url,
            )
        )
    }
    return result
}

private fun sortPlaces(items: List<Pair<MapPlace, Int>>): List<MapPlace> =
    items.sortedWith(compareBy<Pair<MapPlace, Int>>({ it.first.order == null }, { it.first.order ?: Int.MAX_VALUE }, { it.second }))
        .map { it.first }

internal fun groupMapPlaces(places: List<MapPlace>, chinese: Boolean): List<MapPlaceGroup> {
    val hasDay = places.any { it.dayNumber != null || it.day != null }
    if (!hasDay) {
        return listOf(MapPlaceGroup("all", null, sortPlaces(places.mapIndexed { idx, p -> p to idx })))
    }
    val buckets = LinkedHashMap<String, Pair<String, MutableList<Pair<MapPlace, Int>>>>()
    val ungrouped = mutableListOf<Pair<MapPlace, Int>>()
    places.forEachIndexed { index, place ->
        when {
            place.dayNumber != null -> {
                val key = "day:${place.dayNumber}"
                val label = if (chinese) "第 ${place.dayNumber} 天" else "Day ${place.dayNumber}"
                buckets.getOrPut(key) { label to mutableListOf() }.second.add(place to index)
            }
            place.day != null -> {
                val key = "label:${place.day}"
                buckets.getOrPut(key) { place.day to mutableListOf() }.second.add(place to index)
            }
            else -> ungrouped.add(place to index)
        }
    }
    val groups = buckets.map { (key, entry) ->
        MapPlaceGroup(key, entry.first, sortPlaces(entry.second))
    }.toMutableList()
    if (ungrouped.isNotEmpty()) {
        groups.add(MapPlaceGroup("other", if (chinese) "其他地点" else "Other places", sortPlaces(ungrouped)))
    }
    return groups
}

@Composable
internal fun AnswerMap(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val places = remember(node.props["places"]) { parseMapPlaces(node.props["places"] as? JsonArray) }
    if (places.isEmpty()) return

    val colors = LocalLittlePressColors.current
    val chinese = staticSurfaceLanguage(context.rendererHints)?.startsWith("zh", ignoreCase = true) == true
    val streaming = node.answerStreaming() || context.answerStreaming
    val title = node.props.string("title")?.trim()?.takeIf { it.isNotEmpty() }
    val caption = node.props.string("caption")?.trim()?.takeIf { it.isNotEmpty() }
    val connectRoute = node.props.flag("connectRoute") == true
    val groups = remember(places, chinese) { groupMapPlaces(places, chinese) }

    var selectedPlaceId by remember(node.id) { mutableStateOf<String?>(null) }
    var adapterFailed by remember(node.id, context.mapRenderer) { mutableStateOf(false) }

    LaunchedEffect(places) {
        if (selectedPlaceId != null && places.none { it.id == selectedPlaceId }) {
            selectedPlaceId = null
        }
    }

    val openPlace: (MapPlace) -> Unit = { place ->
        val safeUrl = place.url
        if (!streaming && context.interactive && safeUrl != null) {
            context.openDynamicUrl(node, "places/${place.id}/open", safeUrl)
        }
    }

    val shouldMountAdapter = !streaming && !adapterFailed && context.mapRenderer != null
    val outerShape = RoundedCornerShape(8.dp)
    val rowShape = RoundedCornerShape(8.dp)
    val headingStyle = roleTextStyle(TypeRole.TitleSmall, 18, FontWeight.SemiBold, 1.32)
    val bodyStyle = roleTextStyle(TypeRole.BodyMedium, 15, FontWeight.SemiBold, 1.4)
    val captionStyle = roleTextStyle(TypeRole.BodyMedium, 12, FontWeight.Normal, 1.35)

    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(outerShape)
            .background(colors.surface)
            .border(1.dp, colors.border, outerShape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (title != null) {
            Text(
                text = title,
                color = colors.primaryText,
                fontSize = headingStyle.fontSize,
                fontWeight = FontWeight.SemiBold,
                lineHeight = headingStyle.lineHeight,
            )
        }

        if (shouldMountAdapter) {
            val adapter = context.mapRenderer!!
            Box(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(6.dp))
                    .border(1.dp, colors.border, RoundedCornerShape(6.dp))
                    .background(colors.mutedSurface)
            ) {
                adapter(
                    MapAdapterState(
                        componentId = node.id,
                        title = title,
                        places = places,
                        groups = groups,
                        connectRoute = connectRoute,
                        selectedPlaceId = selectedPlaceId,
                        onSelectPlace = { selectedPlaceId = it },
                        onOpenUrl = openPlace,
                        onFail = { adapterFailed = true },
                    )
                )
            }
        }

        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            groups.forEach { group ->
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (group.label != null) {
                        Text(
                            text = group.label,
                            color = colors.secondaryText,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            lineHeight = 16.sp,
                        )
                    }
                    group.places.forEachIndexed { index, place ->
                        val isSelected = selectedPlaceId == place.id
                        val badgeNumber = place.order ?: (index + 1)
                        val rowBorder = if (isSelected) colors.accent else colors.border
                        val rowBg = if (isSelected) colors.mutedSurface else colors.surface
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(rowShape)
                                .background(rowBg)
                                .border(if (isSelected) 1.5.dp else 1.dp, rowBorder, rowShape)
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .weight(1f)
                                    .semantics {
                                        selected = isSelected
                                        contentDescription = place.name
                                    }
                                    .then(
                                        if (!streaming && context.interactive) {
                                            Modifier.clickable(role = Role.Button) {
                                                selectedPlaceId = if (selectedPlaceId == place.id) null else place.id
                                            }
                                        } else Modifier
                                    )
                                    .padding(vertical = 2.dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .padding(top = 1.dp)
                                        .size(22.dp)
                                        .clip(CircleShape)
                                        .background(if (isSelected) colors.accent else colors.mutedSurface),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = badgeNumber.toString(),
                                        color = if (isSelected) colors.actionText else colors.primaryText,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        lineHeight = 14.sp,
                                    )
                                }
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = place.name,
                                        color = colors.primaryText,
                                        fontSize = bodyStyle.fontSize,
                                        fontWeight = FontWeight.SemiBold,
                                        lineHeight = bodyStyle.lineHeight,
                                    )
                                    if (place.address != null) {
                                        Text(
                                            text = place.address,
                                            color = colors.secondaryText,
                                            fontSize = captionStyle.fontSize,
                                            lineHeight = captionStyle.lineHeight,
                                        )
                                    }
                                }
                            }

                            if (place.url != null) {
                                val openLabel = if (chinese) "打开" else "Open"
                                val openShape = RoundedCornerShape(999.dp)
                                Row(
                                    modifier = Modifier
                                        .heightIn(min = 32.dp)
                                        .clip(openShape)
                                        .background(colors.mutedSurface)
                                        .border(1.dp, colors.border, openShape)
                                        .alpha(if (streaming) 0.55f else 1f)
                                        .semantics { contentDescription = "$openLabel ${place.name}" }
                                        .then(
                                            if (!streaming && context.interactive) {
                                                Modifier.clickable(role = Role.Button) { openPlace(place) }
                                            } else Modifier
                                        )
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = openLabel,
                                        color = colors.accent,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        lineHeight = 16.sp,
                                    )
                                    foundationIcon("external-link")?.let { icon ->
                                        Icon(
                                            imageVector = icon,
                                            contentDescription = null,
                                            tint = colors.accent,
                                            modifier = Modifier.size(12.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (caption != null) {
            Text(
                text = caption,
                color = colors.secondaryText,
                fontSize = captionStyle.fontSize,
                lineHeight = captionStyle.lineHeight,
            )
        }
    }
}
