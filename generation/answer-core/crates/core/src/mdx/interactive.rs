//! LP-MDX interactive component emitters: buttons, controls, forms, script blocks,
//! SVG blocks, charts, downloads, maps, and file lists.
//!
//! Mirrors lines 2442–3399 of `generation/src/littlepress_generation/answer/mdx.py`,
//! `scripts.py` (`unfenced`, `artifact_manifest`), and `catalog_controls.py` (`normalize_input_bound`).

use std::collections::HashSet;
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::download::{TableShape, exported, leading_bom, safe_filename, table_shape, unicode_clash};
use crate::host_values::{
    MAX_HTTPS_URL_LENGTH, display_text, link_reference, nfc_key, stable_id,
};
use crate::markdown::{STACK, link_target};
use crate::mdx::scan::{is_py_space, AttrRaw, Element, py_split_whitespace};
use crate::mdx::state::{
    AEGIS, AREA_CHART, BAR_CHART, BUTTON, CHECKBOX, CHOICE_GROUP, DATA_PREFIX, DOWNLOAD, Degrade,
    FORM, FormScope, IMAGE_DATA_KEY, INPUT, JournalEntry, LINE_CHART, LIST_ROW, MAP,
    MAX_COLUMN_NAME, MAX_COMPILED_BYTES, MAX_COPY_LENGTH, MAX_DOWNLOAD_COLUMNS,
    MAX_DOWNLOAD_LABEL, MAX_MARK_LABEL, MAX_PROGRAM_BYTES, MAX_SCATTER_MAGNITUDE, MdxBuilder,
    PIE_CHART, ReadValue, SCATTER_CHART, SELECT, SLIDER, ScriptCheckOutput, ScriptRuntimePin,
    TAP_ATTRIBUTES, call_action, data_segments, event_metadata, field_id_re, field_name_re,
    is_finite_number, number_re, parse_json_number, value_as_f64,
};
use crate::registry::{MAX_FILE_LIST_ITEMS, MAX_MAP_PLACES, MAX_OPTIONS, MAX_SLIDER_MARKS};
use crate::svg::{svg_fallback, svg_program};

pub const MAX_SCRIPT_BLOCKS: usize = 3;

fn button_variant_intent(variant: &str) -> &'static str {
    match variant {
        "solid" => "accent",
        "soft" | "outline" => "ink",
        "ghost" => "ghost",
        _ => "accent",
    }
}

fn input_validation(input_type: &str) -> &'static str {
    match input_type {
        "email" => "email",
        "tel" => "phone-e164",
        "url" => "url",
        "number" => "number",
        _ => "none",
    }
}

fn option_child_tag(parent_name: &str) -> Option<&'static str> {
    match parent_name {
        "select" | "segmented-control" => Some("option"),
        "radio-group" => Some("radio"),
        _ => None,
    }
}

fn chart_component_and_limits(kind: &str) -> (&'static str, usize, usize, usize) {
    // (component_name, min_items, max_items, max_series_fields)
    match kind {
        "bar" => (BAR_CHART, 1, 20, 4),
        "line" => (LINE_CHART, 2, 31, 4),
        "area" => (AREA_CHART, 3, 31, 3),
        "scatter" => (SCATTER_CHART, 2, 50, 4),
        "pie" => (PIE_CHART, 2, 6, 1),
        _ => (BAR_CHART, 1, 20, 4),
    }
}

fn file_list_kind_icon(kind: &str) -> &'static str {
    match kind {
        "code" => "file-code",
        "doc" | "pdf" => "file-text",
        "image" => "image",
        "spreadsheet" => "file-spreadsheet",
        "archive" => "file-archive",
        "folder" => "folder",
        _ => "file",
    }
}

