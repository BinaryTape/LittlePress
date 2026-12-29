//! Thin wasm-bindgen binding over `littlepress-answer-core`.

use js_sys::Function;
use littlepress_answer_core::{
    CodeToken, CoreError, HostCallbacks, SmokeCompileRequest, TypesetOutput,
    compile_smoke as core_compile_smoke, compiler, download, engine_info as core_engine_info, guide,
    host_values, markdown, mdx, registry, resolve_pointer as core_resolve_pointer, streaming, svg,
};
use std::cell::RefCell;

use wasm_bindgen::prelude::*;

thread_local! {
    static LAST_PANIC: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// Record the panic message so the JS side can surface it: on `wasm32-unknown-unknown` a panic
/// traps as an opaque `RuntimeError: unreachable` and cannot be caught in Rust.
#[wasm_bindgen(start)]
pub fn init_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        LAST_PANIC.with(|slot| *slot.borrow_mut() = Some(info.to_string()));
    }));
}

#[wasm_bindgen(js_name = "takeLastPanic")]
pub fn take_last_panic() -> Option<String> {
    LAST_PANIC.with(|slot| slot.borrow_mut().take())
}

#[derive(Default)]
struct JsHostCallbacks {
    typeset_callback: Option<Function>,
    highlight_callback: Option<Function>,
    script_check_callback: Option<Function>,
    validate_payload_callback: Option<Function>,
    /// First JS exception thrown by a callback; re-thrown once the core call returns.
    error: RefCell<Option<JsValue>>,
}

impl JsHostCallbacks {
    fn record(&self, err: JsValue) {
        let mut slot = self.error.borrow_mut();
        if slot.is_none() {
            *slot = Some(err);
        }
    }

    fn take_error(&self) -> Option<JsValue> {
        self.error.borrow_mut().take()
    }
}

fn guarded<T>(
    callbacks: &JsHostCallbacks,
    f: impl FnOnce() -> Result<T, JsValue>,
) -> Result<T, JsValue> {
    let result = f();
    if let Some(err) = callbacks.take_error() {
        return Err(err);
    }
    result
}

impl HostCallbacks for JsHostCallbacks {
    fn has_error(&self) -> bool {
        self.error.borrow().is_some()
    }

    fn typeset_formula(&self, tex: &str, display: bool) -> Option<TypesetOutput> {
        let cb = self.typeset_callback.as_ref()?;
        let value = cb
            .call2(
                &JsValue::NULL,
                &JsValue::from_str(tex),
                &JsValue::from_bool(display),
            )
            .map_err(|err| self.record(err))
            .ok()?;
        let json_str = value.as_string()?;
        serde_json::from_str(&json_str).ok()
    }

    fn highlight_code(&self, code: &str, language: &str) -> Option<Vec<CodeToken>> {
        let cb = self.highlight_callback.as_ref()?;
        let value = cb
            .call2(
                &JsValue::NULL,
                &JsValue::from_str(code),
                &JsValue::from_str(language),
            )
            .map_err(|err| self.record(err))
            .ok()?;
        let json_str = value.as_string()?;
        serde_json::from_str(&json_str).ok()
    }

    fn check_script(&self, program: &str) -> Option<mdx::state::ScriptCheckOutput> {
        let cb = self.script_check_callback.as_ref()?;
        let value = cb
            .call1(&JsValue::NULL, &JsValue::from_str(program))
            .map_err(|err| self.record(err))
            .ok()?;
        let json_str = value.as_string()?;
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
        let value = cb
            .call2(
                &JsValue::NULL,
                &JsValue::from_str(&schema_json),
                &JsValue::from_str(&payload_json),
            )
            .map_err(|err| {
                self.record(err);
                "payload".to_string()
            })?;
        if value.is_null() || value.is_undefined() {
            return Ok(());
        }
        match value.as_string() {
            Some(detail) if !detail.is_empty() => Err(detail),
            Some(_) => Ok(()),
            None => Err("payload".to_string()),
        }
    }
}

fn core_error_to_js(err: CoreError) -> JsValue {
    let payload = serde_json::to_string(&err).unwrap_or_else(|_| err.message.clone());
    JsValue::from_str(&payload)
}

#[wasm_bindgen(js_name = "engineInfo")]
pub fn engine_info() -> Result<String, JsValue> {
    serde_json::to_string(&core_engine_info())
        .map_err(|err| JsValue::from_str(&format!("failed to serialize engine info: {err}")))
}

