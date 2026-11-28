package ai.littlepress.sdk.compose.a2ui

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.ManagedActivityResultLauncher
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * A [LittlePressFileSaver] that saves through the system "Create document" picker (the Storage
 * Access Framework's `ACTION_CREATE_DOCUMENT`, via `ActivityResultContracts.CreateDocument`).
 * The user picks the folder and may rename the file; backing out of the picker is
 * [LittlePressSaveResult.Cancelled]. Needs no storage permission.
 *
 * Call it inside an Activity's composition and pass the result to `LittlePressWidgetSurface`:
 *
 * ```kotlin
 * LittlePressWidgetSurface(bundleJson, saveFile = rememberAndroidFileSaver())
 * ```
 *
 * One picker is open at a time; a second save waits for the first. If the Activity is recreated
 * while the picker is open (a rotation, say) that save is dropped and nothing is written.
 */
@Composable
fun rememberAndroidFileSaver(): LittlePressFileSaver {
    val resolver = LocalContext.current.applicationContext.contentResolver
    val picks = remember { PickedDocument() }
    val launcher = rememberLauncherForActivityResult(CreateTypedDocument()) { uri -> picks.deliver(uri) }
    return remember(resolver, launcher) { AndroidFileSaver(resolver, launcher, picks) }
}

/** The file to create: its suggested [name] and its MIME type. */
private class DocumentRequest(val name: String, val mime: String)

/** `CreateDocument` with the MIME type of each request rather than one fixed at construction. */
private class CreateTypedDocument : ActivityResultContract<DocumentRequest, Uri?>() {
    override fun createIntent(context: Context, input: DocumentRequest): Intent =
        ActivityResultContracts.CreateDocument(input.mime).createIntent(context, input.name)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
        ActivityResultContracts.CreateDocument("*/*").parseResult(resultCode, intent)
}

/** The picker's answer, handed from the launcher's callback to the save waiting for it (both on the main thread). */
private class PickedDocument {
    var pending: CompletableDeferred<Uri?>? = null

    fun deliver(uri: Uri?) {
        pending?.complete(uri)
        pending = null
    }
}

private class AndroidFileSaver(
    private val resolver: ContentResolver,
    private val launcher: ManagedActivityResultLauncher<DocumentRequest, Uri?>,
    private val picks: PickedDocument,
) : LittlePressFileSaver {
    private val oneAtATime = Mutex()

    override suspend fun saveFile(name: String, mime: String, bytes: ByteArray): LittlePressSaveResult = oneAtATime.withLock {
        val picked = CompletableDeferred<Uri?>()
        picks.pending = picked
        // A provider types the new file by the bare type; `charset` belongs to the bytes, not the picker.
        val uri = try {
            launcher.launch(DocumentRequest(name, mime.substringBefore(';').trim()))
            picked.await()
        } finally {
            if (picks.pending === picked) picks.pending = null
        } ?: return@withLock LittlePressSaveResult.Cancelled
        withContext(Dispatchers.IO) {
            val stream = resolver.openOutputStream(uri, "w") ?: throw IOException("The picked document can't be written")
            stream.use { it.write(bytes) }
        }
        LittlePressSaveResult.Saved
    }
}
