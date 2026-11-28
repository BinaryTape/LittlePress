package ai.littlepress.sdk.compose.a2ui

/**
 * Android gives every line of a paragraph with a line height the first line's ascent and descent
 * (`LineHeightStyleSpan`), whatever its mode, so a taller formula would run into the lines around
 * it. Text holding a formula is laid out with the fonts' own line spacing instead, where each line
 * grows to fit its placeholders.
 */
internal actual val answerFormulaLinesGrowWithLineHeight: Boolean = false
