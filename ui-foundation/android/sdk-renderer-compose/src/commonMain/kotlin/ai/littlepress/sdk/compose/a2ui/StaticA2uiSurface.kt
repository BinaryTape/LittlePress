package ai.littlepress.sdk.compose.a2ui

import androidx.compose.foundation.layout.heightIn
import ai.littlepress.sdk.compose.appearanceAccentContainer
import ai.littlepress.sdk.compose.sectionGapFor
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.chipRadiusFor
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.compose.LittlePressTheme
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.LocalLittlePressDarkTheme
import ai.littlepress.sdk.compose.hexColor
import ai.littlepress.sdk.compose.atlas.AtlasFallbackContent
import ai.littlepress.sdk.compose.atlas.atlasStaticRenderers
import ai.littlepress.sdk.compose.foundation.LpDivider
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.compose.foundation.LpStatValue
import ai.littlepress.sdk.compose.foundation.statValueMinWidth
import ai.littlepress.sdk.export.SurfaceTheme
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.*
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.AlignmentLine
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import kotlinx.serialization.json.*
import androidx.compose.runtime.ReadOnlyComposable
import ai.littlepress.sdk.compose.ProvideResolvedAppearance
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.appearanceWeight
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleTextStyle
import ai.littlepress.sdk.compose.foundation.LpRoleText
import ai.littlepress.sdk.compose.rememberSurfaceAppearance
import ai.littlepress.sdk.compose.appearanceOnAccent
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance

