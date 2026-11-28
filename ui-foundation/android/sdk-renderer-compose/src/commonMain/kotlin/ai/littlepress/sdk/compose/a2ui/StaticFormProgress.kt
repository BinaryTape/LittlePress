package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * One form's validation over its current values, the Web renderer's `validateForm`
 * (`renderer-web/src/controls/formProgress.ts`): the progress line, the submit button's muted
 * state and description, and the submit itself all read it.
 *
 * A control counts when it is drawn and can be edited: one hidden by its own or an ancestor's
 * `visible` is not drawn, and a disabled one is never checked. The shared case table is
 * `ui-foundation/surface/contracts/fixtures/renderer/form-progress.json`, synced into this module's JVM test
 * resources by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
 */
/**
 * Whether a control is marked and announced as required. A control its author disabled is never
 * checked or counted, so it is not required either; one held only for a while (the answer
 * streams, the Host disabled the form) keeps its mark, since it will be counted.
 */
internal fun staticRequiredShown(props: JsonObject): Boolean = props.flag("required") && !props.flag("disabled")

internal data class StaticFormFieldCheck(val node: StaticNode, val required: Boolean, val error: FieldValidationError?)

internal data class StaticFormValidation(val fields: List<StaticFormFieldCheck>) {
    /** Required controls that are counted (N). */
    val requiredTotal: Int get() = fields.count { it.required }
    /** Of those, the ones whose value passes (X). */
    val requiredDone: Int get() = fields.count { it.required && it.error == null }
    /** The first counted control, required or not, whose value fails: a submit stops on it. */
    val firstInvalid: StaticNode? get() = fields.firstOrNull { it.error != null }?.node
}

private fun StaticNode.hidden(): Boolean = (props["visible"] as? JsonPrimitive)?.booleanOrNull == false

internal fun staticValidateForm(form: StaticNode): StaticFormValidation {
    val fields = mutableListOf<StaticFormFieldCheck>()
    fun visit(node: StaticNode) {
        if (node.hidden()) return
        val name = canonicalStaticName(node.component)
        if (name in staticFieldComponents) {
            if (node.props.flag("disabled")) return
            fields += StaticFormFieldCheck(
                node,
                required = node.props.flag("required") && name != "lp.slider",
                error = staticFieldValidationError(node.component, node.props),
            )
            return
        }
        node.children.forEach(::visit)
    }
    form.children.forEach(::visit)
    return StaticFormValidation(fields)
}

/**
 * The submit button: [Unavailable] is truly disabled (the answer streams, the Host disabled the
 * form, or a submit is running); [Incomplete] is a working button drawn muted while required
 * fields are left; [Ready] otherwise.
 */
internal enum class StaticFormSubmitState { Unavailable, Incomplete, Ready }

internal fun staticFormSubmitState(available: Boolean, validation: StaticFormValidation): StaticFormSubmitState = when {
    !available -> StaticFormSubmitState.Unavailable
    validation.requiredDone < validation.requiredTotal -> StaticFormSubmitState.Incomplete
    else -> StaticFormSubmitState.Ready
}

/** The progress line as drawn ([shown]) and as read and announced ([spoken]). */
internal data class StaticFormProgressCopy(val shown: String, val spoken: String)

internal fun staticFormProgressCopy(done: Int, total: Int, locale: String?): StaticFormProgressCopy =
    if (isChineseLanguage(locale)) StaticFormProgressCopy("必填 $done/$total", "必填项已完成 $done 项，共 $total 项")
    else StaticFormProgressCopy("Required $done/$total", "$done of $total required fields done")

/** The submit button's description while required fields are missing. */
internal fun staticRequiredFieldsLeft(left: Int, locale: String?): String = when {
    isChineseLanguage(locale) -> "还有 $left 项必填"
    left == 1 -> "1 required field left"
    else -> "$left required fields left"
}
