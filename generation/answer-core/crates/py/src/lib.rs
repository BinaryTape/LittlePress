//! Thin PyO3 binding over `littlepress-answer-core`.

use littlepress_answer_core::{
    CodeToken, CoreError, HostCallbacks, SmokeCompileRequest, TypesetOutput,
    compile_smoke as core_compile_smoke, compiler, download, engine_info as core_engine_info,
    guide, host_values, markdown, mdx, registry, resolve_pointer as core_resolve_pointer,
    streaming, svg,
};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::thread::{self, ThreadId};

use pyo3::exceptions::{PyRuntimeError, PyValueError};
use pyo3::prelude::*;

/// Host callbacks held as GIL-independent handles, so a compile can run with the GIL released
/// and take it back only for the moments a callback actually runs Python.
struct PyHostCallbacks {
    typeset_callback: Option<Py<PyAny>>,
    highlight_callback: Option<Py<PyAny>>,
    script_check_callback: Option<Py<PyAny>>,
    validate_payload_callback: Option<Py<PyAny>>,
    /// First Python exception raised by a callback. The core treats callback failures as
    /// "no result", so the exception is parked here and re-raised once the core call returns.
    error: Mutex<Option<PyErr>>,
}

impl Default for PyHostCallbacks {
    fn default() -> Self {
        Self {
            typeset_callback: None,
            highlight_callback: None,
            script_check_callback: None,
            validate_payload_callback: None,
            error: Mutex::new(None),
        }
    }
}

impl PyHostCallbacks {
    /// Take the GIL, run `f`, and park any exception it raises. Returns `None` on an exception.
    fn with_gil<R>(&self, f: impl FnOnce(Python<'_>) -> PyResult<R>) -> Option<R> {
        match Python::with_gil(f) {
            Ok(value) => Some(value),
            Err(err) => {
                self.record(err);
                None
            }
        }
    }

    fn record(&self, err: PyErr) {
        let mut slot = self
            .error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.is_none() {
            *slot = Some(err);
        }
    }

    fn take_error(&self) -> Option<PyErr> {
        self.error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }
}

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".to_string()
    }
}

/// Run a core call with the GIL released: re-raise any exception a Python callback raised, and
/// turn a Rust panic into an ordinary `RuntimeError` instead of PyO3's `BaseException`-derived
/// `PanicException`. Other Python threads run while the core works; each callback takes the
/// GIL back for its own duration only.
fn guarded<T: Send>(
    py: Python<'_>,
    callbacks: &PyHostCallbacks,
    f: impl FnOnce() -> PyResult<T> + Send,
) -> PyResult<T> {
    let result = catch_unwind(AssertUnwindSafe(|| py.allow_threads(f)));
    if let Some(err) = callbacks.take_error() {
        return Err(err);
    }
    result.unwrap_or_else(|payload| {
        Err(PyRuntimeError::new_err(format!(
            "answer core panicked: {}",
            panic_message(payload.as_ref())
        )))
    })
}

/// Extract a callback's string result the way the core expects it: `None` for a Python `None`
/// or a non-string value, without parking an error.
fn string_result(result: &Bound<'_, PyAny>) -> Option<String> {
    if result.is_none() {
        return None;
    }
    result.extract::<String>().ok()
}