/** Android and Desktop share this tree; the default context remains read-only. */
@Composable
fun StaticA2uiSurface(
    surface: StaticSurface,
    modifier: Modifier = Modifier,
    context: StaticRenderContext = StaticRenderContext(),
    onContentHeight: (Int) -> Unit = {},
) {
    val renderContext = StaticRenderContext(
        context.extensions,
        context.icons,
        context.images,
        context.report,
        surface.rendererHints,
        context.surfaceId,
        context.onAction,
        context.onInputChange,
        context.interactive,
        context.isDarkTheme,
    ).also {
        it.imageLoader = context.imageLoader
        it.actionSession = context.actionSession
        it.actionRoot = context.actionRoot
        it.answerStreaming = context.answerStreaming
        it.onLocalToggle = context.onLocalToggle
        it.onLocalSetValue = context.onLocalSetValue
        it.onCopyText = context.onCopyText
        it.onOpenUrl = context.onOpenUrl
        it.aegisBlockRenderer = context.aegisBlockRenderer
        it.saveFile = context.saveFile
        it.mapRenderer = context.mapRenderer
        it.isOffline = context.isOffline
        it.admittedAegisBlockIds = context.admittedAegisBlockIds.ifEmpty { admittedAegisBlockIds(surface.root) }
        it.calculationInputs = surface.calculationInputs
    }
    // With a Host appearance (LittlePressAppearance) the message's mode and style pack are ignored;
    // without one the surface keeps its built-in neutral colours (docs/architecture/host-appearance.md §8).
    val appearance = rememberSurfaceAppearance(context.isDarkTheme)
    val dark = context.isDarkTheme ?: (surface.rendererHints.string("mode") == "dark")
    StaticSurfaceTheme(appearance, dark) {
        val container = if (context.interactive) modifier.fillMaxWidth() else modifier.fillMaxSize()
        Box(container.background(LocalLittlePressColors.current.background).clip(RoundedCornerShape(0.dp))) {
            val content = if (context.interactive) Modifier.fillMaxWidth()
                else Modifier.fillMaxWidth().verticalScroll(rememberScrollState(), enabled = false)
            Column(content) {
                BoxWithConstraints(Modifier.fillMaxWidth().onSizeChanged { onContentHeight(it.height) }) {
                    val frame = surface.rendererHints.string("frame")
                    val shape = RoundedCornerShape(8.dp)
                    val colors = LocalLittlePressColors.current
                    val inset = when (frame) { "card" -> if (maxWidth <= 340.dp) 16.dp else 24.dp; "none" -> 0.dp; else -> 16.dp }
                    val narrow = StaticButtonRows.isNarrow(maxWidth - inset * 2, surface.rendererHints)
                    val chrome = if (frame == "card") Modifier.clip(shape).background(colors.surface).border(1.dp, colors.border, shape)
                        .padding(horizontal = inset, vertical = if (maxWidth <= 340.dp) 17.dp else 22.dp)
                        else Modifier.padding(inset)
                    Column(Modifier.fillMaxWidth().then(chrome)) {
                        CompositionLocalProvider(LocalSurfaceEntrance provides
                            if (context.interactive) surfaceEntranceDelays(surface.root) else emptyMap(),
                            LocalAnswerMathGlyphs provides surface.mathGlyphs,
                            LocalStaticNarrowWidget provides narrow) {
                            renderContext.RenderNode(surface.root, Modifier.fillMaxWidth())
                        }
                        // Failed amounts no field explains say why once, below the content (Web `data-calculation-summary`).
                        staticCalculationSummary(surface.root, staticSurfaceLanguage(surface.rendererHints)).forEach { reason ->
                            FieldErrorCaption(reason, Modifier.padding(top = 8.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StaticSurfaceTheme(appearance: ResolvedAppearance?, dark: Boolean, content: @Composable () -> Unit) {
    if (appearance != null) ProvideResolvedAppearance(appearance, content) else LittlePressWidgetTheme(dark, content)
}

/** Uses the exact neutral token source shared by static previews and interactive Widgets. */
@Composable
fun LittlePressWidgetTheme(
    isDarkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    LittlePressTheme(if (isDarkTheme) staticDarkTheme else staticTheme, content)
}

private val staticTheme = SurfaceTheme(
    stylePack = "platform_neutral", version = "0.1.0", mode = "light",
    tokens = mapOf(
        "color.background" to JsonPrimitive("#FFFFFF"),
        "color.surface" to JsonPrimitive("#FFFFFF"),
        "color.mutedSurface" to JsonPrimitive("#F4F4F5"),
        "color.text.primary" to JsonPrimitive("#171717"),
        "color.text.secondary" to JsonPrimitive("#444444"),
        "color.accent" to JsonPrimitive("#171717"),
        "color.border" to JsonPrimitive("#E4E4E4"),
        "color.action.background" to JsonPrimitive("#171717"),
        "color.action.text" to JsonPrimitive("#FFFFFF"),
    ),
)

private val staticDarkTheme = staticTheme.copy(mode = "dark", tokens = staticTheme.tokens + mapOf(
    "color.background" to JsonPrimitive("#18181B"), "color.surface" to JsonPrimitive("#18181B"),
    "color.mutedSurface" to JsonPrimitive("#27272A"), "color.text.primary" to JsonPrimitive("#F2F2F3"),
    "color.text.secondary" to JsonPrimitive("#C7C7CC"), "color.accent" to JsonPrimitive("#F2F2F3"),
    "color.border" to JsonPrimitive("#45454A"), "color.action.background" to JsonPrimitive("#F2F2F3"),
    "color.action.text" to JsonPrimitive("#18181B"),
))

internal fun canonicalStaticName(name: String) = foundationAliases[name] ?: name

/** Text-role metrics the Web neutral pack resolves and this renderer has to match. */
internal object StaticTextRoles {
    const val fieldLabelSizeSp = 14
}

/**
 * Web `.lp-btn`, `.lp-field-shell`, `.lp-check-option` metrics from the neutral pack.
 *
 * Web and SwiftUI draw a 44 control box; Android keeps 48 because the product gate for an
 * Android touch target is 48dp (see `.claude/skills/littlepress-accessibility`). Drawing 44
 * and reserving 48 around it would match Web exactly, but that needs a real-device touch and
 * TalkBack check, so the 4dp stays until someone can run one.
 */
internal object StaticControlMetrics {
    /** 48dp, or the Host's larger `minTouchTarget` (docs/architecture/host-appearance.md §5.6). */
    val minHeight: Dp @Composable @ReadOnlyComposable get() = appearanceMinTouch()
    val radius = 7.dp
    val fieldPadding = 12.dp
    val fieldGap = 9.dp
    val optionGap = 10.dp
    val errorOutline = Color(0xFFDF9A94)
}

@Composable
internal fun StaticComponent(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val name = canonicalStaticName(node.component)
    val colors = LocalLittlePressColors.current
    val label = (p["accessibility"] as? JsonObject)?.text("label")
    val semantics = if (label == null) modifier else modifier.semantics { contentDescription = label }
    if (name !in foundationStaticComponents) {
        // Built-in Atlas compositions first, so a context map naming one cannot replace it.
        val renderer = atlasStaticRenderers[node.component] ?: context.extensions[node.component]
        if (renderer != null) {
            // A Host renderer puts the node's label on its own root (HostComponentProps), as on
            // Web and SwiftUI, so it gets the plain modifier and the label is read once.
            renderer.Render(node, if (node.component.startsWith("host:")) modifier else semantics, context)
            return
        }
        context.report(PreviewDiagnostic("unsupported_component", node.id, node.component))
        when (unregisteredDraw(node)) {
            // Like Web: a Host component without a registered renderer draws its declared text.
            // The plain modifier: the component's own label would describe a card that isn't drawn.
            UnregisteredDraw.FallbackText -> AtlasFallbackContent(node, modifier, context, reportMissing = false)
            UnregisteredDraw.Hidden -> Unit
            UnregisteredDraw.Unsupported ->
                Column(semantics.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    LpText("Unsupported component: ${node.component}", sizeSp = 13, color = Color(0xFF963D23))
                    node.children.forEach { context.RenderNode(it) }
                }
        }
        return
    }
    when (name) {
        // The blocks of a whole answer (`AnswerBlocks.kt`, `AnswerTableCode.kt`).
        "lp.rich-text", "lp.list", "lp.list-item", "lp.blockquote" -> AnswerBlock(answerBlockComponents.getValue(name), node, semantics, context)
        "lp.table", "lp.code-block", "lp.math" -> AnswerTableCodeBlock(answerTableCodeComponents.getValue(name), node, semantics, context)
        "lp.download" -> DownloadButton(node, semantics, context)
        "lp.map" -> AnswerMap(node, semantics, context)
        "lp.aegis-block" -> {
            val fallbackText = (p["fallback"] as? JsonObject)?.text("text") ?: "Interactive block unavailable."
            val title = validDisplayText(p.text("title"), 120)
            val open = p.text("chrome") == "none"
            val streaming = node.answerStreaming() || context.answerStreaming
            val shape = RoundedCornerShape(8.dp)
            val renderer = context.aegisBlockRenderer
            val content: @Composable (Modifier, Boolean) -> Unit = { placement, decorate ->
                when {
                    streaming -> {
                        val decoration = if (decorate) {
                            Modifier.clip(shape).background(colors.mutedSurface).border(1.dp, colors.border, shape)
                                .padding(horizontal = 14.dp, vertical = 12.dp)
                        } else Modifier
                        Box(placement.fillMaxWidth().then(decoration)) {
                            LpText(fallbackText, sizeSp = 13, color = colors.secondaryText)
                        }
                    }
                    node.renderPath in context.admittedAegisBlockIds && renderer != null -> renderer(node, placement)
                    else -> LpRoleText(fallbackText, TypeRole.BodyMedium, 15, placement.fillMaxWidth(), colors.secondaryText)
                }
            }
            if (title == null && !open) {
                content(semantics, true)
            } else {
                Column(
                    semantics.fillMaxWidth().then(
                        if (!open) Modifier.border(1.dp, colors.border, shape).padding(12.dp) else Modifier
                    ),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (title != null) {
                        LpRoleText(title, TypeRole.TitleSmall, 15, Modifier.semantics { heading() }, colors.primaryText)
                    }
                    content(Modifier.fillMaxWidth(), false)
                }
            }
        }
        "lp.stack", "lp.action-row" -> if (name == "lp.stack" && context.tappableRow(node)) {
            val running = context.actionRunning(node)
            // R7: the row's own label would override its content as the button's name, so it is not applied.
            RowTapLayout(node, modifier.fillMaxWidth().rowTapDim(running).rowTapTarget(node, context), context, running) {
                Stack(node, Modifier, context, actionRow = false)
            }
        } else Stack(node, semantics, context, name == "lp.action-row")
        "lp.grid", "lp.layout-grid" -> Grid(node, semantics, context)
        "lp.flow" -> MasonryFlow(node, semantics, context, gap(p), when (p.string("minItemWidth")) { "compact" -> 80.dp; "wide" -> 240.dp; else -> 160.dp })
        "lp.card", "lp.ad-container" -> {
            val padding = when (p.string("padding")) { "compact" -> 12; "spacious" -> 22; else -> 16 }
            val style = staticCardStyle(p.string("tone"), colors, toneSurfaceFor(p.string("tone")))
            val variant = p.string("variant")
            val shape = RoundedCornerShape(tokenRadiusDp(p.string("radius"), 8.dp))
            val outline = if (variant == "flat") Color.Transparent else style.outline
            val tap = name == "lp.card" && context.tappableRow(node)
            val running = tap && context.actionRunning(node)
            val fillCell = LocalStaticFillCell.current
            // R7: a tappable card dims as a whole and is one button up to its rounded edge; its chevron sits
            // inside the card's padding. Its own label would override its content as the name, so it is not applied.
            Column((if (tap) modifier.rowTapDim(running) else semantics).fillMaxWidth()
                .then(if (fillCell) Modifier.fillMaxHeight() else Modifier)
                .then(if (variant == "elevated") Modifier.shadow(4.dp, shape) else Modifier)
                .clip(shape).accentTopStripe(style.hasAccentStripe, colors.accent)
                .background(style.background).border(1.dp, outline, shape).then(if (tap) Modifier.rowTapTarget(node, context) else Modifier)) {
                // CSS uses a 3px accent top border in place of the usual 1px border.
                // Keep the content baseline 2dp lower after drawing the stripe as an overlay.
                val inset = Modifier.padding(start = padding.dp, top = (padding + if (style.hasAccentStripe) 2 else 0).dp, end = padding.dp, bottom = padding.dp)
                @Composable fun body(modifier: Modifier) = Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (name == "lp.ad-container") LpText(p.text("disclosureLabel") ?: "Sponsored", sizeSp = 12, weight = FontWeight.Bold)
                    CompositionLocalProvider(LocalStaticFillCell provides false) {
                        node.children.forEach { key(it.id) { context.RenderNode(it, Modifier.fillMaxWidth()) } }
                    }
                }
                if (tap) RowTapLayout(node, inset, context, running) { body(Modifier.fillMaxWidth()) } else body(inset)
            }
        }
        // `StaticCarousel.kt`: one row that swipes sideways, as Web and SwiftUI draw it.
        "lp.pager" -> StaticCarousel(node, modifier, context)
        "lp.layout-page", "lp.layout-slot" -> {
            if (p.containsKey("childRects") || p.containsKey("pageFormatPreset"))
                context.report(PreviewDiagnostic("flow_layout", node.id, "Fixed print geometry is shown in reading order"))
            Column(semantics.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                node.children.forEach { child -> context.RenderNode(child, Modifier.fillMaxWidth()) }
            }
        }
        "lp.text", "lp.kicker", "lp.meta-row" -> {
            // A text holding a failed calculation says why, as Web's `text()` does.
            val locale = staticSurfaceLanguage(context.rendererHints)
            val value = p.calculatedText("text", locale) ?: p.calculatedText("value", locale) ?: p.text("label")
            if (value == null) MissingContent(node, semantics, context)
            else {
                val role = p.string("role")
                val heading = role in setOf("display", "headline", "title", "heading")
                // Web widget scale: display 24, caption and meta rows 13, kicker stays 12.
                val size = when {
                    role == "display" -> 24
                    role in setOf("title", "headline") -> 21
                    role == "heading" -> 18
                    role == "dek" -> 17
                    role == "caption" || name == "lp.meta-row" -> 13
                    name != "lp.text" -> 12
                    else -> 15
                }
                // Web: headings 500 in ink, body/dek 400 in ink-2, caption/meta 500 in muted, kicker 500 in accent
                // unless `default`; kicker and meta are uppercase.
                val weight = if (heading || role == "caption" || name != "lp.text") FontWeight.Medium else FontWeight.Normal
                val dark = LocalLittlePressDarkTheme.current
                val color = when {
                    name == "lp.kicker" -> if (p.string("tone") == "default") colors.secondaryText else colors.accent
                    name == "lp.text" -> when (val tone = p.string("tone")) {
                        "muted" -> colors.secondaryText
                        "accent" -> colors.accent
                        "info", "positive", "warning", "danger" -> staticToneTextColor(tone, dark)
                        else -> if (heading) colors.primaryText else colors.secondaryText
                    }
                    heading -> colors.primaryText
                    else -> colors.secondaryText
                }
                val textAlign = if (name == "lp.text") when (p.string("align")) {
                    "center" -> TextAlign.Center
                    "end" -> TextAlign.End
                    else -> null
                } else null
                val metaRow = name == "lp.meta-row"
                // Web reads the theme roles for heading, dek, body and kicker; display, title, caption
                // and meta rows are fixed in chat widgets and only grow with the text scale.
                val themeRole = when {
                    role == "heading" -> TypeRole.TitleSmall
                    role == "dek" -> TypeRole.BodyLarge
                    role == "caption" || metaRow || heading -> null
                    name != "lp.text" -> TypeRole.LabelSmall
                    else -> TypeRole.BodyMedium
                }
                Row(semantics, horizontalArrangement = Arrangement.spacedBy(if (metaRow) 7.dp else 6.dp),
                    verticalAlignment = if (metaRow) Alignment.Top else Alignment.CenterVertically) {
                    PropertyIcon(p, node.id, context)
                    val shown = if (name == "lp.text") value else value.uppercase()
                    val textModifier = (if (heading && !LocalStaticTappableRow.current) Modifier.semantics { heading() } else Modifier)
                        .then(if (metaRow || textAlign != null) Modifier.weight(1f) else Modifier)
                    if (themeRole == null) LpText(shown, modifier = textModifier, sizeSp = size, weight = weight, color = color, textAlign = textAlign)
                    else LpRoleText(shown, themeRole, size, textModifier, color, weight, textAlign = textAlign)
                }
            }
        }
        "lp.chip" -> {
            val tone = staticChipTone(p["tone"])
            val baseChip = chipColors(tone)
            val variant = p.string("variant")
            val chip = when (variant) {
                "solid" -> when (tone) {
                    "default" -> ChipColors(colors.actionText, colors.actionBackground, Color.Transparent)
                    "accent" -> ChipColors(appearanceOnAccent(), colors.accent, Color.Transparent)
                    else -> ChipColors(Color.White, baseChip.foreground, Color.Transparent)
                }
                "outline" -> ChipColors(baseChip.foreground, Color.Transparent, if (baseChip.border == Color.Transparent) baseChip.foreground else baseChip.border)
                else -> baseChip
            }
            val small = p.string("size") == "sm"
            // Web caps the radius at half a line of 12sp plus the 6dp of padding and border. A single
            // line is still a capsule because the shape clamps to half its height; a wrapped label
            // keeps 14dp ends instead of growing into a taller capsule.
            val pill = RoundedCornerShape(chipRadiusFor(14f, LocalLittlePressAppearance.current).dp)
            Row(semantics.clip(pill).background(chip.background).border(1.dp, chip.border, pill)
                .padding(horizontal = if (small) 7.dp else 9.dp, vertical = if (small) 3.dp else 5.dp),
                horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                // Drawn as PropertyIcon draws a `leadingIcon`, so the tone's own icon matches an author's.
                staticChipIcon(tone, p.text("leadingIcon"))?.let { StaticIcon(it, node.id, context, size = "sm", color = chip.foreground) }
                LpRoleText(p.text("label") ?: "Content unavailable", TypeRole.LabelSmall, if (small) 11 else 12, color = chip.foreground, weight = FontWeight.Medium)
            }
        }
        "lp.button" -> {
            val intent = p.string("intent")
            // Destructive (`danger`) buttons are outlined in the danger tone, never filled.
            val outlined = intent == "ghost" || intent == "danger"
            val background = if (outlined) Color.Transparent else if (intent == "accent") colors.accent else colors.actionBackground
            // Web: `.lp-btn` is `--bg` on `--ink`; `.lp-btn.accent` is `--accent-ink` (the theme's `onAccent`) on `--accent`.
            val foreground = when (intent) {
                "ghost" -> colors.primaryText
                "danger" -> staticToneTextColor("danger", LocalLittlePressDarkTheme.current)
                "accent" -> appearanceOnAccent()
                else -> colors.actionText
            }
            val outline = when (intent) { "ghost" -> colors.border; "danger" -> Color(0xFFDF9A94); else -> background }
            val ghost = outlined
            val disabled = p.flag("disabled")
            val streaming = context.answerStreaming
            val enabled = context.interactive && !disabled && !streaming && context.actionAvailable(node) && !context.actionBlocked(node)
            val size = p.string("size")
            val minHeight = when (size) { "sm" -> 36.dp; "lg" -> 48.dp; else -> StaticControlMetrics.minHeight }
            val hPad = when (size) { "sm" -> 12.dp; "lg" -> 20.dp; else -> if (ghost) 16.dp else 17.dp }
            val vPad = when (size) { "sm" -> 7.dp; "lg" -> 13.dp; else -> if (ghost) 10.dp else 11.dp }
            val fontSize = when (size) { "sm" -> 13; "lg" -> 15; else -> 14 }
            val fullWidth = p.flag("fullWidth")
            val visibleLabel = p.text("label") ?: "Action unavailable"
            // R6: inside a composed row, `accessibility.description` is read after the name, e.g. "View, Hanami Machiya Inn".
            val description = if (node.composedRow) (p["accessibility"] as? JsonObject)?.text("description")?.takeIf { it.isNotBlank() } else null
            Row((if (description == null) semantics else modifier)
                .then(if (fullWidth) Modifier.fillMaxWidth() else Modifier)
                .hostDisabledAlpha(context.interactive, disabled || streaming)
                .defaultMinSize(minHeight = minHeight).clip(RoundedCornerShape(StaticControlMetrics.radius)).background(background)
                .border(1.dp, outline, RoundedCornerShape(StaticControlMetrics.radius))
                .then(if (context.interactive) Modifier.clickable(enabled = enabled, role = Role.Button) {
                    context.dispatchAction(node)
                } else Modifier)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    if (description != null) contentDescription = "${label ?: visibleLabel}, $description"
                    if (!enabled) disabled()
                    if (!context.interactive) stateDescription = "Read only preview"
                }
                .padding(horizontal = hPad, vertical = vPad),
                horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
                PropertyIcon(p, node.id, context, foreground)
                LpRoleText(visibleLabel, TypeRole.LabelLarge, fontSize, Modifier.weight(1f, fill = false), foreground, FontWeight.Medium)
                PropertyIcon(p, node.id, context, foreground, "trailingIcon")
            }
        }
        "lp.divider" -> if (context.rendererHints.string("sectionDividers") != "none") {
            val strong = p.string("emphasis") == "strong" || context.rendererHints.string("sectionDividers") == "strong"
            val spacing = when (p.string("spacing")) { "sm" -> 4.dp; "md" -> 12.dp; "lg" -> 20.dp; else -> 0.dp }
            Box(semantics.fillMaxWidth().padding(vertical = spacing).height(if (strong) 2.dp else 1.dp).background(if (strong) colors.primaryText else colors.border))
        }
        // Inside a tappable row (R7) the stat is part of the row's one button, not a node of its own.
        "lp.stat" -> {
            val statSemantics = if (LocalStaticTappableRow.current) semantics else semantics.semantics(mergeDescendants = true) {}
            if (LocalStaticTitleRowStat.current == node.id) TitleRowStat(node, statSemantics)
            else Column(statSemantics, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                // A failed calculation keeps the amount's place with a neutral mark, named "unavailable";
                // the field it depends on, or the summary below the surface, says why.
                if (staticStatFailure(node) != null) {
                    val unavailable = staticFieldCopy(staticSurfaceLanguage(context.rendererHints)).unavailable
                    LpRoleText(statValue(node), TypeRole.BodyMedium, 15, Modifier.clearAndSetSemantics { contentDescription = unavailable },
                        colors.primaryText)
                } else LpStatValue(statValue(node))
                (p.text("label") ?: p.text("caption"))?.let {
                    LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
                }
            }
        }
        "lp.list-row" -> {
            val actionable = context.actionAvailable(node)
            // While the row's action runs, the row dims and its chevron turns into a spinner, as on Web.
            // Only while it is under way: a blocked row that has finished keeps its disabled look.
            val running = actionable && context.actionRunning(node)
            val value = p.text("value")
            Row(semantics.fillMaxWidth().alpha(if (running) 0.6f else 1f).defaultMinSize(minHeight = 52.dp).then(
                if (context.interactive && actionable) Modifier.clickable(enabled = !context.answerStreaming && !context.actionBlocked(node), role = Role.Button) {
                    context.dispatchAction(node)
                } else Modifier,
            ).semantics(mergeDescendants = actionable) {}.padding(vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                PropertyIcon(p, node.id, context)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    LpRoleText(p.text("title") ?: p.text("label") ?: "Content unavailable", TypeRole.BodyMedium, 15, color = colors.secondaryText)
                    (p.text("subtitle") ?: p.text("detail") ?: p.text("meta"))?.let { LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText) }
                    if (value != null && !actionable) LpText(value.uppercase(), sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
                }
                if (value != null && actionable) LpText(value.uppercase(), sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
                // A row that does something says so at its end, as Web and SwiftUI draw it.
                if (running) CircularProgressIndicator(Modifier.size(16.dp), color = colors.secondaryText, strokeWidth = 2.dp)
                else if (actionable) StaticIcon("chevron-right", node.id, context, size = "sm", decorative = true)
            }
        }
        "lp.progress" -> Progress(node, semantics)
        "lp.input-field" -> InputField(node, semantics, context)
        "lp.select" -> Select(node, semantics, context)
        "lp.checkbox" -> CheckboxControl(node, semantics, context)
        "lp.choice-group" -> ChoiceGroup(node, semantics, context)
        "lp.slider" -> SliderControl(node, semantics, context)
        "lp.form" -> Form(node, semantics, context)
        "lp.tabs" -> Tabs(node, semantics, context)
        "lp.popover" -> Popover(node, semantics, context)
        "lp.async-state" -> {
            val state = p.text("state") ?: "loading"
            Column(semantics.fillMaxWidth().semantics { stateDescription = state }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    StaticIcon(if (state == "error") "triangle-alert" else if (state == "success") "circle-check" else "clock", node.id, context)
                    // Web draws this title with the `title` role and the detail with `body`.
                    LpText(p.text("title") ?: when (state) { "loading" -> "Loading"; "empty" -> "No results"; "success" -> "Ready"; else -> "Content unavailable" },
                        sizeSp = 21, weight = FontWeight.Medium)
                }
                p.text("detail")?.let { LpRoleText(it, TypeRole.BodyMedium, 15, color = colors.secondaryText) }
                if (state == "loading") Box(Modifier.fillMaxWidth().height(4.dp).background(colors.border))
            }
        }
        "lp.icon" -> StaticIcon(p.text("name"), node.id, context, semantics, p.text("label"), p.string("size"), staticIconToneColor(staticIconTone(p["tone"]), colors, LocalLittlePressDarkTheme.current),
            if (p.containsKey("decorative")) p.flag("decorative") else p.text("label") == null)
        "lp.image", "lp.media-frame", "lp.avatar" -> Media(node, semantics, context, name)
        "lp.chart-elements" -> Column(semantics.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            (p.text("summary") ?: p.text("takeaway"))?.let {
                LpRoleText(it, TypeRole.BodyMedium, 15, color = colors.secondaryText)
            }
            p.records("values").forEach { row ->
                LpRoleText("${row.text("label") ?: row.text("name").orEmpty()}: ${row.text("value").orEmpty()}", TypeRole.BodyMedium, 15)
            }
        }
    }
}

private fun gap(p: JsonObject) = when (p.string("gap")) { "none" -> 0; "xs" -> 6; "sm" -> 10; "lg" -> 24; else -> 16 }.dp

private fun tokenRadiusDp(radius: String?, defaultDp: Dp): Dp = when (radius) {
    "none" -> 0.dp
    "sm" -> 6.dp
    "md" -> 8.dp
    "lg" -> 12.dp
    "full" -> 999.dp
    else -> defaultDp
}

@Composable
private fun Modifier.stackContainerDecoration(p: JsonObject): Modifier {
    val colors = LocalLittlePressColors.current
    val bg = when (p.string("background")) {
        "surface" -> colors.surface
        "muted" -> colors.mutedSurface
        "accent" -> appearanceAccentContainer()
        "info", "positive", "warning", "danger" -> toneSurfaceFor(p.string("background"))?.background
        else -> null
    }
    val borderSpec = when (p.string("border")) {
        "subtle" -> 1.dp to colors.border
        "strong" -> 1.5.dp to colors.primaryText
        else -> null
    }
    val pad = when (p.string("padding")) {
        "sm" -> 8.dp
        "md" -> 12.dp
        "lg" -> 16.dp
        else -> 0.dp
    }
    val radius = tokenRadiusDp(p.string("radius"), 0.dp)
    if (bg == null && borderSpec == null && pad == 0.dp && radius == 0.dp) return this
    val shape = RoundedCornerShape(radius)
    var m = if (radius > 0.dp) this.clip(shape) else this
    if (bg != null) m = m.background(bg, shape)
    if (borderSpec != null) m = m.border(borderSpec.first, borderSpec.second, shape)
    if (pad > 0.dp) m = m.padding(pad)
    return m
}

internal data class StaticCardStyle(
    val background: Color,
    val outline: Color,
    val hasAccentStripe: Boolean,
)

/**
 * A status surface ([staticToneSurface]) for `info`, `positive`, `warning` or `danger`, from the Host
 * appearance's status colour, or the neutral theme's without one; null for any other value.
 */
@Composable
internal fun toneSurfaceFor(tone: String?): StaticToneSurface? {
    if (tone == null || tone !in staticToneSurfaceTones) return null
    val base = LocalLittlePressAppearance.current?.color?.get(tone)?.let(::hexColor) ?: staticToneBase(tone, LocalLittlePressDarkTheme.current)
    return staticToneSurface(base, LocalLittlePressColors.current.surface)
}

/** Matches the neutral Web card treatment without relying on remote colors; [toned] draws a status tone. */
internal fun staticCardStyle(tone: String?, colors: ai.littlepress.sdk.compose.LittlePressColors, toned: StaticToneSurface? = null): StaticCardStyle = when (tone) {
    "info", "positive", "warning", "danger" -> if (toned != null) StaticCardStyle(toned.background, toned.border, hasAccentStripe = false)
        else StaticCardStyle(colors.surface, colors.border, hasAccentStripe = false)
    "accent" -> StaticCardStyle(colors.surface, colors.border, hasAccentStripe = true)
    "tonal" -> StaticCardStyle(colors.mutedSurface, Color.Transparent, hasAccentStripe = false)
    else -> StaticCardStyle(colors.surface, colors.border, hasAccentStripe = false)
}

private fun Modifier.accentTopStripe(enabled: Boolean, color: Color): Modifier = if (!enabled) this else drawWithContent {
    drawContent()
    drawRect(color = color, size = size.copy(height = 3.dp.toPx()))
}

private class ChipColors(val foreground: Color, val background: Color, val border: Color)

/** Web `.lp-pill` / `.lp-chip.<tone>` tokens from the neutral pack, for a tone from [staticChipTone]. */
@Composable
private fun chipColors(tone: String): ChipColors {
    val colors = LocalLittlePressColors.current
    return when (tone) {
        "accent" -> ChipColors(colors.accent, appearanceAccentContainer(), Color.Transparent)
        "info" -> ChipColors(Color(0xFF174A91), Color(0xFFEAF1FC), Color(0xFF9CB9E5))
        "positive" -> ChipColors(Color(0xFF175B37), Color(0xFFE9F5EE), Color(0xFF91C7A6))
        "warning" -> ChipColors(Color(0xFF754006), Color(0xFFFFF3DF), Color(0xFFD8AA68))
        "danger" -> ChipColors(Color(0xFF8F1B13), Color(0xFFFFF0EE), Color(0xFFDF9A94))
        else -> ChipColors(colors.secondaryText, Color.Transparent, colors.border)
    }
}

/** The value and its unit, with the space [staticStatUnitSeparator] puts between them ("148 USD", "45%"). */
private fun statValue(node: StaticNode): String {
    if (staticStatFailure(node) != null) return "—"
    val value = node.props.text("value")
    val unit = node.props.text("unit")
    return (if (value != null && unit != null) value + staticStatUnitSeparator(unit) + unit else value ?: unit.orEmpty())
        .ifEmpty { "Content unavailable" }
}

/** Web switches to the large-text layout (`data-text-scale="large"`) from this text scale. */
private const val LARGE_TEXT_SCALE = 1.5

/** Whether text is drawn large: the Host's text scale times the system font size `sp` applies. */
internal fun isLargeText(hostScale: Double, fontScale: Float): Boolean = hostScale * fontScale >= LARGE_TEXT_SCALE

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Stack(node: StaticNode, modifier: Modifier, context: StaticRenderContext, actionRow: Boolean) {
    val p = node.props
    val containerModifier = modifier.stackContainerDecoration(p)
    val horizontal = actionRow || p.string("axis") == "horizontal"
    if (!horizontal) {
        val align = when (p.string("align")) { "center" -> Alignment.CenterHorizontally; "end" -> Alignment.End; else -> Alignment.Start }
        // Remove unavailable suggestions before giving each child its layout slot and gap.
        val children = node.children.filterNot(context::hidesOptionalHostButton)
        val visibleStack = if (children.size == node.children.size) node else node.copy(children = children)
        val dividers = context.rendererHints.string("itemDividers")
        // R4: composed stack rows get a full-width rule centred in the gap, drawn over the layout
        // so the rows keep their positions; list rows keep their own divider below.
        val rowRule = StaticComposedRows.dividesRows(visibleStack, dividers)
        val ruleColor = LocalLittlePressColors.current.border
        Column(containerModifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap(p)), horizontalAlignment = align) {
            children.forEachIndexed { index, child -> key(child.id) {
                val childName = canonicalStaticName(child.component)
                val listRow = childName == "lp.list-row"
                val separator = listRow && index < children.lastIndex && dividers != "none"
                // Web insets the divider by the 24px icon slot + 12px gap when the row has a leading icon.
                val inset = if (dividers != "full" && child.props.containsKey("leadingIcon")) 36.dp else 0.dp
                val stretch = p.string("align") == "stretch" && childName != "lp.chip"
                // A heading that opens a new section sits further from the content above it.
                val sectionLead = StaticSectionRhythm.extraSpaceAboveDp(visibleStack, index, sectionGapFor(StaticSectionRhythm.SECTION_GAP_DP, LocalLittlePressAppearance.current)).dp
                val rule = rowRule && index < children.lastIndex
                Column((if (stretch || listRow || rowRule) Modifier.fillMaxWidth() else Modifier).padding(top = sectionLead)
                    .then(if (rule) Modifier.drawWithContent {
                        drawContent()
                        val line = 1.dp.toPx()
                        drawRect(ruleColor, topLeft = Offset(0f, size.height + (gap(p).toPx() - line) / 2f), size = Size(size.width, line))
                    } else Modifier)) {
                    context.RenderNode(child, if (stretch) Modifier.fillMaxWidth() else Modifier)
                    if (separator) Box(Modifier.fillMaxWidth().padding(start = inset).height(1.dp).background(LocalLittlePressColors.current.border))
                }
            } }
        }
        return
    }
    if (LocalStaticNarrowWidget.current && StaticButtonRows.isButtonRow(node)) {
        Column(containerModifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap(p))) {
            node.children.filterNot(::isHiddenNode).forEach { key(it.id) { context.RenderNode(it, Modifier.fillMaxWidth()) } }
        }
        return
    }
    CompositionLocalProvider(LocalStaticNarrowWidget provides false) { HorizontalStack(node, containerModifier, context, actionRow) }
}

@Composable
private fun HorizontalStack(node: StaticNode, containerModifier: Modifier, context: StaticRenderContext, actionRow: Boolean) {
    val p = node.props
    val justify = if (actionRow) "end" else p.string("justify")
    val arrangement = when (justify) {
        "between" -> Arrangement.SpaceBetween
        "around" -> Arrangement.SpaceAround
        "evenly" -> Arrangement.SpaceEvenly
        "end" -> Arrangement.spacedBy(gap(p), Alignment.End)
        "center" -> Arrangement.spacedBy(gap(p), Alignment.CenterHorizontally)
        else -> Arrangement.spacedBy(gap(p))
    }
    val compact = setOf("lp.button", "lp.chip", "lp.icon")
    val onlyCompact = node.children.all { canonicalStaticName(it.component) in compact }
    // Web `data-text-scale="large"` (text scale 1.5 and up): a horizontal stack wraps instead of squeezing.
    // The text as drawn counts: the Host's scale times the system font size, which `sp` applies to the
    // text itself (Android reports the system size there, not in the appearance's text scale).
    val largeText = isLargeText(LocalLittlePressAppearance.current?.textScale ?: 1.0, LocalDensity.current.fontScale)
    if (p.flag("wrap") || StaticComposedRows.flowsAsText(node) || (largeText && !StaticComposedRows.distributesWidth(node))) {
        WrappingRow(node, containerModifier, context)
    } else if (StaticComposedRows.distributesWidth(node)) {
        ComposedRow(node, containerModifier, context)
    } else {
        // R3: inside a composed row the stat fallback below never turns a row into a column.
        val composed = StaticComposedRows.isHorizontalStack(node)
        BoxWithConstraints(containerModifier.fillMaxWidth()) {
            val availableWidth = maxWidth
            if (actionRow && availableWidth <= 340.dp) {
                // Web `@container (max-width: 340px)`: action-row buttons stretch to full width.
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap(p))) {
                    node.children.forEach { key(it.id) { context.RenderNode(it, Modifier.fillMaxWidth()) } }
                }
                return@BoxWithConstraints
            }
            val tail = node.children.size == 2 && canonicalStaticName(node.children.last().component) in compact
            val statMinimum = node.children.filter { canonicalStaticName(it.component) == "lp.stat" }
                .map { statValueMinWidth(statValue(it)) }.maxOrNull()
            if (!composed && statMinimum != null && statMinimum * node.children.size + gap(p) * (node.children.size - 1).coerceAtLeast(0) > maxWidth) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap(p))) {
                    node.children.forEach { context.RenderNode(it, Modifier.fillMaxWidth()) }
                }
            } else Row(Modifier.fillMaxWidth(), horizontalArrangement = arrangement,
                verticalAlignment = when (p.string("align")) { "center" -> Alignment.CenterVertically; "end" -> Alignment.Bottom; else -> Alignment.Top }) {
                node.children.forEachIndexed { index, child ->
                    // Text that fills its share would hide where the row pushes it: it keeps its own width instead.
                    val hug = if (canonicalStaticName(child.component) in setOf("lp.rich-text", "lp.text")) Modifier.width(IntrinsicSize.Max) else Modifier
                    val childModifier = when {
                        // space-between keeps intrinsic widths; only the text side may shrink.
                        justify == "between" -> if (canonicalStaticName(child.component) in compact) Modifier else Modifier.weight(1f, fill = false).then(hug)
                        onlyCompact -> Modifier.widthIn(max = availableWidth / node.children.size.coerceAtLeast(1))
                        // Web pushes a row's own-width children to its end or centre; so does Compose.
                        justify == "end" || justify == "center" ->
                            if (canonicalStaticName(child.component) in compact) Modifier else Modifier.weight(1f, fill = false).then(hug)
                        tail && index == 1 -> Modifier.widthIn(max = availableWidth * 0.42f)
                        else -> Modifier.weight(1f)
                    }
                    key(child.id) { context.RenderRowChild(node, child, childModifier) }
                }
            }
        }
    }
}