impl<'a> MdxBuilder<'a> {
    pub fn button_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let kinds: Vec<&str> = TAP_ATTRIBUTES
            .iter()
            .copied()
            .filter(|&a| values.contains_key(a))
            .collect();
        if values.get("submit").and_then(Value::as_bool).unwrap_or(false)
            || values.get("type").and_then(Value::as_str) == Some("submit")
        {
            return self.submit_button(node, values, &kinds);
        }
        if kinds.len() > 1 {
            return Err(Degrade::attr("invalid_attribute", kinds[1]));
        }
        if values.contains_key("value") && kinds.as_slice() != ["set"] {
            return Err(Degrade::attr("invalid_attribute", "value"));
        }
        if values.contains_key("payload") && kinds.as_slice() != ["action"] {
            return Err(Degrade::attr("invalid_attribute", "payload"));
        }
        let kind = kinds.first().copied().unwrap_or("action");
        let tap = if kind == "action" {
            self.host_event(values)?
        } else {
            self.local_action(kind, values)?
        };
        let label = values
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.plain(&node.children));
        if label.is_empty() {
            return Err(Degrade::attr("invalid_attribute", "label"));
        }
        let intent = values
            .get("intent")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                values
                    .get("variant")
                    .and_then(Value::as_str)
                    .map(button_variant_intent)
                    .unwrap_or("accent")
            });

        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "u")));
        comp.insert("component".to_string(), json!(BUTTON));
        comp.insert("label".to_string(), json!(label));
        comp.insert("intent".to_string(), json!(intent));
        comp.insert("tapAction".to_string(), tap);
        if let Some(dis) = values.get("disabled") {
            comp.insert("disabled".to_string(), self.flag("disabled", dis)?);
        }
        if let Some(size) = values.get("size") {
            comp.insert("size".to_string(), size.clone());
        }
        if values.get("block").and_then(Value::as_bool).unwrap_or(false)
            || values
                .get("fullWidth")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            comp.insert("fullWidth".to_string(), json!(true));
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    pub fn host_event(&self, values: &IndexMap<String, Value>) -> Result<Value, Degrade> {
        let Some(name) = values.get("action").and_then(Value::as_str) else {
            return Err(Degrade::attr("undeclared_action", "action"));
        };
        let Some(action) = self.actions.get(name) else {
            return Err(Degrade::attr("undeclared_action", "action"));
        };
        let raw_payload = values
            .get("payload")
            .cloned()
            .unwrap_or_else(|| Value::String("{}".to_string()));
        let Some(payload_map) = parse_payload(&raw_payload) else {
            return Err(Degrade::attr("invalid_payload", "payload"));
        };
        let payload_val = Value::Object(payload_map.clone());
        self.check_payload(&action.payload_schema, &payload_val)?;

        let mut context = Map::new();
        context.insert("_littlepress".to_string(), event_metadata(action));
        for (k, v) in payload_map {
            context.insert(k, v);
        }
        Ok(json!({
            "event": {
                "name": action.name,
                "context": Value::Object(context),
            }
        }))
    }

    fn check_payload(&self, schema: &Value, payload: &Value) -> Result<(), Degrade> {
        match self.callbacks.validate_payload(schema, payload) {
            Ok(()) => Ok(()),
            Err(attr_detail) => Err(Degrade::attr("invalid_payload", attr_detail)),
        }
    }

    pub fn local_action(
        &mut self,
        kind: &str,
        values: &IndexMap<String, Value>,
    ) -> Result<Value, Degrade> {
        let raw = values
            .get(kind)
            .and_then(Value::as_str)
            .ok_or_else(|| Degrade::attr("invalid_attribute", kind))?;
        if kind == "href" {
            let target = link_target(raw).ok_or_else(|| Degrade::attr("unsafe_link", "href"))?;
            return Ok(call_action("openUrl", json!({"url": target})));
        }
        if kind == "copy" {
            if raw.starts_with(DATA_PREFIX) {
                let raw_val = Value::String(raw.to_string());
                let text =
                    self.read_path("copy", &raw_val, None, Some(Value::String(String::new())))?;
                match text {
                    ReadValue::Value(Value::String(_)) => {
                        return Ok(call_action("copyText", json!({"text": {"path": raw}})));
                    }
                    _ => return Err(Degrade::attr("invalid_attribute", "copy")),
                }
            }
            let char_len = raw.chars().count();
            if !(1..=MAX_COPY_LENGTH).contains(&char_len) {
                return Err(Degrade::attr("invalid_attribute", "copy"));
            }
            return Ok(call_action("copyText", json!({"text": raw})));
        }

        let assume = if kind == "toggle" {
            Value::Bool(false)
        } else {
            Value::String(String::new())
        };
        let raw_val = Value::String(raw.to_string());
        let current = match self.read_path(kind, &raw_val, None, Some(assume))? {
            ReadValue::Value(v) => v,
            ReadValue::Assumed => Value::Null,
        };
        if kind == "toggle" {
            if !current.is_boolean() {
                return Err(Degrade::attr("invalid_attribute", "toggle"));
            }
            return Ok(call_action("toggleLocalFlag", json!({"path": raw})));
        }
        let Some(raw_val) = values.get("value") else {
            return Err(Degrade::attr("invalid_attribute", "value"));
        };
        let Some(coerced) = coerce_value(raw_val, &current) else {
            return Err(Degrade::attr("invalid_attribute", "value"));
        };
        Ok(call_action(
            "setValue",
            json!({"path": raw, "value": coerced}),
        ))
    }

    pub fn submit_button(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        kinds: &[&str],
    ) -> Result<Vec<String>, Degrade> {
        if self.form.is_none()
            || self
                .form
                .as_ref()
                .is_some_and(|f| f.submit_label.is_some())
        {
            return Err(Degrade::code("misplaced_tag"));
        }
        if !kinds.is_empty() || values.contains_key("payload") || values.contains_key("value") {
            let bad = if let Some(&k) = kinds.first() {
                k
            } else if values.contains_key("payload") {
                "payload"
            } else {
                "value"
            };
            return Err(Degrade::attr("invalid_attribute", bad));
        }
        let label = values
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.plain(&node.children));
        if label.is_empty() {
            return Err(Degrade::attr("invalid_attribute", "label"));
        }
        let disabled_bool = match values.get("disabled") {
            None => false,
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) if s == "true" => true,
            Some(Value::String(s)) if s == "false" => false,
            _ => return Err(Degrade::attr("invalid_attribute", "disabled")),
        };
        match node.tag.attrs.get("visible") {
            None | Some(AttrRaw::Bool(true)) => {}
            Some(AttrRaw::Str(s)) if s == "true" => {}
            _ => return Err(Degrade::attr("invalid_attribute", "visible")),
        }
        for attr in ["intent", "variant", "size", "block", "fullWidth"] {
            if node.tag.attrs.contains_key(attr) {
                self.note("ignored_attribute", node.tag.start, node.name(), attr);
            }
        }
        if let Some(f) = &mut self.form {
            f.submit_label = Some(label);
            f.submit_disabled = disabled_bool;
        }
        Ok(Vec::new())
    }

    pub fn control_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let name = node.name();
        let Some(path_val) = values.get("bind") else {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        };
        let Some(path) = path_val.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        };
        if self.conflicts.contains(&node.tag.start) {
            return Err(Degrade::attr("conflicting_path", "bind"));
        }
        let current = match self.read_path("bind", path_val, Some(node.tag.start), None)? {
            ReadValue::Value(v) => v,
            ReadValue::Assumed => Value::Null,
        };
        let field_id = self.field_id(values, path)?;
        let label = if option_child_tag(name).is_some() {
            values
                .get("label")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    values
                        .get("placeholder")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("")
                .to_string()
        } else {
            values
                .get("label")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    values
                        .get("placeholder")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                })
                .map(str::to_string)
                .unwrap_or_else(|| self.plain(&node.children))
        };
        if label.is_empty() {
            return Err(Degrade::attr("invalid_attribute", "label"));
        }

        let disabled = values
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let required = values
            .get("required")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let mut comp = Map::new();
        let block_id: String;
        if matches!(name, "input" | "textarea" | "date-picker") {
            block_id = self.next_id(parent, "e");
            let props = self.input_props(name, values, &current)?;
            comp.insert("id".to_string(), json!(block_id));
            comp.insert("component".to_string(), json!(INPUT));
            comp.insert("fieldId".to_string(), json!(field_id));
            comp.insert("valuePath".to_string(), json!(path));
            comp.insert("label".to_string(), json!(label));
            comp.insert("disabled".to_string(), json!(disabled));
            for (k, v) in props {
                comp.insert(k, v);
            }
        } else if name == "checkbox" {
            if !current.is_boolean() {
                return Err(Degrade::attr("invalid_attribute", "bind"));
            }
            block_id = self.next_id(parent, "y");
            comp.insert("id".to_string(), json!(block_id));
            comp.insert("component".to_string(), json!(CHECKBOX));
            comp.insert("fieldId".to_string(), json!(field_id));
            comp.insert("valuePath".to_string(), json!(path));
            comp.insert("label".to_string(), json!(label));
            comp.insert("disabled".to_string(), json!(disabled));
            comp.insert("required".to_string(), json!(required));
            if let Some(lt) = values.get("lineThrough") {
                comp.insert("lineThrough".to_string(), lt.clone());
            }
        } else if name == "slider" {
            block_id = self.next_id(parent, "j");
            let props = self.slider_props(values, &current)?;
            comp.insert("id".to_string(), json!(block_id));
            comp.insert("component".to_string(), json!(SLIDER));
            comp.insert("fieldId".to_string(), json!(field_id));
            comp.insert("valuePath".to_string(), json!(path));
            comp.insert("label".to_string(), json!(label));
            comp.insert("disabled".to_string(), json!(disabled));
            for (k, v) in props {
                comp.insert(k, v);
            }
        } else {
            block_id = self.next_id(parent, if name == "select" { "o" } else { "r" });
            let (binding, literal) = self.options(node, values, &block_id, &current)?;
            comp.insert("id".to_string(), json!(block_id));
            comp.insert(
                "component".to_string(),
                json!(if name == "select" { SELECT } else { CHOICE_GROUP }),
            );
            comp.insert("fieldId".to_string(), json!(field_id));
            comp.insert("valuePath".to_string(), json!(path));
            comp.insert("label".to_string(), json!(label));
            comp.insert("disabled".to_string(), json!(disabled));
            comp.insert("options".to_string(), binding);
            comp.insert("required".to_string(), json!(required));
            if name == "select" {
                if let Some(ph) = values.get("placeholder").and_then(Value::as_str)
                    && !ph.is_empty()
                    && values
                        .get("label")
                        .and_then(Value::as_str)
                        .is_some_and(|l| !l.is_empty())
                {
                    comp.insert("placeholder".to_string(), json!(ph));
                }
            } else {
                comp.insert("multiple".to_string(), json!(false));
                if name == "segmented-control" {
                    comp.insert("variant".to_string(), json!("segmented"));
                }
            }
            if let Some(lit) = literal {
                self.store("options", &block_id, Value::Array(lit));
            }
        }

        if let Some(f) = &mut self.form {
            f.fields.push((field_id, path.to_string()));
        }
        let previous = self.drawn_controls.get(&node.tag.start).cloned();
        self.journal.0.push(JournalEntry::Drawn {
            start: node.tag.start,
            previous,
        });
        self.drawn_controls
            .insert(node.tag.start, block_id.clone());
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    fn field_id(
        &self,
        values: &IndexMap<String, Value>,
        path: &str,
    ) -> Result<String, Degrade> {
        let field_id = if let Some(name_val) = values.get("name") {
            let Some(name) = name_val.as_str() else {
                return Err(Degrade::attr("invalid_attribute", "name"));
            };
            if !field_id_re().is_match(name) {
                return Err(Degrade::attr("invalid_attribute", "name"));
            }
            name.to_string()
        } else {
            let segs = data_segments(path);
            let last = segs
                .as_ref()
                .and_then(|s| s.last())
                .map(String::as_str)
                .unwrap_or("field");
            let mut sanitized: String = last
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            if !sanitized
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
            {
                sanitized.insert(0, 'f');
            }
            sanitized.chars().take(80).collect()
        };

        if let Some(f) = &self.form {
            if f.fields.iter().any(|(existing, _)| existing == &field_id) {
                return Err(Degrade::attr("invalid_attribute", "name"));
            }
            if f.fields.iter().any(|(_, existing)| existing == path) {
                return Err(Degrade::attr("invalid_attribute", "bind"));
            }
        }
        Ok(field_id)
    }

    fn input_props(
        &self,
        name: &str,
        values: &IndexMap<String, Value>,
        current: &Value,
    ) -> Result<Map<String, Value>, Degrade> {
        let input_type = match name {
            "textarea" => "textarea",
            "date-picker" => "date",
            _ => values
                .get("inputType")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("text"),
        };
        let numeric = is_finite_number(current);
        if !current.is_string() && !(numeric && matches!(input_type, "text" | "number")) {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        }
        let bind_path = values["bind"].as_str().unwrap_or("");
        let validation = if input_type == "date" {
            "iso-date"
        } else {
            input_validation(input_type)
        };
        let required = values
            .get("required")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let mut props = Map::new();
        props.insert("value".to_string(), json!({"path": bind_path}));
        props.insert("inputType".to_string(), json!(input_type));
        props.insert("validation".to_string(), json!(validation));
        props.insert("required".to_string(), json!(required));
        if let Some(ph) = values.get("placeholder").and_then(Value::as_str)
            && !ph.is_empty()
            && values
                .get("label")
                .and_then(Value::as_str)
                .is_some_and(|l| !l.is_empty())
        {
            props.insert("placeholder".to_string(), json!(ph));
        }
        if input_type == "textarea" {
            let rows = values.get("rows").and_then(Value::as_i64).unwrap_or(4);
            props.insert("rows".to_string(), json!(rows));
        }
        if input_type == "date" {
            let current_str = current.as_str().unwrap_or("");
            if !current_str.is_empty() && normalize_input_bound(current_str, "date").is_none() {
                return Err(Degrade::attr("invalid_attribute", "bind"));
            }
            for key in ["min", "max"] {
                if let Some(bound_val) = values.get(key) {
                    let Some(bound) = bound_val.as_str() else {
                        return Err(Degrade::attr("invalid_attribute", key));
                    };
                    if normalize_input_bound(bound, "date").is_none() {
                        return Err(Degrade::attr("invalid_attribute", key));
                    }
                    props.insert(key.to_string(), json!(bound));
                }
            }
            if let (Some(mn), Some(mx)) = (
                props.get("min").and_then(Value::as_str),
                props.get("max").and_then(Value::as_str),
            ) && mn > mx
            {
                return Err(Degrade::attr("invalid_attribute", "max"));
            }
        }
        Ok(props)
    }

    fn slider_props(
        &mut self,
        values: &IndexMap<String, Value>,
        current: &Value,
    ) -> Result<Map<String, Value>, Degrade> {
        let low_val = values.get("min").cloned().unwrap_or_else(|| json!(0));
        let high_val = values.get("max").cloned().unwrap_or_else(|| json!(100));
        let step_val = values.get("step").cloned().unwrap_or_else(|| json!(1));
        let low = value_as_f64(&low_val).unwrap_or(0.0);
        let high = value_as_f64(&high_val).unwrap_or(100.0);
        let step = value_as_f64(&step_val).unwrap_or(1.0);
        if !(low < high) {
            return Err(Degrade::attr("invalid_attribute", "max"));
        }
        if !(step > 0.0) {
            return Err(Degrade::attr("invalid_attribute", "step"));
        }
        let Some(cur) = value_as_f64(current) else {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        };
        let ticks = (cur - low) / step;
        if !(low <= cur && cur <= high) || (ticks - ticks.round()).abs() > 1e-9 {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        }
        let mut props = Map::new();
        props.insert("min".to_string(), low_val);
        props.insert("max".to_string(), high_val);
        props.insert("step".to_string(), step_val);
        if let Some(raw_marks) = values.get("marks").and_then(Value::as_str) {
            let marks = self.slider_marks(raw_marks, low, high)?;
            props.insert("marks".to_string(), Value::Array(marks));
        }
        Ok(props)
    }

    fn slider_marks(&mut self, raw: &str, low: f64, high: f64) -> Result<Vec<Value>, Degrade> {
        let marks_val = if raw.starts_with('/') {
            let raw_val = Value::String(raw.to_string());
            match self.read_path("marks", &raw_val, None, Some(Value::Array(Vec::new())))? {
                ReadValue::Value(v) => v,
                ReadValue::Assumed => Value::Array(Vec::new()),
            }
        } else {
            serde_json::from_str::<Value>(raw)
                .map_err(|_| Degrade::attr("invalid_attribute", "marks"))?
        };
        let Some(marks) = marks_val.as_array() else {
            return Err(Degrade::attr("invalid_attribute", "marks"));
        };
        if marks.len() > MAX_SLIDER_MARKS {
            return Err(Degrade::attr("invalid_attribute", "marks"));
        }
        let mut out: Vec<Value> = Vec::with_capacity(marks.len());
        let mut seen: Vec<f64> = Vec::new();
        for mark in marks {
            let Some(obj) = mark.as_object() else {
                return Err(Degrade::attr("invalid_attribute", "marks"));
            };
            if !obj.keys().all(|k| k == "value" || k == "label") {
                return Err(Degrade::attr("invalid_attribute", "marks"));
            }
            let Some(val_json) = obj.get("value") else {
                return Err(Degrade::attr("invalid_attribute", "marks"));
            };
            let Some(value) = value_as_f64(val_json) else {
                return Err(Degrade::attr("invalid_attribute", "marks"));
            };
            if !(low <= value && value <= high) || seen.contains(&value) {
                return Err(Degrade::attr("invalid_attribute", "marks"));
            }
            let mut entry = Map::new();
            entry.insert("value".to_string(), val_json.clone());
            if let Some(label_val) = obj.get("label") {
                let Some(label) = label_val.as_str() else {
                    return Err(Degrade::attr("invalid_attribute", "marks"));
                };
                if label.trim_matches(is_py_space).is_empty() || label.chars().count() > MAX_MARK_LABEL {
                    return Err(Degrade::attr("invalid_attribute", "marks"));
                }
                entry.insert("label".to_string(), Value::String(label.to_string()));
            }
            seen.push(value);
            out.push(Value::Object(entry));
        }
        Ok(out)
    }

    fn options(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        block_id: &str,
        current: &Value,
    ) -> Result<(Value, Option<Vec<Value>>), Degrade> {
        let child_tag = option_child_tag(node.name()).unwrap_or("option");
        let written: Vec<Element> = self
            .only(node, &[child_tag])?
            .into_iter()
            .cloned()
            .collect();
        let mut literal: Option<Vec<Value>> = None;
        let (entries_val, binding) = if let Some(opts_path) =
            values.get("options").and_then(Value::as_str)
        {
            if !written.is_empty() {
                return Err(Degrade::attr("invalid_attribute", "options"));
            }
            let assumed = json!([{"value": "assumed", "label": "Assumed"}]);
            let opts_val = Value::String(opts_path.to_string());
            let val = match self.read_path("options", &opts_val, None, Some(assumed))? {
                ReadValue::Value(v) => v,
                ReadValue::Assumed => json!([]),
            };
            (val, json!({"path": opts_path}))
        } else {
            let mut parsed = Vec::with_capacity(written.len());
            for child in &written {
                parsed.push(self.option(child)?);
            }
            literal = Some(parsed.clone());
            (
                Value::Array(parsed),
                json!({"path": format!("/{IMAGE_DATA_KEY}/options/{block_id}")}),
            )
        };

        let Some(entries) = entries_val.as_array() else {
            return Err(Degrade::attr("invalid_attribute", "options"));
        };
        if !(1..=MAX_OPTIONS).contains(&entries.len()) {
            return Err(Degrade::attr("invalid_attribute", "options"));
        }
        let mut seen: HashSet<String> = HashSet::new();
        for entry in entries {
            let Some(obj) = entry.as_object() else {
                return Err(Degrade::attr("invalid_attribute", "options"));
            };
            let Some(val) = obj.get("value").and_then(Value::as_str) else {
                return Err(Degrade::attr("invalid_attribute", "options"));
            };
            let Some(lbl) = obj.get("label").and_then(Value::as_str) else {
                return Err(Degrade::attr("invalid_attribute", "options"));
            };
            let dis_ok = obj.get("disabled").is_none_or(Value::is_boolean);
            if val.is_empty() || lbl.is_empty() || !dis_ok || !seen.insert(val.to_string()) {
                return Err(Degrade::attr("invalid_attribute", "options"));
            }
        }
        let Some(cur_str) = current.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        };
        if !cur_str.is_empty() && !seen.contains(cur_str) {
            return Err(Degrade::attr("invalid_attribute", "bind"));
        }
        Ok((binding, literal))
    }

    fn option(&mut self, child: &Element) -> Result<Value, Degrade> {
        let values = self.attributes(child)?;
        let val = values.get("value").and_then(Value::as_str).unwrap_or("");
        let label = values
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.plain(&child.children));
        if val.is_empty() || label.is_empty() {
            return Err(Degrade::attr(
                "invalid_attribute",
                if val.is_empty() { "value" } else { "label" },
            ));
        }
        let mut entry = Map::new();
        entry.insert("value".to_string(), json!(val));
        entry.insert("label".to_string(), json!(label));
        if values
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            entry.insert("disabled".to_string(), json!(true));
        }
        Ok(Value::Object(entry))
    }

    pub fn form_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        if self.form.is_some() {
            return Err(Degrade::detail("misplaced_tag", "form"));
        }
        let Some(name) = values.get("action").and_then(Value::as_str) else {
            return Err(Degrade::attr("undeclared_action", "action"));
        };
        let Some(action) = self.actions.get(name).cloned() else {
            return Err(Degrade::attr("undeclared_action", "action"));
        };
        let raw_payload = values
            .get("payload")
            .cloned()
            .unwrap_or_else(|| Value::String("{}".to_string()));
        let Some(literal) = parse_payload(&raw_payload) else {
            return Err(Degrade::attr("invalid_payload", "payload"));
        };
        let schema_without_required = match &action.payload_schema {
            Value::Object(map) => {
                let mut copy = Map::new();
                for (k, v) in map {
                    if k != "required" {
                        copy.insert(k.clone(), v.clone());
                    }
                }
                Value::Object(copy)
            }
            other => other.clone(),
        };
        self.check_payload(&schema_without_required, &Value::Object(literal.clone()))?;

        let block_id = self.next_id(parent, "f");
        let disabled = values
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        comp.insert("component".to_string(), json!(FORM));
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        comp.insert("submitLabel".to_string(), json!(""));
        comp.insert("submitAction".to_string(), Value::Object(Map::new()));
        comp.insert("disabled".to_string(), json!(disabled));
        if let Some(title) = values.get("title").and_then(Value::as_str)
            && !title.is_empty()
        {
            comp.insert("title".to_string(), json!(title));
        }
        if values
            .get("progress")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            comp.insert("progress".to_string(), json!(true));
        }
        self.add(parent, Value::Object(comp));

        self.form = Some(FormScope::default());
        let child_ids = self.block_content(&node.children, Some(&block_id), false);
        let scope = self.form.take().unwrap();

        if child_ids.is_empty() {
            return Err(Degrade::detail("misplaced_tag", "form"));
        }
        if scope.submit_failed || node.lost_submit {
            return Err(Degrade::attr("invalid_attribute", "submit"));
        }
        let label = values
            .get("submitLabel")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or(scope.submit_label)
            .ok_or_else(|| Degrade::attr("invalid_attribute", "submitLabel"))?;

        let properties = action
            .payload_schema
            .get("properties")
            .and_then(Value::as_object);
        let mut context = Map::new();
        context.insert("_littlepress".to_string(), event_metadata(&action));
        for (k, v) in literal {
            context.insert(k, v);
        }
        for (fid, path) in &scope.fields {
            if properties.is_some_and(|p| p.contains_key(fid)) {
                context.insert(fid.clone(), json!({"path": path}));
            }
        }
        if let Some(req) = action
            .payload_schema
            .get("required")
            .and_then(Value::as_array)
            && req
                .iter()
                .filter_map(Value::as_str)
                .any(|k| !context.contains_key(k))
        {
            return Err(Degrade::attr("invalid_payload", "payload: required"));
        }

        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("children".to_string(), json!(child_ids));
            obj.insert("submitLabel".to_string(), json!(label));
            if scope.submit_disabled {
                obj.insert("disabled".to_string(), json!(true));
            }
            obj.insert(
                "submitAction".to_string(),
                json!({
                    "event": {
                        "name": action.name,
                        "context": Value::Object(context),
                    }
                }),
            );
        }
        Ok(vec![block_id])
    }

    // -- script & svg blocks --------------------------------------------------------------------

    pub fn raw_source(&self, node: &Element) -> &str {
        match &node.close {
            None => "",
            Some(close) if close.start == node.tag.start && close.end == node.tag.end => "",
            Some(close) => &self.text[node.tag.end..close.start],
        }
    }

    pub fn raw_fallback(&self, node: &Element) -> String {
        if node.name() == "svg" {
            let end = node
                .close
                .as_ref()
                .map(|c| c.end)
                .unwrap_or(self.text.len());
            return svg_fallback(&self.text[node.tag.start..end]);
        }
        match node.tag.attrs.get("fallback") {
            Some(AttrRaw::Str(s)) => py_split_whitespace(s).collect::<Vec<_>>().join(" "),
            _ => String::new(),
        }
    }

    pub fn script_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let fallback = self.raw_fallback(node);
        if fallback.is_empty() || fallback.chars().count() > 4096 {
            return Err(Degrade::attr("invalid_attribute", "fallback"));
        }
        let program = unfenced(self.raw_source(node));
        if program.trim_matches(is_py_space).is_empty() {
            return Err(Degrade::detail("script_invalid", "empty"));
        }
        let title = if let Some(val) = values.get("title") {
            match val.as_str().and_then(|s| display_text(s, 120)) {
                Some(t) => Some(t),
                None => return Err(Degrade::attr("invalid_attribute", "title")),
            }
        } else {
            None
        };
        let max_height = values.get("maxHeight").and_then(Value::as_i64);
        let chrome = values
            .get("chrome")
            .and_then(Value::as_str)
            .map(str::to_string);
        self.aegis(
            &program,
            &fallback,
            max_height,
            parent,
            title.as_deref(),
            chrome.as_deref(),
        )
    }

    pub fn svg_block(
        &mut self,
        node: &Element,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        if self.raw_source(node).trim_matches(is_py_space).is_empty() {
            return Err(Degrade::detail("script_invalid", "empty"));
        }
        let end = node
            .close
            .as_ref()
            .map(|c| c.end)
            .unwrap_or(self.text.len());
        let svg = svg_program(&self.text[node.tag.start..end])
            .map_err(|e| Degrade::detail(e.code, e.detail))?;
        self.aegis(&svg.program, &svg.fallback, None, parent, None, None)
    }

    fn check_script(&mut self, program: &str) -> ScriptCheckOutput {
        if let Some(cached) = self.script_cache.get(program) {
            return cached.clone();
        }
        let verdict = self
            .callbacks
            .check_script(program)
            .unwrap_or(ScriptCheckOutput {
                status: "unavailable".to_string(),
                compiled_base64: None,
                compiled_bytes: None,
                runtime: None,
                code: "NOT_INSTALLED".to_string(),
            });
        self.script_cache
            .insert(program.to_string(), verdict.clone());
        verdict
    }

    pub fn aegis(
        &mut self,
        program: &str,
        fallback: &str,
        max_height: Option<i64>,
        parent: Option<&str>,
        title: Option<&str>,
        chrome: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        if self.aegis_count >= MAX_SCRIPT_BLOCKS {
            return Err(Degrade::detail(
                "script_limit",
                format!("more than {MAX_SCRIPT_BLOCKS} script blocks"),
            ));
        }
        if program.len() > MAX_PROGRAM_BYTES {
            return Err(Degrade::detail(
                "script_limit",
                format!("program over {MAX_PROGRAM_BYTES} bytes"),
            ));
        }
        let result = self.check_script(program);
        if result.status == "invalid" {
            return Err(Degrade::detail("script_invalid", result.code));
        }
        if result.status == "timeout" {
            return Err(Degrade::code("script_timeout"));
        }
        let compiled_bytes = result.compiled_bytes.or_else(|| {
            result
                .compiled_base64
                .as_deref()
                .and_then(decode_base64)
        });
        let (Some(compiled), Some(runtime)) = (compiled_bytes, result.runtime) else {
            return Err(Degrade::detail("script_unavailable", result.code));
        };
        if result.status != "ok" {
            return Err(Degrade::detail("script_unavailable", result.code));
        }
        if compiled.len() > MAX_COMPILED_BYTES {
            return Err(Degrade::detail(
                "script_limit",
                format!("compiled program over {MAX_COMPILED_BYTES} bytes"),
            ));
        }
        let manifest = artifact_manifest(&compiled, &runtime, fallback)
            .map_err(|_| Degrade::attr("invalid_attribute", "fallback"))?;
        let asset_key = manifest["source"]["asset_key"]
            .as_str()
            .unwrap()
            .to_string();

        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "z")));
        comp.insert("component".to_string(), json!(AEGIS));
        comp.insert("artifact".to_string(), manifest);
        comp.insert(
            "fallback".to_string(),
            json!({"strategy": "replace_with_text", "text": fallback}),
        );
        if let Some(mh) = max_height {
            comp.insert("maxHeight".to_string(), json!(mh));
        }
        if let Some(t) = title {
            comp.insert("title".to_string(), json!(t));
        }
        if let Some(c) = chrome {
            comp.insert("chrome".to_string(), json!(c));
        }
        self.journal.0.push(JournalEntry::Aegis);
        self.aegis_count += 1;
        self.assets.insert(asset_key, compiled);
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    // -- charts ---------------------------------------------------------------------------------

    pub fn chart_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let kind = if node.name() == "pie-chart" {
            "pie"
        } else {
            values.get("type").and_then(Value::as_str).unwrap_or("bar")
        };
        let (component_name, min_items, max_items, max_series) = chart_component_and_limits(kind);
        let Some(data_val) = values.get("data") else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let Some(data_path) = data_val.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let rows_val = match self.read_path("data", data_val, None, None)? {
            ReadValue::Assumed => {
                let id = self.next_id(parent, "a");
                return Ok(vec![self.add(
                    parent,
                    json!({"id": id, "component": component_name}),
                )]);
            }
            ReadValue::Value(v) => v,
        };
        let Some(rows) = rows_val.as_array() else {
            return Err(Degrade::attr("invalid_chart_data", "data"));
        };
        if !(min_items..=max_items).contains(&rows.len()) || !rows.iter().all(Value::is_object) {
            return Err(Degrade::attr("invalid_chart_data", "data"));
        }

        let label_field = values
            .get("xAxis")
            .and_then(Value::as_str)
            .unwrap_or("label");
        if !field_name_re().is_match(label_field) {
            return Err(Degrade::attr("invalid_attribute", "xAxis"));
        }
        let valid_labels = rows.iter().all(|row| {
            let v = row.get(label_field).unwrap_or(&Value::Null);
            is_finite_number(v)
                || (kind != "scatter" && v.as_str().is_some_and(|s| !s.is_empty()))
        });
        if !valid_labels {
            return Err(Degrade::attr("invalid_chart_data", "xAxis"));
        }

        let series: Vec<String> = if let Some(raw_series) =
            values.get("series").and_then(Value::as_str)
        {
            let parts: Vec<String> = raw_series.split(',').map(|s| s.trim_matches(is_py_space).to_string()).collect();
            let unique: HashSet<&str> = parts.iter().map(String::as_str).collect();
            if parts.iter().any(|p| !field_name_re().is_match(p)) || unique.len() != parts.len() {
                return Err(Degrade::attr("invalid_attribute", "series"));
            }
            parts
        } else if kind == "scatter" {
            let mut seen: IndexMap<String, ()> = IndexMap::new();
            for row in rows {
                if let Some(obj) = row.as_object() {
                    for (k, v) in obj {
                        if k != label_field && is_finite_number(v) {
                            seen.insert(k.clone(), ());
                        }
                    }
                }
            }
            seen.into_keys().collect()
        } else {
            rows[0]
                .as_object()
                .map(|obj| {
                    obj.iter()
                        .filter(|(k, v)| k.as_str() != label_field && is_finite_number(v))
                        .map(|(k, _)| k.clone())
                        .collect()
                })
                .unwrap_or_default()
        };

        if !(1..=max_series).contains(&series.len()) {
            return Err(Degrade::attr("invalid_chart_data", "series"));
        }

        let numbers: Vec<&Value> = if kind == "scatter" {
            let nums: Vec<&Value> = rows
                .iter()
                .flat_map(|row| {
                    series
                        .iter()
                        .filter_map(|entry| row.get(entry).filter(|v| !v.is_null()))
                })
                .collect();
            let all_series_have_point = series.iter().all(|entry| {
                rows.iter()
                    .any(|row| row.get(entry).is_some_and(is_finite_number))
            });
            if !all_series_have_point {
                return Err(Degrade::attr("invalid_chart_data", "series"));
            }
            if rows.iter().any(|row| {
                row.get(label_field)
                    .and_then(value_as_f64)
                    .is_some_and(|n| n.abs() >= MAX_SCATTER_MAGNITUDE)
            }) {
                return Err(Degrade::attr("invalid_chart_data", "xAxis"));
            }
            if nums
                .iter()
                .any(|v| value_as_f64(v).is_some_and(|n| n.abs() >= MAX_SCATTER_MAGNITUDE))
            {
                return Err(Degrade::attr("invalid_chart_data", "series"));
            }
            nums
        } else {
            rows.iter()
                .flat_map(|row| {
                    series
                        .iter()
                        .map(|entry| row.get(entry).unwrap_or(&Value::Null))
                })
                .collect()
        };

        if !numbers.iter().all(|v| is_finite_number(v)) {
            return Err(Degrade::attr("invalid_chart_data", "series"));
        }

        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "a")));
        comp.insert("component".to_string(), json!(component_name));
        comp.insert("items".to_string(), json!({"path": data_path}));
        comp.insert("labelField".to_string(), json!(label_field));
        comp.insert("seriesFields".to_string(), json!(series));

        if let Some(raw_labels) = values.get("seriesLabels").and_then(Value::as_str) {
            let labels: Vec<String> = raw_labels.split(',').map(|s| s.trim_matches(is_py_space).to_string()).collect();
            if labels.len() != series.len() || labels.iter().any(String::is_empty) {
                return Err(Degrade::attr("invalid_attribute", "seriesLabels"));
            }
            comp.insert("seriesLabels".to_string(), json!(labels));
        }
        if values.contains_key("layout") && kind != "bar" {
            return Err(Degrade::attr("invalid_attribute", "layout"));
        }
        if values.contains_key("stacked") && !matches!(kind, "bar" | "area") {
            return Err(Degrade::attr("invalid_attribute", "stacked"));
        }
        if values.contains_key("xAxisLabel") && kind != "scatter" {
            return Err(Degrade::attr("invalid_attribute", "xAxisLabel"));
        }
        let stacked = values
            .get("stacked")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        match kind {
            "bar" => {
                let orientation =
                    if values.get("layout").and_then(Value::as_str) == Some("vertical") {
                        "horizontal"
                    } else {
                        "vertical"
                    };
                comp.insert("orientation".to_string(), json!(orientation));
                comp.insert(
                    "variant".to_string(),
                    json!(if stacked { "stacked" } else { "grouped" }),
                );
            }
            "area" => {
                comp.insert(
                    "variant".to_string(),
                    json!(if stacked { "stacked" } else { "overlay" }),
                );
            }
            "pie" => {
                let donut = values
                    .get("donut")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                comp.insert(
                    "variant".to_string(),
                    json!(if donut { "donut" } else { "pie" }),
                );
            }
            _ => {}
        }

        if (matches!(kind, "pie" | "area") || stacked)
            && numbers
                .iter()
                .any(|v| value_as_f64(v).is_some_and(|n| n < 0.0))
        {
            return Err(Degrade::attr("invalid_chart_data", "series"));
        }
        if kind == "pie"
            && !numbers
                .iter()
                .any(|v| value_as_f64(v).is_some_and(|n| n > 0.0))
        {
            return Err(Degrade::attr("invalid_chart_data", "series"));
        }

        for key in ["title", "caption", "unit", "summary", "xAxisLabel"] {
            if let Some(val) = values.get(key).and_then(Value::as_str)
                && !val.is_empty()
            {
                comp.insert(key.to_string(), json!(val));
            }
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    // -- downloads ------------------------------------------------------------------------------

    pub fn download_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let Some(path) = values.get("data").and_then(Value::as_str) else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        if data_segments(path).is_none() {
            return Err(Degrade::attr("invalid_path", "data"));
        }
        if !exported(path, self.exports) {
            return Err(Degrade::attr("export_not_allowed", "data"));
        }
        let format = values
            .get("format")
            .and_then(Value::as_str)
            .unwrap_or("csv");
        let columns: Option<Vec<String>> = if let Some(raw_cols) =
            values.get("columns").and_then(Value::as_str)
        {
            let cols: Vec<String> = raw_cols.split(',').map(|s| s.trim_matches(is_py_space).to_string()).collect();
            let unique: HashSet<&str> = cols.iter().map(String::as_str).collect();
            if !(1..=MAX_DOWNLOAD_COLUMNS).contains(&cols.len())
                || unique.len() != cols.len()
                || cols
                    .iter()
                    .any(|e| e.is_empty() || e.chars().count() > MAX_COLUMN_NAME)
            {
                return Err(Degrade::attr("invalid_attribute", "columns"));
            }
            if unicode_clash(&[], &cols).is_some() {
                return Err(Degrade::attr("invalid_attribute", "columns"));
            }
            Some(cols)
        } else {
            None
        };

        let label = values
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                let p = self.plain(&node.children);
                if p.is_empty() { None } else { Some(p) }
            })
            .unwrap_or_else(|| format!("Download {}", format.to_uppercase()));
        if label.chars().count() > MAX_DOWNLOAD_LABEL {
            return Err(Degrade::attr("too_large", "label"));
        }

        let path_val = Value::String(path.to_string());
        if let ReadValue::Value(rows) = self.read_path("data", &path_val, None, None)? {
            let Some(shape) = table_shape(&rows) else {
                return Err(Degrade::attr("invalid_download_data", "data"));
            };
            let rows_arr = rows.as_array().map(Vec::as_slice).unwrap_or(&[]);
            if shape == TableShape::Objects && !rows_arr.is_empty() && columns.is_none() {
                return Err(Degrade::attr("invalid_download_data", "columns"));
            }
            if shape == TableShape::Objects && !rows_arr.is_empty()
                && let Some(ref cols) = columns
                && let Some(clash) = unicode_clash(rows_arr, cols)
            {
                return Err(Degrade::attr(
                    "invalid_download_data",
                    format!("unicode-{clash}"),
                ));
            }
            if leading_bom(rows_arr, columns.as_deref().unwrap_or(&[])) {
                return Err(Degrade::attr("invalid_download_data", "leading-bom"));
            }
            if shape == TableShape::Rows && !rows_arr.is_empty() && columns.is_some() {
                return Err(Degrade::attr("invalid_attribute", "columns"));
            }
        }

        let filename = safe_filename(
            values.get("filename").and_then(Value::as_str).unwrap_or(""),
            format,
        );
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "o")));
        comp.insert("component".to_string(), json!(DOWNLOAD));
        comp.insert("data".to_string(), json!({"path": path}));
        comp.insert("format".to_string(), json!(format));
        comp.insert("filename".to_string(), json!(filename));
        comp.insert("label".to_string(), json!(label));
        if let Some(cols) = columns {
            comp.insert("columns".to_string(), json!(cols));
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    // -- maps -----------------------------------------------------------------------------------

    pub fn map_block(
        &mut self,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let Some(data_val) = values.get("data") else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let Some(data_path) = data_val.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let title = if let Some(val) = values.get("title") {
            if val.as_str().and_then(|s| display_text(s, 200)).is_none() {
                return Err(Degrade::attr("invalid_attribute", "title"));
            }
            val.as_str().map(str::to_string)
        } else {
            None
        };
        let caption = if let Some(val) = values.get("caption") {
            if val.as_str().and_then(|s| display_text(s, 500)).is_none() {
                return Err(Degrade::attr("invalid_attribute", "caption"));
            }
            val.as_str().map(str::to_string)
        } else {
            None
        };

        let places = match self.read_path("data", data_val, None, None)? {
            ReadValue::Assumed => {
                let id = self.next_id(parent, "m");
                return Ok(vec![self.add(
                    parent,
                    json!({
                        "id": id,
                        "component": MAP,
                        "places": {"path": data_path},
                    }),
                )]);
            }
            ReadValue::Value(v) => v,
        };

        let (has_order, normalized_places) = validate_map_places(&places)?;
        if let Some(norm) = normalized_places {
            let previous = self.normalized_paths.get(data_path).cloned();
            self.journal.0.push(JournalEntry::NormalizedPath {
                path: data_path.to_string(),
                previous,
            });
            self.normalized_paths
                .insert(data_path.to_string(), Value::Array(norm));
        }

        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "m")));
        comp.insert("component".to_string(), json!(MAP));
        comp.insert("places".to_string(), json!({"path": data_path}));
        if let Some(t) = title
            && !t.is_empty()
        {
            comp.insert("title".to_string(), json!(t));
        }
        if let Some(c) = caption
            && !c.is_empty()
        {
            comp.insert("caption".to_string(), json!(c));
        }
        if has_order {
            comp.insert("connectRoute".to_string(), json!(true));
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    // -- file lists -----------------------------------------------------------------------------

    pub fn file_list_block(
        &mut self,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let Some(data_val) = values.get("data") else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let Some(data_path) = data_val.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let files = self.read_path("data", data_val, None, None)?;
        let stack_id = self.next_id(parent, "fl");
        let files_val = match files {
            ReadValue::Assumed => {
                return Ok(vec![self.add(
                    parent,
                    json!({
                        "id": stack_id,
                        "component": STACK,
                        "axis": "vertical",
                        "gap": "xs",
                        "align": "stretch",
                        "justify": "start",
                        "wrap": false,
                        "children": [],
                    }),
                )]);
            }
            ReadValue::Value(v) => v,
        };

        let (validated, normalized_files) = validate_file_list(&files_val)?;
        if let Some(ref norm) = normalized_files {
            let previous = self.normalized_paths.get(data_path).cloned();
            self.journal.0.push(JournalEntry::NormalizedPath {
                path: data_path.to_string(),
                previous,
            });
            self.normalized_paths.insert(
                data_path.to_string(),
                Value::Array(norm.iter().cloned().map(Value::Object).collect()),
            );
        }

        let effective = normalized_files.as_deref().unwrap_or(&validated);
        let mut row_ids: Vec<String> = Vec::with_capacity(effective.len());
        for (index, entry) in effective.iter().enumerate() {
            let row_id = self.next_id(Some(&stack_id), "r");
            let icon_name = entry
                .get("kind")
                .and_then(Value::as_str)
                .map(file_list_kind_icon)
                .unwrap_or("file");
            let mut row = Map::new();
            row.insert("id".to_string(), json!(row_id));
            row.insert("component".to_string(), json!(LIST_ROW));
            row.insert(
                "itemId".to_string(),
                json!({"path": format!("{data_path}/{index}/id")}),
            );
            row.insert(
                "title".to_string(),
                json!({"path": format!("{data_path}/{index}/name")}),
            );
            row.insert("leadingIcon".to_string(), json!(icon_name));
            if entry.contains_key("subtitle") {
                row.insert(
                    "subtitle".to_string(),
                    json!({"path": format!("{data_path}/{index}/subtitle")}),
                );
            }
            if entry.contains_key("url") {
                row.insert(
                    "tapAction".to_string(),
                    call_action(
                        "openUrl",
                        json!({"url": {"path": format!("{data_path}/{index}/url")}}),
                    ),
                );
            } else if !validated[index].contains_key("url") {
                row.insert(
                    "tapAction".to_string(),
                    json!({
                        "event": {
                            "name": "openFile",
                            "context": {
                                "id": {"path": format!("{data_path}/{index}/id")},
                                "_littlepress": {
                                    "handler": "host",
                                    "risk": "low",
                                    "loadingBehavior": "component",
                                    "invokesModel": false,
                                },
                            },
                        }
                    }),
                );
            }
            row_ids.push(self.add(Some(&stack_id), Value::Object(row)));
        }

        Ok(vec![self.add(
            parent,
            json!({
                "id": stack_id,
                "component": STACK,
                "axis": "vertical",
                "gap": "xs",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
                "children": row_ids,
            }),
        )])
    }
}