impl HostCallbacks for PyHostCallbacks {
    fn has_error(&self) -> bool {
        self.error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    fn typeset_formula(&self, tex: &str, display: bool) -> Option<TypesetOutput> {
        let cb = self.typeset_callback.as_ref()?;
        let json_str = self
            .with_gil(|py| Ok(string_result(&cb.bind(py).call1((tex, display))?)))
            .flatten()?;
        serde_json::from_str(&json_str).ok()
    }

    fn highlight_code(&self, code: &str, language: &str) -> Option<Vec<CodeToken>> {
        let cb = self.highlight_callback.as_ref()?;
        let json_str = self
            .with_gil(|py| Ok(string_result(&cb.bind(py).call1((code, language))?)))
            .flatten()?;
        serde_json::from_str(&json_str).ok()
    }

    fn check_script(&self, program: &str) -> Option<mdx::state::ScriptCheckOutput> {
        let cb = self.script_check_callback.as_ref()?;
        let json_str = self
            .with_gil(|py| Ok(string_result(&cb.bind(py).call1((program,))?)))
            .flatten()?;
        serde_json::from_str(&json_str).ok()
    }

    fn validate_payload(
        &self,
        schema: &serde_json::Value,
        payload: &serde_json::Value,
    ) -> Result<(), String> {
        let Some(cb) = self.validate_payload_callback.as_ref() else {
            return mdx::interactive::validate_payload_default(schema, payload);
        };
        let schema_json = serde_json::to_string(schema).unwrap_or_else(|_| "{}".to_string());
        let payload_json = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
        // Three outcomes: the callback raised (parked, treated as a refusal), returned `None`
        // (accepted), or returned a string (empty accepts, otherwise the refusal detail). A
        // non-string result is a refusal without detail.
        let outcome = self.with_gil(|py| {
            let result = cb.bind(py).call1((schema_json, payload_json))?;
            if result.is_none() {
                return Ok(Ok(()));
            }
            Ok(match result.extract::<String>() {
                Ok(detail) if !detail.is_empty() => Err(detail),
                Ok(_) => Ok(()),
                Err(_) => Err("payload".to_string()),
            })
        });
        outcome.unwrap_or_else(|| Err("payload".to_string()))
    }
}

fn core_error_to_py(err: CoreError) -> PyErr {
    let payload = serde_json::to_string(&err).unwrap_or_else(|_| err.message.clone());
    PyValueError::new_err(payload)
}

#[pyfunction]
fn engine_info() -> PyResult<String> {
    serde_json::to_string(&core_engine_info())
        .map_err(|err| PyValueError::new_err(format!("failed to serialize engine info: {err}")))
}

#[pyfunction]
fn authoring_guide() -> &'static str {
    guide::authoring_guide()
}

#[pyfunction]
fn authoring_guide_sha256() -> String {
    guide::authoring_guide_sha256()
}

#[pyfunction]
fn resolve_pointer(data_json: &str, pointer: &str) -> PyResult<String> {
    let doc: serde_json::Value = serde_json::from_str(data_json).map_err(|err| {
        core_error_to_py(CoreError::new("invalid_json", "/data", err.to_string()))
    })?;
    let resolved = core_resolve_pointer(&doc, pointer);
    serde_json::to_string(&resolved)
        .map_err(|err| PyValueError::new_err(format!("failed to serialize pointer result: {err}")))
}

#[pyfunction]
#[pyo3(signature = (value, max_len=host_values::MAX_HTTPS_URL_LENGTH))]
fn https_url(value: &str, max_len: usize) -> Option<String> {
    host_values::https_url(value, max_len)
}

#[pyfunction]
#[pyo3(signature = (value, max_len=host_values::MAX_HTTPS_URL_LENGTH))]
fn ascii_https_url(value: &str, max_len: usize) -> Option<String> {
    host_values::ascii_https_url(value, max_len)
}

#[pyfunction]
#[pyo3(signature = (value, max_len=None))]
fn image_reference(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::image_reference(value, max_len)
}

#[pyfunction]
#[pyo3(signature = (value, max_len=host_values::MAX_HTTPS_URL_LENGTH))]
fn link_reference(value: &str, max_len: usize) -> Option<String> {
    host_values::link_reference(value, max_len)
}

#[pyfunction]
fn display_text(value: &str, max_len: usize) -> Option<String> {
    host_values::display_text(value, max_len)
}

#[pyfunction]
#[pyo3(signature = (value, max_len=host_values::MAX_STABLE_ID_LENGTH))]
fn stable_id(value: &str, max_len: usize) -> Option<String> {
    host_values::stable_id(value, max_len)
}

#[pyfunction]
fn nfc_key(value: &str) -> String {
    host_values::nfc_key(value)
}