/** R7: a running row (its action sent and not settled, or being checked) is drawn at reduced opacity. */
private fun Modifier.rowTapDim(running: Boolean): Modifier = if (running) alpha(StaticComposedRows.runningAlpha) else this

/**
 * R7: the whole row is one control. `clickable` merges every descendant into one node with the button
 * role and a click action, named by the row's own content in reading order; nothing overrides that name.
 * While the action is blocked (running, failed and not retryable, or unknown) the row is disabled.
 */
private fun Modifier.rowTapTarget(node: StaticNode, context: StaticRenderContext): Modifier =
    clickable(enabled = !context.actionBlocked(node), role = Role.Button) { context.dispatchAction(node) }

/**
 * R7: the row's content, then a muted chevron vertically centred at its trailing edge, or a small
 * spinner in the same place while the action runs. Spaced like the trailing end of a tappable list row.
 */
@Composable
private fun RowTapLayout(node: StaticNode, modifier: Modifier, context: StaticRenderContext, running: Boolean, content: @Composable () -> Unit) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(StaticComposedRows.tapMarkGap), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { CompositionLocalProvider(LocalStaticTappableRow provides true, content = content) }
        if (running) CircularProgressIndicator(Modifier.size(StaticComposedRows.tapMarkSize), color = LocalLittlePressColors.current.secondaryText, strokeWidth = 2.dp)
        else StaticIcon("chevron-right", node.id, context, Modifier, size = "sm", decorative = true)
    }
}

/** Draws a row child, as a thumbnail (R1) or a compact title-row stat (R8) when the composed-row rules say so. */
@Composable
private fun StaticRenderContext.RenderRowChild(row: StaticNode, child: StaticNode, modifier: Modifier) {
    if (StaticComposedRows.isThumbnail(row, child)) {
        CompositionLocalProvider(LocalStaticThumbnail provides child.id) { RenderNode(child, modifier) }
    } else if (StaticComposedRows.isTitleRowStat(row, child)) {
        CompositionLocalProvider(LocalStaticTitleRowStat provides child.id) { RenderNode(child, modifier) }
    } else RenderNode(child, modifier)
}

/**
 * R8: a stat beside the item's title, on one line: the value at the title's typography (the `heading` text
 * role), the unit after it at body size ([statValue] puts the space between them), then the label as today's
 * caption, all on one baseline.
 * Nothing is cut or ellipsized: when the line is too narrow the label moves to the next line, and when the
 * value and unit alone are too wide they wrap at the space between them. The stat's text and reading order
 * are today's ("148 USD", then "Nightly"): only the drawing changes.
 */
@Composable
private fun TitleRowStat(node: StaticNode, modifier: Modifier) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    // Today's text, with the unit and the space before it (the part after the value) at body size.
    val amount = statValue(node)
    val unitStart = if (p.text("unit").isNullOrEmpty()) amount.length else p.text("value")?.length ?: 0
    val text = buildAnnotatedString {
        append(amount)
        addStyle(SpanStyle(fontSize = appearanceSp(15), fontWeight = FontWeight.Normal), unitStart, amount.length)
    }
    Layout(content = {
        // The `heading` role of `lp.text` (18sp at weight 500 in the primary colour, line height 1.34), so a value
        // beside the title sits on the title's baseline.
        Text(text, color = colors.primaryText, fontSize = appearanceSp(18), fontWeight = FontWeight.Medium, lineHeight = (appearanceSp(18).value * 1.34f).sp)
        (p.text("label") ?: p.text("caption"))?.let {
            LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
        }
    }, modifier = modifier, measurePolicy = TitleRowStatPolicy)
}

/**
 * R8: the value and unit (the first child), then the label (the second, if any) on the same baseline when the
 * line has room for both at their natural width, else on the next line. Like CSS `flex-wrap` with no row gap.
 */
