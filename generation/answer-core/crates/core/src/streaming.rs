//! Streaming open-tail mark holding, partial compilation, and incremental A2UI diffing.
//!
//! Mirrors `generation/src/littlepress_generation/answer/streaming.py`.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::HostCallbacks;
use crate::mdx::scan::is_py_space;
use crate::markdown::{CODE_BLOCK, Compiled, RICH_TEXT, STACK, TABLE, compile_markdown};
use crate::markdown_parser::top_level_ranges;
use crate::mdx::{LpMdxOptions, compile_lpmdx};

pub const ROOT_ID: &str = "root";
pub const ANSWER_STATE_PATH: &str = "/runtimeState/answerState";
pub const MIN_INTERVAL_SECONDS: f64 = 0.05;

pub fn root_component(children: &[String]) -> Value {
    json!({
        "id": ROOT_ID,
        "component": STACK,
        "axis": "vertical",
        "gap": "md",
        "align": "stretch",
        "justify": "start",
        "wrap": false,
        "children": children,
    })
}

fn inside_fence(text: &str) -> bool {
    static FENCE_RE: OnceLock<Regex> = OnceLock::new();
    let re = FENCE_RE.get_or_init(|| Regex::new(r"(?m)^[\s\x1c-\x1f]{0,3}(```|~~~)").unwrap());
    re.find_iter(text).count() % 2 == 1
}

/// Drop an opener that has not closed yet from the end of an open block's source.
pub fn hold_unclosed_marks(block: &str) -> String {
    if inside_fence(block) {
        return block.to_string();
    }

    let (head_with_nl, last) = match block.rfind('\n') {
        Some(idx) => (&block[..=idx], &block[idx + 1..]),
        None => ("", block),
    };

    static PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let prefix_re = PREFIX_RE.get_or_init(|| {
        Regex::new(r"^([\s\x1c-\x1f]*(?:>[\s\x1c-\x1f]*)*(?:[-*+][\s\x1c-\x1f]+|\d+[.)][\s\x1c-\x1f]+)?(?:\[[ xX]\][\s\x1c-\x1f]+)?)").unwrap()
    });
    let prefix = prefix_re
        .find(last)
        .map(|m| m.as_str())
        .unwrap_or("");
    let mut line = last[prefix.len()..].to_string();

    // Incomplete link: show its words, not the half-written target.
    static LINK_TARGET_RE: OnceLock<Regex> = OnceLock::new();
    let link_target_re = LINK_TARGET_RE.get_or_init(|| Regex::new(r"\[([^\]]*)\]\([^)]*$").unwrap());
    line = link_target_re.replace(&line, "$1").into_owned();

    static LINK_TEXT_RE: OnceLock<Regex> = OnceLock::new();
    let link_text_re = LINK_TEXT_RE.get_or_init(|| Regex::new(r"\[([^\]]*)$").unwrap());
    line = link_text_re.replace(&line, "$1").into_owned();

    for marker in ["**", "__", "~~"] {
        if line.matches(marker).count() % 2 == 1
            && let Some(idx) = line.rfind(marker)
        {
            line.replace_range(idx..idx + marker.len(), "");
        }
    }

    if count_single_ascii_marker(&line, b'`') % 2 == 1
        && let Some(idx) = line.rfind('`')
    {
        line.replace_range(idx..idx + 1, "");
    }

    for marker in [b'*', b'_'] {
        if count_single_ascii_marker(&line, marker) % 2 == 1
            && let Some(idx) = last_single_opener(&line, marker)
        {
            line.replace_range(idx..idx + 1, "");
        }
    }

    format!("{head_with_nl}{prefix}{line}")
}

fn count_single_ascii_marker(line: &str, marker: u8) -> usize {
    let bytes = line.as_bytes();
    let mut count = 0;
    for i in 0..bytes.len() {
        if bytes[i] == marker
            && (i == 0 || bytes[i - 1] != marker)
            && (i + 1 >= bytes.len() || bytes[i + 1] != marker)
        {
            count += 1;
        }
    }
    count
}

fn last_single_opener(line: &str, marker: u8) -> Option<usize> {
    let mut last_idx = None;
    let bytes = line.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] != marker {
            continue;
        }
        let prev_ok = if i == 0 {
            true
        } else {
            line[..i].chars().next_back().is_some_and(is_py_space)
        };
        let next_ok = if i + 1 < bytes.len() {
            line[i + 1..]
                .chars()
                .next()
                .is_some_and(|ch| ch.is_alphanumeric() || ch == '_')
        } else {
            false
        };
        if prev_ok && next_ok {
            last_idx = Some(i);
        }
    }
    last_idx
}