// -----------------------------------------------------------------------------
// Pure helpers
// -----------------------------------------------------------------------------

pub fn parse_payload(raw: &Value) -> Option<Map<String, Value>> {
    let raw_str = raw.as_str()?;
    let value: Value = serde_json::from_str(raw_str).ok()?;
    let map = value.as_object()?;
    if map.contains_key("_littlepress") {
        return None;
    }
    if !map
        .values()
        .all(|v| v.is_null() || v.is_string() || v.is_boolean() || v.is_number())
    {
        return None;
    }
    Some(map.clone())
}

pub fn coerce_value(raw: &Value, current: &Value) -> Option<Value> {
    if current.is_boolean() {
        return match raw {
            Value::Bool(b) => Some(Value::Bool(*b)),
            Value::String(s) if s == "true" => Some(Value::Bool(true)),
            Value::String(s) if s == "false" => Some(Value::Bool(false)),
            _ => None,
        };
    }
    if raw.is_boolean() {
        return None;
    }
    if is_finite_number(current) {
        let s = raw.as_str()?;
        if !number_re().is_match(s) {
            return None;
        }
        return parse_json_number(s);
    }
    if current.is_null() || current.is_string() {
        return Some(raw.clone());
    }
    None
}

pub fn normalize_input_bound(value: &str, input_type: &str) -> Option<String> {
    static DATE_RE: OnceLock<Regex> = OnceLock::new();
    static TIME_RE: OnceLock<Regex> = OnceLock::new();

    if input_type == "time" {
        let re = TIME_RE.get_or_init(|| {
            Regex::new(r"^((?:[01][0-9]|2[0-3])):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?$")
                .unwrap()
        });
        let caps = re.captures(value)?;
        let hour = caps.get(1)?.as_str();
        let minute = caps.get(2)?.as_str();
        let second = caps.get(3).map(|m| m.as_str()).unwrap_or("00");
        let frac = caps.get(4).map(|m| m.as_str()).unwrap_or("");
        let mut padded = frac.to_string();
        while padded.len() < 3 {
            padded.push('0');
        }
        return Some(format!("{hour}:{minute}:{second}.{padded}"));
    }
    if input_type == "datetime-local" {
        let parts: Vec<&str> = value.split('T').collect();
        if parts.len() != 2 {
            return None;
        }
        let date = normalize_input_bound(parts[0], "date")?;
        let time = normalize_input_bound(parts[1], "time")?;
        return Some(format!("{date}T{time}"));
    }
    if input_type != "date" {
        return None;
    }
    let re = DATE_RE.get_or_init(|| {
        Regex::new(r"^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$").unwrap()
    });
    let caps = re.captures(value)?;
    let year_str = caps.get(1)?.as_str();
    if year_str == "0000" {
        return None;
    }
    let year: u32 = year_str.parse().ok()?;
    let month: usize = caps.get(2)?.as_str().parse().ok()?;
    let day: u32 = caps.get(3)?.as_str().parse().ok()?;
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if day <= days[month - 1] {
        Some(value.to_string())
    } else {
        None
    }
}

