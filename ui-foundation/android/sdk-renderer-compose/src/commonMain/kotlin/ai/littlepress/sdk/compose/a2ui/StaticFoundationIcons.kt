package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.foundation.LittlePressLucideIcons
import androidx.compose.ui.graphics.vector.ImageVector

/**
 * Foundation draws every name `lp.icon` accepts: the whole pinned Lucide set and its
 * aliases, from the same bundled geometry as the Web and SwiftUI renderers.
 * Extensions may only add names outside this set.
 */
internal fun foundationIcon(name: String): ImageVector? = LittlePressLucideIcons.vector(name)

internal fun isFoundationIcon(name: String): Boolean = LittlePressLucideIcons.isRegistered(name)
