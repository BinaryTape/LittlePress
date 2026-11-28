package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.foundation.LpButton
import ai.littlepress.sdk.compose.foundation.LpCard
import ai.littlepress.sdk.compose.foundation.LpDivider
import ai.littlepress.sdk.compose.foundation.LpSectionLabel
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.export.a2ui.A2uiComponent
import ai.littlepress.sdk.export.a2ui.A2uiStateMachine
import ai.littlepress.sdk.export.a2ui.A2uiSurfaceState
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import androidx.compose.runtime.remember
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A2UI v1.0 flow materialization for Compose (N3).
 *
 * One scrolling column, the mobile in-app reading surface - the counterpart of
 * the web renderer's "flow" mode. Layout containers (`LayoutPage_Default` /
 * `LayoutGrid_Default` / `LayoutSlot_Default`) degrade to their children in
 * reading order, exactly as their `fallback.strategy = "render_degraded"`
 * contract demands; the print-true fixed-frame materialization (Storyly-style
 * placements) is the follow-up milestone.
 *
 * Honesty contract shared with the web reference renderer: unknown containers
 * render their children, unknown leaves render a visible "not implemented"
 * card - nothing is silently dropped.
 */
@Composable
fun A2uiFlowSurface(
    state: A2uiSurfaceState,
    modifier: Modifier = Modifier,
    onAction: (String) -> Unit = {},
    readOnly: Boolean = false,
) {
    if (readOnly) {
        val snapshot = remember(state) { runCatching { StaticSurfaceDecoder.prepare(state, fieldCheck = StaticCalculationFieldCheck) } }
        snapshot.getOrNull()?.let { StaticA2uiSurface(it, modifier) }
            ?: NoticeCard("Invalid surface", snapshot.exceptionOrNull()?.message ?: "This surface could not be read.")
        return
    }
    val rootId = state.rootComponentId
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        when {
            state.deleted -> NoticeCard("Surface deleted", "deleteSurface removed \"${state.surfaceId}\".")
            rootId == null -> NoticeCard("No surface", "This stream carries no A2UI createSurface message.")
            else -> RenderComponent(rootId, state, onAction, ancestors = emptyList())
        }
    }
}

private const val MAX_DEPTH = 32

@Composable
private fun RenderComponent(
    componentId: String,
    state: A2uiSurfaceState,
    onAction: (String) -> Unit,
    ancestors: List<String>,
) {
    if (ancestors.size > MAX_DEPTH) {
        NoticeCard("Depth limit", "Stopped at $componentId: component tree deeper than $MAX_DEPTH.")
        return
    }
    if (componentId in ancestors) {
        NoticeCard("Cycle detected", "Component \"$componentId\" references one of its own ancestors.")
        return
    }
    val component = state.components[componentId]
    if (component == null) {
        NoticeCard("Missing component", "No component with id \"$componentId\" in this surface.")
        return
    }

    val name = component.stringProp("component") ?: "?"
    val next = ancestors + componentId

    when {
        // Containers - layout chrome and stacks degrade to children in order.
        name.startsWith("LayoutPage_") || name.startsWith("LayoutGrid_") || name.startsWith("LayoutSlot_") ||
            name.startsWith("LPStack_") || name.startsWith("LPPager_") ->
            RenderChildren(component, state, onAction, next)

        name.startsWith("PageHero_") -> Masthead(component, state)
        name.startsWith("LedeParagraph_") -> Lede(component, state)
        name.startsWith("BodySection_") -> BodySection(component, state)
        name.startsWith("PullQuote_") -> PullQuote(component, state)
        name.startsWith("BenefitList_") -> ItemList(component, state)
        name.startsWith("LPListRow_") -> ItemList(component, state)
        name.startsWith("MetricStrip_") || name.startsWith("LPStat_") -> Metric(component, state)
        name.startsWith("CtaBlock_") || name.startsWith("CommentPrompt_") -> Cta(component, state, onAction)
        name.startsWith("LPImage_") || name.startsWith("EditorialImage_") -> MediaBlock(component, state)

        // Unknown container: honour render_degraded. Unknown leaf: visible card.
        component.childIds().isNotEmpty() -> RenderChildren(component, state, onAction, next)
        else -> NoticeCard("Not implemented in this renderer batch", "$name (id ${component.stringProp("id")})")
    }
}

@Composable
private fun RenderChildren(
    component: A2uiComponent,
    state: A2uiSurfaceState,
    onAction: (String) -> Unit,
    ancestors: List<String>,
) {
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        component.childIds().forEach { childId ->
            RenderComponent(childId, state, onAction, ancestors)
        }
    }
}

@Composable
private fun Masthead(component: A2uiComponent, state: A2uiSurfaceState) {
    val colors = LocalLittlePressColors.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        component.text("kicker", state)?.let { LpSectionLabel(it) }
        component.text("title", state)?.let { LpText(it, sizeSp = 28, weight = FontWeight.Bold) }
        component.text("dek", state)?.let { LpText(it, sizeSp = 16, color = colors.secondaryText) }
        component.text("byline", state)?.let { LpText(it, sizeSp = 13, color = colors.secondaryText) }
        LpDivider()
    }
}