private object TitleRowStatPolicy : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val gap = StaticComposedRows.titleRowStatLabelGap.roundToPx()
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else maxIntrinsicWidth(measurables, Constraints.Infinity)
        val amount = measurables[0].measure(Constraints(maxWidth = width, maxHeight = constraints.maxHeight))
        val label = measurables.getOrNull(1)
            ?: return layout(constraints.constrainWidth(amount.width), constraints.constrainHeight(amount.height)) { amount.placeRelative(0, 0) }
        val natural = label.maxIntrinsicWidth(Constraints.Infinity)
        val beside = amount.width + gap + natural <= width
        // The label is never stretched: at most its natural width, less when it has to wrap on its own line.
        val caption = label.measure(Constraints(maxWidth = minOf(natural, width), maxHeight = constraints.maxHeight))
        if (!beside) {
            return layout(constraints.constrainWidth(maxOf(amount.width, caption.width)), constraints.constrainHeight(amount.height + caption.height)) {
                amount.placeRelative(0, 0)
                caption.placeRelative(0, amount.height)
            }
        }
        // Text always reports its first baseline; top-align if a part ever does not.
        val amountBaseline = amount[FirstBaseline].takeIf { it != AlignmentLine.Unspecified } ?: 0
        val captionBaseline = caption[FirstBaseline].takeIf { it != AlignmentLine.Unspecified } ?: 0
        val baseline = maxOf(amountBaseline, captionBaseline)
        val amountTop = baseline - amountBaseline
        val captionTop = baseline - captionBaseline
        val height = maxOf(amountTop + amount.height, captionTop + caption.height)
        return layout(constraints.constrainWidth(amount.width + gap + caption.width), constraints.constrainHeight(height)) {
            amount.placeRelative(0, amountTop)
            caption.placeRelative(amount.width + gap, captionTop)
        }
    }

    /** The widest part at its narrowest: a row around it wraps before any word is cut. */
    override fun IntrinsicMeasureScope.minIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.maxOfOrNull { it.minIntrinsicWidth(height) } ?: 0

    /** Everything on one line. */
    override fun IntrinsicMeasureScope.maxIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.sumOf { it.maxIntrinsicWidth(height) } + StaticComposedRows.titleRowStatLabelGap.roundToPx() * (measurables.size - 1)

    override fun IntrinsicMeasureScope.minIntrinsicHeight(measurables: List<IntrinsicMeasurable>, width: Int): Int = height(measurables, width)

    override fun IntrinsicMeasureScope.maxIntrinsicHeight(measurables: List<IntrinsicMeasurable>, width: Int): Int = height(measurables, width)

    private fun IntrinsicMeasureScope.height(measurables: List<IntrinsicMeasurable>, width: Int): Int {
        val amount = measurables[0]
        val label = measurables.getOrNull(1) ?: return amount.minIntrinsicHeight(width)
        val gap = StaticComposedRows.titleRowStatLabelGap.roundToPx()
        val amountWidth = minOf(amount.maxIntrinsicWidth(Constraints.Infinity), width)
        val natural = label.maxIntrinsicWidth(Constraints.Infinity)
        return if (amountWidth + gap + natural <= width) maxOf(amount.minIntrinsicHeight(amountWidth), label.minIntrinsicHeight(natural))
            else amount.minIntrinsicHeight(width) + label.minIntrinsicHeight(minOf(natural, width))
    }
}

/**
 * R2/R3: a horizontal row inside a composed row. Fixed children (chips, stats, icons, avatars,
 * thumbnails, buttons, ...) keep their natural width; flexible children (stacks, text, meta rows,
 * kickers, progress) share what is left equally, so their text wraps instead of pushing a fixed
 * child off the row. A flexible child never becomes narrower than its longest word: when the fixed
 * children and each flexible child's longest word do not fit on one line, the row wraps like CSS
 * flex-wrap and the children that no longer fit move to the next line ([ComposedRowPolicy]).
 * Nothing switches to a column at any width, so every row of one list keeps one layout. Flexible
 * children fill their line, so `justify` only places a line that holds fixed children alone.
 */
@Composable
private fun ComposedRow(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val flexible = node.children.map(StaticComposedRows::isFlexible)
    val policy = remember(flexible, p.string("gap"), p.string("align"), p.string("justify")) {
        ComposedRowPolicy(flexible, gap(p), p.string("align"), p.string("justify"))
    }
    Layout(content = {
        node.children.forEach { child -> key(child.id) { context.RenderRowChild(node, child, Modifier) } }
    }, modifier = modifier.fillMaxWidth(), measurePolicy = policy)
}

/** Intrinsic-unaware subcompositions (BoxWithConstraints, grids) cannot report a width; null then. */
private fun IntrinsicMeasurable.widthOrNull(min: Boolean, height: Int = Constraints.Infinity): Int? =
    runCatching { if (min) minIntrinsicWidth(height) else maxIntrinsicWidth(height) }.getOrNull()

/**
 * Splits [total] between parts with these minimum widths: equal shares (the first parts take the
 * leftover pixels), except that a part whose minimum is larger keeps its minimum and the others share
 * the rest, as CSS flex does with `flex: 1 1 0; min-width: min-content`.
 */
internal fun shareWithMinimums(total: Int, minimums: List<Int>): List<Int> {
    val result = IntArray(minimums.size)
    val open = minimums.indices.toMutableList()
    var left = total.coerceAtLeast(0)
    while (open.isNotEmpty()) {
        val share = left / open.size
        val frozen = open.filter { minimums[it] > share }
        if (frozen.isEmpty()) break
        frozen.forEach { result[it] = minimums[it]; left = (left - minimums[it]).coerceAtLeast(0) }
        open -= frozen.toSet()
    }
    if (open.isNotEmpty()) {
        val share = left / open.size
        var extra = left - share * open.size
        open.forEach { result[it] = share + if (extra > 0) 1.also { extra-- } else 0 }
    }
    return result.toList()
}

/**
 * The R2 layout. Each child's narrowest width on a line is its natural width when fixed and its longest
 * word (min-content width) when flexible. Children are put on lines in order, a new line starting when the
 * next child does not fit; on each line fixed children keep their width and flexible ones share the rest
 * ([shareWithMinimums]). When everything fits on one line this is the equal split it always was.
 */
private class ComposedRowPolicy(
    private val flexible: List<Boolean>,
    private val gap: Dp,
    private val align: String?,
    private val justify: String?,
) : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val spacing = gap.roundToPx()
        val count = measurables.size
        val bounded = constraints.hasBoundedWidth
        // Natural widths of fixed children (and, to size an unbounded row, of every child).
        val natural = measurables.mapIndexed { index, child -> if (!bounded || !flexible[index]) child.widthOrNull(min = false) else null }
        val width = if (bounded) constraints.maxWidth else natural.sumOf { it ?: 0 } + spacing * (count - 1).coerceAtLeast(0)
        val basis = IntArray(count) { index ->
            val wanted = if (flexible[index]) measurables[index].widthOrNull(min = true) ?: 0 else natural[index] ?: 0
            wanted.coerceIn(0, width)
        }
        val lines = mutableListOf<MutableList<Int>>()
        var used = 0
        for (index in 0 until count) {
            if (lines.isEmpty() || used + spacing + basis[index] > width) { lines += mutableListOf<Int>(); used = 0 } else used += spacing
            lines.last() += index
            used += basis[index]
        }
        val placeables = arrayOfNulls<Placeable>(count)
        lines.forEach { line ->
            var remaining = (width - spacing * (line.size - 1)).coerceAtLeast(0)
            line.filter { !flexible[it] }.forEach { index ->
                // A fixed child that cannot report its width takes what is left on its line.
                val fixed = if (natural[index] == null) remaining else basis[index].coerceAtMost(remaining)
                placeables[index] = measurables[index].measure(Constraints(maxWidth = fixed, maxHeight = constraints.maxHeight))
                    .also { remaining -= it.width }
            }
            val shared = line.filter { flexible[it] }
            shareWithMinimums(remaining, shared.map { basis[it] }).forEachIndexed { slot, size ->
                placeables[shared[slot]] = measurables[shared[slot]].measure(Constraints(minWidth = size, maxWidth = size, maxHeight = constraints.maxHeight))
            }
        }
        val heights = lines.map { line -> line.maxOf { placeables[it]!!.height } }
        return layout(width, constraints.constrainHeight(heights.sum() + spacing * (lines.size - 1).coerceAtLeast(0))) {
            var y = 0
            lines.forEachIndexed { lineIndex, line ->
                val free = (width - line.sumOf { placeables[it]!!.width } - spacing * (line.size - 1)).coerceAtLeast(0)
                val full = line.any { flexible[it] }
                var x = if (full) 0 else when (justify) { "end" -> free; "center" -> free / 2; else -> 0 }
                val lineGap = if (!full && justify == "between" && line.size > 1) spacing + free / (line.size - 1) else spacing
                line.forEach { index ->
                    val placeable = placeables[index]!!
                    val offset = when (align) { "center" -> (heights[lineIndex] - placeable.height) / 2; "end" -> heights[lineIndex] - placeable.height; else -> 0 }
                    placeable.placeRelative(x, y + offset)
                    x += placeable.width + lineGap
                }
                y += heights[lineIndex] + spacing
            }
        }
    }

    /** The widest single child at its narrowest: the row wraps before anything gets narrower. */
    override fun IntrinsicMeasureScope.minIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.withIndex().maxOfOrNull { (index, child) -> child.widthOrNull(min = flexible[index], height) ?: 0 } ?: 0

    override fun IntrinsicMeasureScope.maxIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.sumOf { it.widthOrNull(min = false, height) ?: 0 } + gap.roundToPx() * (measurables.size - 1).coerceAtLeast(0)
}

@Composable
private fun WrappingRow(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    // CSS flex-wrap uses each child's preferred width, not a forced equal share.
    // Intrinsic-unaware subcompositions (such as nested grids) safely take one row.
    val content = @Composable { node.children.forEach { key(it.id) { Box { context.RenderRowChild(node, it, Modifier) } } } }
    if (node.composedRow) {
        // In a composed row the text column around this row must know its narrowest width (its longest
        // word), so the row reports real intrinsic widths. Elsewhere it keeps the behaviour it always had.
        val policy = remember(node.props) { ComposedWrappingRowPolicy(node.props) }
        Layout(content = content, modifier = modifier.fillMaxWidth(), measurePolicy = policy)
    } else Layout(content = content, modifier = modifier.fillMaxWidth()) { measurables, constraints ->
        measureWrappingRow(node.props, measurables, constraints, constraints.maxWidth)
    }
}

private class ComposedWrappingRowPolicy(private val props: JsonObject) : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth
            else measurables.sumOf { it.widthOrNull(min = false) ?: 0 } + gap(props).roundToPx() * (measurables.size - 1).coerceAtLeast(0)
        return measureWrappingRow(props, measurables, constraints, width)
    }

    /** The widest child at its narrowest: the children wrap onto new lines before any word is cut. */
    override fun IntrinsicMeasureScope.minIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.maxOfOrNull { it.widthOrNull(min = true, height) ?: 0 } ?: 0

    override fun IntrinsicMeasureScope.maxIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int =
        measurables.sumOf { it.widthOrNull(min = false, height) ?: 0 } + gap(props).roundToPx() * (measurables.size - 1).coerceAtLeast(0)
}

private fun MeasureScope.measureWrappingRow(props: JsonObject, measurables: List<Measurable>, constraints: Constraints, width: Int): MeasureResult {
    val spacing = gap(props).roundToPx()
    val children = measurables.map { measurable ->
        val preferred = runCatching { measurable.maxIntrinsicWidth(Constraints.Infinity) }.getOrDefault(width).coerceIn(1, width.coerceAtLeast(1))
        measurable.measure(Constraints(maxWidth = preferred, maxHeight = constraints.maxHeight))
    }
    val lines = mutableListOf<MutableList<Int>>()
    var used = 0
    children.forEachIndexed { index, child ->
        if (lines.isEmpty() || (used > 0 && used + spacing + child.width > width)) { lines += mutableListOf<Int>(); used = 0 }
        if (used > 0) used += spacing
        lines.last() += index
        used += child.width
    }
    val heights = lines.map { line -> line.maxOf { children[it].height } }
    return layout(width, constraints.constrainHeight(heights.sum() + spacing * (lines.size - 1).coerceAtLeast(0))) {
        var y = 0
        lines.forEachIndexed { lineIndex, line ->
            val contentWidth = line.sumOf { children[it].width }
            val remaining = (width - contentWidth - spacing * (line.size - 1)).coerceAtLeast(0)
            val justify = props.string("justify")
            var x = when (justify) { "end" -> remaining; "center" -> remaining / 2; else -> 0 }
            val lineGap = if (justify == "between" && line.size > 1) spacing + remaining / (line.size - 1) else spacing
            line.forEach { index ->
                val child = children[index]
                val offsetY = when (props.string("align")) { "center" -> (heights[lineIndex] - child.height) / 2; "end" -> heights[lineIndex] - child.height; else -> 0 }
                child.placeRelative(x, y + offsetY)
                x += child.width + lineGap
            }
            y += heights[lineIndex] + spacing
        }
    }
}