pub fn unfenced(program: &str) -> String {
    static FENCE_OPEN: OnceLock<Regex> = OnceLock::new();
    static FENCE_CLOSE: OnceLock<Regex> = OnceLock::new();

    let open_re = FENCE_OPEN
        .get_or_init(|| Regex::new(r"^[ \t]*(`{3,})[ \t]*(?:jsx|tsx)?[ \t]*$").unwrap());
    let close_re = FENCE_CLOSE.get_or_init(|| Regex::new(r"^[ \t]*(`{3,})[ \t]*$").unwrap());

    let lines: Vec<&str> =
        crate::markdown::splitlines(program.trim_matches(crate::mdx::scan::is_py_space));
    if lines.len() < 2 {
        return program.to_string();
    }
    let Some(opening) = open_re.captures(lines[0]) else {
        return program.to_string();
    };
    let Some(closing) = close_re.captures(lines[lines.len() - 1]) else {
        return program.to_string();
    };
    let open_marker = opening.get(1).unwrap().as_str();
    let close_marker = closing.get(1).unwrap().as_str();
    if close_marker.len() < open_marker.len() {
        return program.to_string();
    }
    let body = &lines[1..lines.len() - 1];
    if body
        .iter()
        .any(|line| line.trim_start_matches([' ', '\t']).starts_with(open_marker))
    {
        return program.to_string();
    }
    let mut out = body.join("\n");
    out.push('\n');
    out
}

