//! Whole-answer compilation and Widget merging into one A2UI Surface.
//!
//! Mirrors `generation/src/littlepress_generation/answer/compiler.py`.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::markdown::Compiled;
use crate::mdx::interactive::encode_base64;
use crate::mdx::state::{AnswerAction, AnswerEntity, AnswerSource};
use crate::mdx::LpMdxOptions;
use crate::streaming::{ROOT_ID, compile_partial, compile_partial_markdown, root_component};
use crate::{CoreError, HostCallbacks, PROTOCOL_VERSION};

pub const WIDGET_PREFIX: &str = "w.";

/// Result of `compile_markdown_answer`: `{ "messages": [createSurface] }`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompiledBundle {
    pub messages: Vec<Value>,
}

/// Full result of `compile_answer` (both `markdown` and `lp-mdx` formats).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AnswerBundle {
    pub messages: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<Value>,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub scripts: IndexMap<String, Vec<u8>>,
}

/// JSON-friendly request payload shared by PyO3 and WASM bindings for `compile_answer`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompileAnswerRequest {
    pub text: String,
    pub surface_id: String,
    pub catalog_id: String,
    #[serde(default = "default_answer_format")]
    pub format: String,
    #[serde(default = "default_true")]
    pub done: bool,
    #[serde(default)]
    pub actions: Vec<AnswerAction>,
    #[serde(default = "default_empty_object")]
    pub data: Value,
    #[serde(default)]
    pub sources: Vec<AnswerSource>,
    #[serde(default)]
    pub entities: Vec<AnswerEntity>,
    #[serde(default)]
    pub exports: Vec<String>,
    #[serde(default)]
    pub widget_messages: Option<Vec<Value>>,
    #[serde(default)]
    pub defer_typeset: bool,
}

fn default_answer_format() -> String {
    "lp-mdx".to_string()
}

fn default_true() -> bool {
    true
}

fn default_empty_object() -> Value {
    Value::Object(Map::new())
}

/// JSON-friendly response payload shared by PyO3 and WASM bindings (`scripts` base64-encoded).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompileAnswerJsonResponse {
    pub messages: Vec<Value>,
    pub diagnostics: Vec<Value>,
    pub scripts_base64: IndexMap<String, String>,
}

impl CompileAnswerRequest {
    pub fn to_options(&self) -> LpMdxOptions {
        LpMdxOptions {
            final_frame: self.done,
            actions: self.actions.clone(),
            data: self.data.clone(),
            sources: self.sources.clone(),
            entities: self.entities.clone(),
            exports: self.exports.clone(),
            defer_typeset: self.defer_typeset,
        }
    }
}

impl From<AnswerBundle> for CompileAnswerJsonResponse {
    fn from(bundle: AnswerBundle) -> Self {
        let scripts_base64 = bundle
            .scripts
            .into_iter()
            .map(|(k, v)| (k, encode_base64(&v)))
            .collect();
        Self {
            messages: bundle.messages,
            diagnostics: bundle.diagnostics,
            scripts_base64,
        }
    }
}

/// Compile a full Markdown or LP-MDX answer (optionally followed by a compiled Widget).
pub fn compile_answer(
    text: &str,
    surface_id: &str,
    catalog_id: &str,
    format: &str,
    options: &LpMdxOptions,
    widget_messages: Option<&[Value]>,
    callbacks: &dyn HostCallbacks,
) -> Result<AnswerBundle, CoreError> {
    if format != "markdown" && format != "lp-mdx" {
        return Err(CoreError::new(
            "unsupported_format",
            "/format",
            "format must be 'markdown' or 'lp-mdx'",
        ));
    }
    let compiled = compile_partial(text, format, options, callbacks);
    let bundle = bundle_compiled(
        &compiled,
        surface_id,
        catalog_id,
        options.final_frame,
        widget_messages,
    )?;
    Ok(AnswerBundle {
        messages: bundle.messages,
        diagnostics: compiled.diagnostics,
        scripts: compiled.scripts,
    })
}