/// The Markdown so far, with its last top-level block prepared to be shown while open.
pub fn open_tail(text: &str, lpmdx: bool) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let ranges = top_level_ranges(text, lpmdx);
    if let Some(&(start, _)) = ranges.last() {
        // The ranges count lone `\r` breaks, so `start` can pass the last `\n` line.
        let start = start.min(lines.len());
        let head = lines[..start].join("\n");
        let mut tail_lines = &lines[start..];
        // A table row is sent only once its line has ended: `| Plan A | 12` may still become 1200.
        if tail_lines.len() > 1
            && tail_lines.last().unwrap().trim_start_matches(is_py_space).starts_with('|')
            && tail_lines[0].trim_start_matches(is_py_space).starts_with('|')
        {
            tail_lines = &tail_lines[..tail_lines.len() - 1];
        }
        let tail = hold_unclosed_marks(&tail_lines.join("\n"));
        if head.is_empty() {
            return tail;
        }
        return format!("{head}\n{tail}");
    }
    text.to_string()
}

fn is_streaming_component(component_name: &str) -> bool {
    matches!(component_name, RICH_TEXT | TABLE | CODE_BLOCK)
}

/// Mark the open leaf block (text, table, or code) at the end of `block_id` as streaming.
pub fn mark_streaming(compiled: &mut Compiled, block_id: &str) {
    let mut current_id = block_id.to_string();
    loop {
        let next_child = {
            let Some(comp) = compiled.components.get_mut(&current_id) else {
                break;
            };
            let kind = comp
                .get("component")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if is_streaming_component(&kind) {
                comp["streaming"] = json!(true);
            }
            if kind == CODE_BLOCK
                && let Some(obj) = comp.as_object_mut()
            {
                obj.shift_remove("tokens");
            }
            comp.get("children")
                .and_then(Value::as_array)
                .and_then(|arr| arr.last())
                .and_then(Value::as_str)
                .map(str::to_string)
        };
        match next_child {
            Some(next) => current_id = next,
            None => break,
        }
    }
}

/// Compile a Markdown answer so far (`format: "markdown"`).
pub fn compile_partial_markdown(
    text: &str,
    final_frame: bool,
    callbacks: &dyn HostCallbacks,
) -> Compiled {
    if final_frame || text.trim_matches(is_py_space).is_empty() {
        return compile_markdown(text, callbacks);
    }
    let prepared = open_tail(text, false);
    let mut compiled = compile_markdown(&prepared, callbacks);
    if let Some(last_id) = compiled.top.last().cloned() {
        mark_streaming(&mut compiled, &last_id);
    }
    compiled
}

/// Compile an answer in either `"markdown"` or `"lp-mdx"` format.
pub fn compile_partial(
    text: &str,
    format: &str,
    options: &LpMdxOptions,
    callbacks: &dyn HostCallbacks,
) -> Compiled {
    if format == "lp-mdx" {
        let mut compiled = compile_lpmdx(
            text,
            options,
            &|source| open_tail(source, true),
            callbacks,
        );
        if !options.final_frame && !compiled.top.is_empty() && compiled.open_last {
            let target = if compiled.top.last().map(String::as_str) == Some("sources")
                && compiled.top.len() >= 2
            {
                compiled.top[compiled.top.len() - 2].clone()
            } else {
                compiled.top.last().unwrap().clone()
            };
            mark_streaming(&mut compiled, &target);
        }
        return compiled;
    }
    compile_partial_markdown(text, options.final_frame, callbacks)
}

fn escape_pointer_segment(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// Data model writes `(path, value)` emitted by a stream, matching `mdx.py:data_writes`.
pub fn data_writes(data: &Map<String, Value>) -> Vec<(String, Value)> {
    let mut writes = Vec::new();
    if let Some(Value::Object(answer_map)) = data.get("answer") {
        for (group, entries) in answer_map {
            if let Value::Object(submap) = entries {
                for (key, value) in submap {
                    writes.push((format!("/answer/{group}/{key}"), value.clone()));
                }
            } else {
                writes.push((format!("/answer/{group}"), entries.clone()));
            }
        }
    }
    if let Some(Value::Object(host_data)) = data.get("data") {
        for (key, value) in host_data {
            writes.push((
                format!("/data/{}", escape_pointer_segment(key)),
                value.clone(),
            ));
        }
    }
    writes
}

/// Canonical JSON key with sorted object keys (matches Python `json.dumps(x, sort_keys=True)`).
fn canonical_key(value: &Value) -> String {
    serde_json::to_string(&sort_json_keys(value)).expect("Value serialization cannot fail")
}

fn sort_json_keys(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            let mut sorted = Map::with_capacity(entries.len());
            for (k, v) in entries {
                sorted.insert(k.clone(), sort_json_keys(v));
            }
            Value::Object(sorted)
        }
        Value::Array(items) => Value::Array(items.iter().map(sort_json_keys).collect()),
        other => other.clone(),
    }
}

/// Stateful incremental A2UI stream emitter (matches `AnswerStream` in `streaming.py`).
pub struct AnswerStream {
    pub surface_id: String,
    pub catalog_id: String,
    pub format: String,
    pub options: LpMdxOptions,
    pub min_interval: f64,
    pub text: String,
    pub scripts: IndexMap<String, Vec<u8>>,
    sent: HashMap<String, String>,
    data_paths: HashSet<String>,
    last_emit: Option<f64>,
    created: bool,
}