#[pyfunction]
fn has_duplicate_nfc_ids(ids: Vec<String>) -> bool {
    host_values::has_duplicate_nfc_ids(ids.iter().map(String::as_str))
}

#[pyfunction]
fn safe_filename(name: &str, format: &str) -> String {
    download::safe_filename(name, format)
}

#[pyfunction]
fn table_shape(value_json: &str) -> PyResult<Option<String>> {
    let value: serde_json::Value = serde_json::from_str(value_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::table_shape(&value).map(|shape| match shape {
        download::TableShape::Objects => "objects".to_string(),
        download::TableShape::Rows => "rows".to_string(),
    }))
}

#[pyfunction]
fn unicode_clash(rows_json: &str, columns: Vec<String>) -> PyResult<Option<String>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::unicode_clash(&rows, &columns).map(str::to_string))
}

#[pyfunction]
fn leading_bom(rows_json: &str, columns: Vec<String>) -> PyResult<bool> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::leading_bom(&rows, &columns))
}

#[pyfunction]
fn exported(path: &str, exports: Vec<String>) -> bool {
    download::exported(path, &exports)
}

#[pyfunction]
fn svg_program(markup: &str) -> PyResult<(String, String)> {
    svg::svg_program(markup)
        .map(|res| (res.program, res.fallback))
        .map_err(|err| core_error_to_py(CoreError::new(err.code, "", err.detail)))
}

#[pyfunction]
fn svg_fallback(markup: &str) -> String {
    svg::svg_fallback(markup)
}

#[pyfunction]
fn hold_unclosed_marks(block: &str) -> String {
    streaming::hold_unclosed_marks(block)
}

#[pyfunction]
#[pyo3(signature = (text, lpmdx=false))]
fn open_tail(text: &str, lpmdx: bool) -> String {
    streaming::open_tail(text, lpmdx)
}

#[pyfunction]
#[pyo3(signature = (text, final_frame=true, highlight_callback=None))]
fn compile_partial_markdown(
    py: Python<'_>,
    text: &str,
    final_frame: bool,
    highlight_callback: Option<Py<PyAny>>,
) -> PyResult<String> {
    let callbacks = PyHostCallbacks {
        highlight_callback,
        ..Default::default()
    };
    guarded(py, &callbacks, || {
        let compiled = streaming::compile_partial_markdown(text, final_frame, &callbacks);
        serde_json::to_string(&compiled).map_err(|err| {
            PyValueError::new_err(format!("failed to serialize compiled answer: {err}"))
        })
    })
}

#[pyfunction]
#[pyo3(signature = (markdown, surface_id, catalog_id, done=true, widget_messages_json=None, highlight_callback=None))]
fn compile_markdown_answer(
    py: Python<'_>,
    markdown: &str,
    surface_id: &str,
    catalog_id: &str,
    done: bool,
    widget_messages_json: Option<&str>,
    highlight_callback: Option<Py<PyAny>>,
) -> PyResult<String> {
    let widget_messages: Option<Vec<serde_json::Value>> = match widget_messages_json {
        Some(raw) => Some(serde_json::from_str(raw).map_err(|err| {
            core_error_to_py(CoreError::new("invalid_widget", "/widget", err.to_string()))
        })?),
        None => None,
    };
    let callbacks = PyHostCallbacks {
        highlight_callback,
        ..Default::default()
    };
    guarded(py, &callbacks, || {
        let bundle = compiler::compile_markdown_answer(
            markdown,
            surface_id,
            catalog_id,
            done,
            widget_messages.as_deref(),
            &callbacks,
        )
        .map_err(core_error_to_py)?;
        serde_json::to_string(&bundle)
            .map_err(|err| PyValueError::new_err(format!("failed to serialize bundle: {err}")))
    })
}

