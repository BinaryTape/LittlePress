package ai.littlepress.demo

import ai.littlepress.demo.live.LiveTokenStore
import ai.littlepress.demo.live.usableOrigin
import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * What the Studio page shows, kept outside the composition: the Activity is rebuilt when the
 * system settings change (dark mode, font size, rotation), and a generated Report or Widget, or
 * one still being generated, must survive that. The result can be large, so it is kept in memory
 * here rather than in the saved instance state.
 */
internal class StudioModel(application: Application) : AndroidViewModel(application) {
    data class Ui(
        val running: Boolean = false,
        val failure: StudioReportError? = null,
        val report: ReportSample? = null,
        /** The completed Widget's `SurfaceArtifact` JSON. */
        val widget: String? = null,
        /** The question the shown Widget answers. */
        val widgetQuestion: String = "",
        /** Which generation the shown Widget comes from: a new one is a new surface. */
        val widgetRun: Int = 0,
    )

    private val state = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = state.asStateFlow()
    private var job: Job? = null

    fun generate(kind: StudioKind, endpoint: String, address: String, token: String, question: String, material: String, chinese: Boolean) {
        job?.cancel()
        val run = state.value.widgetRun + 1
        state.update { it.copy(running = true, failure = null, widgetRun = run) }
        job = viewModelScope.launch {
            try {
                if (kind == StudioKind.WIDGET) {
                    // The Widget is drawn as it is built; the completed one replaces the last partial.
                    val artifact = StudioReportClient.generateWidget(endpoint, token, question, material, chinese) { partial ->
                        state.update { if (it.widgetRun == run) it.copy(widget = partial, widgetQuestion = question) else it }
                    }
                    keepToken(address, token)
                    state.update { if (it.widgetRun == run) it.copy(widget = artifact, widgetQuestion = question) else it }
                } else {
                    val report = StudioReportClient.generate(endpoint, token, question, material, chinese)
                    keepToken(address, token)
                    state.update { if (it.widgetRun == run) it.copy(report = report) else it }
                }
            } catch (error: StudioReportError) {
                // A Widget that failed half way is not shown as if it were the answer.
                state.update { if (it.widgetRun != run) it else it.copy(failure = error, widget = if (kind == StudioKind.WIDGET) null else it.widget) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } finally {
                // A stopped or replaced run finishes after the next one has started: only this
                // run's own state is changed here.
                state.update { if (it.widgetRun == run) it.copy(running = false) else it }
            }
        }
    }

    /** "Stop waiting": closes the connection; a half-built Widget is dropped and the form shows again. */
    fun stop() {
        job?.cancel()
        job = null
        // A new run number: anything the stopped run still delivers is ignored.
        state.update { it.copy(running = false, widget = null, widgetRun = it.widgetRun + 1) }
    }

    /** Back to the form for another question. */
    fun clearResult() = state.update { it.copy(report = null, widget = null) }

    /** Leaving the page: nothing of it is kept for the next visit. */
    fun leave() {
        stop()
        // The run number keeps counting, so a run stopped here can never match a later one.
        state.value = Ui(widgetRun = state.value.widgetRun)
    }

    private fun keepToken(address: String, token: String) {
        usableOrigin(address)?.let { LiveTokenStore.write(getApplication(), it, token) }
    }
}