pub fn script_asset_key(digest: &str) -> String {
    format!("answer-script-{}.js", &digest[..32])
}

fn is_valid_identifier(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes.len() > 160 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_valid_fallback_text(s: &str) -> bool {
    let count = s.chars().count();
    if !(1..=4096).contains(&count) {
        return false;
    }
    s.chars().any(|ch| {
        let cp = ch as u32;
        !((0x0000..=0x0020).contains(&cp)
            || (0x007f..=0x00a0).contains(&cp)
            || cp == 0x1680
            || (0x2000..=0x200a).contains(&cp)
            || matches!(cp, 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff))
    })
}

pub fn artifact_manifest(
    compiled: &[u8],
    runtime: &ScriptRuntimePin,
    fallback: &str,
) -> Result<Value, ()> {
    if compiled.is_empty() || compiled.len() > MAX_COMPILED_BYTES {
        return Err(());
    }
    if !is_valid_identifier(&runtime.id)
        || !is_valid_identifier(&runtime.version)
        || !is_valid_sha256(&runtime.manifest_sha256)
        || !is_valid_fallback_text(fallback)
    {
        return Err(());
    }
    let mut hasher = Sha256::new();
    hasher.update(compiled);
    let digest: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let manifest = json!({
        "schema_version": "1.0",
        "artifact_id": format!("answer-script-{}", &digest[..32]),
        "artifact_revision": 1,
        "runtime": {
            "id": runtime.id,
            "version": runtime.version,
            "manifest_sha256": runtime.manifest_sha256,
        },
        "bridge_version": 1,
        "source": {
            "asset_key": script_asset_key(&digest),
            "media_type": "text/javascript",
            "size_bytes": compiled.len(),
            "sha256": digest,
        },
        "dependencies": [],
        "inputs": {},
        "outputs": {},
        "required_actions": [],
        "client_effects": [],
        "fallback": {"text": fallback},
    });
    if serde_json::to_string(&manifest)
        .map(|s| s.len() > 64 * 1024)
        .unwrap_or(true)
    {
        return Err(());
    }
    Ok(manifest)
}

fn validate_map_places(places: &Value) -> Result<(bool, Option<Vec<Value>>), Degrade> {
    const MAP_KEYS: &[&str] = &["id", "name", "lat", "lng", "address", "day", "order", "url"];
    let Some(arr) = places.as_array() else {
        return Err(Degrade::attr("invalid_map_data", "data"));
    };
    if !(1..=MAX_MAP_PLACES).contains(&arr.len()) {
        return Err(Degrade::attr("invalid_map_data", "data"));
    }
    let mut seen_nfc: HashSet<String> = HashSet::new();
    let mut has_order = false;
    let mut url_changed = false;
    let mut normalized_entries: Vec<Value> = Vec::with_capacity(arr.len());

    for entry in arr {
        let Some(obj) = entry.as_object() else {
            return Err(Degrade::attr("invalid_map_data", "data"));
        };
        if !obj.keys().all(|k| MAP_KEYS.contains(&k.as_str())) {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        let Some(place_id) = obj
            .get("id")
            .and_then(Value::as_str)
            .and_then(|s| stable_id(s, 120))
        else {
            return Err(Degrade::attr("invalid_map_data", "data"));
        };
        if !seen_nfc.insert(nfc_key(&place_id)) {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        if obj
            .get("name")
            .and_then(Value::as_str)
            .and_then(|s| display_text(s, 200))
            .is_none()
        {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        let Some(lat) = obj.get("lat").and_then(value_as_f64) else {
            return Err(Degrade::attr("invalid_map_data", "data"));
        };
        if !(-90.0..=90.0).contains(&lat) {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        let Some(lng) = obj.get("lng").and_then(value_as_f64) else {
            return Err(Degrade::attr("invalid_map_data", "data"));
        };
        if !(-180.0..=180.0).contains(&lng) {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        if let Some(addr) = obj.get("address")
            && addr.as_str().and_then(|s| display_text(s, 300)).is_none()
        {
            return Err(Degrade::attr("invalid_map_data", "data"));
        }
        if let Some(day) = obj.get("day") {
            let valid_int = day
                .as_i64()
                .is_some_and(|d| (1..=365).contains(&d));
            let valid_str = day.as_str().and_then(|s| display_text(s, 80)).is_some();
            if !(valid_int || valid_str) {
                return Err(Degrade::attr("invalid_map_data", "data"));
            }
        }
        if let Some(order) = obj.get("order") {
            if !order.as_i64().is_some_and(|o| (1..=1000).contains(&o)) {
                return Err(Degrade::attr("invalid_map_data", "data"));
            }
            has_order = true;
        }
        if let Some(url_val) = obj.get("url") {
            let norm_url = url_val
                .as_str()
                .and_then(|s| link_reference(s, MAX_HTTPS_URL_LENGTH));
            let unchanged = norm_url
                .as_deref()
                .is_some_and(|u| url_val.as_str() == Some(u));
            if !unchanged {
                url_changed = true;
                let mut updated = obj.clone();
                match norm_url {
                    None => {
                        updated.shift_remove("url");
                    }
                    Some(u) => {
                        updated.insert("url".to_string(), Value::String(u));
                    }
                }
                normalized_entries.push(Value::Object(updated));
            } else {
                normalized_entries.push(entry.clone());
            }
        } else {
            normalized_entries.push(entry.clone());
        }
    }

    Ok((
        has_order,
        if url_changed {
            Some(normalized_entries)
        } else {
            None
        },
    ))
}

fn validate_file_list(
    files: &Value,
) -> Result<(Vec<Map<String, Value>>, Option<Vec<Map<String, Value>>>), Degrade> {
    const FILE_KEYS: &[&str] = &["id", "name", "subtitle", "kind", "url"];
    let Some(arr) = files.as_array() else {
        return Err(Degrade::attr("invalid_file_list_data", "data"));
    };
    if !(1..=MAX_FILE_LIST_ITEMS).contains(&arr.len()) {
        return Err(Degrade::attr("invalid_file_list_data", "data"));
    }
    let mut seen_nfc: HashSet<String> = HashSet::new();
    let mut validated: Vec<Map<String, Value>> = Vec::with_capacity(arr.len());
    let mut normalized: Vec<Map<String, Value>> = Vec::with_capacity(arr.len());
    let mut url_changed = false;

    for entry in arr {
        let Some(obj) = entry.as_object() else {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        };
        if !obj.keys().all(|k| FILE_KEYS.contains(&k.as_str())) {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        }
        let Some(file_id) = obj
            .get("id")
            .and_then(Value::as_str)
            .and_then(|s| stable_id(s, 120))
        else {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        };
        if !seen_nfc.insert(nfc_key(&file_id)) {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        }
        if obj
            .get("name")
            .and_then(Value::as_str)
            .and_then(|s| display_text(s, 200))
            .is_none()
        {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        }
        if let Some(sub) = obj.get("subtitle")
            && sub.as_str().and_then(|s| display_text(s, 300)).is_none()
        {
            return Err(Degrade::attr("invalid_file_list_data", "data"));
        }
        if let Some(url_val) = obj.get("url") {
            let norm_url = url_val
                .as_str()
                .and_then(|s| link_reference(s, MAX_HTTPS_URL_LENGTH));
            let unchanged = norm_url
                .as_deref()
                .is_some_and(|u| url_val.as_str() == Some(u));
            if !unchanged {
                url_changed = true;
                let mut updated = obj.clone();
                match norm_url {
                    None => {
                        updated.shift_remove("url");
                    }
                    Some(u) => {
                        updated.insert("url".to_string(), Value::String(u));
                    }
                }
                normalized.push(updated);
            } else {
                normalized.push(obj.clone());
            }
        } else {
            normalized.push(obj.clone());
        }
        validated.push(obj.clone());
    }

    Ok((validated, if url_changed { Some(normalized) } else { None }))
}

/// Pure-Rust default JSON Schema validator for action `payload_schema` objects.
///
/// Covers the JSON Schema subset used by LittlePress action payloads (`type`, `required`,
/// `additionalProperties`, `properties`, `enum`, `const`, `minimum`, `maximum`,
/// `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern`, `multipleOf`,
/// `minProperties`, `maxProperties`). Hosts with full Draft-2020-12 validators (Python
/// `jsonschema`, Node `ajv`) can override `HostCallbacks::validate_payload`.
pub fn validate_payload_default(schema: &Value, payload: &Value) -> Result<(), String> {
    let Some(schema_obj) = schema.as_object() else {
        return Err("payload".to_string());
    };
    if schema_obj.contains_key("$ref") || schema_obj.contains_key("$dynamicRef") {
        return Err("payload".to_string());
    }
    let mut errors: Vec<(Vec<String>, &'static str)> = Vec::new();
    validate_node(schema_obj, payload, &mut Vec::new(), &mut errors)?;
    if errors.is_empty() {
        return Ok(());
    }
    errors.sort_by(|a, b| a.0.cmp(&b.0));
    Err(format!("payload: {}", errors[0].1))
}

fn json_type_matches(value: &Value, expected: &str) -> bool {
    match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        "number" => value.is_number(),
        "integer" => {
            if value.is_i64() || value.is_u64() {
                true
            } else if let Some(f) = value.as_f64() {
                f.is_finite() && f.fract() == 0.0
            } else {
                false
            }
        }
        _ => false,
    }
}

fn validate_node(
    schema: &Map<String, Value>,
    value: &Value,
    path: &mut Vec<String>,
    errors: &mut Vec<(Vec<String>, &'static str)>,
) -> Result<(), String> {
    if let Some(t) = schema.get("type") {
        let ok = match t {
            Value::String(s) => json_type_matches(value, s),
            Value::Array(arr) => arr
                .iter()
                .filter_map(Value::as_str)
                .any(|s| json_type_matches(value, s)),
            _ => return Err("payload".to_string()),
        };
        if !ok {
            errors.push((path.clone(), "type"));
        }
    }
    if let Some(c) = schema.get("const")
        && value != c
    {
        errors.push((path.clone(), "const"));
    }
    if let Some(en) = schema.get("enum") {
        let Some(arr) = en.as_array() else {
            return Err("payload".to_string());
        };
        if !arr.iter().any(|item| item == value) {
            errors.push((path.clone(), "enum"));
        }
    }
    if let Some(s) = value.as_str() {
        let chars = s.chars().count();
        if let Some(min_l) = schema.get("minLength").and_then(Value::as_u64)
            && (chars as u64) < min_l
        {
            errors.push((path.clone(), "minLength"));
        }
        if let Some(max_l) = schema.get("maxLength").and_then(Value::as_u64)
            && (chars as u64) > max_l
        {
            errors.push((path.clone(), "maxLength"));
        }
        if let Some(pat) = schema.get("pattern").and_then(Value::as_str) {
            let re = Regex::new(pat).map_err(|_| "payload".to_string())?;
            if !re.is_match(s) {
                errors.push((path.clone(), "pattern"));
            }
        }
    }
    if let Some(n) = value.as_f64() {
        if let Some(min) = schema.get("minimum").and_then(Value::as_f64)
            && n < min
        {
            errors.push((path.clone(), "minimum"));
        }
        if let Some(max) = schema.get("maximum").and_then(Value::as_f64)
            && n > max
        {
            errors.push((path.clone(), "maximum"));
        }
        if let Some(ex_min) = schema.get("exclusiveMinimum").and_then(Value::as_f64)
            && n <= ex_min
        {
            errors.push((path.clone(), "exclusiveMinimum"));
        }
        if let Some(ex_max) = schema.get("exclusiveMaximum").and_then(Value::as_f64)
            && n >= ex_max
        {
            errors.push((path.clone(), "exclusiveMaximum"));
        }
        if let Some(mult) = schema.get("multipleOf").and_then(Value::as_f64)
            && mult > 0.0
        {
            let q = n / mult;
            if (q - q.round()).abs() > 1e-9 {
                errors.push((path.clone(), "multipleOf"));
            }
        }
    }
    if let Some(obj) = value.as_object() {
        if let Some(req) = schema.get("required").and_then(Value::as_array) {
            for r in req.iter().filter_map(Value::as_str) {
                if !obj.contains_key(r) {
                    errors.push((path.clone(), "required"));
                    break;
                }
            }
        }
        if let Some(min_p) = schema.get("minProperties").and_then(Value::as_u64)
            && (obj.len() as u64) < min_p
        {
            errors.push((path.clone(), "minProperties"));
        }
        if let Some(max_p) = schema.get("maxProperties").and_then(Value::as_u64)
            && (obj.len() as u64) > max_p
        {
            errors.push((path.clone(), "maxProperties"));
        }
        let props = schema.get("properties").and_then(Value::as_object);
        let add_props = schema.get("additionalProperties");
        for (k, v) in obj {
            if let Some(prop_schema) = props.and_then(|p| p.get(k)) {
                match prop_schema {
                    Value::Object(sub) => {
                        path.push(k.clone());
                        validate_node(sub, v, path, errors)?;
                        path.pop();
                    }
                    Value::Bool(false) => {
                        path.push(k.clone());
                        errors.push((path.clone(), "false"));
                        path.pop();
                    }
                    Value::Bool(true) => {}
                    _ => return Err("payload".to_string()),
                }
            } else if let Some(ap) = add_props {
                match ap {
                    Value::Bool(false) => {
                        errors.push((path.clone(), "additionalProperties"));
                    }
                    Value::Object(sub) => {
                        path.push(k.clone());
                        validate_node(sub, v, path, errors)?;
                        path.pop();
                    }
                    Value::Bool(true) => {}
                    _ => return Err("payload".to_string()),
                }
            }
        }
    }
    Ok(())
}

/// Standard base64 decoder (RFC 4648) for `ScriptCheckOutput::compiled_base64`.
pub fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let mut table = [255u8; 256];
    for (i, &b) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        .iter()
        .enumerate()
    {
        table[b as usize] = i as u8;
    }
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if !clean.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let a = table[chunk[0] as usize];
        let b = table[chunk[1] as usize];
        if a == 255 || b == 255 {
            return None;
        }
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = table[chunk[2] as usize];
            if c == 255 {
                return None;
            }
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = table[chunk[3] as usize];
                if d == 255 {
                    return None;
                }
                out.push((c << 6) | d);
            }
        } else if chunk[3] != b'=' {
            return None;
        }
    }
    Some(out)
}

/// Standard base64 encoder (RFC 4648).
pub fn encode_base64(input: &[u8]) -> String {
    const CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
        out.push(CHARS[(b0 >> 2) as usize] as char);
        out.push(CHARS[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(CHARS[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(CHARS[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn script_assets_to_base64(assets: &IndexMap<String, Vec<u8>>) -> IndexMap<String, String> {
    assets
        .iter()
        .map(|(k, v)| (k.clone(), encode_base64(v)))
        .collect()
}