#[pyfunction]
#[pyo3(signature = (text, options_json=None, highlight_callback=None, typeset_callback=None, script_check_callback=None, validate_payload_callback=None, open_tail=None))]
fn compile_lpmdx(
    py: Python<'_>,
    text: &str,
    options_json: Option<&str>,
    highlight_callback: Option<Py<PyAny>>,
    typeset_callback: Option<Py<PyAny>>,
    script_check_callback: Option<Py<PyAny>>,
    validate_payload_callback: Option<Py<PyAny>>,
    open_tail: Option<Py<PyAny>>,
) -> PyResult<String> {
    let opts: mdx::LpMdxOptions = match options_json {
        Some(raw) => serde_json::from_str(raw).map_err(|err| {
            core_error_to_py(CoreError::new("invalid_options", "", err.to_string()))
        })?,
        None => mdx::LpMdxOptions::default(),
    };
    let callbacks = PyHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: Mutex::new(None),
    };
    guarded(py, &callbacks, || {
        let prepare_tail = |source: &str| {
            let Some(callback) = &open_tail else { return source.to_owned() };
            callbacks.with_gil(|py| callback.bind(py).call1((source,))?.extract::<String>())
                .unwrap_or_else(|| source.to_owned())
        };
        let compiled = mdx::compile_lpmdx(text, &opts, &prepare_tail, &callbacks);
        serde_json::to_string(&compiled_to_json(&compiled)).map_err(|err| {
            PyValueError::new_err(format!("failed to serialize compiled answer: {err}"))
        })
    })
}

#[pyfunction]
#[pyo3(signature = (text, format="markdown", options_json=None, highlight_callback=None, typeset_callback=None, script_check_callback=None, validate_payload_callback=None))]
fn compile_partial(
    py: Python<'_>,
    text: &str,
    format: &str,
    options_json: Option<&str>,
    highlight_callback: Option<Py<PyAny>>,
    typeset_callback: Option<Py<PyAny>>,
    script_check_callback: Option<Py<PyAny>>,
    validate_payload_callback: Option<Py<PyAny>>,
) -> PyResult<String> {
    let opts: mdx::LpMdxOptions = match options_json {
        Some(raw) => serde_json::from_str(raw).map_err(|err| {
            core_error_to_py(CoreError::new("invalid_options", "", err.to_string()))
        })?,
        None => mdx::LpMdxOptions::default(),
    };
    let callbacks = PyHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: Mutex::new(None),
    };
    guarded(py, &callbacks, || {
        let compiled = streaming::compile_partial(text, format, &opts, &callbacks);
        serde_json::to_string(&compiled_to_json(&compiled)).map_err(|err| {
            PyValueError::new_err(format!("failed to serialize compiled answer: {err}"))
        })
    })
}

fn compiled_to_json(compiled: &littlepress_answer_core::markdown::Compiled) -> serde_json::Value {
    let scripts_b64 = mdx::interactive::script_assets_to_base64(&compiled.scripts);
    serde_json::json!({
        "top": compiled.top,
        "components": compiled.components,
        "data": compiled.data,
        "diagnostics": compiled.diagnostics,
        "open_last": compiled.open_last,
        "scripts": scripts_b64,
        "math_overflow": compiled.math_overflow,
    })
}

#[pyfunction]
#[pyo3(signature = (request_json, highlight_callback=None, typeset_callback=None, script_check_callback=None, validate_payload_callback=None))]
fn compile_answer(
    py: Python<'_>,
    request_json: &str,
    highlight_callback: Option<Py<PyAny>>,
    typeset_callback: Option<Py<PyAny>>,
    script_check_callback: Option<Py<PyAny>>,
    validate_payload_callback: Option<Py<PyAny>>,
) -> PyResult<String> {
    let request: compiler::CompileAnswerRequest = serde_json::from_str(request_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_request", "", err.to_string())))?;
    let callbacks = PyHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: Mutex::new(None),
    };
    guarded(py, &callbacks, || {
        let response =
            compiler::compile_answer_request(&request, &callbacks).map_err(core_error_to_py)?;
        serde_json::to_string(&response).map_err(|err| {
            PyValueError::new_err(format!("failed to serialize answer bundle: {err}"))
        })
    })
}