#[wasm_bindgen(js_name = "authoringGuide")]
pub fn authoring_guide() -> String {
    guide::authoring_guide().to_string()
}

#[wasm_bindgen(js_name = "authoringGuideSha256")]
pub fn authoring_guide_sha256() -> String {
    guide::authoring_guide_sha256()
}

#[wasm_bindgen(js_name = "resolvePointer")]
pub fn resolve_pointer(data_json: &str, pointer: &str) -> Result<String, JsValue> {
    let doc: serde_json::Value = serde_json::from_str(data_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "/data", err.to_string())))?;
    let resolved = core_resolve_pointer(&doc, pointer);
    serde_json::to_string(&resolved)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize pointer result: {err}")))
}

#[wasm_bindgen(js_name = "httpsUrl")]
pub fn https_url(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::https_url(value, max_len.unwrap_or(host_values::MAX_HTTPS_URL_LENGTH))
}

#[wasm_bindgen(js_name = "asciiHttpsUrl")]
pub fn ascii_https_url(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::ascii_https_url(value, max_len.unwrap_or(host_values::MAX_HTTPS_URL_LENGTH))
}

#[wasm_bindgen(js_name = "imageReference")]
pub fn image_reference(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::image_reference(value, max_len)
}

#[wasm_bindgen(js_name = "linkReference")]
pub fn link_reference(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::link_reference(value, max_len.unwrap_or(host_values::MAX_HTTPS_URL_LENGTH))
}

#[wasm_bindgen(js_name = "displayText")]
pub fn display_text(value: &str, max_len: usize) -> Option<String> {
    host_values::display_text(value, max_len)
}

#[wasm_bindgen(js_name = "stableId")]
pub fn stable_id(value: &str, max_len: Option<usize>) -> Option<String> {
    host_values::stable_id(value, max_len.unwrap_or(host_values::MAX_STABLE_ID_LENGTH))
}

#[wasm_bindgen(js_name = "nfcKey")]
pub fn nfc_key(value: &str) -> String {
    host_values::nfc_key(value)
}

#[wasm_bindgen(js_name = "hasDuplicateNfcIds")]
pub fn has_duplicate_nfc_ids(ids: Vec<String>) -> bool {
    host_values::has_duplicate_nfc_ids(ids.iter().map(String::as_str))
}

#[wasm_bindgen(js_name = "safeFilename")]
pub fn safe_filename(name: &str, format: &str) -> String {
    download::safe_filename(name, format)
}

#[wasm_bindgen(js_name = "tableShape")]
pub fn table_shape(value_json: &str) -> Result<Option<String>, JsValue> {
    let value: serde_json::Value = serde_json::from_str(value_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::table_shape(&value).map(|shape| match shape {
        download::TableShape::Objects => "objects".to_string(),
        download::TableShape::Rows => "rows".to_string(),
    }))
}

#[wasm_bindgen(js_name = "unicodeClash")]
pub fn unicode_clash(rows_json: &str, columns: Vec<String>) -> Result<Option<String>, JsValue> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::unicode_clash(&rows, &columns).map(str::to_string))
}

#[wasm_bindgen(js_name = "leadingBom")]
pub fn leading_bom(rows_json: &str, columns: Vec<String>) -> Result<bool, JsValue> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(download::leading_bom(&rows, &columns))
}

#[wasm_bindgen(js_name = "exported")]
pub fn exported(path: &str, exports: Vec<String>) -> bool {
    download::exported(path, &exports)
}

#[wasm_bindgen(js_name = "svgProgram")]
pub fn svg_program(markup: &str) -> Result<String, JsValue> {
    let res = svg::svg_program(markup)
        .map_err(|err| core_error_to_js(CoreError::new(err.code, "", err.detail)))?;
    serde_json::to_string(&res)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize svg program: {err}")))
}

#[wasm_bindgen(js_name = "svgFallback")]
pub fn svg_fallback(markup: &str) -> String {
    svg::svg_fallback(markup)
}

#[wasm_bindgen(js_name = "holdUnclosedMarks")]
pub fn hold_unclosed_marks(block: &str) -> String {
    streaming::hold_unclosed_marks(block)
}

#[wasm_bindgen(js_name = "openTail")]
pub fn open_tail(text: &str, lpmdx: bool) -> String {
    streaming::open_tail(text, lpmdx)
}