@Composable
private fun Grid(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val minimum = node.props.number("minItemWidth")?.toFloat()?.coerceIn(60f, 800f) ?: when (node.props.string("minItemWidth")) { "compact" -> 80f; "wide" -> 240f; else -> 160f }
    val statMinimum = node.children.filter { canonicalStaticName(it.component) == "lp.stat" }
        .map { statValueMinWidth(statValue(it)).value }.maxOrNull() ?: 0f
    if (canonicalStaticName(node.component) == "lp.grid") {
        FoundationGrid(node, modifier, context, gap(node.props), maxOf(minimum, statMinimum).dp)
        return
    }
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val requested = node.props.number("columns")?.toInt() ?: 2
        val columns = responsiveGridColumns(requested, maxWidth, gap(node.props), maxOf(minimum, statMinimum).dp)
        Column(verticalArrangement = Arrangement.spacedBy(gap(node.props))) {
            node.children.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap(node.props))) {
                    row.forEach { context.RenderNode(it, Modifier.weight(1f)) }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/** Applies the catalog's 1..4 column limit, then keeps whole stat values readable. */
internal fun responsiveGridColumns(requested: Int, availableWidth: Dp, gap: Dp, minimumItemWidth: Dp, maxColumns: Int = StaticGridPlacement.MAX_COLUMNS): Int {
    val boundedRequest = requested.coerceIn(1, maxColumns)
    val fittingColumns = ((availableWidth.value + gap.value) / (minimumItemWidth.value + gap.value)).toInt().coerceAtLeast(1)
    return minOf(boundedRequest, fittingColumns)
}

@Composable
private fun Progress(node: StaticNode, modifier: Modifier) {
    val p = node.props
    val value = p.number("value") ?: p.number("current") ?: p.number("index") ?: 0.0
    val maximum = (p.number("max") ?: p.number("total") ?: 100.0).coerceAtLeast(1.0)
    val fraction = (value / maximum).coerceIn(0.0, 1.0).toFloat()
    val colors = LocalLittlePressColors.current
    val label = staticProgressLabel(p.text("label"))
    val valueText = "${staticProgressPercent(value, maximum)}%"
    val compact = p.string("variant") == "compact"
    // One TalkBack node named by the label, with the drawn percentage as its state, so the
    // visible label and value are not read a second time.
    Column(modifier.fillMaxWidth().clearAndSetSemantics {
        contentDescription = label
        stateDescription = valueText
        progressBarRangeInfo = ProgressBarRangeInfo(fraction, 0f..1f)
    }, verticalArrangement = Arrangement.spacedBy(if (compact) 6.dp else 8.dp)) {
        if (compact) {
            // Web `.lp-progress-meter.compact`: the label on its own line, then the track with
            // the value at its end, so a long label never squeezes the value.
            LpText(label, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                ProgressTrack(fraction, Modifier.weight(1f))
                // Reserve the width of "100%" so stacked compact bars stay equal in length.
                Box(contentAlignment = Alignment.CenterEnd) {
                    ProgressValueText("100%", Modifier.alpha(0f))
                    ProgressValueText(valueText)
                }
            }
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LpText(label, Modifier.weight(1f).alignByBaseline(), sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
                ProgressValueText(valueText, Modifier.alignByBaseline())
            }
            ProgressTrack(fraction, Modifier.fillMaxWidth())
        }
    }
}

/** Web `.lp-progress-meter-value`: caption at 700 with tabular digits, kept on one line. */
@Composable
private fun ProgressValueText(text: String, modifier: Modifier = Modifier) {
    BasicText(
        text,
        modifier,
        style = TextStyle(
            color = LocalLittlePressColors.current.secondaryText,
            fontSize = appearanceSp(12),
            fontWeight = FontWeight.Bold,
            lineHeight = (appearanceSp(12).value * 1.34f).sp,
            fontFeatureSettings = "tnum",
        ),
        softWrap = false,
    )
}

/** Web `.lp-progress-meter-track`: 6 tall, radius 3, filled from the start edge (mirrored in RTL). */
@Composable
private fun ProgressTrack(fraction: Float, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    Box(modifier.height(6.dp).clip(RoundedCornerShape(3.dp)).background(colors.mutedSurface)) {
        Box(Modifier.fillMaxWidth(fraction).fillMaxHeight().background(colors.accent))
    }
}

/**
 * Web draws the control shell itself (`.lp-field-shell`): 44 tall, 7 radius, a hairline
 * border and a 15px value. Material's `OutlinedTextField` carries its own 56dp height,
 * 4dp corner and 16sp body, so this renderer builds the same shell Web does.
 */
@Composable
private fun FieldShell(
    hasError: Boolean,
    modifier: Modifier = Modifier,
    verticalPadding: Dp = 0.dp,
    content: @Composable RowScope.() -> Unit,
) {
    val colors = LocalLittlePressColors.current
    // Filled fields (Web `data-fields="filled"`): the theme's control height, `--control-corner`
    // (radius.surface) and the `controlFill` background; the hairline border stays.
    val appearance = LocalLittlePressAppearance.current
    val filled = appearance.filledFields()
    val shape = RoundedCornerShape(if (appearance != null && filled) appearanceRadius(ThemeRadius.Surface, StaticControlMetrics.radius) else StaticControlMetrics.radius)
    Row(
        modifier.fillMaxWidth().defaultMinSize(minHeight = if (appearance != null && filled) filledControlHeight(appearance) else StaticControlMetrics.minHeight)
            .clip(shape).background(if (appearance != null && filled) appearance.control("fill") else colors.surface)
            .border(1.dp, if (hasError) StaticControlMetrics.errorOutline else colors.border, shape)
            .padding(horizontal = StaticControlMetrics.fieldPadding, vertical = verticalPadding),
        horizontalArrangement = Arrangement.spacedBy(StaticControlMetrics.fieldGap),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
private fun FieldCaption(text: String, color: Color) {
    LpRoleText(text, TypeRole.LabelSmall, 12, color = color, weight = FontWeight.Medium)
}

/** Web `.lp-field-error`, announced as it appears so a refused submit is heard, not just seen. */
@Composable
internal fun FieldErrorCaption(text: String, modifier: Modifier = Modifier) {
    LpRoleText(text, TypeRole.LabelSmall, 12, modifier.semantics { liveRegion = LiveRegionMode.Polite },
        staticToneTextColor("danger", LocalLittlePressDarkTheme.current), FontWeight.Medium)
}

@Composable
private fun InputField(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    // A local message comes first because it describes the value on screen; the Host's own
    // `error` shows otherwise. The Host error never blocks a submit, matching Web.
    val errorMessage = visibleFieldError(node, context) ?: p.text("error")?.takeIf { it.isNotBlank() }
    val disabled = LocalStaticForm.current.locks(node, context)
    val inputType = p.string("inputType") ?: "text"
    val rows = ((p["rows"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 4).coerceIn(2, 12)
    val textarea = inputType == "textarea"
    val password = inputType == "password"
    // A password starts hidden; the toggle shows it until it is tapped again.
    var passwordShown by remember(node.id) { mutableStateOf(false) }
    val copy = staticFieldCopy(staticSurfaceLanguage(context.rendererHints))
    val value = staticStringValue(p)
    val name = staticFieldAccessibleName(p.text("label"), staticRequiredShown(p))
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // The field itself carries the label as its name, so the drawn label is not read twice.
        ControlLabel(p, Modifier.clearAndSetSemantics {})
        FieldShell(
            hasError = errorMessage != null,
            modifier = (if (context.interactive) Modifier else Modifier.clearAndSetSemantics {
                contentDescription = name
                // A password's value is never read out, not even in a preview.
                val shown = if (password && value.isNotEmpty()) copy.hiddenValue else value.ifBlank { p.text("placeholder") ?: "Empty" }
                stateDescription = "$shown, read only preview"; disabled()
            }).hostDisabledAlpha(context.interactive, disabled),
            // Web gives a textarea its own 10px inset; a single line centres in the 44 shell.
            verticalPadding = if (textarea) 10.dp else 0.dp,
        ) {
            if (!textarea) PropertyIcon(p, node.id, context)
            StaticTextInput(
                node, p, context,
                // An EditText without a name is announced as just "edit box"; the label names it.
                // The hint stays a caption read right after it, and the error is on the field.
                Modifier.weight(1f).focusOnReveal(node).semantics {
                    contentDescription = name
                    if (errorMessage != null) this.error(errorMessage)
                },
                singleLine = !textarea, minLines = if (textarea) rows else 1, disabled = disabled,
                // Hidden, the field holds dots and is marked a password, so TalkBack reads neither
                // the value nor what is typed.
                visualTransformation = if (password && !passwordShown) PasswordVisualTransformation() else VisualTransformation.None,
            )
            if (password) PasswordToggle(passwordShown, enabled = context.interactive && !disabled, copy) { passwordShown = !passwordShown }
        }
        p.text("hint")?.let { FieldCaption(it, colors.secondaryText) }
        errorMessage?.let { FieldErrorCaption(it) }
    }
}

/** The value inside a field shell: Web's `--body` token (15px / 1.5 / ink) with a muted placeholder. */
@Composable
private fun StaticTextInput(
    node: StaticNode,
    p: JsonObject,
    context: StaticRenderContext,
    modifier: Modifier = Modifier,
    singleLine: Boolean,
    minLines: Int,
    disabled: Boolean,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val colors = LocalLittlePressColors.current
    val value = staticStringValue(p)
    val placeholder = p.text("placeholder")
    val body = roleTextStyle(TypeRole.BodyMedium, 15, FontWeight.Normal)
    val style = TextStyle(color = colors.primaryText, fontSize = body.fontSize, fontWeight = body.fontWeight, letterSpacing = 0.sp)
    val focusManager = LocalFocusManager.current
    BasicTextField(
        value = value,
        onValueChange = { next -> if (context.interactive) context.updateInput(node, JsonPrimitive(next)) },
        modifier = modifier,
        // A disabled BasicTextField is not focusable, so TalkBack and the keyboard skip it.
        enabled = context.interactive && !disabled,
        readOnly = !context.interactive,
        textStyle = style,
        singleLine = singleLine,
        minLines = minLines,
        visualTransformation = visualTransformation,
        keyboardOptions = staticKeyboardOptions(p),
        // "Next" moves to the following field; on the last one it closes the keyboard.
        keyboardActions = KeyboardActions(onNext = {
            if (!focusManager.moveFocus(FocusDirection.Next)) focusManager.clearFocus()
        }),
        cursorBrush = SolidColor(colors.accent),
        decorationBox = { inner ->
            Box(contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart) {
                if (value.isEmpty() && placeholder != null) {
                    // The field itself carries the value; the placeholder is decoration beside
                    // the label, and must not be read as a second piece of content.
                    LpRoleText(placeholder, TypeRole.BodyMedium, 15, Modifier.clearAndSetSemantics {}, colors.secondaryText)
                }
                inner()
            }
        },
    )
}

/**
 * Shows or hides a password field's value. Its name says what a tap does ("Show password" or
 * "Hide password"); it never says the value. It takes no focus from the field on a tap.
 */
@Composable
private fun PasswordToggle(shown: Boolean, enabled: Boolean, copy: StaticFieldCopy, onToggle: () -> Unit) {
    val colors = LocalLittlePressColors.current
    val label = if (shown) copy.hidePassword else copy.showPassword
    Box(
        // The touch target reaches into the shell's end padding, so the eye sits near the edge as on Web.
        Modifier.offset(x = StaticControlMetrics.fieldPadding - 4.dp)
            .size(StaticControlMetrics.minHeight)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onToggle)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        foundationIcon(if (shown) "eye-off" else "eye")?.let { Icon(it, contentDescription = null, tint = colors.secondaryText, modifier = Modifier.size(18.dp)) }
    }
}

@Composable
private fun Select(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    val value = staticStringValue(p)
    val selected = staticControlOptions(p).firstOrNull { it.value == value }
    var expanded by remember(node.id) { mutableStateOf(false) }
    val disabled = LocalStaticForm.current.locks(node, context)
    val errorMessage = visibleFieldError(node, context)
    val name = staticFieldAccessibleName(p.text("label"), staticRequiredShown(p))
    val shownValue = selected?.label ?: value.ifBlank { p.text("placeholder") ?: "Empty" }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        ControlLabel(p, Modifier.clearAndSetSemantics {})
        Box(
            Modifier.fillMaxWidth()
                .hostDisabledAlpha(context.interactive, disabled)
                .then(if (context.interactive) Modifier.focusOnReveal(node).clickable(enabled = !disabled, role = Role.Button) {
                    expanded = true
                } else Modifier)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    // Named by its label like Web's `<label for>`; the choice is its state.
                    contentDescription = name
                    stateDescription = if (context.interactive) shownValue else "$shownValue, read only preview"
                    if (!context.interactive || disabled) disabled()
                    if (errorMessage != null) this.error(errorMessage)
                },
        ) {
            val shown = selected?.label ?: value.ifBlank { p.text("placeholder") ?: "" }
            FieldShell(hasError = errorMessage != null, modifier = Modifier.clearAndSetSemantics {}) {
                LpRoleText(shown, TypeRole.BodyMedium, 15, Modifier.weight(1f),
                    if (selected != null || value.isNotBlank()) colors.primaryText else colors.secondaryText)
                StaticIcon("chevron-right", node.id, context, Modifier.rotate(90f), size = "sm", decorative = true)
            }
            DropdownMenu(expanded = expanded && !disabled, onDismissRequest = { expanded = false }, containerColor = colors.surface) {
                staticControlOptions(p).forEach { option ->
                    DropdownMenuItem(
                        text = { LpRoleText(option.label, TypeRole.BodyMedium, 15) },
                        enabled = !option.disabled && !disabled,
                        onClick = { context.updateInput(node, JsonPrimitive(option.value)); expanded = false },
                    )
                }
            }
        }
        errorMessage?.let { FieldErrorCaption(it) }
    }
}

@Composable
private fun CheckboxControl(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    val checked = staticBooleanValue(p)
    val strike = p.flag("lineThrough") && checked
    val disabled = LocalStaticForm.current.locks(node, context)
    val errorMessage = visibleFieldError(node, context)
    val name = staticFieldAccessibleName(p.text("label"), staticRequiredShown(p))
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier.fillMaxWidth().defaultMinSize(minHeight = StaticControlMetrics.minHeight).then(
                if (context.interactive) Modifier.focusOnReveal(node).toggleable(
                    value = checked,
                    enabled = !disabled,
                    role = Role.Checkbox,
                    onValueChange = { context.updateInput(node, JsonPrimitive(it)) },
                ) else Modifier.semantics {
                    role = Role.Checkbox
                    toggleableState = if (checked) ToggleableState.On else ToggleableState.Off
                    disabled()
                },
            ).semantics(mergeDescendants = true) {
                contentDescription = name
                if (errorMessage != null) this.error(errorMessage)
            },
            horizontalArrangement = Arrangement.spacedBy(StaticControlMetrics.optionGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val appearance = LocalLittlePressAppearance.current
            if (appearance != null && appearance.filledFields()) {
                FilledMark(appearance, checked, radio = false,
                    Modifier.clearAndSetSemantics {}.hostDisabledAlpha(context.interactive, disabled))
            } else Checkbox(
                checked = checked,
                onCheckedChange = null,
                enabled = context.interactive && !disabled,
                // Web dims only the box of a disabled checkbox; its label keeps full contrast.
                modifier = Modifier.clearAndSetSemantics {}.hostDisabledAlpha(context.interactive, disabled),
                colors = CheckboxDefaults.colors(
                    checkedColor = colors.accent,
                    uncheckedColor = colors.secondaryText,
                    checkmarkColor = colors.surface,
                    disabledCheckedColor = colors.accent,
                    disabledUncheckedColor = colors.border,
                    disabledIndeterminateColor = colors.accent,
                ),
            )
            // Web draws an option label with the body token, not the field-label token.
            // The row carries the name; the drawn text (with its `*`) is not read on its own.
            BasicText(
                requiredMarkedLabel(p.text("label") ?: "Field", staticRequiredShown(p), staticToneTextColor("danger", LocalLittlePressDarkTheme.current)),
                Modifier.weight(1f).clearAndSetSemantics { if (!context.interactive) stateDescription = "Read only preview" },
                style = optionLabelStyle(
                    color = if (strike) colors.secondaryText else colors.primaryText,
                    textDecoration = if (strike) TextDecoration.LineThrough else TextDecoration.None,
                ),
            )
        }
        errorMessage?.let { FieldErrorCaption(it) }
    }
}