#[pyclass(name = "AnswerStream")]
struct PyAnswerStream {
    /// Behind a mutex so two Python threads driving one stream wait for each other, as they
    /// did when the GIL serialised them, instead of failing PyO3's borrow check now that the
    /// compile runs with the GIL released. It is only ever locked with the GIL released, so a
    /// thread waiting for it never holds the GIL that the holder's callbacks need.
    inner: Mutex<streaming::AnswerStream>,
    /// The thread inside `inner` while it is locked. A host callback runs on that thread, so a
    /// callback that calls back into its own stream finds itself here and gets an error,
    /// where locking again would wait forever.
    holder: Mutex<Option<ThreadId>>,
}

const REENTRANT_STREAM: &str = "AnswerStream is already compiling on this thread: a callback \
    cannot call feed(), finish() or scripts_base64() on the stream that is calling it";

/// The stream lock plus its holder entry; dropping it clears the entry before the lock is
/// released, also when the core panics.
struct StreamGuard<'a> {
    holder: &'a Mutex<Option<ThreadId>>,
    stream: MutexGuard<'a, streaming::AnswerStream>,
}

impl Drop for StreamGuard<'_> {
    fn drop(&mut self) {
        *self
            .holder
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

impl PyAnswerStream {
    /// Lock the stream. Call with the GIL released. Another thread's compile is waited for; a
    /// call from the thread that already holds the stream (a re-entrant callback) is an error.
    fn lock_stream(&self) -> PyResult<StreamGuard<'_>> {
        let me = thread::current().id();
        let stream = match self.inner.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => {
                let held_here = *self
                    .holder
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    == Some(me);
                if held_here {
                    return Err(PyRuntimeError::new_err(REENTRANT_STREAM));
                }
                self.inner
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
            }
        };
        *self
            .holder
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(me);
        Ok(StreamGuard {
            holder: &self.holder,
            stream,
        })
    }
}

#[pymethods]
impl PyAnswerStream {
    #[new]
    #[pyo3(signature = (surface_id, catalog_id, min_interval=streaming::MIN_INTERVAL_SECONDS, format="markdown", options_json=None))]
    fn new(
        surface_id: String,
        catalog_id: String,
        min_interval: f64,
        format: &str,
        options_json: Option<&str>,
    ) -> PyResult<Self> {
        let opts: mdx::LpMdxOptions = match options_json {
            Some(raw) => serde_json::from_str(raw).map_err(|err| {
                core_error_to_py(CoreError::new("invalid_options", "", err.to_string()))
            })?,
            None => mdx::LpMdxOptions::default(),
        };
        Ok(Self {
            inner: Mutex::new(
                streaming::AnswerStream::new(surface_id, catalog_id)
                    .with_min_interval(min_interval)
                    .with_format(format)
                    .with_options(opts),
            ),
            holder: Mutex::new(None),
        })
    }

    #[pyo3(signature = (delta, now_seconds, highlight_callback=None, typeset_callback=None, script_check_callback=None, validate_payload_callback=None))]
    fn feed(
        &self,
        py: Python<'_>,
        delta: &str,
        now_seconds: f64,
        highlight_callback: Option<Py<PyAny>>,
        typeset_callback: Option<Py<PyAny>>,
        script_check_callback: Option<Py<PyAny>>,
        validate_payload_callback: Option<Py<PyAny>>,
    ) -> PyResult<String> {
        let callbacks = PyHostCallbacks {
            typeset_callback,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: Mutex::new(None),
        };
        guarded(py, &callbacks, || {
            let mut guard = self.lock_stream()?;
            let messages = guard.stream.feed(delta, now_seconds, &callbacks);
            serde_json::to_string(&messages).map_err(|err| {
                PyValueError::new_err(format!("failed to serialize messages: {err}"))
            })
        })
    }

