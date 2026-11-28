package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged

/**
 * What an enclosing `lp.form` tells the controls inside it.
 *
 * [showErrors] turns on after the first refused submit; from then on each control shows its
 * local message and keeps it live while the user edits, the way Web shows messages as the
 * user types. [reveal] names the first control that failed on the latest submit: a tab
 * holding it switches to it and the control takes focus. [disabled] is the form's own
 * `disabled`, which Web applies to every field through its `<fieldset>`.
 */
internal data class StaticFormState(
    val showErrors: Boolean = false,
    val disabled: Boolean = false,
    val reveal: StaticFormReveal? = null,
)

/** One refused submit; [attempt] makes a repeated submit on the same field refocus it. */
internal data class StaticFormReveal(val nodeId: String, val attempt: Int)

internal val LocalStaticForm = compositionLocalOf { StaticFormState() }

/** Web dims a disabled `button` to 0.55; Host-disabled controls use the same step here. */
internal const val staticDisabledControlAlpha = 0.55f

/** Whether the Host locked this control, directly, through its form, or while the answer streams. */
internal fun StaticFormState.locks(node: StaticNode, context: StaticRenderContext? = null): Boolean =
    disabled || node.props.flag("disabled") || context?.answerStreaming == true

/**
 * Dims a Host-disabled control. A read-only preview is disabled too but keeps full contrast,
 * as the visual contract requires, so only an interactive surface dims.
 */
internal fun Modifier.hostDisabledAlpha(interactive: Boolean, disabled: Boolean): Modifier =
    if (interactive && disabled) alpha(staticDisabledControlAlpha) else this

/**
 * Moves focus to this control when a refused submit names it; TalkBack follows input focus,
 * and a focused control is scrolled into view.
 *
 * `clickable`, `toggleable` and `selectable` controls (select, checkbox, choice rows) only
 * take focus in keyboard mode, so after a touch submit the request used to fail quietly and
 * focus stayed on the submit button. While a reveal targets this control it may take focus
 * in touch mode too. Once focus moves on, the control is back to the system default and a
 * later tap elsewhere never lands focus on it.
 */
@Composable
internal fun Modifier.focusOnReveal(node: StaticNode): Modifier {
    val reveal = LocalStaticForm.current.reveal
    val requester = remember(node.id) { FocusRequester() }
    // Plain fields, not snapshot state: focus properties read them when focus is requested,
    // and a state read would let a later reset clear the focus it just granted.
    val gate = remember(node.id) { RevealFocusGate() }
    LaunchedEffect(reveal) {
        if (reveal?.nodeId != node.id) return@LaunchedEffect
        gate.revealing = true
        val focused = try {
            requester.requestFocus(FocusDirection.Enter)
        } catch (_: IllegalStateException) {
            // No focus target is attached, e.g. while the control leaves composition.
            false
        }
        if (!focused) gate.revealing = false
    }
    return focusRequester(requester)
        .focusProperties { if (gate.revealing) canFocus = true }
        .onFocusChanged { state ->
            if (state.hasFocus) gate.focused = true
            else if (gate.focused) {
                gate.focused = false
                gate.revealing = false
            }
        }
}

private class RevealFocusGate {
    var revealing = false
    var focused = false
}

/**
 * The local message a control shows: once its form has refused a submit, or at once when a local
 * calculation reads it, since the amounts depending on it only say they are unavailable (Web
 * shows every field's message as it is typed). Integer rules read the surface language.
 */
@Composable
internal fun visibleFieldError(node: StaticNode, context: StaticRenderContext): String? {
    val readByCalculation = node.valuePath?.let { it in context.calculationInputs } == true
    val error = when {
        readByCalculation -> staticCalculationFieldError(node)
        LocalStaticForm.current.showErrors -> staticFieldValidationError(node.component, node.props)
        else -> null
    } ?: return null
    return staticFieldErrorMessage(error, node.props, staticSurfaceLanguage(context.rendererHints))
}