/** Web `.lp-check-option label` inherits `--body`: 15px, weight 400, line height 1.5. */
@Composable
@ReadOnlyComposable
private fun optionLabelStyle(color: Color, textDecoration: TextDecoration = TextDecoration.None): TextStyle {
    val body = roleTextStyle(TypeRole.BodyMedium, 15, FontWeight.Normal)
    return TextStyle(
        color = color,
        fontSize = body.fontSize,
        fontWeight = body.fontWeight,
        letterSpacing = 0.sp,
        textDecoration = textDecoration,
    )
}

@Composable
private fun ChoiceGroup(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    val multiple = p.flag("multiple")
    val selected = if (multiple) staticStringValues(p) else setOf(staticStringValue(p))
    // The group's own `disabled` (or its form's, or streaming) locks every option, as Web's `<fieldset>` does.
    val groupDisabled = LocalStaticForm.current.locks(node, context)
    val errorMessage = visibleFieldError(node, context)
    val options = staticControlOptions(p)
    val focusIndex = options.indexOfFirst { !it.disabled }
    val revealFocus = Modifier.focusOnReveal(node)
    Column(
        modifier.fillMaxWidth().then(if (context.interactive && !multiple) Modifier.selectableGroup() else Modifier),
        // Web `.lp-field` leaves 6px under the legend; `.lp-choice-options` puts 2px between rows.
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Web names the group through its `<legend>`; here the legend stays the text read
        // before the options, spoken without the `*` glyph.
        ControlLabel(p, Modifier.clearAndSetSemantics {
            contentDescription = staticFieldAccessibleName(p.text("label"), staticRequiredShown(p))
        })
        val filledAppearance = LocalLittlePressAppearance.current?.takeIf { it.filledFields() }
        val segmented = !multiple && p.text("variant") == "segmented"
        if (segmented) {
            val appearance = LocalLittlePressAppearance.current
            val pad = (appearance?.controls?.tabTrackPadding ?: 3.0).dp
            val trackRadius = (appearance?.controls?.tabRadius ?: 10.0).dp
            val segmentRadius = (appearance?.controls?.tabSegmentRadius ?: 7.0).dp
            val trackColor = appearance?.control("tabSurface") ?: colors.border.copy(alpha = 0.45f)
            val activeBg = appearance?.control("tabActiveSurface") ?: colors.surface
            val activeText = appearance?.control("tabActiveText") ?: colors.primaryText
            val inactiveText = appearance?.control("tabText") ?: colors.secondaryText
            val segmentShape = RoundedCornerShape(segmentRadius)
            Row(
                Modifier.horizontalScroll(rememberScrollState())
                    .background(trackColor, RoundedCornerShape(trackRadius))
                    .padding(pad)
                    .then(if (context.interactive) Modifier.selectableGroup() else Modifier),
                horizontalArrangement = Arrangement.spacedBy((appearance?.controls?.tabGap ?: 2.0).dp),
            ) {
                options.forEachIndexed { index, option ->
                    val checked = option.value in selected
                    val enabled = !option.disabled && !groupDisabled
                    Box(
                        Modifier.heightIn(min = 44.dp - pad * 2)
                            .then(if (context.interactive && index == focusIndex) revealFocus else Modifier)
                            .then(
                                if (checked) {
                                    Modifier.shadow(2.dp, segmentShape)
                                        .background(activeBg, segmentShape)
                                        .border(1.dp, colors.border, segmentShape)
                                } else Modifier
                            )
                            .then(
                                if (context.interactive) Modifier.selectable(
                                    selected = checked,
                                    enabled = enabled,
                                    role = Role.RadioButton,
                                    onClick = { context.updateInput(node, JsonPrimitive(option.value)) },
                                ) else Modifier.semantics {
                                    role = Role.RadioButton
                                    this.selected = checked
                                    disabled()
                                }
                            )
                            .semantics(mergeDescendants = true) {
                                if (option.disabled) stateDescription = "Unavailable"
                                else if (!context.interactive) stateDescription = "Read only preview"
                                if (errorMessage != null) this.error(errorMessage)
                            }
                            .padding(horizontal = (appearance?.controls?.tabPaddingX ?: 14.0).dp)
                            .alpha(if (enabled || !context.interactive) 1f else 0.5f),
                        contentAlignment = Alignment.Center,
                    ) {
                        LpText(
                            option.label,
                            sizeSp = StaticTabMetrics.labelSizeSp,
                            weight = if (checked) FontWeight.SemiBold else FontWeight.Medium,
                            color = if (checked) activeText else inactiveText,
                        )
                    }
                }
            }
        } else Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            options.forEachIndexed { index, option ->
                val checked = option.value in selected
                val enabled = !option.disabled && !groupDisabled
                Row(
                    Modifier.fillMaxWidth().defaultMinSize(minHeight = filledAppearance?.let { filledControlHeight(it) } ?: StaticControlMetrics.minHeight)
                        .then(if (context.interactive && index == focusIndex) revealFocus else Modifier).then(
                        if (context.interactive && multiple) Modifier.toggleable(
                            value = checked,
                            enabled = enabled,
                            role = Role.Checkbox,
                            onValueChange = { next ->
                                val values = selected.toMutableSet().apply { if (next) add(option.value) else remove(option.value) }
                                context.updateInput(node, JsonArray(values.map(::JsonPrimitive)))
                            },
                        ) else if (context.interactive) Modifier.selectable(
                            selected = checked,
                            enabled = enabled,
                            role = Role.RadioButton,
                            onClick = { context.updateInput(node, JsonPrimitive(option.value)) },
                        ) else Modifier.semantics {
                            role = if (multiple) Role.Checkbox else Role.RadioButton
                            if (multiple) toggleableState = if (checked) ToggleableState.On else ToggleableState.Off
                            else this.selected = checked
                            disabled()
                        },
                    ).semantics(mergeDescendants = true) { if (errorMessage != null) this.error(errorMessage) },
                    horizontalArrangement = Arrangement.spacedBy(StaticControlMetrics.optionGap),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (filledAppearance != null) {
                        FilledMark(filledAppearance, checked, radio = !multiple,
                            Modifier.clearAndSetSemantics {}.hostDisabledAlpha(context.interactive, groupDisabled || option.disabled))
                    } else if (multiple) {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = null,
                            enabled = context.interactive && enabled,
                            modifier = Modifier.clearAndSetSemantics {}.hostDisabledAlpha(context.interactive, groupDisabled),
                            colors = CheckboxDefaults.colors(
                                checkedColor = colors.accent,
                                uncheckedColor = colors.secondaryText,
                                checkmarkColor = colors.surface,
                                disabledCheckedColor = colors.accent,
                                disabledUncheckedColor = colors.border,
                                disabledIndeterminateColor = colors.accent,
                            ),
                        )
                    } else {
                        RadioButton(
                            selected = checked,
                            onClick = null,
                            enabled = context.interactive && enabled,
                            modifier = Modifier.clearAndSetSemantics {}.hostDisabledAlpha(context.interactive, groupDisabled),
                            colors = RadioButtonDefaults.colors(
                                selectedColor = colors.accent,
                                unselectedColor = colors.secondaryText,
                                disabledSelectedColor = colors.accent,
                                disabledUnselectedColor = colors.border,
                            ),
                        )
                    }
                    BasicText(
                        AnnotatedString(option.label),
                        Modifier.weight(1f).semantics {
                            if (option.disabled) stateDescription = "Unavailable"
                            else if (!context.interactive) stateDescription = "Read only preview"
                        },
                        style = optionLabelStyle(if (option.disabled) colors.secondaryText else colors.primaryText),
                    )
                }
            }
        }
        errorMessage?.let { FieldErrorCaption(it) }
    }
}

// The filled slider draws its own thumb and track through Material 3's experimental Slider overload.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SliderControl(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    val minimum = staticNumberValue(p, "min", 0.0)
    val maximum = staticNumberValue(p, "max", 100.0)
    val rawValue = staticNumberValue(p, "value", minimum)
    val value = rawValue.coerceIn(minimum, maximum)
    val steps = staticNumberValue(p, "step", 1.0)
    val disabled = LocalStaticForm.current.locks(node, context)
    val errorMessage = visibleFieldError(node, context)
    val name = staticFieldAccessibleName(p.text("label"), staticRequiredShown(p))
    val marks = staticSliderMarks(p, minimum, maximum)
    val valueText = staticSliderValueLabel(rawValue, marks)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // The slider carries both the label and the value, so this row is not read again.
        Row(Modifier.fillMaxWidth().clearAndSetSemantics {}, verticalAlignment = Alignment.CenterVertically) {
            ControlLabel(p, Modifier.weight(1f))
            // Web draws the live value with the `--meta` token, not the label token.
            LpText(valueText, sizeSp = 12, weight = FontWeight.Medium,
                color = colors.secondaryText)
        }
        val sliderModifier = Modifier.fillMaxWidth().hostDisabledAlpha(context.interactive, disabled).then(if (context.interactive) {
                // A range reads as a percentage by default; the drawn number is what it means.
                Modifier.focusOnReveal(node).semantics {
                    contentDescription = name
                    stateDescription = valueText
                    if (errorMessage != null) this.error(errorMessage)
                }
            } else Modifier.clearAndSetSemantics {
                contentDescription = name
                stateDescription = "$valueText, read only preview"
                disabled()
            })
        val sliderSteps = (((maximum - minimum) / steps).toInt() - 1).coerceIn(0, 1000)
        // Material 3 counts only the stops between the endpoints. Keep the full step model for
        // input and accessibility, and show native dots only for scales with at most ten stops.
        val showNativeTicks = marks.isEmpty() && sliderSteps in 1..8
        val sliderColors = SliderDefaults.colors(
                thumbColor = colors.accent,
                activeTrackColor = colors.accent,
                inactiveTrackColor = colors.border,
                activeTickColor = if (showNativeTicks) colors.surface else Color.Transparent,
                inactiveTickColor = if (showNativeTicks) colors.secondaryText else Color.Transparent,
                disabledThumbColor = colors.accent,
                disabledActiveTrackColor = colors.accent,
                disabledInactiveTrackColor = colors.border,
                disabledActiveTickColor = if (showNativeTicks) colors.surface else Color.Transparent,
                disabledInactiveTickColor = if (showNativeTicks) colors.secondaryText else Color.Transparent,
            )
        val onSlide: (Float) -> Unit = { position ->
            if (context.interactive) {
                staticSliderStepValue(position, minimum, maximum, steps)?.let { context.updateInput(node, it) }
            }
        }
        val filledAppearance = LocalLittlePressAppearance.current?.takeIf { it.filledFields() }
        if (filledAppearance != null) {
            // Web `data-fields="filled"`: a `trackHeight` track in controlActive and a `thumbFill` thumb with the tab shadow.
            Slider(
                value = value.toFloat(),
                onValueChange = onSlide,
                modifier = sliderModifier.heightIn(min = filledControlHeight(filledAppearance)),
                enabled = context.interactive && !disabled,
                colors = sliderColors,
                steps = sliderSteps,
                thumb = { FilledSliderThumb(filledAppearance) },
                track = { state ->
                    val span = state.valueRange.endInclusive - state.valueRange.start
                    FilledSliderTrack(filledAppearance, if (span > 0f) (state.value - state.valueRange.start) / span else 0f)
                },
                valueRange = minimum.toFloat()..maximum.toFloat(),
            )
        } else Slider(
            value = value.toFloat(),
            onValueChange = onSlide,
            modifier = sliderModifier,
            enabled = context.interactive && !disabled,
            valueRange = minimum.toFloat()..maximum.toFloat(),
            steps = sliderSteps,
            colors = sliderColors,
        )
        if (marks.isNotEmpty()) {
            SliderMarksRow(marks, value)
        } else {
            // A native slider gives no tick labels of its own, so the range stays readable here.
            // Web reads the same numbers from the range input's own min/max attributes.
            Row(Modifier.fillMaxWidth()) {
                FieldCaption(staticNumberLabel(p, "min", "0"), colors.secondaryText)
                Spacer(Modifier.weight(1f))
                FieldCaption(staticNumberLabel(p, "max", "100"), colors.secondaryText)
            }
        }
        errorMessage?.let { FieldErrorCaption(it) }
    }
}