    #[pyo3(signature = (highlight_callback=None, typeset_callback=None, script_check_callback=None, validate_payload_callback=None))]
    fn finish(
        &self,
        py: Python<'_>,
        highlight_callback: Option<Py<PyAny>>,
        typeset_callback: Option<Py<PyAny>>,
        script_check_callback: Option<Py<PyAny>>,
        validate_payload_callback: Option<Py<PyAny>>,
    ) -> PyResult<String> {
        let callbacks = PyHostCallbacks {
            typeset_callback,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: Mutex::new(None),
        };
        guarded(py, &callbacks, || {
            let mut guard = self.lock_stream()?;
            let messages = guard.stream.finish(&callbacks);
            serde_json::to_string(&messages).map_err(|err| {
                PyValueError::new_err(format!("failed to serialize messages: {err}"))
            })
        })
    }

    fn scripts_base64(&self, py: Python<'_>) -> PyResult<String> {
        // The lock is taken with the GIL released: a feed() on another thread holds it while its
        // callbacks wait for the GIL, so holding the GIL here while waiting would deadlock.
        py.allow_threads(|| {
            let guard = self.lock_stream()?;
            let map = mdx::interactive::script_assets_to_base64(&guard.stream.scripts);
            serde_json::to_string(&map).map_err(|err| {
                PyValueError::new_err(format!("failed to serialize scripts: {err}"))
            })
        })
    }

    fn set_options(&self, py: Python<'_>, options_json: &str) -> PyResult<()> {
        let opts: mdx::LpMdxOptions = serde_json::from_str(options_json).map_err(|err| {
            core_error_to_py(CoreError::new("invalid_options", "", err.to_string()))
        })?;
        py.allow_threads(|| {
            let mut guard = self.lock_stream()?;
            guard.stream.set_options(opts);
            Ok(())
        })
    }

    fn pop_trailing_replacement(&self, py: Python<'_>) -> PyResult<()> {
        py.allow_threads(|| {
            let mut guard = self.lock_stream()?;
            guard.stream.pop_trailing_replacement();
            Ok(())
        })
    }

    fn append_text_only(&self, py: Python<'_>, delta: &str) -> PyResult<()> {
        py.allow_threads(|| {
            let mut guard = self.lock_stream()?;
            guard.stream.append_text_only(delta);
            Ok(())
        })
    }
}

#[pyfunction]
fn tag_attrs_json() -> PyResult<String> {
    serde_json::to_string(&registry::tag_attrs_json())
        .map_err(|err| PyValueError::new_err(format!("failed to serialize tag_attrs: {err}")))
}

#[pyfunction]
fn icon_names() -> Vec<&'static str> {
    mdx::icons::ICON_NAMES.to_vec()
}

#[pyfunction]
#[pyo3(signature = (text, final_frame=true))]
fn extract_script_programs(text: &str, final_frame: bool) -> Vec<String> {
    mdx::extract_script_programs(text, final_frame)
}

#[pyfunction]
fn link_target(href: &str) -> Option<String> {
    markdown::link_target(href)
}

