//! Streaming open-tail mark holding, partial compilation, and incremental A2UI diffing.
//!
//! Mirrors `generation/src/littlepress_generation/answer/streaming.py`.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::HostCallbacks;
use crate::markdown::{
    CODE_BLOCK, Compiled, RICH_TEXT, SENTINEL_CLOSE, SENTINEL_OPEN, STACK, TABLE,
    compile_markdown, compile_markdown_incremental_tail, compiled_has_math,
};
use crate::markdown_parser::top_level_ranges;
use crate::mdx::scan::{ScanItem, is_py_space, scan};
use crate::mdx::{LpMdxOptions, compile_lpmdx, compile_lpmdx_with_counts, typeset_formulas};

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

enum IncrementalOutcome {
    Emitted(Vec<Value>),
    BailMath,
    Fallback,
    CallbackError,
}

/// Sealed prefix of pure-Markdown top-level blocks that cannot be altered by appended text.
#[derive(Default)]
struct PrefixCache {
    /// Byte offset in `AnswerStream::text` where the sealed prefix ends (after a blank line).
    split_byte: usize,
    /// Top-level component IDs emitted by `text[..split_byte]`.
    top: Vec<String>,
    /// Component ID counters immediately after compiling `text[..split_byte]`.
    counts: HashMap<String, usize>,
    /// Set once `text` contains a construct that can reach backwards across block boundaries
    /// (`]:` link reference definition) or shifts byte offsets (`\r`, `\0`, sentinels).
    disqualified: bool,
}

fn is_pure_markdown_tail(tail: &str, final_frame: bool) -> bool {
    if !tail.contains('<') && !tail.contains("import") && !tail.contains("export") {
        return true;
    }
    let scanned = scan(tail, final_frame);
    scanned.esm.is_empty()
        && scanned.partial.is_none()
        && scanned.raw_unclosed.is_none()
        && !scanned
            .items
            .iter()
            .any(|item| matches!(item, ScanItem::Tag(_)))
}