@Composable
private fun SliderMarksRow(marks: List<StaticSliderMark>, currentValue: Double) {
    val colors = LocalLittlePressColors.current
    val gapPx = with(LocalDensity.current) { 8.dp.roundToPx() }
    val tickLabelGapPx = with(LocalDensity.current) { 2.dp.roundToPx() }
    Layout(
        modifier = Modifier.fillMaxWidth().clearAndSetSemantics {},
        content = {
            marks.forEach { mark ->
                val active = kotlin.math.abs(mark.value - currentValue) <= 1e-9
                Box(Modifier.width(1.dp).height(4.dp).background(if (active) colors.primaryText else colors.border))
            }
            marks.forEach { mark ->
                val active = kotlin.math.abs(mark.value - currentValue) <= 1e-9
                val label = mark.label
                if (label != null) {
                    LpRoleText(
                        label,
                        TypeRole.LabelSmall,
                        12,
                        color = if (active) colors.primaryText else colors.secondaryText,
                        weight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                    )
                } else {
                    Spacer(Modifier.size(0.dp))
                }
            }
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val count = marks.size
        val tickPlaceables = measurables.subList(0, count).map { it.measure(loose) }
        val labelPlaceables = measurables.subList(count, count * 2).map { it.measure(loose) }
        val width = constraints.maxWidth
        val labelWidths = marks.indices.map { i -> if (marks[i].label != null) labelPlaceables[i].width else 0 }
        val placement = selectVisibleSliderMarkLabels(marks, labelWidths, width, gapPx, currentValue)
        val tickHeight = tickPlaceables.maxOfOrNull { it.height } ?: 0
        val labelHeight = placement.visible.maxOfOrNull { labelPlaceables[it].height } ?: 0
        val totalHeight = tickHeight + if (labelHeight > 0) tickLabelGapPx + labelHeight else 0
        layout(width, totalHeight) {
            tickPlaceables.forEachIndexed { index, tick ->
                val mark = marks[index]
                val rawX = kotlin.math.round(width * mark.fraction - tick.width / 2f).toInt()
                val x = rawX.coerceIn(0, (width - tick.width).coerceAtLeast(0))
                tick.placeRelative(x, 0)
            }
            placement.visible.forEach { index ->
                val label = labelPlaceables[index]
                val x = placement.lefts[index] ?: 0
                label.placeRelative(x, tickHeight + tickLabelGapPx)
            }
        }
    }
}

/**
 * Web keeps a form's submit button available and checks validity when it is pressed:
 * an invalid form raises no Host action and moves focus to the first field that failed.
 * Compose used to grey the control out instead, so the same bundle offered a different
 * affordance on each platform. `formSubmitIsEnabled` is the shared rule; validity is
 * enforced in the click handler, exactly where Web enforces it.
 */
internal fun formSubmitIsEnabled(interactive: Boolean, disabled: Boolean, hasSubmitAction: Boolean): Boolean =
    interactive && !disabled && hasSubmitAction

@Composable
private fun Form(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val p = node.props
    val colors = LocalLittlePressColors.current
    val label = p.text("submitLabel") ?: "Submit"
    val outer = LocalStaticForm.current
    val formDisabled = p.flag("disabled") || outer.disabled || context.answerStreaming
    val enabled = formSubmitIsEnabled(context.interactive, formDisabled, context.actionAvailable(node, "submitAction")) && !context.actionBlocked(node, "submitAction")
    // The one result the progress line, the submit button and the submit itself all read.
    val validation = staticValidateForm(node)
    val language = staticSurfaceLanguage(context.rendererHints)
    // Missing required fields mute the button without disabling it: pressing it shows what is missing.
    val incomplete = staticFormSubmitState(enabled, validation) == StaticFormSubmitState.Incomplete
    val left = validation.requiredTotal - validation.requiredDone
    val shape = RoundedCornerShape(StaticControlMetrics.radius)
    var showErrors by remember(node.id) { mutableStateOf(false) }
    var reveal by remember(node.id) { mutableStateOf<StaticFormReveal?>(null) }
    // A form inside another form keeps its parent's state, so the outer submit reaches its fields.
    val state = StaticFormState(
        showErrors = showErrors || outer.showErrors,
        disabled = formDisabled,
        reveal = reveal ?: outer.reveal,
    )
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        p.text("title")?.let {
            LpRoleText(it, TypeRole.TitleSmall, 18, Modifier.semantics { heading() }, weight = FontWeight.Medium)
        }
        if (p.flag("progress") && validation.requiredTotal > 0) {
            FormProgress(validation.requiredDone, validation.requiredTotal, language)
        }
        CompositionLocalProvider(LocalStaticForm provides state) {
            node.children.forEach { child -> key(child.id) { context.RenderNode(child, Modifier.fillMaxWidth()) } }
        }
        // The submit control is an `lp.button` in Web's default intent, not a Material pill.
        Row(
            Modifier.defaultMinSize(minHeight = StaticControlMetrics.minHeight)
                // Web dims a disabled `.lp-btn`; a read-only preview keeps full contrast.
                .hostDisabledAlpha(context.interactive, !enabled)
                .clip(shape).background(if (incomplete) colors.primaryText.copy(alpha = staticIncompleteSubmitAlpha) else colors.actionBackground)
                .border(1.dp, if (incomplete) Color.Transparent else colors.actionBackground, shape)
                .then(if (context.interactive) Modifier.clickable(enabled = enabled, role = Role.Button) {
                    // Same rule as Web: an invalid form raises no Host action. Every failing
                    // field shows its message from now on and the first one takes focus.
                    val invalid = validation.firstInvalid
                    if (invalid == null) context.dispatchAction(node, "submitAction")
                    else {
                        showErrors = true
                        reveal = StaticFormReveal(invalid.id, (reveal?.attempt ?: 0) + 1)
                    }
                } else Modifier)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    if (!enabled) disabled()
                    // Still a working button, so it is not marked disabled; it says what is left.
                    if (incomplete) stateDescription = staticRequiredFieldsLeft(left, language)
                    if (!context.interactive) { contentDescription = label; stateDescription = "Read only preview" }
                }
                .padding(horizontal = 17.dp, vertical = 11.dp),
            horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LpRoleText(label, TypeRole.LabelLarge, 14, color = if (incomplete) colors.secondaryText else colors.actionText, weight = FontWeight.Medium)
        }
    }
}

/** Web mutes a submit with required fields left to an 8% wash of the ink colour. */
internal const val staticIncompleteSubmitAlpha = 0.08f

/**
 * A form's "Required X/N" line. TalkBack reads the sentence instead of the fraction, and the
 * polite live region announces it whenever it changes: only when X or N does, never while the
 * user types within a field.
 */
@Composable
private fun FormProgress(done: Int, total: Int, language: String?) {
    val copy = staticFormProgressCopy(done, total, language)
    val color = if (done == total) staticToneTextColor("positive", LocalLittlePressDarkTheme.current) else LocalLittlePressColors.current.secondaryText
    LpRoleText(copy.shown, TypeRole.LabelSmall, 12, Modifier.semantics {
        contentDescription = copy.spoken
        liveRegion = LiveRegionMode.Polite
    }, color, FontWeight.Medium)
}

/** Web `.lp-tab-list` / `.lp-tab` neutral metrics: Geist text tabs with a 2dp ink underline. */
internal object StaticTabMetrics {
    val height = 48.dp
    val minWidth = 44.dp
    val horizontalPadding = 2.dp
    val gap = 24.dp
    val panelGap = 16.dp
    val indicator = 2.dp
    val divider = 1.dp
    const val labelSizeSp = 14
}

@Composable
private fun Tabs(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val labels = staticTabLabels(node.props)
    val initialIndex = staticInitialTabIndex(node.props, node.children.size)
    var selectedIndex by remember(node.id) { mutableStateOf(initialIndex) }
    val colors = LocalLittlePressColors.current
    // A refused submit whose first failing field sits in a hidden tab opens that tab, as Web does.
    val reveal = LocalStaticForm.current.reveal
    LaunchedEffect(reveal) {
        val target = reveal?.nodeId ?: return@LaunchedEffect
        val index = node.children.indexOfFirst { it.containsNode(target) }
        if (index >= 0) selectedIndex = index
    }
    val appearance = LocalLittlePressAppearance.current
    val segmented = node.props.text("variant") == "segmented"
    val tabsInteractive = context.interactive && !context.answerStreaming
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(StaticTabMetrics.panelGap)) {
        // Explicit `variant = "segmented"` always draws the segmented track; otherwise follow the theme.
        if (appearance != null && (appearance.themedTabs() || segmented)) {
            if (segmented || appearance.controls.tabs == "segmented") SegmentedTabRow(appearance, labels, selectedIndex, tabsInteractive) { selectedIndex = it }
            else FullWidthUnderlineTabRow(appearance, labels, selectedIndex, tabsInteractive) { selectedIndex = it }
        } else if (segmented) {
            val pad = 3.dp
            val segmentShape = RoundedCornerShape(7.dp)
            Row(
                Modifier.horizontalScroll(rememberScrollState())
                    .background(colors.border.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                    .padding(pad)
                    .then(if (tabsInteractive) Modifier.selectableGroup() else Modifier),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                labels.forEachIndexed { index, label ->
                    val isSelected = index == selectedIndex
                    Box(
                        Modifier.heightIn(min = 44.dp - pad * 2)
                            .then(
                                if (isSelected) {
                                    Modifier.shadow(2.dp, segmentShape)
                                        .background(colors.surface, segmentShape)
                                        .border(1.dp, colors.border, segmentShape)
                                } else Modifier
                            )
                            .then(
                                if (tabsInteractive) Modifier.selectable(
                                    selected = isSelected,
                                    role = Role.Tab,
                                    onClick = { selectedIndex = index },
                                ) else Modifier.clearAndSetSemantics {
                                    contentDescription = label
                                    stateDescription = if (isSelected) "Selected, read only preview" else "Read only preview"
                                }
                            )
                            .padding(horizontal = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        LpText(
                            label,
                            sizeSp = StaticTabMetrics.labelSizeSp,
                            weight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                            color = if (isSelected) colors.primaryText else colors.secondaryText,
                        )
                    }
                }
            }
        } else Row(
            Modifier.fillMaxWidth()
                .drawBehind {
                    val line = StaticTabMetrics.divider.toPx()
                    drawRect(colors.border, topLeft = Offset(0f, size.height - line), size = Size(size.width, line))
                }
                .horizontalScroll(rememberScrollState())
                .then(if (tabsInteractive) Modifier.selectableGroup() else Modifier),
            horizontalArrangement = Arrangement.spacedBy(StaticTabMetrics.gap),
        ) {
            labels.forEachIndexed { index, label ->
                val isSelected = index == selectedIndex
                Box(
                    Modifier.height(StaticTabMetrics.height).widthIn(min = StaticTabMetrics.minWidth)
                        .then(if (tabsInteractive) Modifier.selectable(
                            selected = isSelected, role = Role.Tab, onClick = { selectedIndex = index },
                        ) else Modifier.clearAndSetSemantics {
                            contentDescription = label
                            stateDescription = if (isSelected) "Selected, read only preview" else "Read only preview"
                        })
                        .drawBehind {
                            if (!isSelected) return@drawBehind
                            val line = StaticTabMetrics.indicator.toPx()
                            drawRect(colors.primaryText, topLeft = Offset(0f, size.height - line), size = Size(size.width, line))
                        }
                        .padding(horizontal = StaticTabMetrics.horizontalPadding),
                    contentAlignment = Alignment.Center,
                ) {
                    LpText(
                        label,
                        sizeSp = StaticTabMetrics.labelSizeSp,
                        weight = FontWeight.Normal,
                        color = if (isSelected) colors.primaryText else colors.secondaryText,
                    )
                }
            }
        }
        node.children.getOrNull(selectedIndex)?.let { context.RenderNode(it, Modifier.fillMaxWidth()) }
            ?: LpText("Content unavailable", sizeSp = 13, color = colors.secondaryText)
    }
}

internal data class StaticPopoverTriggerStyle(
    val variant: String,
    val intent: String,
    val background: Color,
    val foreground: Color,
    val border: Color?,
    val minHeight: Dp,
    val horizontalPadding: Dp,
    val verticalPadding: Dp,
)

internal fun staticPopoverTriggerStyle(
    rawVariant: String?,
    rawIntent: String?,
    rawSize: String?,
    colors: LittlePressColors,
    dark: Boolean,
    onAccent: Color,
): StaticPopoverTriggerStyle {
    val intent = rawIntent?.takeIf { it in setOf("ink", "accent", "ghost", "danger") }
    val variant = rawVariant?.takeIf { it in setOf("solid", "soft", "outline", "ghost") }
        ?: when (intent) {
            "danger" -> "outline"
            "ghost" -> "ghost"
            "accent", "ink" -> "solid"
            else -> "outline"
        }
    val resolvedIntent = intent ?: when (variant) {
        "solid" -> "accent"
        "ghost" -> "ghost"
        else -> "ink"
    }
    val dangerText = staticToneTextColor("danger", dark)
    val dangerBorder = Color(0xFFDF9A94)
    val palette: Triple<Color, Color, Color?> = when {
        resolvedIntent == "danger" -> Triple(Color.Transparent, dangerText, dangerBorder)
        variant == "solid" && resolvedIntent == "accent" -> Triple(colors.accent, onAccent, null)
        variant == "solid" -> Triple(colors.actionBackground, colors.actionText, null)
        variant == "soft" -> Triple(
            colors.border.copy(alpha = 0.35f),
            if (resolvedIntent == "accent") colors.accent else colors.primaryText,
            null,
        )
        variant == "ghost" -> Triple(
            Color.Transparent,
            if (resolvedIntent == "accent") colors.accent else colors.primaryText,
            if (resolvedIntent == "accent") colors.accent else colors.border,
        )
        else -> Triple(
            colors.surface,
            if (resolvedIntent == "accent") colors.accent else colors.primaryText,
            if (resolvedIntent == "accent") colors.accent else colors.border,
        )
    }
    val (bg, fg, border) = palette
    val minHeight = when (rawSize) {
        "sm" -> 36.dp
        "lg" -> 48.dp
        else -> 44.dp
    }
    val hPad = when (rawSize) {
        "sm" -> 12.dp
        "lg" -> 20.dp
        else -> 16.dp
    }
    val vPad = when (rawSize) {
        "sm" -> 7.dp
        "lg" -> 13.dp
        else -> 10.dp
    }
    return StaticPopoverTriggerStyle(variant, resolvedIntent, bg, fg, border, minHeight, hPad, vPad)
}

@Composable
private fun Popover(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val triggerNode = node.children.getOrNull(0)
    val contentNode = node.children.getOrNull(1)
    val colors = LocalLittlePressColors.current
    if (triggerNode == null || contentNode == null) {
        LpText("Content unavailable", sizeSp = 13, color = colors.secondaryText, modifier = modifier)
        return
    }
    val p = node.props
    val canOpen = context.interactive && !context.answerStreaming
    var open by remember(node.id) { mutableStateOf(false) }
    val triggerFocus = remember(node.id) { FocusRequester() }
    LaunchedEffect(context.answerStreaming) {
        if (context.answerStreaming && open) open = false
    }
    val zh = staticSurfaceLanguage(context.rendererHints)?.startsWith("zh", ignoreCase = true) == true
    val explicitLabel = p.text("label")
    val dialogLabel = explicitLabel ?: if (zh) "详情" else "Details"
    val closeLabel = p.text("closeLabel") ?: if (zh) "关闭" else "Close"
    val placement = p.text("placement") ?: "bottom"
    val triggerStyle = staticPopoverTriggerStyle(
        rawVariant = p.text("triggerVariant"),
        rawIntent = p.text("triggerIntent"),
        rawSize = p.text("triggerSize"),
        colors = colors,
        dark = LocalLittlePressDarkTheme.current,
        onAccent = appearanceOnAccent(),
    )
    val triggerShape = RoundedCornerShape(8.dp)
    val dismiss: () -> Unit = {
        open = false
        runCatching { triggerFocus.requestFocus() }
    }
    val density = LocalDensity.current
    val gapPx = with(density) { 8.dp.roundToPx() }
    val positionProvider = remember(placement, gapPx) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize,
            ): IntOffset {
                val isRtl = layoutDirection == LayoutDirection.Rtl
                val rawX = when (placement) {
                    "start" -> if (isRtl) anchorBounds.right + gapPx else anchorBounds.left - popupContentSize.width - gapPx
                    "end" -> if (isRtl) anchorBounds.left - popupContentSize.width - gapPx else anchorBounds.right + gapPx
                    else -> if (isRtl) anchorBounds.right - popupContentSize.width else anchorBounds.left
                }
                val rawY = when (placement) {
                    "top" -> anchorBounds.top - popupContentSize.height - gapPx
                    "start", "end" -> anchorBounds.top
                    else -> anchorBounds.bottom + gapPx
                }
                val maxX = (windowSize.width - popupContentSize.width).coerceAtLeast(0)
                val maxY = (windowSize.height - popupContentSize.height).coerceAtLeast(0)
                return IntOffset(rawX.coerceIn(0, maxX), rawY.coerceIn(0, maxY))
            }
        }
    }
    Box(modifier) {
        Box(
            Modifier
                .focusRequester(triggerFocus)
                .focusable(enabled = canOpen)
                .defaultMinSize(minHeight = triggerStyle.minHeight)
                .clip(triggerShape)
                .background(triggerStyle.background, triggerShape)
                .then(triggerStyle.border?.let { Modifier.border(1.dp, it, triggerShape) } ?: Modifier)
                .then(
                    if (canOpen) Modifier.clickable(role = Role.Button) { open = !open }
                    else Modifier.semantics {
                        role = Role.Button
                        disabled()
                    }
                )
                .semantics {
                    stateDescription = if (open) {
                        if (zh) "已展开" else "Expanded"
                    } else {
                        if (zh) "已收起" else "Collapsed"
                    }
                }
                .padding(horizontal = triggerStyle.horizontalPadding, vertical = triggerStyle.verticalPadding)
                .alpha(if (canOpen || !context.interactive) 1f else 0.55f),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(
                LocalLittlePressColors provides colors.copy(
                    primaryText = triggerStyle.foreground,
                    secondaryText = triggerStyle.foreground,
                ),
            ) {
                context.RenderNode(triggerNode, Modifier)
            }
        }
        if (open) {
            Popup(
                popupPositionProvider = positionProvider,
                onDismissRequest = dismiss,
                properties = PopupProperties(focusable = true),
            ) {
                val panelShape = RoundedCornerShape(12.dp)
                Column(
                    Modifier
                        .widthIn(min = 220.dp, max = 320.dp)
                        .heightIn(max = 360.dp)
                        .shadow(8.dp, panelShape)
                        .background(colors.surface, panelShape)
                        .border(1.dp, colors.border, panelShape)
                        .semantics { paneTitle = dialogLabel }
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (explicitLabel != null) {
                            LpText(
                                explicitLabel,
                                sizeSp = 13,
                                weight = FontWeight.SemiBold,
                                color = colors.primaryText,
                                modifier = Modifier.weight(1f),
                            )
                        } else {
                            Spacer(Modifier.weight(1f))
                        }
                        Box(
                            Modifier
                                .defaultMinSize(minWidth = 36.dp, minHeight = 36.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .clickable(role = Role.Button, onClickLabel = closeLabel, onClick = dismiss)
                                .semantics { contentDescription = closeLabel },
                            contentAlignment = Alignment.Center,
                        ) {
                            StaticIcon("x", "${node.id}.close", context, size = "sm", decorative = true)
                        }
                    }
                    Box(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        context.RenderNode(contentNode, Modifier.fillMaxWidth())
                    }
                }
            }
        }
    }
}