impl AnswerStream {
    pub fn new(surface_id: impl Into<String>, catalog_id: impl Into<String>) -> Self {
        Self {
            surface_id: surface_id.into(),
            catalog_id: catalog_id.into(),
            format: "markdown".to_string(),
            options: LpMdxOptions::default(),
            min_interval: MIN_INTERVAL_SECONDS,
            text: String::new(),
            scripts: IndexMap::new(),
            sent: HashMap::new(),
            data_paths: HashSet::new(),
            last_emit: None,
            created: false,
        }
    }

    pub fn with_format(mut self, format: impl Into<String>) -> Self {
        self.format = format.into();
        self
    }

    pub fn with_options(mut self, options: LpMdxOptions) -> Self {
        self.options = options;
        self
    }

    pub fn with_min_interval(mut self, min_interval: f64) -> Self {
        self.min_interval = min_interval;
        self
    }

    fn create_surface(&mut self) -> Value {
        let root = root_component(&[]);
        self.sent.insert(ROOT_ID.to_string(), canonical_key(&root));
        self.created = true;
        json!({
            "version": "v1.0",
            "createSurface": {
                "surfaceId": self.surface_id,
                "catalogId": self.catalog_id,
                "components": [root],
                "dataModel": { "runtimeState": { "answerState": "streaming" } },
            }
        })
    }

    pub fn feed(
        &mut self,
        delta: &str,
        now_seconds: f64,
        callbacks: &dyn HostCallbacks,
    ) -> Vec<Value> {
        self.text.push_str(delta);
        let mut messages = if self.created {
            Vec::new()
        } else {
            vec![self.create_surface()]
        };
        if let Some(last) = self.last_emit
            && now_seconds - last < self.min_interval
        {
            return messages;
        }
        let mut opts = self.options.clone();
        opts.final_frame = false;
        let compiled = compile_partial(&self.text, &self.format, &opts, callbacks);
        self.scripts = compiled.scripts.clone();
        let update = self.emit_compiled(&compiled);
        if !update.is_empty() {
            self.last_emit = Some(now_seconds);
            messages.extend(update);
        }
        messages
    }

    pub fn finish(&mut self, callbacks: &dyn HostCallbacks) -> Vec<Value> {
        let mut messages = if self.created {
            Vec::new()
        } else {
            vec![self.create_surface()]
        };
        let mut opts = self.options.clone();
        opts.final_frame = true;
        let compiled = compile_partial(&self.text, &self.format, &opts, callbacks);
        self.scripts = compiled.scripts.clone();
        messages.extend(self.emit_compiled(&compiled));
        messages.push(json!({
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": self.surface_id,
                "path": ANSWER_STATE_PATH,
                "value": "done",
            }
        }));
        messages
    }

    pub fn emit_compiled(&mut self, compiled: &Compiled) -> Vec<Value> {
        let mut messages = Vec::new();
        let writes = data_writes(&compiled.data);
        for (path, entry) in &writes {
            let key = canonical_key(entry);
            if self.sent.get(path).map(String::as_str) != Some(key.as_str()) {
                self.sent.insert(path.clone(), key);
                messages.push(json!({
                    "version": "v1.0",
                    "updateDataModel": {
                        "surfaceId": self.surface_id,
                        "path": path,
                        "value": entry,
                    }
                }));
            }
        }

        let current: HashSet<String> = writes.iter().map(|(p, _)| p.clone()).collect();
        let mut gone: Vec<String> = self
            .data_paths
            .iter()
            .filter(|p| !current.contains(*p))
            .cloned()
            .collect();
        gone.sort();

        let mut deletes: Vec<String> = Vec::new();
        for mut path in gone {
            self.data_paths.remove(&path);
            self.sent.remove(&path);
            loop {
                let Some((parent, _)) = path.rsplit_once('/') else {
                    break;
                };
                if parent.is_empty()
                    || current
                        .iter()
                        .any(|other| other.starts_with(&format!("{parent}/")))
                {
                    break;
                }
                path = parent.to_string();
            }
            if !deletes
                .iter()
                .any(|other| path == *other || path.starts_with(&format!("{other}/")))
            {
                deletes.push(path);
            }
        }
        for path in deletes {
            messages.push(json!({
                "version": "v1.0",
                "updateDataModel": {
                    "surfaceId": self.surface_id,
                    "path": path,
                    "value": Value::Null,
                }
            }));
        }
        self.data_paths.extend(current);

        let mut components = Vec::with_capacity(compiled.components.len() + 1);
        components.push(root_component(&compiled.top));
        components.extend(compiled.ordered());

        let mut changed: Vec<Value> = Vec::new();
        for comp in components {
            let id = comp["id"].as_str().unwrap_or("").to_string();
            let key = canonical_key(&comp);
            if self.sent.get(&id).map(String::as_str) != Some(key.as_str()) {
                self.sent.insert(id, key);
                changed.push(comp);
            }
        }
        if !changed.is_empty() {
            // Children before root, preserving relative order (Rust sort_by_key is stable).
            changed.sort_by_key(|c| c.get("id").and_then(Value::as_str) == Some(ROOT_ID));
            messages.push(json!({
                "version": "v1.0",
                "updateComponents": {
                    "surfaceId": self.surface_id,
                    "components": changed,
                }
            }));
        }
        messages
    }
}