/// Convenience helper for JSON FFI callers (PyO3 and WASM).
pub fn compile_answer_request(
    request: &CompileAnswerRequest,
    callbacks: &dyn HostCallbacks,
) -> Result<CompileAnswerJsonResponse, CoreError> {
    let options = request.to_options();
    let bundle = compile_answer(
        &request.text,
        &request.surface_id,
        &request.catalog_id,
        &request.format,
        &options,
        request.widget_messages.as_deref(),
        callbacks,
    )?;
    Ok(bundle.into())
}

/// Compile a Markdown answer (optionally followed by a compiled Widget) into one `createSurface`.
pub fn compile_markdown_answer(
    markdown: &str,
    surface_id: &str,
    catalog_id: &str,
    done: bool,
    widget_messages: Option<&[Value]>,
    callbacks: &dyn HostCallbacks,
) -> Result<CompiledBundle, CoreError> {
    let compiled = compile_partial_markdown(markdown, done, callbacks);
    bundle_compiled(&compiled, surface_id, catalog_id, done, widget_messages)
}

pub fn bundle_compiled(
    compiled: &Compiled,
    surface_id: &str,
    catalog_id: &str,
    done: bool,
    widget_messages: Option<&[Value]>,
) -> Result<CompiledBundle, CoreError> {
    let mut components = Vec::with_capacity(compiled.components.len() + 1);
    components.push(root_component(&compiled.top));
    components.extend(compiled.ordered());

    let mut data_model = Map::new();
    data_model.insert(
        "runtimeState".to_string(),
        json!({ "answerState": if done { "done" } else { "streaming" } }),
    );
    for (k, v) in &compiled.data {
        data_model.insert(k.clone(), v.clone());
    }

    if let Some(wmsgs) = widget_messages
        && !wmsgs.is_empty()
    {
        let (merged_components, merged_data) = append_widget(&components, &data_model, wmsgs)?;
        components = merged_components;
        data_model = merged_data;
    }

    let create_surface = json!({
        "version": PROTOCOL_VERSION,
        "createSurface": {
            "surfaceId": surface_id,
            "catalogId": catalog_id,
            "components": components,
            "dataModel": Value::Object(data_model),
        }
    });

    Ok(CompiledBundle {
        messages: vec![create_surface],
    })
}