/**
 * Web marks a required field with a red asterisk next to the label (`.lp-field-label span`), in
 * [markColor]: the danger tone of words on the surface, which a dark theme lightens.
 * The no-break space keeps the `*` on the line of the label's last word; a plain space let a
 * long label wrap the `*` onto a line of its own. SwiftUI joins the same way.
 */
internal fun requiredMarkedLabel(label: String, required: Boolean, markColor: Color): AnnotatedString =
    if (!required) AnnotatedString(label) else buildAnnotatedString {
        append(label)
        append("\u00A0")
        withStyle(SpanStyle(color = markColor)) { append("*") }
    }

/**
 * Web `.lp-field-label`: 14px semibold in ink, with the required marker in the danger tone.
 * Compose drew 13sp Medium and an ink asterisk, so the label read smaller and the marker
 * did not say "required" without reading the glyph.
 */
@Composable
private fun ControlLabel(p: JsonObject, modifier: Modifier = Modifier) {
    val colors = LocalLittlePressColors.current
    val label = p.text("label") ?: "Field"
    val text = requiredMarkedLabel(label, staticRequiredShown(p), staticToneTextColor("danger", LocalLittlePressDarkTheme.current))
    BasicText(
        text,
        modifier,
        style = TextStyle(
            color = colors.primaryText,
            fontSize = appearanceSp(StaticTextRoles.fieldLabelSizeSp),
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.sp,
        ),
    )
}

@Composable
private fun PropertyIcon(p: JsonObject, id: String, context: StaticRenderContext,
    color: Color = LocalLittlePressColors.current.secondaryText, field: String = "leadingIcon") {
    if (p.containsKey(field)) StaticIcon(p.text(field), id, context, size = "sm", color = color)
}

@Composable
internal fun StaticIcon(name: String?, id: String, context: StaticRenderContext, modifier: Modifier = Modifier,
    label: String? = null, size: String? = "md", color: Color = LocalLittlePressColors.current.secondaryText, decorative: Boolean = label == null) {
    // Parsing the bundled geometry is cheap but not free; keep one vector per name.
    val vector = remember(name, context.icons) { name?.let { foundationIcon(it) ?: context.icons[it] } }
    if (vector == null) {
        context.report(PreviewDiagnostic("unsupported_icon", id, "Icon ${name.orEmpty()} is not registered"))
        LpText(label ?: "Icon unavailable", modifier, sizeSp = 11, color = color)
    // Web `.lp-icon-slot` sizes are 16 / 20 / 24; `lg` was 28 here.
    } else Icon(vector, if (decorative) null else label ?: name, modifier.size(when (size) { "sm" -> 16; "lg" -> 24; else -> 20 }.dp), tint = color)
}

@Composable
private fun Media(node: StaticNode, modifier: Modifier, context: StaticRenderContext, name: String) {
    if (name == "lp.media-frame" && ("tapAction" in node.declaredActions || "tapAction" in node.actions)) {
        VideoFrame(node, modifier, context)
        return
    }
    val p = node.props
    val media = p["media"] ?: p["source"] ?: p["url"] ?: p["image"]
    val objectMedia = media as? JsonObject
    val url = objectMedia?.text("url") ?: (media as? JsonPrimitive)?.takeIf { it.isString }?.content
    val alt = objectMedia?.text("alt") ?: p.text("alt") ?: p.text("name") ?: p.text("label") ?: p.text("title")
    val colors = LocalLittlePressColors.current
    if (name == "lp.avatar" && url == null) {
        Box(modifier.size(40.dp).clip(RoundedCornerShape(20.dp)).background(colors.mutedSurface).semantics { contentDescription = alt ?: "Profile" }, contentAlignment = Alignment.Center) {
            LpText((alt ?: "Profile").take(1).uppercase(), sizeSp = 18, weight = FontWeight.Medium)
        }
        return
    }
    if (name == "lp.image" && LocalStaticThumbnail.current == node.id) {
        // R1: a square that never grows or shrinks, cropped to fill; no caption, and no text in the
        // placeholder. The box keeps any slot the row gives it; the square sits at its start.
        Box(modifier) {
            val square = Modifier.size(StaticComposedRows.thumbnailSize).clip(RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp)))
            WidgetMediaImage(url, alt, square, context) {
                context.report(PreviewDiagnostic("missing_asset", node.id, "Image is not in the host's in-memory asset registry"))
                Box(square.background(colors.mutedSurface).border(1.dp, colors.border).semantics {
                    role = Role.Image
                    alt?.let { contentDescription = it }
                })
            }
        }
        return
    }
    val ratio = staticImageAspectRatio(p.string("ratio"))
    // A tap runs the image's `tapAction` (a Host event from an answer), or else opens the viewer
    // (`preview`, `StaticImagePreview.kt`); neither while the answer streams.
    val action = name == "lp.image" && context.interactive && node.actions.containsKey("tapAction")
    val preview = name == "lp.image" && context.interactive && !action && p.flag("preview")
    val streaming = context.answerStreaming || node.answerStreaming()
    var previewing by remember(node.id) { mutableStateOf(false) }
    var wasPreviewing by remember(node.id) { mutableStateOf(false) }
    var resolvedBitmap by remember(node.id, url, context.imageLoader) { mutableStateOf<ImageBitmap?>(null) }
    val focus = remember(node.id) { FocusRequester() }
    LaunchedEffect(previewing) {
        // Closing the viewer puts focus back on the image that opened it.
        if (previewing) wasPreviewing = true else if (wasPreviewing) runCatching { focus.requestFocus() }
    }
    val canPreview = validImageUrl(url) != null && (resolvedBitmap != null || context.imageLoader == null)
    LaunchedEffect(canPreview) {
        if (!canPreview && previewing) previewing = false
    }
    // A tappable image is never nameless: its alt text, else its caption, else a default.
    val tapName = tappableImageName(alt, p.text("caption"))
    val tap = when {
        action -> Modifier.focusRequester(focus).semantics { contentDescription = tapName }.clickable(
            enabled = !streaming && context.actionAvailable(node) && !context.actionBlocked(node), role = Role.Button) {
            context.dispatchAction(node)
        }
        preview -> Modifier.focusRequester(focus).semantics { contentDescription = tapName }.clickable(
            enabled = !streaming && canPreview, role = Role.Button,
            onClickLabel = ImagePreviewCopy.open) { if (canPreview) previewing = true }
        else -> Modifier
    }
    if (previewing && canPreview) {
        ImagePreviewDialog(url, alt, p.text("caption"), ratio, context, preloadedBitmap = resolvedBitmap) { previewing = false }
    }
    // Web `.lp-figure`: the caption sits 8 below the media.
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // Web `--radius-media` is 8 in the neutral pack.
        val imageModifier = if (name == "lp.avatar") Modifier.size(40.dp).clip(RoundedCornerShape(20.dp)) else Modifier.fillMaxWidth().aspectRatio(ratio).clip(RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))).then(tap)
        WidgetMediaImage(url, alt, imageModifier, context, onResolved = { resolvedBitmap = it }) {
            context.report(PreviewDiagnostic("missing_asset", node.id, "Image is not in the host's in-memory asset registry"))
            Box(imageModifier.background(colors.mutedSurface).border(1.dp, colors.border).padding(10.dp), contentAlignment = Alignment.Center) {
                LpText("Image unavailable" + (alt?.let { ": $it" } ?: ""), sizeSp = 13, color = colors.secondaryText)
            }
        }
        if (name == "lp.media-frame") p.text("title")?.let { LpText(it, sizeSp = 12, color = colors.secondaryText) }
        // `lp.image.caption` uses the caption role (12 / 500, muted), like Web's figcaption.
        if (name == "lp.image") p.text("caption")?.let { LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText) }
    }
}

@Composable
private fun VideoFrame(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val title = validDisplayText(node.props.text("title"), maxLen = 200) ?: return
    val poster = validImageUrl(node.props.text("media"))
    val url = validLinkUrl(node.props.text("fallbackUrl"))
    val action = context.action(node)
    val play = action?.takeIf {
        it.kind == ai.littlepress.sdk.export.WidgetActionKind.Event && it.name == "playVideo"
            && validStableId(it.payload.string("id")) != null
    }?.let { context.actionSession?.hostAccepts(it) == true } == true
    val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
    val zh = isChineseLanguage(staticSurfaceLanguage(context.rendererHints))
    val label = if (play) { if (zh) "播放" else "Play" } else { if (zh) "打开" else "Open" }
    val enabled = context.interactive && !context.answerStreaming && !(play && context.actionBlocked(node))
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(StaticControlMetrics.radius)

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val frame = Modifier.fillMaxWidth().aspectRatio(16f / 9)
            .clip(RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp)))
        WidgetMediaImage(poster, null, frame, context) {
            Box(frame.background(colors.mutedSurface))
        }
        LpRoleText(title, TypeRole.LabelSmall, 12, color = colors.secondaryText)
        if (play || url != null) {
            Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = StaticControlMetrics.minHeight)
                .clip(shape).border(1.dp, colors.border, shape).hostDisabledAlpha(context.interactive, !enabled)
                .clickable(enabled = enabled, role = Role.Button) {
                    if (play) context.dispatchAction(node)
                    else if (url != null) context.openUrlDirect(node, "fallbackUrl", url, uriHandler::openUri)
                }
                .semantics { contentDescription = "$label $title" }
                .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                StaticIcon(if (play) "play" else "external-link", node.id, context, size = "sm", color = colors.primaryText)
                LpRoleText(label, TypeRole.LabelLarge, 14, color = colors.primaryText)
            }
        }
    }
}

/** Keep the media rectangle stable while loading, and discard results for a departed URL. */
@Composable
internal fun WidgetMediaImage(
    url: String?,
    alt: String?,
    modifier: Modifier,
    context: StaticRenderContext,
    contentScale: ContentScale = ContentScale.Crop,
    onResolved: ((ImageBitmap?) -> Unit)? = null,
    fallback: @Composable () -> Unit,
) {
    var size by remember { mutableStateOf(IntSize.Zero) }
    val trimmed = url?.trim()?.takeIf { it.isNotEmpty() }
    val supplied = trimmed?.takeIf { !isExecutableUrl(it) }?.let { context.images[it] }
    val safeUrl = validImageUrl(trimmed)
    val loader = context.imageLoader
    var loaded by remember(safeUrl, loader) { mutableStateOf<ImageBitmap?>(null) }
    var loading by remember(safeUrl, loader, supplied) { mutableStateOf(supplied == null && loader != null && safeUrl != null) }
    LaunchedEffect(safeUrl, loader, size, supplied) {
        if (supplied == null && loader != null && safeUrl != null && size.width > 0 && size.height > 0) {
            loading = true
            val next = try { loader.load(safeUrl, size.width, size.height) }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
            currentCoroutineContext().ensureActive()
            loaded = next
            loading = false
        } else if (supplied != null || loader == null || safeUrl == null) {
            loading = false
        }
    }
    val bitmap = supplied ?: loaded
    LaunchedEffect(bitmap, onResolved) {
        onResolved?.invoke(bitmap)
    }
    Box(modifier.onSizeChanged { size = it }) {
        if (bitmap != null) Image(bitmap, alt, Modifier.matchParentSize(), contentScale = contentScale)
        else if (loading) Box(Modifier.matchParentSize().background(LocalLittlePressColors.current.mutedSurface))
        else fallback()
    }
}

@Composable
private fun MissingContent(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    context.report(PreviewDiagnostic("missing_content", node.id, "No bound content"))
    val fallback = node.props["fallback"] as? JsonObject
    if (fallback?.string("strategy") != "hide") LpText(fallback?.text("text") ?: "Content unavailable", modifier, sizeSp = 13)
}