fn mark_lpmdx_tail_streaming(compiled: &mut Compiled) {
    if !compiled.top.is_empty() && compiled.open_last {
        let target = if compiled.top.last().map(String::as_str) == Some("sources")
            && compiled.top.len() >= 2
        {
            compiled.top[compiled.top.len() - 2].clone()
        } else {
            compiled.top.last().unwrap().clone()
        };
        mark_streaming(compiled, &target);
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
    sent_components: HashMap<String, Value>,
    sent_data: HashMap<String, Value>,
    sent_top: Vec<String>,
    data_paths: HashSet<String>,
    last_emit: Option<f64>,
    created: bool,
    prefix: PrefixCache,
    last_frame_had_math: bool,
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
            sent_components: HashMap::new(),
            sent_data: HashMap::new(),
            sent_top: Vec::new(),
            data_paths: HashSet::new(),
            last_emit: None,
            created: false,
            prefix: PrefixCache::default(),
            last_frame_had_math: false,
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

    /// Update Host options mid-stream (e.g. reassigned actions or appended sources/entities).
    pub fn set_options(&mut self, options: LpMdxOptions) {
        self.options = options;
        // A sealed prefix was compiled under the old options. Drop the sealed split so the next
        // frame recompiles the whole text, while preserving `disqualified` (which is a property
        // of `self.text`, such as `]:` reference definitions or sentinel bytes).
        let disqualified = self.prefix.disqualified;
        self.prefix = PrefixCache {
            disqualified,
            ..PrefixCache::default()
        };
    }

    /// Remove a trailing U+FFFD placeholder written for a split UTF-16 high surrogate so the
    /// next delta can replace it with the completed scalar.
    pub fn pop_trailing_replacement(&mut self) {
        if self.text.ends_with('\u{FFFD}') {
            let new_len = self.text.len() - '\u{FFFD}'.len_utf8();
            self.text.truncate(new_len);
            if self.prefix.split_byte > new_len {
                self.prefix.split_byte = 0;
                self.prefix.top.clear();
                self.prefix.counts.clear();
            }
        }
    }

    /// Append text without compiling a frame (used when a host pre-step raises after accepting
    /// a delta so the core buffer stays aligned with the caller's `text`).
    pub fn append_text_only(&mut self, delta: &str) {
        self.append_text(delta);
    }

    /// Whether the most recently compiled frame contained any block/inline math or math overflow.
    pub fn last_frame_had_math(&self) -> bool {
        self.last_frame_had_math
    }

    /// Current committed prefix split byte (exposed for incremental parity tests).
    pub fn committed_prefix_bytes(&self) -> usize {
        self.prefix.split_byte
    }

    /// Snapshot already-emitted keys and data paths for seamless handoff to an async host path
    /// (e.g. TypeScript async math typesetting).
    pub fn sent_snapshot(&self) -> Value {
        let mut sent = Map::with_capacity(self.sent_components.len() + self.sent_data.len());
        for (id, value) in &self.sent_components {
            sent.insert(id.clone(), value.clone());
        }
        for (path, value) in &self.sent_data {
            sent.insert(path.clone(), value.clone());
        }
        let mut data_paths: Vec<&String> = self.data_paths.iter().collect();
        data_paths.sort();
        json!({
            "created": self.created,
            "lastEmit": self.last_emit,
            "sent": sent,
            "dataPaths": data_paths,
        })
    }

    fn append_text(&mut self, delta: &str) {
        if !self.prefix.disqualified {
            let boundary_ref_def = self.text.ends_with(']') && delta.starts_with(':');
            if boundary_ref_def
                || delta.contains('\r')
                || delta.contains('\0')
                || delta.contains(SENTINEL_OPEN)
                || delta.contains(SENTINEL_CLOSE)
                || delta.contains("]:")
            {
                self.prefix = PrefixCache {
                    disqualified: true,
                    ..PrefixCache::default()
                };
            }
        }
        self.text.push_str(delta);
    }

    fn make_create_surface_message(&self) -> Value {
        json!({
            "version": "v1.0",
            "createSurface": {
                "surfaceId": self.surface_id,
                "catalogId": self.catalog_id,
                "components": [root_component(&[])],
                "dataModel": { "runtimeState": { "answerState": "streaming" } },
            }
        })
    }

    fn create_surface(&mut self) -> Value {
        let msg = self.make_create_surface_message();
        self.sent_components
            .insert(ROOT_ID.to_string(), root_component(&[]));
        self.sent_top.clear();
        self.created = true;
        msg
    }

    pub fn feed(
        &mut self,
        delta: &str,
        now_seconds: f64,
        callbacks: &dyn HostCallbacks,
    ) -> Vec<Value> {
        self.feed_inner(delta, now_seconds, callbacks, false)
            .unwrap_or_default()
    }

    /// Like `feed`, but returns `None` (without mutating sent state) if an LP-MDX frame actually
    /// contains a math formula that requires deferred async typesetting on the host.
    pub fn feed_unless_math(
        &mut self,
        delta: &str,
        now_seconds: f64,
        callbacks: &dyn HostCallbacks,
    ) -> Option<Vec<Value>> {
        self.feed_inner(delta, now_seconds, callbacks, true)
    }

    fn feed_inner(
        &mut self,
        delta: &str,
        now_seconds: f64,
        callbacks: &dyn HostCallbacks,
        bail_on_math: bool,
    ) -> Option<Vec<Value>> {
        self.append_text(delta);
        if let Some(last) = self.last_emit
            && now_seconds - last < self.min_interval
        {
            return Some(if self.created {
                Vec::new()
            } else {
                vec![self.create_surface()]
            });
        }
        let update = self.compile_and_emit(false, callbacks, bail_on_math)?;
        let mut messages = if self.created {
            Vec::new()
        } else {
            self.created = true;
            self.sent_components
                .entry(ROOT_ID.to_string())
                .or_insert_with(|| root_component(&[]));
            vec![self.make_create_surface_message()]
        };
        if !update.is_empty() {
            self.last_emit = Some(now_seconds);
            messages.extend(update);
        }
        Some(messages)
    }

    pub fn finish(&mut self, callbacks: &dyn HostCallbacks) -> Vec<Value> {
        self.finish_inner(callbacks, false).unwrap_or_default()
    }

    /// Like `finish`, but returns `None` (without mutating sent state) if the final frame needs
    /// deferred async math typesetting on the host.
    pub fn finish_unless_math(&mut self, callbacks: &dyn HostCallbacks) -> Option<Vec<Value>> {
        self.finish_inner(callbacks, true)
    }

    fn finish_inner(
        &mut self,
        callbacks: &dyn HostCallbacks,
        bail_on_math: bool,
    ) -> Option<Vec<Value>> {
        let update = self.compile_and_emit(true, callbacks, bail_on_math)?;
        let mut messages = if self.created {
            Vec::new()
        } else {
            self.created = true;
            self.sent_components
                .entry(ROOT_ID.to_string())
                .or_insert_with(|| root_component(&[]));
            vec![self.make_create_surface_message()]
        };
        messages.extend(update);
        messages.push(json!({
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": self.surface_id,
                "path": ANSWER_STATE_PATH,
                "value": "done",
            }
        }));
        Some(messages)
    }

    /// Try to compile only `&self.text[self.prefix.split_byte..]` and emit incremental delta
    /// messages; fall back to full `compile_partial` whenever any invariant is not met.
    /// Returns `None` only when `bail_on_math` is true and the compiled frame contains real math.
    fn compile_and_emit(
        &mut self,
        final_frame: bool,
        callbacks: &dyn HostCallbacks,
        bail_on_math: bool,
    ) -> Option<Vec<Value>> {
        if !self.prefix.disqualified {
            match self.try_incremental_frame(final_frame, callbacks, bail_on_math) {
                IncrementalOutcome::Emitted(messages) => return Some(messages),
                IncrementalOutcome::BailMath | IncrementalOutcome::CallbackError => return None,
                IncrementalOutcome::Fallback => {
                    // Fallback compiles the full text and may alter the last committed prefix
                    // block (e.g. marking it `streaming: true` while a new fence or tag is open).
                    // Clear the committed split so the next incremental frame resyncs cleanly.
                    if self.prefix.split_byte > 0 {
                        self.prefix.split_byte = 0;
                        self.prefix.top.clear();
                        self.prefix.counts.clear();
                    }
                }
            }
        }
        let mut opts = self.options.clone();
        opts.final_frame = final_frame;
        let compiled = compile_partial(&self.text, &self.format, &opts, callbacks);
        if callbacks.has_error() {
            return None;
        }
        let has_math = compiled_has_math(&compiled);
        self.last_frame_had_math = has_math;
        if bail_on_math && has_math {
            return None;
        }
        self.scripts = compiled.scripts.clone();
        Some(self.emit_compiled(&compiled))
    }

    fn try_incremental_frame(
        &mut self,
        final_frame: bool,
        callbacks: &dyn HostCallbacks,
        bail_on_math: bool,
    ) -> IncrementalOutcome {
        let raw_tail = &self.text[self.prefix.split_byte..];
        let is_lpmdx = self.format == "lp-mdx";

        if !is_lpmdx {
            if raw_tail.trim_matches(is_py_space).is_empty() {
                if self.prefix.split_byte > 0 {
                    return IncrementalOutcome::Fallback;
                }
                self.last_frame_had_math = false;
                self.scripts.clear();
                return IncrementalOutcome::Emitted(self.emit_incremental(None, &Compiled::default()));
            }
            let prepared_tail = if final_frame {
                Cow::Borrowed(raw_tail)
            } else {
                Cow::Owned(open_tail(raw_tail, false))
            };
            let mut step = compile_markdown_incremental_tail(
                raw_tail,
                &prepared_tail,
                false,
                final_frame,
                &self.prefix.counts,
                callbacks,
            );
            if callbacks.has_error() {
                return IncrementalOutcome::CallbackError;
            }
            if step.tail.top.is_empty() && (self.prefix.split_byte > 0 || step.committed.is_some()) {
                return IncrementalOutcome::Fallback;
            }
            if !final_frame
                && let Some(last_id) = step.tail.top.last().cloned()
            {
                mark_streaming(&mut step.tail, &last_id);
            }
            self.last_frame_had_math = false;
            self.scripts.clear();
            let messages = match step.committed {
                Some((split_delta, committed, committed_counts)) => {
                    let msgs = self.emit_incremental(Some(&committed), &step.tail);
                    self.prefix.split_byte += split_delta;
                    self.prefix.top.extend(committed.top);
                    self.prefix.counts = committed_counts;
                    msgs
                }
                None => self.emit_incremental(None, &step.tail),
            };
            return IncrementalOutcome::Emitted(messages);
        }

        // LP-MDX mode
        if is_pure_markdown_tail(raw_tail, final_frame) {
            if raw_tail.trim_matches(is_py_space).is_empty() {
                if self.prefix.split_byte > 0 {
                    return IncrementalOutcome::Fallback;
                }
                self.last_frame_had_math = false;
                self.scripts.clear();
                return IncrementalOutcome::Emitted(self.emit_incremental(None, &Compiled::default()));
            }
            let prepared_tail = if final_frame {
                Cow::Borrowed(raw_tail)
            } else {
                Cow::Owned(open_tail(raw_tail, true))
            };
            let mut step = compile_markdown_incremental_tail(
                raw_tail,
                &prepared_tail,
                true,
                final_frame,
                &self.prefix.counts,
                callbacks,
            );
            if callbacks.has_error() {
                return IncrementalOutcome::CallbackError;
            }
            if step.tail.top.is_empty() && (self.prefix.split_byte > 0 || step.committed.is_some()) {
                return IncrementalOutcome::Fallback;
            }
            if !final_frame
                && let Some(last_id) = step.tail.top.last().cloned()
            {
                mark_streaming(&mut step.tail, &last_id);
            }
            let tail_has_math = raw_tail.contains('$') && compiled_has_math(&step.tail);
            self.last_frame_had_math = tail_has_math;
            if bail_on_math && tail_has_math {
                return IncrementalOutcome::BailMath;
            }
            if tail_has_math && !self.options.defer_typeset {
                typeset_formulas(&mut step.tail, callbacks);
                if callbacks.has_error() {
                    return IncrementalOutcome::CallbackError;
                }
            }
            self.scripts.clear();
            let messages = match step.committed {
                Some((split_delta, committed, committed_counts)) => {
                    let msgs = self.emit_incremental(Some(&committed), &step.tail);
                    self.prefix.split_byte += split_delta;
                    self.prefix.top.extend(committed.top);
                    self.prefix.counts = committed_counts;
                    msgs
                }
                None => self.emit_incremental(None, &step.tail),
            };
            return IncrementalOutcome::Emitted(messages);
        }

        // LP-MDX tail with tags/ESM, reusing a pure-Markdown sealed prefix if one exists.
        if self.prefix.split_byte == 0 {
            return IncrementalOutcome::Fallback;
        }
        let mut opts = self.options.clone();
        opts.final_frame = final_frame;
        let mut tail_compiled = compile_lpmdx_with_counts(
            raw_tail,
            &opts,
            &|source| open_tail(source, true),
            callbacks,
            self.prefix.counts.clone(),
        );
        if callbacks.has_error() {
            return IncrementalOutcome::CallbackError;
        }
        if tail_compiled.top.is_empty() || !tail_compiled.diagnostics.is_empty() {
            return IncrementalOutcome::Fallback;
        }
        if !final_frame {
            mark_lpmdx_tail_streaming(&mut tail_compiled);
        }
        let has_math = compiled_has_math(&tail_compiled);
        self.last_frame_had_math = has_math;
        if bail_on_math && has_math {
            return IncrementalOutcome::BailMath;
        }
        self.scripts = tail_compiled.scripts.clone();
        IncrementalOutcome::Emitted(self.emit_incremental(None, &tail_compiled))
    }

    fn emit_data_model(&mut self, data: &Map<String, Value>, messages: &mut Vec<Value>) {
        if data.is_empty() && self.data_paths.is_empty() {
            return;
        }
        let writes = data_writes(data);
        for (path, entry) in &writes {
            if self.sent_data.get(path) != Some(entry) {
                self.sent_data.insert(path.clone(), entry.clone());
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

        if self.data_paths.is_empty() {
            for (path, _) in writes {
                self.data_paths.insert(path);
            }
            return;
        }

        let current: HashSet<String> = writes.into_iter().map(|(p, _)| p).collect();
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
            self.sent_data.remove(&path);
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
    }

    /// Emit delta messages touching ONLY `newly_committed` + `tail` + `root` (never re-scanning
    /// already-committed prefix components).
    fn emit_incremental(
        &mut self,
        newly_committed: Option<&Compiled>,
        tail: &Compiled,
    ) -> Vec<Value> {
        let mut messages = Vec::new();
        self.emit_data_model(&tail.data, &mut messages);

        let committed_top_len = newly_committed.map_or(0, |c| c.top.len());
        let full_top_len = self.prefix.top.len() + committed_top_len + tail.top.len();
        let top_changed = self.sent_top.len() != full_top_len
            || !self
                .sent_top
                .iter()
                .eq(self
                    .prefix
                    .top
                    .iter()
                    .chain(newly_committed.into_iter().flat_map(|c| c.top.iter()))
                    .chain(tail.top.iter()));

        let mut changed: Vec<Value> = Vec::new();
        if let Some(committed) = newly_committed {
            for (id, comp) in &committed.components {
                if self.sent_components.get(id) != Some(comp) {
                    self.sent_components.insert(id.clone(), comp.clone());
                    changed.push(comp.clone());
                }
            }
        }
        for (id, comp) in &tail.components {
            if self.sent_components.get(id) != Some(comp) {
                self.sent_components.insert(id.clone(), comp.clone());
                changed.push(comp.clone());
            }
        }
        if top_changed {
            let mut full_top = Vec::with_capacity(full_top_len);
            full_top.extend(self.prefix.top.iter().cloned());
            if let Some(committed) = newly_committed {
                full_top.extend(committed.top.iter().cloned());
            }
            full_top.extend(tail.top.iter().cloned());
            let root = root_component(&full_top);
            self.sent_top = full_top;
            self.sent_components.insert(ROOT_ID.to_string(), root.clone());
            // Root always comes last (children before root).
            changed.push(root);
        }
        if !changed.is_empty() {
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

    pub fn emit_compiled(&mut self, compiled: &Compiled) -> Vec<Value> {
        let mut messages = Vec::new();
        self.emit_data_model(&compiled.data, &mut messages);

        let mut changed: Vec<Value> = Vec::new();
        for (id, comp) in &compiled.components {
            if self.sent_components.get(id) != Some(comp) {
                self.sent_components.insert(id.clone(), comp.clone());
                changed.push(comp.clone());
            }
        }
        if self.sent_top != compiled.top {
            let root = root_component(&compiled.top);
            self.sent_top = compiled.top.clone();
            self.sent_components.insert(ROOT_ID.to_string(), root.clone());
            changed.push(root);
        }
        if !changed.is_empty() {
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
