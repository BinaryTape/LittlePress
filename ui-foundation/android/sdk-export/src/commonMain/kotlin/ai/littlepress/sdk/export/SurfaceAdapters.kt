package ai.littlepress.sdk.export

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * A validated UI action request. The Host authorizes and executes the operation.
 *
 * [payload] holds only the fields the Host bound for this action, as typed JSON values
 * resolved from the current input state, so it can go to the Host's HostBridge unchanged
 * and pass the Host's own closed payload schema. [metadata] is the LittlePress action
 * policy the compiler wrote (handler, risk, loadingBehavior, invokesModel), kept out of
 * [payload]. [itemId] names the list row the action came from, if any.
 */
data class WidgetAction(
    val surfaceId: String,
    val componentId: String,
    val name: String,
    val payload: JsonObject,
    val metadata: JsonObject = JsonObject(emptyMap()),
    val itemId: String? = null,
    val kind: WidgetActionKind = WidgetActionKind.Event,
)

enum class WidgetActionKind { Event, FunctionCall }

/** Local operation identity and original input snapshot; not a durable business receipt. */
data class WidgetActionInvocation(val id: String, val action: WidgetAction)


/** One local input edit after [valuePath] is matched to a declared input control. */
data class WidgetInputChange(
    val surfaceId: String,
    val componentId: String,
    val valuePath: String,
    val value: JsonElement,
)
