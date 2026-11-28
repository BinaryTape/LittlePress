package ai.littlepress.sdk.compose

import ai.littlepress.sdk.runtime.CalculationSpec

/**
 * What this Compose renderer can draw beyond the catalog, for `render_target.capabilities`
 * in the generation request your backend sends. Pass these as they are: the service offers a
 * layout only to a renderer that declares it, and ignores names it does not know.
 *
 * - `local-calculation-v1`: an amount can be calculated on the device from the Widget's data and
 *   what the user types (a quote's total follows its quantity), with no request to the service.
 *   The seven functions and their limits come from Foundation's
 *   `ui-foundation/surface/contracts/catalog/calculation-functions.json` ([CalculationSpec]).
 * - `list-row-thumbnail`: list rows the model composes can sit side by side (a thumbnail, a
 *   text column and a figure).
 * - `list-row-tap`: such a row can be one tappable control.
 *
 * The list-row rules are in docs/architecture/renderer-visual-contract.md; the calculation rules in
 * ui-foundation/surface/README.md.
 */
object LittlePressRendererCapabilities {
    val all: List<String> = listOf(CalculationSpec.CAPABILITY, "list-row-thumbnail", "list-row-tap")
}
