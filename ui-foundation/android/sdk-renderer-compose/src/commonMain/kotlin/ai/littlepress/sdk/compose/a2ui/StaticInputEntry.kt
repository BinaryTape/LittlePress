package ai.littlepress.sdk.compose.a2ui

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * What a user types into an `lp.input-field`, which decides the keyboard it offers.
 *
 * `validation` wins over `inputType` because it is what the field accepts: a `text` field
 * validated as `phone-sg` still wants the phone pad. Only a `password` field stays a password
 * whatever it is validated as, because what it holds is secret. Web (`inputEntryHints`) and
 * SwiftUI (`staticInputEntry`) classify the same way.
 */
internal enum class StaticInputEntry { Text, Multiline, Password, Email, Url, Phone, Number, Date, Time, DateTime }

internal fun staticInputEntry(inputType: String?, validation: String?): StaticInputEntry = when {
    inputType == "textarea" -> StaticInputEntry.Multiline
    inputType == "password" -> StaticInputEntry.Password
    validation == "email" -> StaticInputEntry.Email
    validation == "url" -> StaticInputEntry.Url
    validation?.startsWith("phone-") == true -> StaticInputEntry.Phone
    validation == "number" || validation == "integer" -> StaticInputEntry.Number
    validation == "iso-date" -> StaticInputEntry.Date
    else -> when (inputType) {
        "email" -> StaticInputEntry.Email
        "url" -> StaticInputEntry.Url
        "tel" -> StaticInputEntry.Phone
        "number" -> StaticInputEntry.Number
        "date" -> StaticInputEntry.Date
        "time" -> StaticInputEntry.Time
        "datetime-local" -> StaticInputEntry.DateTime
        else -> StaticInputEntry.Text
    }
}

/**
 * The soft keyboard for one field. Structured values (addresses, numbers, dates) turn off
 * autocorrect and capitalisation, which would otherwise rewrite `mina@example.com` or a
 * phone number as it is typed. A single-line field offers "Next"; a textarea keeps Enter
 * for new lines.
 *
 * Dates and times type in the ISO form the validator accepts (`2026-10-12`, `09:30`). The
 * number pad carries `-`, so a date uses it. Neither the number nor the phone pad has `:`
 * (checked on Gboard, API 35), and Compose cannot ask for Android's date-time class, so a
 * time uses the plain ASCII keyboard without autocorrect. A date-time also needs the `T`
 * separator, so its keyboard capitalises letters.
 *
 * A password uses the password keyboard, which keeps what is typed out of the keyboard's
 * suggestions and learned words, with no autocorrect or capitalisation, whether it is shown or
 * hidden. The field never asks Android Autofill for saved credentials: it sets no content type.
 */
internal fun staticKeyboardOptions(entry: StaticInputEntry): KeyboardOptions = when (entry) {
    StaticInputEntry.Text -> KeyboardOptions(
        capitalization = KeyboardCapitalization.Sentences,
        keyboardType = KeyboardType.Text,
        imeAction = ImeAction.Next,
    )
    StaticInputEntry.Multiline -> KeyboardOptions(
        capitalization = KeyboardCapitalization.Sentences,
        keyboardType = KeyboardType.Text,
        imeAction = ImeAction.Default,
    )
    StaticInputEntry.Password -> structuredKeyboard(KeyboardType.Password)
    StaticInputEntry.Email -> structuredKeyboard(KeyboardType.Email)
    StaticInputEntry.Url -> structuredKeyboard(KeyboardType.Uri)
    StaticInputEntry.Phone -> structuredKeyboard(KeyboardType.Phone)
    StaticInputEntry.Number -> structuredKeyboard(KeyboardType.Decimal)
    StaticInputEntry.Date -> structuredKeyboard(KeyboardType.Number)
    StaticInputEntry.Time -> structuredKeyboard(KeyboardType.Ascii)
    StaticInputEntry.DateTime -> structuredKeyboard(KeyboardType.Ascii, KeyboardCapitalization.Characters)
}

private fun structuredKeyboard(
    type: KeyboardType,
    capitalization: KeyboardCapitalization = KeyboardCapitalization.None,
) = KeyboardOptions(
    capitalization = capitalization,
    autoCorrectEnabled = false,
    keyboardType = type,
    imeAction = ImeAction.Next,
)

internal fun staticKeyboardOptions(props: JsonObject): KeyboardOptions =
    staticKeyboardOptions(staticInputEntry(props.plainString("inputType"), props.plainString("validation")))

private fun JsonObject.plainString(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * What a screen reader calls a form control: its visible label. The visible label marks a
 * required field with a red `*`, which TalkBack would read as "star", so the spoken name
 * says "required" instead, as Web's `required` attribute makes a browser announce it.
 * The label text drawn next to the control is then hidden, so the name is heard once.
 */
internal fun staticFieldAccessibleName(label: String?, required: Boolean): String {
    val name = label?.takeIf { it.isNotBlank() } ?: "Field"
    return if (required) "$name, required" else name
}