#[pyfunction]
fn plain_text(component_json: &str) -> PyResult<String> {
    let val: serde_json::Value = serde_json::from_str(component_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(markdown::plain_text(&val))
}

#[pyfunction]
fn normalize_input_bound(value: &str, input_type: &str) -> Option<String> {
    mdx::interactive::normalize_input_bound(value, input_type)
}

#[pyfunction]
fn data_writes(data_json: &str) -> PyResult<String> {
    let map: serde_json::Map<String, serde_json::Value> = serde_json::from_str(data_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let writes = streaming::data_writes(&map);
    serde_json::to_string(&writes)
        .map_err(|err| PyValueError::new_err(format!("failed to serialize data_writes: {err}")))
}

#[pyfunction]
fn append_widget(
    components_json: &str,
    data_model_json: &str,
    widget_messages_json: &str,
) -> PyResult<String> {
    let components: Vec<serde_json::Value> = serde_json::from_str(components_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let data_model: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(data_model_json)
            .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let widget_messages: Vec<serde_json::Value> = serde_json::from_str(widget_messages_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let (out_components, out_data) =
        compiler::append_widget(&components, &data_model, &widget_messages)
            .map_err(core_error_to_py)?;
    serde_json::to_string(&serde_json::json!([out_components, out_data]))
        .map_err(|err| PyValueError::new_err(format!("failed to serialize append_widget: {err}")))
}

#[pyfunction]
fn fold_messages(messages_json: &str) -> PyResult<String> {
    let messages: Vec<serde_json::Value> = serde_json::from_str(messages_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let (comps, data) = compiler::fold_messages(&messages).map_err(core_error_to_py)?;
    serde_json::to_string(&serde_json::json!([comps, data]))
        .map_err(|err| PyValueError::new_err(format!("failed to serialize fold_messages: {err}")))
}

#[pyfunction]
fn set_pointer(document_json: &str, pointer: &str, value_json: &str) -> PyResult<String> {
    let doc: serde_json::Value = serde_json::from_str(document_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let val: serde_json::Value = serde_json::from_str(value_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_json", "", err.to_string())))?;
    let out = compiler::set_pointer(doc, pointer, val).map_err(core_error_to_py)?;
    serde_json::to_string(&out)
        .map_err(|err| PyValueError::new_err(format!("failed to serialize set_pointer: {err}")))
}

fn byte_to_char_offset(text: &str, byte_idx: usize) -> usize {
    text[..byte_idx.min(text.len())].chars().count()
}

fn char_to_byte_offset(text: &str, char_idx: usize) -> Option<usize> {
    let mut chars = text.char_indices();
    if let Some((b, _)) = chars.nth(char_idx) {
        Some(b)
    } else if char_idx == text.chars().count() {
        Some(text.len())
    } else {
        None
    }
}

#[pyfunction]
#[pyo3(signature = (text, start=0))]
fn parse_tag(text: &str, start: usize) -> PyResult<String> {
    let Some(byte_start) = char_to_byte_offset(text, start) else {
        return Ok(r#"["invalid",null]"#.to_string());
    };
    let (status, maybe_tag) = mdx::scan::parse_tag(text, byte_start);
    let payload = match (status, maybe_tag) {
        (mdx::scan::ParseStatus::Ok, Some(mut tag)) => {
            tag.start = byte_to_char_offset(text, tag.start);
            tag.end = byte_to_char_offset(text, tag.end);
            serde_json::json!(["ok", tag])
        }
        (mdx::scan::ParseStatus::Partial, _) => serde_json::json!(["partial", null]),
        _ => serde_json::json!(["invalid", null]),
    };
    serde_json::to_string(&payload)
        .map_err(|err| PyValueError::new_err(format!("failed to serialize parse_tag: {err}")))
}

#[pyfunction]
#[pyo3(signature = (text, final_frame=true))]
fn scan_tags(text: &str, final_frame: bool) -> PyResult<String> {
    let mut scanned = mdx::scan::scan(text, final_frame);
    for item in &mut scanned.items {
        match item {
            mdx::scan::ScanItem::Text(t) => {
                t.start = byte_to_char_offset(text, t.start);
                t.end = byte_to_char_offset(text, t.end);
            }
            mdx::scan::ScanItem::Tag(tag) => {
                tag.start = byte_to_char_offset(text, tag.start);
                tag.end = byte_to_char_offset(text, tag.end);
            }
        }
    }
    scanned.partial = scanned.partial.map(|b| byte_to_char_offset(text, b));
    if let Some(ref mut raw) = scanned.raw_unclosed {
        raw.start = byte_to_char_offset(text, raw.start);
        raw.end = byte_to_char_offset(text, raw.end);
    }
    scanned.esm = scanned
        .esm
        .into_iter()
        .map(|b| byte_to_char_offset(text, b))
        .collect();
    serde_json::to_string(&scanned)
        .map_err(|err| PyValueError::new_err(format!("failed to serialize scan: {err}")))
}

#[pyfunction]
#[pyo3(signature = (request_json, typeset_callback=None))]
fn compile_smoke(
    py: Python<'_>,
    request_json: &str,
    typeset_callback: Option<Py<PyAny>>,
) -> PyResult<String> {
    let request: SmokeCompileRequest = serde_json::from_str(request_json)
        .map_err(|err| core_error_to_py(CoreError::new("invalid_request", "", err.to_string())))?;
    let callbacks = PyHostCallbacks {
        typeset_callback,
        ..Default::default()
    };
    guarded(py, &callbacks, || {
        let compiled = core_compile_smoke(&request, &callbacks).map_err(core_error_to_py)?;
        serde_json::to_string(&compiled).map_err(|err| {
            PyValueError::new_err(format!("failed to serialize compile result: {err}"))
        })
    })
}

#[pymodule]
fn _littlepress_answer_core(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<PyAnswerStream>()?;
    m.add_function(wrap_pyfunction!(engine_info, m)?)?;
    m.add_function(wrap_pyfunction!(authoring_guide, m)?)?;
    m.add_function(wrap_pyfunction!(authoring_guide_sha256, m)?)?;
    m.add_function(wrap_pyfunction!(resolve_pointer, m)?)?;
    m.add_function(wrap_pyfunction!(https_url, m)?)?;
    m.add_function(wrap_pyfunction!(ascii_https_url, m)?)?;
    m.add_function(wrap_pyfunction!(image_reference, m)?)?;
    m.add_function(wrap_pyfunction!(link_reference, m)?)?;
    m.add_function(wrap_pyfunction!(display_text, m)?)?;
    m.add_function(wrap_pyfunction!(stable_id, m)?)?;
    m.add_function(wrap_pyfunction!(nfc_key, m)?)?;
    m.add_function(wrap_pyfunction!(has_duplicate_nfc_ids, m)?)?;
    m.add_function(wrap_pyfunction!(safe_filename, m)?)?;
    m.add_function(wrap_pyfunction!(table_shape, m)?)?;
    m.add_function(wrap_pyfunction!(unicode_clash, m)?)?;
    m.add_function(wrap_pyfunction!(leading_bom, m)?)?;
    m.add_function(wrap_pyfunction!(exported, m)?)?;
    m.add_function(wrap_pyfunction!(svg_program, m)?)?;
    m.add_function(wrap_pyfunction!(svg_fallback, m)?)?;
    m.add_function(wrap_pyfunction!(hold_unclosed_marks, m)?)?;
    m.add_function(wrap_pyfunction!(open_tail, m)?)?;
    m.add_function(wrap_pyfunction!(compile_partial_markdown, m)?)?;
    m.add_function(wrap_pyfunction!(compile_markdown_answer, m)?)?;
    m.add_function(wrap_pyfunction!(compile_lpmdx, m)?)?;
    m.add_function(wrap_pyfunction!(compile_partial, m)?)?;
    m.add_function(wrap_pyfunction!(compile_answer, m)?)?;
    m.add_function(wrap_pyfunction!(tag_attrs_json, m)?)?;
    m.add_function(wrap_pyfunction!(icon_names, m)?)?;
    m.add_function(wrap_pyfunction!(extract_script_programs, m)?)?;
    m.add_function(wrap_pyfunction!(link_target, m)?)?;
    m.add_function(wrap_pyfunction!(plain_text, m)?)?;
    m.add_function(wrap_pyfunction!(normalize_input_bound, m)?)?;
    m.add_function(wrap_pyfunction!(data_writes, m)?)?;
    m.add_function(wrap_pyfunction!(append_widget, m)?)?;
    m.add_function(wrap_pyfunction!(fold_messages, m)?)?;
    m.add_function(wrap_pyfunction!(set_pointer, m)?)?;
    m.add_function(wrap_pyfunction!(parse_tag, m)?)?;
    m.add_function(wrap_pyfunction!(scan_tags, m)?)?;
    m.add_function(wrap_pyfunction!(compile_smoke, m)?)?;
    Ok(())
}