/// Place a compiled Widget after the answer as its last top-level block, namespacing its
/// component IDs under `w.` while merging its data model at root.
pub fn append_widget(
    components: &[Value],
    data_model: &Map<String, Value>,
    widget_messages: &[Value],
) -> Result<(Vec<Value>, Map<String, Value>), CoreError> {
    let (final_components, widget_data) = fold_messages(widget_messages)?;

    let mut widget_components = Vec::with_capacity(final_components.len());
    let mut ids = Vec::with_capacity(final_components.len());
    for comp in &final_components {
        let raw_id = comp
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        ids.push(raw_id.clone());
        let mut rest = Map::new();
        if let Some(obj) = comp.as_object() {
            for (k, v) in obj {
                if k != "id" {
                    rest.insert(k.clone(), v.clone());
                }
            }
        }
        let moved = move_refs(&Value::Object(rest));
        let mut out = Map::new();
        out.insert(
            "id".to_string(),
            Value::String(format!("{WIDGET_PREFIX}{raw_id}")),
        );
        if let Value::Object(moved_map) = moved {
            for (k, v) in moved_map {
                out.insert(k, v);
            }
        }
        widget_components.push(Value::Object(out));
    }

    let widget_root = if ids.is_empty() {
        None
    } else if ids.iter().any(|id| id == "root") {
        Some(format!("{WIDGET_PREFIX}root"))
    } else {
        Some(format!("{WIDGET_PREFIX}{}", ids[0]))
    };

    let mut out_components: Vec<Value> = components.to_vec();
    if let Some(wroot) = widget_root
        && let Some(root) = out_components
            .iter_mut()
            .find(|c| c.get("id").and_then(Value::as_str) == Some(ROOT_ID))
        && let Some(children) = root.get_mut("children").and_then(Value::as_array_mut)
    {
        children.push(Value::String(wroot));
    }
    out_components.extend(widget_components);

    let mut merged_data = data_model.clone();
    for (name, value) in widget_data {
        if name == "runtimeState"
            && let Value::Object(w_rs) = &value
            && matches!(merged_data.get("runtimeState"), None | Some(Value::Object(_)))
        {
            let mut next_rs = w_rs.clone();
            if let Some(Value::Object(existing)) = merged_data.get("runtimeState") {
                for (k, v) in existing {
                    next_rs.insert(k.clone(), v.clone());
                }
            }
            merged_data.insert(name, Value::Object(next_rs));
        } else if name == "data"
            && let Value::Object(w_data) = &value
            && matches!(merged_data.get("data"), None | Some(Value::Object(_)))
        {
            let existing = merged_data
                .get("data")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let mut shared: Vec<&String> = w_data
                .keys()
                .filter(|k| existing.contains_key(*k))
                .collect();
            shared.sort();
            if let Some(first) = shared.first() {
                return Err(CoreError::new(
                    "widget_conflict",
                    format!("/data/{first}"),
                    format!("the Widget's data `/data/{first}` would replace the answer's"),
                ));
            }
            let mut next_data = existing;
            for (k, v) in w_data {
                next_data.insert(k.clone(), v.clone());
            }
            merged_data.insert(name, Value::Object(next_data));
        } else if merged_data.contains_key(&name) {
            return Err(CoreError::new(
                "widget_conflict",
                format!("/{name}"),
                format!("the Widget's data `/{name}` would replace the answer's"),
            ));
        } else {
            merged_data.insert(name, value);
        }
    }

    Ok((out_components, merged_data))
}

/// Fold a Widget's A2UI messages in order into its final component list and data model.
pub fn fold_messages(messages: &[Value]) -> Result<(Vec<Value>, Map<String, Value>), CoreError> {
    let mut components: IndexMap<String, Value> = IndexMap::new();
    let mut data: Value = Value::Object(Map::new());

    for message in messages {
        if let Some(create) = message.get("createSurface") {
            components.clear();
            if let Some(arr) = create.get("components").and_then(Value::as_array) {
                for comp in arr {
                    if let Some(id) = comp.get("id").and_then(Value::as_str) {
                        components.insert(id.to_string(), comp.clone());
                    }
                }
            }
            data = create
                .get("dataModel")
                .filter(|v| !v.is_null())
                .cloned()
                .unwrap_or_else(|| Value::Object(Map::new()));
        } else if let Some(update) = message.get("updateComponents") {
            if let Some(arr) = update.get("components").and_then(Value::as_array) {
                for comp in arr {
                    if let Some(id) = comp.get("id").and_then(Value::as_str) {
                        components.insert(id.to_string(), comp.clone());
                    }
                }
            }
        } else if let Some(update) = message.get("updateDataModel") {
            let path = update.get("path").and_then(Value::as_str).unwrap_or("");
            let value = update.get("value").cloned().unwrap_or(Value::Null);
            data = set_pointer(data, path, value)?;
        } else if message.get("deleteSurface").is_some() {
            return Err(CoreError::new(
                "invalid_widget",
                "",
                "the Widget's messages delete its surface",
            ));
        }
    }

    let Value::Object(data_map) = data else {
        return Err(CoreError::new(
            "invalid_widget",
            "",
            "the Widget's data model is not an object",
        ));
    };

    Ok((components.into_values().collect(), data_map))
}

fn parse_segments(pointer: &str) -> Option<Vec<String>> {
    if pointer.is_empty() {
        return Some(Vec::new());
    }
    let rest = pointer.strip_prefix('/')?;
    Some(
        rest.split('/')
            .map(|part| part.replace("~1", "/").replace("~0", "~"))
            .collect(),
    )
}

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