@Composable
private fun Lede(component: A2uiComponent, state: A2uiSurfaceState) {
    component.text("text", state)?.let { LpText(it, sizeSp = 18) }
}

@Composable
private fun BodySection(component: A2uiComponent, state: A2uiSurfaceState) {
    val colors = LocalLittlePressColors.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        component.text("kicker", state)?.let { LpSectionLabel(it) }
        val heading = component.text("title", state) ?: component.text("heading", state)
        heading?.let { LpText(it, sizeSp = 20, weight = FontWeight.Bold) }
        val body = component.text("body", state) ?: component.text("text", state)
        body?.let { LpText(it, sizeSp = 16, color = colors.secondaryText) }
    }
}

@Composable
private fun PullQuote(component: A2uiComponent, state: A2uiSurfaceState) {
    val colors = LocalLittlePressColors.current
    LpCard {
        component.text("text", state)?.let { LpText(it, sizeSp = 20, weight = FontWeight.Medium) }
        component.text("byline", state)?.let { LpText(it, sizeSp = 12, color = colors.secondaryText) }
    }
}

@Composable
private fun ItemList(component: A2uiComponent, state: A2uiSurfaceState) {
    val colors = LocalLittlePressColors.current
    val rows = component.resolvedItems(state)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        (component.text("heading", state) ?: component.text("title", state))?.let {
            LpText(it, sizeSp = 20, weight = FontWeight.Bold)
        }
        rows.forEach { row ->
            val title = row.text("title", state) ?: row.text("term", state) ?: row.text("text", state)
            val body = row.text("body", state) ?: row.text("detail", state) ?: row.text("subtitle", state)
            Row(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(bottom = 4.dp)) {
                    title?.let { LpText(it, sizeSp = 15, weight = FontWeight.Medium) }
                    body?.let { LpText(it, sizeSp = 14, color = colors.secondaryText) }
                }
            }
        }
    }
}

@Composable
private fun Metric(component: A2uiComponent, state: A2uiSurfaceState) {
    val colors = LocalLittlePressColors.current
    Row(modifier = Modifier.fillMaxWidth()) {
        component.text("value", state)?.let { LpText(it, sizeSp = 24, weight = FontWeight.Bold, color = colors.accent) }
        component.text("label", state)?.let {
            LpText(it, sizeSp = 13, color = colors.secondaryText, modifier = Modifier.padding(start = 8.dp, top = 8.dp))
        }
    }
}

@Composable
private fun Cta(component: A2uiComponent, state: A2uiSurfaceState, onAction: (String) -> Unit) {
    val colors = LocalLittlePressColors.current
    LpCard {
        component.text("title", state)?.let { LpText(it, sizeSp = 18, weight = FontWeight.Bold) }
        (component.text("body", state) ?: component.text("prompt", state))?.let {
            LpText(it, sizeSp = 14, color = colors.secondaryText)
        }
        component.text("cta", state)?.let { label ->
            LpButton(label = label, onClick = { onAction(component.stringProp("id") ?: label) })
        }
    }
}

@Composable
private fun MediaBlock(component: A2uiComponent, state: A2uiSurfaceState) {
    // Preview sources are frequently placeholder URLs; a tinted block with the
    // alt text stands in, same degradation the web renderer uses.
    val colors = LocalLittlePressColors.current
    val media = A2uiStateMachine.resolveValue(component["media"] ?: component["src"], state.dataModel)
    val alt = (media as? JsonObject)?.stringProp("alt") ?: component.text("alt", state)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.mutedSurface)
            .height(180.dp)
            .padding(12.dp),
        verticalArrangement = Arrangement.Bottom,
    ) {
        LpText(alt ?: "Media", sizeSp = 12, color = colors.secondaryText)
    }
}

@Composable
private fun NoticeCard(title: String, detail: String) {
    val colors = LocalLittlePressColors.current
    LpCard {
        LpText(title, sizeSp = 14, weight = FontWeight.Bold)
        LpText(detail, sizeSp = 13, color = colors.secondaryText, modifier = Modifier.padding(top = 2.dp))
    }
}

/* ------------------------------------------------------------------ helpers */

private fun A2uiComponent.childIds(): List<String> {
    val children = this["children"] as? JsonArray ?: return emptyList()
    return children.mapNotNull { (it as? JsonPrimitive)?.takeIf { primitive -> primitive.isString }?.content }
}

private fun JsonObject.stringProp(key: String): String? =
    ((this[key]) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.text(key: String, state: A2uiSurfaceState): String? =
    A2uiStateMachine.resolveString(this[key], state.dataModel)

private fun JsonObject.resolvedItems(state: A2uiSurfaceState): List<JsonObject> {
    val resolved = A2uiStateMachine.resolveValue(this["items"], state.dataModel) as? JsonArray ?: return emptyList()
    return resolved.mapNotNull { it as? JsonObject }
}