#[wasm_bindgen(js_name = "compilePartialMarkdown")]
pub fn compile_partial_markdown(
    text: &str,
    final_frame: bool,
    highlight_callback: Option<Function>,
) -> Result<String, JsValue> {
    let callbacks = JsHostCallbacks {
        highlight_callback,
        ..Default::default()
    };
    guarded(&callbacks, || {
        let compiled = streaming::compile_partial_markdown(text, final_frame, &callbacks);
        serde_json::to_string(&compiled)
            .map_err(|err| JsValue::from_str(&format!("failed to serialize compiled answer: {err}")))
    })
}

#[wasm_bindgen(js_name = "compileMarkdownAnswer")]
pub fn compile_markdown_answer(
    markdown: &str,
    surface_id: &str,
    catalog_id: &str,
    done: bool,
    widget_messages_json: Option<String>,
    highlight_callback: Option<Function>,
) -> Result<String, JsValue> {
    let widget_messages: Option<Vec<serde_json::Value>> = match widget_messages_json {
        Some(raw) => Some(serde_json::from_str(&raw).map_err(|err| {
            core_error_to_js(CoreError::new("invalid_widget", "/widget", err.to_string()))
        })?),
        None => None,
    };
    let callbacks = JsHostCallbacks {
        highlight_callback,
        ..Default::default()
    };
    guarded(&callbacks, || {
        let bundle = compiler::compile_markdown_answer(
            markdown,
            surface_id,
            catalog_id,
            done,
            widget_messages.as_deref(),
            &callbacks,
        )
        .map_err(core_error_to_js)?;
        serde_json::to_string(&bundle)
            .map_err(|err| JsValue::from_str(&format!("failed to serialize bundle: {err}")))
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

#[wasm_bindgen(js_name = "compileLpmdx")]
pub fn compile_lpmdx(
    text: &str,
    options_json: Option<String>,
    highlight_callback: Option<Function>,
    typeset_callback: Option<Function>,
    script_check_callback: Option<Function>,
    validate_payload_callback: Option<Function>,
    open_tail: Option<Function>,
) -> Result<String, JsValue> {
    let opts: mdx::LpMdxOptions = match options_json {
        Some(raw) => serde_json::from_str(&raw).map_err(|err| {
            core_error_to_js(CoreError::new("invalid_options", "", err.to_string()))
        })?,
        None => mdx::LpMdxOptions::default(),
    };
    let callbacks = JsHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: RefCell::new(None),
    };
    guarded(&callbacks, || {
        let prepare_tail = |source: &str| {
            let Some(callback) = &open_tail else { return source.to_owned() };
            callback.call1(&JsValue::NULL, &JsValue::from_str(source))
                .and_then(|value| value.as_string().ok_or_else(|| js_sys::TypeError::new("openTail must return a string").into()))
                .unwrap_or_else(|err| {
                    callbacks.record(err);
                    source.to_owned()
                })
        };
        let compiled = mdx::compile_lpmdx(text, &opts, &prepare_tail, &callbacks);
        serde_json::to_string(&compiled_to_json(&compiled))
            .map_err(|err| JsValue::from_str(&format!("failed to serialize compiled answer: {err}")))
    })
}

#[wasm_bindgen(js_name = "compilePartial")]
pub fn compile_partial(
    text: &str,
    format: &str,
    options_json: Option<String>,
    highlight_callback: Option<Function>,
    typeset_callback: Option<Function>,
    script_check_callback: Option<Function>,
    validate_payload_callback: Option<Function>,
) -> Result<String, JsValue> {
    let opts: mdx::LpMdxOptions = match options_json {
        Some(raw) => serde_json::from_str(&raw).map_err(|err| {
            core_error_to_js(CoreError::new("invalid_options", "", err.to_string()))
        })?,
        None => mdx::LpMdxOptions::default(),
    };
    let callbacks = JsHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: RefCell::new(None),
    };
    guarded(&callbacks, || {
        let compiled = streaming::compile_partial(text, format, &opts, &callbacks);
        serde_json::to_string(&compiled_to_json(&compiled))
            .map_err(|err| JsValue::from_str(&format!("failed to serialize compiled answer: {err}")))
    })
}

#[wasm_bindgen(js_name = "compileAnswer")]
pub fn compile_answer(
    request_json: &str,
    highlight_callback: Option<Function>,
    typeset_callback: Option<Function>,
    script_check_callback: Option<Function>,
    validate_payload_callback: Option<Function>,
) -> Result<String, JsValue> {
    let request: compiler::CompileAnswerRequest = serde_json::from_str(request_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_request", "", err.to_string())))?;
    let callbacks = JsHostCallbacks {
        typeset_callback,
        highlight_callback,
        script_check_callback,
        validate_payload_callback,
        error: RefCell::new(None),
    };
    guarded(&callbacks, || {
        let response = compiler::compile_answer_request(&request, &callbacks).map_err(core_error_to_js)?;
        serde_json::to_string(&response)
            .map_err(|err| JsValue::from_str(&format!("failed to serialize answer bundle: {err}")))
    })
}

#[wasm_bindgen(js_name = "AnswerStream")]
pub struct WasmAnswerStream {
    inner: streaming::AnswerStream,
}

#[wasm_bindgen(js_class = "AnswerStream")]
impl WasmAnswerStream {
    #[wasm_bindgen(constructor)]
    pub fn new(
        surface_id: String,
        catalog_id: String,
        min_interval: Option<f64>,
        format: Option<String>,
        options_json: Option<String>,
    ) -> Result<Self, JsValue> {
        let opts: mdx::LpMdxOptions = match options_json {
            Some(raw) => serde_json::from_str(&raw).map_err(|err| {
                core_error_to_js(CoreError::new("invalid_options", "", err.to_string()))
            })?,
            None => mdx::LpMdxOptions::default(),
        };
        Ok(Self {
            inner: streaming::AnswerStream::new(surface_id, catalog_id)
                .with_min_interval(min_interval.unwrap_or(streaming::MIN_INTERVAL_SECONDS))
                .with_format(format.unwrap_or_else(|| "markdown".to_string()))
                .with_options(opts),
        })
    }

    pub fn feed(
        &mut self,
        delta: &str,
        now_seconds: f64,
        highlight_callback: Option<Function>,
        typeset_callback: Option<Function>,
        script_check_callback: Option<Function>,
        validate_payload_callback: Option<Function>,
    ) -> Result<String, JsValue> {
        let callbacks = JsHostCallbacks {
            typeset_callback,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: RefCell::new(None),
        };
        guarded(&callbacks, || {
            let messages = self.inner.feed(delta, now_seconds, &callbacks);
            serde_json::to_string(&messages)
                .map_err(|err| JsValue::from_str(&format!("failed to serialize messages: {err}")))
        })
    }

    pub fn finish(
        &mut self,
        highlight_callback: Option<Function>,
        typeset_callback: Option<Function>,
        script_check_callback: Option<Function>,
        validate_payload_callback: Option<Function>,
    ) -> Result<String, JsValue> {
        let callbacks = JsHostCallbacks {
            typeset_callback,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: RefCell::new(None),
        };
        guarded(&callbacks, || {
            let messages = self.inner.finish(&callbacks);
            serde_json::to_string(&messages)
                .map_err(|err| JsValue::from_str(&format!("failed to serialize messages: {err}")))
        })
    }

    #[wasm_bindgen(js_name = "scriptsBase64")]
    pub fn scripts_base64(&self) -> Result<String, JsValue> {
        let map = mdx::interactive::script_assets_to_base64(&self.inner.scripts);
        serde_json::to_string(&map)
            .map_err(|err| JsValue::from_str(&format!("failed to serialize scripts: {err}")))
    }

    #[wasm_bindgen(js_name = "feedUnlessMath")]
    pub fn feed_unless_math(
        &mut self,
        delta: &str,
        now_seconds: f64,
        highlight_callback: Option<Function>,
        script_check_callback: Option<Function>,
        validate_payload_callback: Option<Function>,
    ) -> Result<Option<String>, JsValue> {
        let callbacks = JsHostCallbacks {
            typeset_callback: None,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: RefCell::new(None),
        };
        guarded(&callbacks, || {
            let Some(messages) = self
                .inner
                .feed_unless_math(delta, now_seconds, &callbacks)
            else {
                return Ok(None);
            };
            serde_json::to_string(&messages)
                .map(Some)
                .map_err(|err| JsValue::from_str(&format!("failed to serialize messages: {err}")))
        })
    }

    #[wasm_bindgen(js_name = "finishUnlessMath")]
    pub fn finish_unless_math(
        &mut self,
        highlight_callback: Option<Function>,
        script_check_callback: Option<Function>,
        validate_payload_callback: Option<Function>,
    ) -> Result<Option<String>, JsValue> {
        let callbacks = JsHostCallbacks {
            typeset_callback: None,
            highlight_callback,
            script_check_callback,
            validate_payload_callback,
            error: RefCell::new(None),
        };
        guarded(&callbacks, || {
            let Some(messages) = self.inner.finish_unless_math(&callbacks) else {
                return Ok(None);
            };
            serde_json::to_string(&messages)
                .map(Some)
                .map_err(|err| JsValue::from_str(&format!("failed to serialize messages: {err}")))
        })
    }

    #[wasm_bindgen(js_name = "setOptionsJson")]
    pub fn set_options_json(&mut self, options_json: &str) -> Result<(), JsValue> {
        let opts: mdx::LpMdxOptions = serde_json::from_str(options_json)
            .map_err(|err| JsValue::from_str(&format!("invalid options: {err}")))?;
        self.inner.set_options(opts);
        Ok(())
    }

    #[wasm_bindgen(js_name = "sentSnapshotJson")]
    pub fn sent_snapshot_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.inner.sent_snapshot())
            .map_err(|err| JsValue::from_str(&format!("failed to serialize snapshot: {err}")))
    }

    #[wasm_bindgen(js_name = "popTrailingReplacement")]
    pub fn pop_trailing_replacement(&mut self) {
        self.inner.pop_trailing_replacement();
    }
}

