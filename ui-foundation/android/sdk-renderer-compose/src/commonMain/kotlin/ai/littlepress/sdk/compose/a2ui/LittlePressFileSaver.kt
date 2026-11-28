package ai.littlepress.sdk.compose.a2ui

/** What a [LittlePressFileSaver] did with a file. Throwing from [LittlePressFileSaver.saveFile] means it failed. */
enum class LittlePressSaveResult { Saved, Cancelled }

/**
 * Host hook that saves a file an answer's `LPDownload_Default` (`lp.download`) button exports.
 *
 * The renderer has already serialised the bound data (CSV or JSON, at most 1 MiB) and sanitised
 * [name], which always ends in `.csv` or `.json`; [mime] is `text/csv;charset=utf-8` or
 * `application/json`. Return [LittlePressSaveResult.Saved] once the bytes are stored,
 * [LittlePressSaveResult.Cancelled] when the user backed out, and throw when saving failed.
 * The call runs on the surface's composition scope and may suspend for as long as a system
 * dialog is open; the button ignores further taps until it returns.
 *
 * Without a saver the download button is not drawn. On Android, `rememberAndroidFileSaver()`
 * saves through the system "Create document" picker.
 */
fun interface LittlePressFileSaver {
    suspend fun saveFile(name: String, mime: String, bytes: ByteArray): LittlePressSaveResult
}