pub fn set_pointer(document: Value, pointer: &str, value: Value) -> Result<Value, CoreError> {
    let Some(segments) = parse_segments(pointer) else {
        return Err(CoreError::new(
            "invalid_widget",
            pointer,
            format!("the Widget's data update path '{pointer}' is not a JSON Pointer"),
        ));
    };
    let delete = value.is_null();
    if segments.is_empty() {
        return Ok(if delete {
            Value::Object(Map::new())
        } else {
            value
        });
    }
    Ok(apply_pointer_segments(document, &segments, value, delete))
}

fn apply_pointer_segments(
    container: Value,
    segments: &[String],
    value: Value,
    delete: bool,
) -> Value {
    let seg = &segments[0];
    let mut normalized = match container {
        Value::Array(arr) => Value::Array(arr),
        Value::Object(map) => Value::Object(map),
        _ => {
            if is_digits(seg) {
                Value::Array(Vec::new())
            } else {
                Value::Object(Map::new())
            }
        }
    };

    if segments.len() == 1 {
        match &mut normalized {
            Value::Array(arr) => {
                if delete {
                    if is_digits(seg)
                        && let Ok(idx) = seg.parse::<usize>()
                        && idx < arr.len()
                    {
                        arr.remove(idx);
                    }
                } else {
                    let index = if seg == "-" {
                        Some(arr.len())
                    } else if is_digits(seg) {
                        seg.parse::<usize>().ok()
                    } else {
                        None
                    };
                    if let Some(idx) = index {
                        while arr.len() < idx {
                            arr.push(Value::Null);
                        }
                        if idx == arr.len() {
                            arr.push(value);
                        } else {
                            arr[idx] = value;
                        }
                    }
                }
            }
            Value::Object(map) => {
                if delete {
                    map.shift_remove(seg);
                } else {
                    map.insert(seg.clone(), value);
                }
            }
            _ => {}
        }
        return normalized;
    }

    let next_seg = &segments[1];
    match &mut normalized {
        Value::Array(arr) => {
            let index = if seg == "-" {
                Some(arr.len())
            } else if is_digits(seg) {
                seg.parse::<usize>().ok()
            } else {
                None
            };
            if let Some(idx) = index {
                let child = arr.get(idx).cloned().unwrap_or_else(|| {
                    if is_digits(next_seg) {
                        Value::Array(Vec::new())
                    } else {
                        Value::Object(Map::new())
                    }
                });
                let updated = apply_pointer_segments(child, &segments[1..], value, delete);
                while arr.len() < idx {
                    arr.push(Value::Null);
                }
                if idx == arr.len() {
                    arr.push(updated);
                } else {
                    arr[idx] = updated;
                }
            }
        }
        Value::Object(map) => {
            let child = map.get(seg).cloned().unwrap_or_else(|| {
                if is_digits(next_seg) {
                    Value::Array(Vec::new())
                } else {
                    Value::Object(Map::new())
                }
            });
            let updated = apply_pointer_segments(child, &segments[1..], value, delete);
            map.insert(seg.clone(), updated);
        }
        _ => {}
    }
    normalized
}

fn move_refs(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (name, item) in map {
                if name == "children"
                    && let Value::Array(arr) = item
                    && arr.iter().all(Value::is_string)
                {
                    let prefixed: Vec<Value> = arr
                        .iter()
                        .map(|c| Value::String(format!("{WIDGET_PREFIX}{}", c.as_str().unwrap())))
                        .collect();
                    out.insert(name.clone(), Value::Array(prefixed));
                } else if name == "children"
                    && let Value::Object(obj) = item
                    && let Some(cid) = obj.get("componentId").and_then(Value::as_str)
                {
                    let mut cloned = obj.clone();
                    cloned.insert(
                        "componentId".to_string(),
                        Value::String(format!("{WIDGET_PREFIX}{cid}")),
                    );
                    out.insert(name.clone(), Value::Object(cloned));
                } else if name == "context" || name == "args" {
                    out.insert(name.clone(), item.clone());
                } else {
                    out.insert(name.clone(), move_refs(item));
                }
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(move_refs).collect()),
        other => other.clone(),
    }
}