#[wasm_bindgen(js_name = "tagAttrsJson")]
pub fn tag_attrs_json() -> Result<String, JsValue> {
    serde_json::to_string(&registry::tag_attrs_json())
        .map_err(|err| JsValue::from_str(&format!("failed to serialize tag_attrs: {err}")))
}

#[wasm_bindgen(js_name = "iconNames")]
pub fn icon_names() -> Vec<String> {
    mdx::icons::ICON_NAMES.iter().map(|s| (*s).to_string()).collect()
}

#[wasm_bindgen(js_name = "extractScriptPrograms")]
pub fn extract_script_programs(text: &str, final_frame: bool) -> Vec<String> {
    mdx::extract_script_programs(text, final_frame)
}

#[wasm_bindgen(js_name = "linkTarget")]
pub fn link_target(href: &str) -> Option<String> {
    markdown::link_target(href)
}

#[wasm_bindgen(js_name = "plainText")]
pub fn plain_text(component_json: &str) -> Result<String, JsValue> {
    let val: serde_json::Value = serde_json::from_str(component_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    Ok(markdown::plain_text(&val))
}

#[wasm_bindgen(js_name = "normalizeInputBound")]
pub fn normalize_input_bound(value: &str, input_type: &str) -> Option<String> {
    mdx::interactive::normalize_input_bound(value, input_type)
}

#[wasm_bindgen(js_name = "dataWrites")]
pub fn data_writes(data_json: &str) -> Result<String, JsValue> {
    let map: serde_json::Map<String, serde_json::Value> = serde_json::from_str(data_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let writes = streaming::data_writes(&map);
    serde_json::to_string(&writes)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize data_writes: {err}")))
}

#[wasm_bindgen(js_name = "appendWidget")]
pub fn append_widget(
    components_json: &str,
    data_model_json: &str,
    widget_messages_json: &str,
) -> Result<String, JsValue> {
    let components: Vec<serde_json::Value> = serde_json::from_str(components_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let data_model: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(data_model_json)
            .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let widget_messages: Vec<serde_json::Value> = serde_json::from_str(widget_messages_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let (out_components, out_data) =
        compiler::append_widget(&components, &data_model, &widget_messages)
            .map_err(core_error_to_js)?;
    serde_json::to_string(&serde_json::json!([out_components, out_data]))
        .map_err(|err| JsValue::from_str(&format!("failed to serialize append_widget: {err}")))
}

#[wasm_bindgen(js_name = "foldMessages")]
pub fn fold_messages(messages_json: &str) -> Result<String, JsValue> {
    let messages: Vec<serde_json::Value> = serde_json::from_str(messages_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let (comps, data) = compiler::fold_messages(&messages).map_err(core_error_to_js)?;
    serde_json::to_string(&serde_json::json!([comps, data]))
        .map_err(|err| JsValue::from_str(&format!("failed to serialize fold_messages: {err}")))
}

#[wasm_bindgen(js_name = "setPointer")]
pub fn set_pointer(document_json: &str, pointer: &str, value_json: &str) -> Result<String, JsValue> {
    let doc: serde_json::Value = serde_json::from_str(document_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let val: serde_json::Value = serde_json::from_str(value_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let out = compiler::set_pointer(doc, pointer, val).map_err(core_error_to_js)?;
    serde_json::to_string(&out)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize set_pointer: {err}")))
}

fn byte_to_utf16_offset(text: &str, byte_idx: usize) -> usize {
    text[..byte_idx.min(text.len())].encode_utf16().count()
}

fn utf16_to_byte_offset(text: &str, utf16_idx: usize) -> Option<usize> {
    let mut units = 0usize;
    for (byte_idx, ch) in text.char_indices() {
        if units == utf16_idx {
            return Some(byte_idx);
        }
        units += ch.len_utf16();
    }
    if units == utf16_idx {
        Some(text.len())
    } else {
        None
    }
}

#[wasm_bindgen(js_name = "parseTag")]
pub fn parse_tag(text: &str, start: usize) -> Result<String, JsValue> {
    let Some(byte_start) = utf16_to_byte_offset(text, start) else {
        return Ok(r#"["invalid",null]"#.to_string());
    };
    let (status, maybe_tag) = mdx::scan::parse_tag(text, byte_start);
    let payload = match (status, maybe_tag) {
        (mdx::scan::ParseStatus::Ok, Some(mut tag)) => {
            tag.start = byte_to_utf16_offset(text, tag.start);
            tag.end = byte_to_utf16_offset(text, tag.end);
            serde_json::json!(["ok", tag])
        }
        (mdx::scan::ParseStatus::Partial, _) => serde_json::json!(["partial", null]),
        _ => serde_json::json!(["invalid", null]),
    };
    serde_json::to_string(&payload)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize parse_tag: {err}")))
}

#[wasm_bindgen(js_name = "scanTags")]
pub fn scan_tags(text: &str, final_frame: bool) -> Result<String, JsValue> {
    let mut scanned = mdx::scan::scan(text, final_frame);
    for item in &mut scanned.items {
        match item {
            mdx::scan::ScanItem::Text(t) => {
                t.start = byte_to_utf16_offset(text, t.start);
                t.end = byte_to_utf16_offset(text, t.end);
            }
            mdx::scan::ScanItem::Tag(tag) => {
                tag.start = byte_to_utf16_offset(text, tag.start);
                tag.end = byte_to_utf16_offset(text, tag.end);
            }
        }
    }
    scanned.partial = scanned.partial.map(|b| byte_to_utf16_offset(text, b));
    if let Some(ref mut raw) = scanned.raw_unclosed {
        raw.start = byte_to_utf16_offset(text, raw.start);
        raw.end = byte_to_utf16_offset(text, raw.end);
    }
    scanned.esm = scanned
        .esm
        .into_iter()
        .map(|b| byte_to_utf16_offset(text, b))
        .collect();
    serde_json::to_string(&scanned)
        .map_err(|err| JsValue::from_str(&format!("failed to serialize scan: {err}")))
}

#[wasm_bindgen(js_name = "declaredPaths")]
pub fn declared_paths_json(text: &str, data_json: &str) -> Result<String, JsValue> {
    let data: serde_json::Value = serde_json::from_str(data_json)
        .map_err(|err| core_error_to_js(CoreError::new("invalid_json", "", err.to_string())))?;
    let scanned = mdx::scan::scan(text, true);
    let (declared, conflicts) = mdx::state::declared_paths_from_scan(&scanned.items, &data);
    let mut conflict_offsets: Vec<usize> = conflicts
        .into_iter()
        .map(|b| byte_to_utf16_offset(text, b))
        .collect();
    conflict_offsets.sort_unstable();
    serde_json::to_string(&serde_json::json!([declared, conflict_offsets]))
        .map_err(|err| JsValue::from_str(&format!("failed to serialize declared_paths: {err}")))
}

#[wasm_bindgen(js_name = "compileSmoke")]
pub fn compile_smoke(
    request_json: &str,
    typeset_callback: Option<Function>,
) -> Result<String, JsValue> {
    let request: SmokeCompileRequest = serde_json::from_str(request_json).map_err(|err| {
        core_error_to_js(CoreError::new("invalid_request", "", err.to_string()))
    })?;
    let callbacks = JsHostCallbacks {
        typeset_callback,
        ..Default::default()
    };
    guarded(&callbacks, || {
        let compiled = core_compile_smoke(&request, &callbacks).map_err(core_error_to_js)?;
        serde_json::to_string(&compiled)
            .map_err(|err| JsValue::from_str(&format!("failed to serialize compile result: {err}")))
    })
}
