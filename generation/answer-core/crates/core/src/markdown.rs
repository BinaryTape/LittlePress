//! Compile Markdown AST into A2UI whole-answer components.
//!
//! Mirrors `generation/src/littlepress_generation/answer/markdown.py`.

use std::collections::HashMap;

use indexmap::IndexMap;
use markdown_it::Node;

use crate::mdx::scan::is_py_space;
use markdown_it::parser::inline::{Text, TextSpecial};
use markdown_it::plugins::cmark::block::blockquote::Blockquote;
use markdown_it::plugins::cmark::block::code::CodeBlock;
use markdown_it::plugins::cmark::block::fence::CodeFence;
use markdown_it::plugins::cmark::block::heading::ATXHeading;
use markdown_it::plugins::cmark::block::hr::ThematicBreak;
use markdown_it::plugins::cmark::block::lheading::SetextHeader;
use markdown_it::plugins::cmark::block::list::{BulletList, ListItem, OrderedList};
use markdown_it::plugins::cmark::block::paragraph::Paragraph;
use markdown_it::plugins::cmark::inline::autolink::Autolink;
use markdown_it::plugins::cmark::inline::backticks::CodeInline;
use markdown_it::plugins::cmark::inline::emphasis::{Em, Strong};
use markdown_it::plugins::cmark::inline::image::Image;
use markdown_it::plugins::cmark::inline::link::Link;
use markdown_it::plugins::cmark::inline::newline::{Hardbreak, Softbreak};
use markdown_it::plugins::extra::strikethrough::Strikethrough;
use markdown_it::plugins::extra::tables::{
    ColumnAlignment, Table, TableBody, TableCell, TableHead, TableRow,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::HostCallbacks;
use crate::host_values::{MAX_HTTPS_URL_LENGTH, image_reference, link_reference};
use crate::markdown_parser::{MathBlock, MathInline, ParsedTree, md_parser, mdx_parser};

pub const RICH_TEXT: &str = "LPRichText_Default";
pub const LIST: &str = "LPList_Default";
pub const LIST_ITEM: &str = "LPListItem_Default";
pub const TABLE: &str = "LPTable_Default";
pub const CODE_BLOCK: &str = "LPCodeBlock_Default";
pub const BLOCKQUOTE: &str = "LPBlockquote_Default";
pub const MATH: &str = "LPMath_Default";
pub const DIVIDER: &str = "LPDivider_Default";
pub const STACK: &str = "LPStack_Default";
pub const IMAGE: &str = "LPImage_Default";

pub const MAX_TABLE_COLUMNS: usize = 16;
pub const MAX_TABLE_ROWS: usize = 200;
pub const MAX_CODE_LENGTH: usize = 20_000;
pub const MAX_MATH_LENGTH: usize = 2_000;
pub const MAX_SPAN_LENGTH: usize = 4_000;
pub const MAX_SPANS: usize = 400;
pub const MAX_CELL_SPANS: usize = 200;

pub const SENTINEL_OPEN: char = '\u{E000}';
pub const SENTINEL_CLOSE: char = '\u{E001}';

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CodeToken {
    pub text: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineTag {
    pub action: String,
    pub value: Option<String>,
    pub source: String,
}

/// The compiled blocks of one answer: top-level IDs in order and every component by ID.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Compiled {
    pub top: Vec<String>,
    pub components: IndexMap<String, Value>,
    pub data: Map<String, Value>,
    pub diagnostics: Vec<Value>,
    pub open_last: bool,
    pub scripts: IndexMap<String, Vec<u8>>,
    pub math_overflow: Vec<String>,
}

impl Default for Compiled {
    fn default() -> Self {
        Self {
            top: Vec::new(),
            components: IndexMap::new(),
            data: Map::new(),
            diagnostics: Vec::new(),
            open_last: true,
            scripts: IndexMap::new(),
            math_overflow: Vec::new(),
        }
    }
}

impl Compiled {
    pub fn ordered(&self) -> Vec<Value> {
        self.components.values().cloned().collect()
    }
}

/// markdown-it's `normalize` core rule, which the Rust crate lacks: `\r\n` and `\r` become
/// `\n`, NUL becomes U+FFFD. Applied right before every parse so `srcmap` offsets refer to the
/// text the parser saw.
///
/// It also drops a last line of only spaces and tabs with no newline after it: markdown-it's
/// `StateBlock` never records such a line (its line split skips leading spaces before it tests
/// for the end of the text), so an unclosed fence ending in `\n  ` keeps no blank last line. The
/// crate records it. Cutting it off the end leaves every other offset unchanged.
pub fn normalized_source(text: &str) -> std::borrow::Cow<'_, str> {
    let normalized = if text.contains('\r') || text.contains('\0') {
        std::borrow::Cow::Owned(crate::mdx::normalize_source(text))
    } else {
        std::borrow::Cow::Borrowed(text)
    };
    let last_line = normalized.rfind('\n').map_or(0, |newline| newline + 1);
    let tail = &normalized[last_line..];
    if tail.is_empty() || !tail.bytes().all(|b| b == b' ' || b == b'\t') {
        return normalized;
    }
    match normalized {
        std::borrow::Cow::Borrowed(text) => std::borrow::Cow::Borrowed(&text[..last_line]),
        std::borrow::Cow::Owned(mut text) => {
            text.truncate(last_line);
            std::borrow::Cow::Owned(text)
        }
    }
}

/// Compile a whole Markdown answer (`format: "markdown"`). Every block is complete.
pub fn compile_markdown(text: &str, callbacks: &dyn HostCallbacks) -> Compiled {
    let text = normalized_source(text);
    let root = ParsedTree::parse(md_parser(), &text);
    let mut compiled = Compiled::default();
    let mut counts = HashMap::new();
    let mut journal = NoopIdJournal;
    let mut builder = MarkdownBuilder::new(&mut compiled, &mut counts, &mut journal, &[], false, callbacks)
        .with_source(&text);
    builder.blocks(&root.children, None);
    compiled
}

/// Whether `compiled` contains any block math, inline math span, or math overflow marker.
pub(crate) fn compiled_has_math(compiled: &Compiled) -> bool {
    if !compiled.math_overflow.is_empty() {
        return true;
    }
    for comp in compiled.components.values() {
        let Some(kind) = comp.get("component").and_then(Value::as_str) else {
            continue;
        };
        if kind == MATH {
            return true;
        }
        if kind == RICH_TEXT
            && let Some(spans) = comp.get("content").and_then(Value::as_array)
            && spans.iter().any(|s| s.get("math").is_some())
        {
            return true;
        }
        if kind == TABLE {
            for section in ["header", "rows"] {
                if let Some(rows) = comp.get(section).and_then(Value::as_array) {
                    for row in rows {
                        if let Some(cells) = row.as_array() {
                            for cell in cells {
                                if let Some(spans) = cell.get("content").and_then(Value::as_array)
                                    && spans.iter().any(|s| s.get("math").is_some())
                                {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    false
}

/// Newly sealed prefix blocks and the remaining live tail produced by one incremental Markdown step.
pub(crate) struct IncrementalMarkdownStep {
    /// `(split_byte_in_raw_tail, newly_committed_compiled, counts_after_commit)` if one or more
    /// leading top-level blocks became permanently sealed and can be advanced into the prefix cache.
    pub committed: Option<(usize, Compiled, HashMap<String, usize>)>,
    /// The remaining live tail blocks (starting at `split_byte`, or `0` if nothing was committed).
    pub tail: Compiled,
}

fn is_continuable_across_blank_line(node: &Node) -> bool {
    node.is::<BulletList>() || node.is::<OrderedList>() || node.is::<CodeBlock>()
}

/// Find the latest safe split `(curr_start, child_index)` in `root.children` where:
/// - `1 <= child_index < root.children.len()` (leaving at least the last top-level block live),
/// - `children[child_index - 1]` cannot continue across a blank line (not a list or indented code),
/// - there is an explicit blank line (`\n[ \t]*\n`) strictly between `prev_end` and `curr_start`,
/// - `normalized[..curr_start] == raw_tail[..curr_start]` (so `open_tail` did not touch the prefix),
/// - when `lpmdx` is true, `raw_tail[..curr_start]` contains no LP-MDX tags or ESM syntax.
fn find_safe_prefix_split(
    children: &[Node],
    normalized: &str,
    raw_tail: &str,
    lpmdx: bool,
) -> Option<(usize, usize)> {
    // Leave at least the last 2 top-level blocks in the live tail so an empty opening
    // fence, incomplete table row, or unclosed tag on the final block never empties the tail.
    if children.len() < 3 {
        return None;
    }
    for k in (1..children.len() - 1).rev() {
        let prev = &children[k - 1];
        if is_continuable_across_blank_line(prev) {
            continue;
        }
        let (Some(prev_pos), Some(curr_pos)) = (prev.srcmap, children[k].srcmap) else {
            continue;
        };
        let (prev_start, prev_end) = prev_pos.get_byte_offsets();
        let (curr_start, _) = curr_pos.get_byte_offsets();
        if prev_start >= prev_end
            || curr_start < 2
            || curr_start >= normalized.len()
            || curr_start > raw_tail.len()
            || !normalized.is_char_boundary(curr_start)
            || !raw_tail.is_char_boundary(curr_start)
        {
            continue;
        }
        if normalized.as_bytes()[curr_start - 1] != b'\n' {
            continue;
        }
        let prev_line_start = normalized[..curr_start - 1]
            .rfind('\n')
            .map_or(0, |idx| idx + 1);
        if prev_end > prev_line_start {
            continue;
        }
        if !normalized[prev_line_start..curr_start - 1]
            .bytes()
            .all(|b| b == b' ' || b == b'\t')
        {
            continue;
        }
        if normalized[..curr_start] != raw_tail[..curr_start] {
            continue;
        }
        // Block math (``$$``) spans blank lines until its closer in BOTH formats, so a blank
        // line inside an unclosed formula looks exactly like a block boundary to the paragraph
        // parser. Never seal past a ``$$``: the tail would then be parsed apart from the formula
        // that owns it.
        let prefix = &raw_tail[..curr_start];
        if prefix.contains("$$") {
            continue;
        }
        if lpmdx {
            let scanned = crate::mdx::scan::scan(prefix, true);
            if !scanned.esm.is_empty()
                || scanned.partial.is_some()
                || scanned.raw_unclosed.is_some()
                || scanned.open_fence
                || scanned
                    .items
                    .iter()
                    .any(|item| matches!(item, crate::mdx::scan::ScanItem::Tag(_)))
            {
                continue;
            }
        }
        return Some((curr_start, k));
    }
    None
}

/// Compile a pure-Markdown streaming tail starting from `initial_counts`, optionally sealing
/// finished leading blocks into `committed` so subsequent frames never re-parse them.
pub(crate) fn compile_markdown_incremental_tail(
    raw_tail: &str,
    prepared_tail: &str,
    lpmdx: bool,
    final_frame: bool,
    initial_counts: &HashMap<String, usize>,
    callbacks: &dyn HostCallbacks,
) -> IncrementalMarkdownStep {
    let normalized = normalized_source(prepared_tail);
    let parser = if lpmdx { mdx_parser() } else { md_parser() };
    let root = ParsedTree::parse(parser, &normalized);

    let split = if !final_frame {
        find_safe_prefix_split(&root.children, &normalized, raw_tail, lpmdx)
    } else {
        None
    };

    if let Some((split_byte, k)) = split {
        let mut counts = initial_counts.clone();
        let mut committed = Compiled::default();
        let mut journal = NoopIdJournal;
        {
            let mut builder =
                MarkdownBuilder::new(&mut committed, &mut counts, &mut journal, &[], lpmdx, callbacks)
                    .with_source(&normalized);
            builder.blocks(&root.children[..k], None);
        }
        // In LP-MDX mode, never seal past math formulas because formula ordinals and the
        // geometry byte budget are counted globally across the answer.
        if !(lpmdx && compiled_has_math(&committed)) {
            let committed_counts = counts.clone();
            let mut tail = Compiled::default();
            {
                let mut builder = MarkdownBuilder::new(
                    &mut tail,
                    &mut counts,
                    &mut journal,
                    &[],
                    lpmdx,
                    callbacks,
                )
                .with_source(&normalized);
                builder.blocks_with_tail_streaming(&root.children[k..], None, !final_frame);
            }
            return IncrementalMarkdownStep {
                committed: Some((split_byte, committed, committed_counts)),
                tail,
            };
        }
    }

    let mut counts = initial_counts.clone();
    let mut tail = Compiled::default();
    let mut journal = NoopIdJournal;
    {
        let mut builder =
            MarkdownBuilder::new(&mut tail, &mut counts, &mut journal, &[], lpmdx, callbacks)
                .with_source(&normalized);
        builder.blocks_with_tail_streaming(&root.children, None, !final_frame);
    }
    IncrementalMarkdownStep {
        committed: None,
        tail,
    }
}

/// Compile Markdown inside LP-MDX (disables indented code, enables inline math spans & sentinels).
pub fn compile_mdx_markdown(
    text: &str,
    tags: &[InlineTag],
    callbacks: &dyn HostCallbacks,
) -> Compiled {
    let text = normalized_source(text);
    let root = ParsedTree::parse(mdx_parser(), &text);
    let mut compiled = Compiled::default();
    let mut counts = HashMap::new();
    let mut journal = NoopIdJournal;
    let mut builder = MarkdownBuilder::new(&mut compiled, &mut counts, &mut journal, tags, true, callbacks)
        .with_source(&text);
    builder.blocks(&root.children, None);
    compiled
}

pub fn link_target(href: &str) -> Option<String> {
    link_reference(href, MAX_HTTPS_URL_LENGTH)
}

pub fn plain_spans_text(spans: &[Value]) -> String {
    let mut out = String::new();
    for span in spans {
        if let Some(t) = span.get("text").and_then(Value::as_str) {
            out.push_str(t);
        }
    }
    out
}

pub fn plain_text(component: &Value) -> String {
    component
        .get("content")
        .and_then(Value::as_array)
        .map(|arr| plain_spans_text(arr))
        .unwrap_or_default()
}

fn is_valid_language(lang: &str) -> bool {
    let bytes = lang.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 32
        && bytes.iter().all(|&b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'#' | b'.' | b'-')
        })
}

fn restore_sentinels(text: &str, tags: &[InlineTag]) -> String {
    if tags.is_empty() || !text.contains(SENTINEL_OPEN) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open_idx) = rest.find(SENTINEL_OPEN) {
        out.push_str(&rest[..open_idx]);
        let after_open = &rest[open_idx + SENTINEL_OPEN.len_utf8()..];
        if let Some(close_idx) = after_open.find(SENTINEL_CLOSE) {
            let num = &after_open[..close_idx];
            if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) {
                if let Ok(idx) = num.parse::<usize>()
                    && let Some(tag) = tags.get(idx)
                {
                    out.push_str(&tag.source);
                }
                rest = &after_open[close_idx + SENTINEL_CLOSE.len_utf8()..];
                continue;
            }
        }
        out.push(SENTINEL_OPEN);
        rest = after_open;
    }
    out.push_str(rest);
    out
}

/// Hook for recording ID counter mutations (used by `MdxBuilder`'s O(1) rollback journal).
pub trait IdJournal {
    fn record_count(&mut self, key: String, previous: Option<usize>);
}

pub struct NoopIdJournal;
impl IdJournal for NoopIdJournal {
    fn record_count(&mut self, _key: String, _previous: Option<usize>) {}
}

pub struct MarkdownBuilder<'a> {
    pub out: &'a mut Compiled,
    counts: &'a mut HashMap<String, usize>,
    journal: &'a mut dyn IdJournal,
    tags: &'a [InlineTag],
    math: bool,
    callbacks: &'a dyn HostCallbacks,
    /// The exact (normalized) text the nodes were parsed from, for `srcmap` lookups.
    source: Option<&'a str>,
    /// Skip calling `highlight_code` on the final top-level code block chunk when streaming,
    /// because `mark_streaming` immediately strips `tokens` from it.
    skip_last_code_highlight: bool,
}

impl<'a> MarkdownBuilder<'a> {
    pub fn new(
        out: &'a mut Compiled,
        counts: &'a mut HashMap<String, usize>,
        journal: &'a mut dyn IdJournal,
        tags: &'a [InlineTag],
        math: bool,
        callbacks: &'a dyn HostCallbacks,
    ) -> Self {
        Self {
            out,
            counts,
            journal,
            tags,
            math,
            callbacks,
            source: None,
            skip_last_code_highlight: false,
        }
    }

    pub fn blocks_with_tail_streaming(
        &mut self,
        nodes: &[Node],
        parent: Option<&str>,
        streaming_tail: bool,
    ) {
        if !streaming_tail || parent.is_some() || nodes.is_empty() {
            self.blocks(nodes, parent);
            return;
        }
        let split = nodes.len() - 1;
        if split > 0 {
            self.blocks(&nodes[..split], None);
        }
        self.skip_last_code_highlight = true;
        self.blocks(&nodes[split..], None);
        self.skip_last_code_highlight = false;
    }

    pub fn with_source(mut self, source: &'a str) -> Self {
        self.source = Some(source);
        self
    }

    /// The spans of a paragraph, heading or table cell. `PyStripInlineRoots` has already
    /// `strip()`ped its source the way Python does, before inline parsing; `leading_skip` is
    /// set only for a task item, whose marker the first text still starts with.
    fn edge_trimmed_spans(&self, _node: &Node, children: &[Node], leading_skip: usize) -> Vec<Value> {
        collect_spans(children, self.tags, self.math, leading_skip, 0, false, 0)
    }

    fn next_id(&mut self, parent: Option<&str>, kind: &str) -> String {
        let key = match parent {
            None => "/".to_string(),
            Some(p) => format!("{p}/{kind}"),
        };
        let previous = self.counts.get(&key).copied();
        self.journal.record_count(key.clone(), previous);
        let n = previous.unwrap_or(0) + 1;
        self.counts.insert(key, n);
        match parent {
            None => format!("b{n}"),
            Some(p) => format!("{p}.{kind}{n}"),
        }
    }

    fn add(&mut self, parent: Option<&str>, component: Value) -> String {
        let id = component["id"].as_str().unwrap().to_string();
        self.out.components.insert(id.clone(), component);
        if parent.is_none() {
            self.out.top.push(id.clone());
        }
        id
    }

    fn drop_block(&mut self, parent: Option<&str>, block_id: &str) {
        self.out.components.shift_remove(block_id);
        if parent.is_none() && self.out.top.last().is_some_and(|last| last == block_id) {
            self.out.top.pop();
        }
    }

    pub fn blocks(&mut self, nodes: &[Node], parent: Option<&str>) -> Vec<String> {
        let mut ids = Vec::new();
        for node in nodes {
            if node.is::<Paragraph>() {
                if node.children.len() == 1
                    && let Some(img) = node.children[0].cast::<Image>()
                {
                    let raw_src = restore_sentinels(&img.url, self.tags);
                    if let Some(source) = image_reference(&raw_src, None) {
                        let alt = plain_spans_text(&image_alt_spans(
                            &node.children[0].children,
                            self.tags,
                            self.math,
                        ));
                        let block_id = self.next_id(parent, "v");
                        ids.push(self.add(
                            parent,
                            json!({
                                "id": block_id,
                                "component": IMAGE,
                                "source": source,
                                "alt": alt,
                                "ratio": "wide",
                            }),
                        ));
                        continue;
                    }
                }
                let content = self.edge_trimmed_spans(node, &node.children, 0);
                for chunk in content.chunks(MAX_SPANS) {
                    let block_id = self.next_id(parent, "p");
                    ids.push(self.add(
                        parent,
                        json!({
                            "id": block_id,
                            "component": RICH_TEXT,
                            "role": "body",
                            "content": chunk,
                        }),
                    ));
                }
            } else if let Some(h) = node.cast::<ATXHeading>() {
                self.emit_heading(node, h.level, &node.children, parent, &mut ids);
            } else if let Some(h) = node.cast::<SetextHeader>() {
                self.emit_heading(node, h.level, &node.children, parent, &mut ids);
            } else if node.is::<BulletList>() {
                ids.push(self.emit_list(node, false, None, parent));
            } else if let Some(ol) = node.cast::<OrderedList>() {
                ids.push(self.emit_list(node, true, Some(ol.start), parent));
            } else if node.is::<Blockquote>() {
                let block_id = self.next_id(parent, "q");
                self.add(
                    parent,
                    json!({
                        "id": block_id,
                        "component": BLOCKQUOTE,
                        "children": [],
                    }),
                );
                let children_ids = self.blocks(&node.children, Some(&block_id));
                if children_ids.is_empty() {
                    self.drop_block(parent, &block_id);
                } else {
                    if let Some(comp) = self.out.components.get_mut(&block_id) {
                        comp["children"] = json!(children_ids);
                    }
                    ids.push(block_id);
                }
            } else if let Some(fence) = node.cast::<CodeFence>() {
                if !fence.content.trim_matches(is_py_space).is_empty() {
                    let raw_lang = fence.info.trim_matches(is_py_space).split(' ').next().unwrap_or("");
                    let lang = if is_valid_language(raw_lang) {
                        Some(raw_lang)
                    } else {
                        None
                    };
                    let code = restore_sentinels(&fence.content, self.tags);
                    ids.extend(self.emit_code(parent, &code, lang));
                }
            } else if let Some(cb) = node.cast::<CodeBlock>() {
                if !cb.content.trim_matches(is_py_space).is_empty() {
                    let code = restore_sentinels(&cb.content, self.tags);
                    ids.extend(self.emit_code(parent, &code, None));
                }
            } else if let Some(mb) = node.cast::<MathBlock>() {
                // `math_block_label` tokens are ignored in `markdown.py` (only `math_block` is handled).
                if mb.label.is_some() {
                    continue;
                }
                let restored = restore_sentinels(&mb.content, self.tags);
                let tex = restored.trim_matches(is_py_space);
                if !tex.is_empty() && tex.chars().count() <= MAX_MATH_LENGTH {
                    let block_id = self.next_id(parent, "m");
                    ids.push(self.add(
                        parent,
                        json!({
                            "id": block_id,
                            "component": MATH,
                            "tex": tex,
                        }),
                    ));
                } else if !tex.is_empty() {
                    let shown = self.emit_code(parent, &format!("{tex}\n"), Some("latex"));
                    if self.math && let Some(first_id) = shown.first() {
                        self.out.math_overflow.push(first_id.clone());
                    }
                    ids.extend(shown);
                }
            } else if node.is::<ThematicBreak>() {
                let block_id = self.next_id(parent, "d");
                ids.push(self.add(
                    parent,
                    json!({
                        "id": block_id,
                        "component": DIVIDER,
                        "emphasis": "normal",
                    }),
                ));
            } else if let Some(table) = node.cast::<Table>() {
                ids.extend(self.emit_table(node, table, parent));
            }
        }
        ids
    }

    fn emit_heading(
        &mut self,
        node: &Node,
        level: u8,
        children: &[Node],
        parent: Option<&str>,
        ids: &mut Vec<String>,
    ) {
        let content = self.edge_trimmed_spans(node, children, 0);
        if !content.is_empty() {
            let block_id = self.next_id(parent, "h");
            let role = if level == 1 { "title" } else { "heading" };
            ids.push(self.add(
                parent,
                json!({
                    "id": block_id,
                    "component": RICH_TEXT,
                    "role": role,
                    "content": content,
                    "headingLevel": level,
                }),
            ));
        }
    }

    fn emit_code(&mut self, parent: Option<&str>, code: &str, language: Option<&str>) -> Vec<String> {
        let mut chunks: Vec<String> = Vec::new();
        let mut current = String::new();
        let mut current_chars = 0usize;

        for mut line in splitlines_keepends(code) {
            let mut line_chars = line.chars().count();
            while line_chars > MAX_CODE_LENGTH {
                if !current.is_empty() {
                    chunks.push(std::mem::take(&mut current));
                    current_chars = 0;
                }
                let cut_byte = nth_char_byte_idx(line, MAX_CODE_LENGTH);
                chunks.push(line[..cut_byte].to_string());
                line = &line[cut_byte..];
                line_chars -= MAX_CODE_LENGTH;
            }
            if current_chars + line_chars > MAX_CODE_LENGTH {
                chunks.push(std::mem::take(&mut current));
                current_chars = 0;
            }
            current.push_str(line);
            current_chars += line_chars;
        }
        if !current.is_empty() {
            chunks.push(current);
        }

        let chunk_count = chunks.len();
        let mut ids = Vec::with_capacity(chunk_count);
        for (chunk_idx, chunk) in chunks.into_iter().enumerate() {
            let block_id = self.next_id(parent, "c");
            let mut obj = Map::new();
            obj.insert("id".to_string(), json!(block_id));
            obj.insert("component".to_string(), json!(CODE_BLOCK));
            obj.insert("code".to_string(), json!(chunk));
            if let Some(lang) = language {
                obj.insert("language".to_string(), json!(lang));
                let suppress = self.skip_last_code_highlight
                    && parent.is_none()
                    && chunk_idx + 1 == chunk_count;
                if !suppress
                    && let Some(tokens) = self.callbacks.highlight_code(&chunk, lang)
                    && !tokens.is_empty()
                {
                    obj.insert("tokens".to_string(), json!(tokens));
                }
            }
            ids.push(self.add(parent, Value::Object(obj)));
        }
        ids
    }

    fn emit_list(
        &mut self,
        list_node: &Node,
        ordered: bool,
        start: Option<u32>,
        parent: Option<&str>,
    ) -> String {
        let block_id = self.next_id(parent, "l");
        let mut list_obj = Map::new();
        list_obj.insert("id".to_string(), json!(block_id));
        list_obj.insert("component".to_string(), json!(LIST));
        list_obj.insert("ordered".to_string(), json!(ordered));
        list_obj.insert("children".to_string(), json!([]));
        if ordered {
            let start_num = start.filter(|&n| n > 0).unwrap_or(1);
            list_obj.insert("start".to_string(), json!(start_num));
        }
        self.add(parent, Value::Object(list_obj));

        let mut item_ids = Vec::new();
        for child in &list_node.children {
            if !child.is::<ListItem>() {
                continue;
            }
            let item_id = self.next_id(Some(&block_id), "i");
            let mut item_obj = Map::new();
            item_obj.insert("id".to_string(), json!(item_id));
            item_obj.insert("component".to_string(), json!(LIST_ITEM));
            item_obj.insert("children".to_string(), json!([]));

            let task = task_marker_prefix(&child.children);
            if let Some((tick, _)) = task {
                item_obj.insert("checked".to_string(), json!(tick));
            }
            self.add(Some(&block_id), Value::Object(item_obj));

            let mut item_children = if let Some((_, skip_bytes)) = task {
                let mut res = Vec::new();
                let content =
                    self.edge_trimmed_spans(&child.children[0], &child.children[0].children, skip_bytes);
                for chunk in content.chunks(MAX_SPANS) {
                    let pid = self.next_id(Some(&item_id), "p");
                    res.push(self.add(
                        Some(&item_id),
                        json!({
                            "id": pid,
                            "component": RICH_TEXT,
                            "role": "body",
                            "content": chunk,
                        }),
                    ));
                }
                if child.children.len() > 1 {
                    res.extend(self.blocks(&child.children[1..], Some(&item_id)));
                }
                res
            } else {
                self.blocks(&child.children, Some(&item_id))
            };

            if item_children.is_empty() {
                let text_id = self.next_id(Some(&item_id), "p");
                self.add(
                    Some(&item_id),
                    json!({
                        "id": text_id,
                        "component": RICH_TEXT,
                        "role": "body",
                        "content": [{ "text": " " }],
                    }),
                );
                item_children.push(text_id);
            }
            if let Some(comp) = self.out.components.get_mut(&item_id) {
                comp["children"] = json!(item_children);
            }
            item_ids.push(item_id);
        }

        if let Some(comp) = self.out.components.get_mut(&block_id) {
            comp["children"] = json!(item_ids);
        }
        block_id
    }

    fn emit_table(&mut self, table_node: &Node, table: &Table, parent: Option<&str>) -> Vec<String> {
        let mut header: Vec<Vec<Value>> = Vec::new();
        let mut rows: Vec<Vec<Value>> = Vec::new();
        let mut aligns: Vec<&'static str> = Vec::new();

        for section in &table_node.children {
            let is_head = section.is::<TableHead>();
            let is_body = section.is::<TableBody>();
            if !is_head && !is_body {
                continue;
            }
            for row_node in &section.children {
                if !row_node.is::<TableRow>() {
                    continue;
                }
                let mut cells = Vec::new();
                for (col_idx, cell_node) in row_node.children.iter().enumerate() {
                    if !cell_node.is::<TableCell>() {
                        continue;
                    }
                    if is_head {
                        let align = match table.alignments.get(col_idx).copied() {
                            Some(ColumnAlignment::Center) => "center",
                            Some(ColumnAlignment::Right) => "end",
                            _ => "start",
                        };
                        aligns.push(align);
                    }
                    let spans = self.edge_trimmed_spans(cell_node, &cell_node.children, 0);
                    cells.push(json!({ "content": spans }));
                }
                if is_head {
                    header.push(cells);
                } else {
                    rows.push(cells);
                }
            }
        }

        let columns = if !aligns.is_empty() {
            aligns.len()
        } else {
            rows.iter().map(Vec::len).max().unwrap_or(1)
        };
        let block_id = self.next_id(parent, "t");
        let crowded = header
            .iter()
            .chain(rows.iter())
            .flat_map(|r| r.iter())
            .any(|cell| {
                cell["content"]
                    .as_array()
                    .is_some_and(|arr| arr.len() > MAX_CELL_SPANS)
            });

        if columns > MAX_TABLE_COLUMNS || rows.len() > MAX_TABLE_ROWS || rows.is_empty() || crowded
        {
            let joined_lines: Vec<String> = header
                .iter()
                .chain(rows.iter())
                .map(|r| {
                    r.iter()
                        .map(|cell| {
                            cell["content"]
                                .as_array()
                                .map(|a| plain_spans_text(a))
                                .unwrap_or_default()
                        })
                        .collect::<Vec<_>>()
                        .join(" · ")
                })
                .collect();
            let mut source = joined_lines.join("\n");
            if source.is_empty() {
                source = " ".to_string();
            }
            let content: Vec<Value> = split_by_chars(&source, MAX_SPAN_LENGTH)
                .into_iter()
                .map(|chunk| json!({ "text": chunk }))
                .collect();
            let first_chunk = &content[..content.len().min(MAX_SPANS)];
            self.add(
                parent,
                json!({
                    "id": block_id,
                    "component": RICH_TEXT,
                    "role": "body",
                    "content": first_chunk,
                }),
            );
            let mut ids = vec![block_id];
            let mut begin = MAX_SPANS;
            while begin < content.len() {
                let more = self.next_id(parent, "t");
                let end = (begin + MAX_SPANS).min(content.len());
                ids.push(self.add(
                    parent,
                    json!({
                        "id": more,
                        "component": RICH_TEXT,
                        "role": "body",
                        "content": &content[begin..end],
                    }),
                ));
                begin = end;
            }
            return ids;
        }

        let col_defs: Vec<Value> = if !aligns.is_empty() {
            aligns.iter().map(|a| json!({ "align": a })).collect()
        } else {
            vec![json!({ "align": "start" }); columns]
        };

        let mut table_obj = Map::new();
        table_obj.insert("id".to_string(), json!(block_id));
        table_obj.insert("component".to_string(), json!(TABLE));
        table_obj.insert("columns".to_string(), Value::Array(col_defs));
        table_obj.insert("rows".to_string(), json!(rows));
        if !header.is_empty() {
            table_obj.insert("header".to_string(), json!(header));
        }
        self.add(parent, Value::Object(table_obj));
        vec![block_id]
    }
}

/// Pure helper returning `(checked, bytes_to_strip_from_first_text_node)` without cloning AST nodes.
fn task_marker_prefix(children: &[Node]) -> Option<(bool, usize)> {
    let first = children.first()?;
    if !first.is::<Paragraph>() {
        return None;
    }
    let first_inline = first.children.first()?;
    let text_node = first_inline.cast::<Text>()?;
    let bytes = text_node.content.as_bytes();
    if bytes.len() < 4 || bytes[0] != b'[' || bytes[2] != b']' {
        return None;
    }
    let checked = match bytes[1] {
        b' ' => false,
        b'x' | b'X' => true,
        _ => return None,
    };
    if bytes[3] != b' ' && bytes[3] != b'\t' {
        return None;
    }
    let mut skip = 3;
    while skip < bytes.len() && (bytes[skip] == b' ' || bytes[skip] == b'\t') {
        skip += 1;
    }
    // Python matches the marker against the `strip()`ped paragraph source, so a marker
    // followed by nothing but whitespace (`[x] \u{3000}`) has lost its space and is no marker.
    if first.children.len() == 1 && text_node.content[3..].chars().all(is_py_space) {
        return None;
    }
    Some((checked, skip))
}

// -----------------------------------------------------------------------------
// Inline span builder
// -----------------------------------------------------------------------------

pub fn inline_spans(children: &[Node], tags: &[InlineTag], math: bool) -> Vec<Value> {
    inline_spans_with_leading_skip(children, tags, math, 0)
}

pub fn inline_spans_with_leading_skip(
    children: &[Node],
    tags: &[InlineTag],
    math: bool,
    leading_skip: usize,
) -> Vec<Value> {
    collect_spans(children, tags, math, leading_skip, 0, false, 0)
}

/// The spans of an image description. markdown-it's `text_join` turns `text_special` tokens
/// (entities and backslash escapes) into text only in an inline token's own children, never
/// in the children nested under an image, and the span builder reads only text. So an entity
/// or escape in an image description says nothing: `![&lt;](u)` has no description.
pub fn image_alt_spans(children: &[Node], tags: &[InlineTag], math: bool) -> Vec<Value> {
    collect_spans(children, tags, math, 0, 0, true, 0)
}

/// Image descriptions read deeper than this say nothing. The parser already stops nesting
/// images where markdown-it-py does (about `max_nesting` levels, see `inline_link`), so this
/// only keeps the walk's stack bounded whatever tree it is given.
const MAX_IMAGE_DEPTH: usize = 64;

fn collect_spans(
    children: &[Node],
    tags: &[InlineTag],
    math: bool,
    leading_skip: usize,
    trailing_skip: usize,
    in_image: bool,
    image_depth: usize,
) -> Vec<Value> {
    let mut emitter = SpanEmitter {
        spans: Vec::new(),
        marks: MarkSet::default(),
        links: Vec::new(),
        tags,
        math,
        in_image,
        image_depth,
        trailing_skip: 0,
    };
    for (idx, child) in children.iter().enumerate() {
        let skip = if idx == 0 { leading_skip } else { 0 };
        if idx + 1 == children.len() {
            emitter.trailing_skip = trailing_skip;
        }
        emitter.visit(child, skip);
    }
    while emitter
        .spans
        .last()
        .is_some_and(|s| s.get("text").and_then(Value::as_str) == Some("\n"))
    {
        emitter.spans.pop();
    }
    emitter.spans
}

/// The marks open at the current text, as markdown-it-py's span builder lists them: each
/// distinct mark once, in the order it first opened. A count per mark replaces the stack of
/// every open mark, so text under thousands of nested emphasis levels costs no more to emit
/// than text under one. Closing a mark removes its innermost opening; while an outer one is
/// still open the mark keeps its place, since its first opening is older than the one closed.
#[derive(Default)]
struct MarkSet(Vec<(String, usize)>);

impl MarkSet {
    fn open(&mut self, mark: &str) {
        match self.0.iter_mut().find(|(m, _)| m == mark) {
            Some((_, count)) => *count += 1,
            None => self.0.push((mark.to_string(), 1)),
        }
    }

    fn close(&mut self, mark: &str) {
        if let Some(pos) = self.0.iter().position(|(m, _)| m == mark) {
            self.0[pos].1 -= 1;
            if self.0[pos].1 == 0 {
                self.0.remove(pos);
            }
        }
    }
}

/// Work left in an iterative walk of an inline tree. Emphasis can nest as deep as the input
/// (markdown-it-py keeps it as a flat token list), so the walk keeps its own stack.
enum Step<'n> {
    Visit(&'n Node, usize),
    CloseMark(&'static str),
    CloseLink,
}

struct SpanEmitter<'a> {
    spans: Vec<Value>,
    marks: MarkSet,
    links: Vec<Option<String>>,
    tags: &'a [InlineTag],
    math: bool,
    /// Inside an image description, where `text_special` tokens stay unjoined and say nothing.
    in_image: bool,
    /// How many image descriptions enclose this one.
    image_depth: usize,
    /// Bytes to leave off the end of the last text, set while visiting it.
    trailing_skip: usize,
}

impl<'a> SpanEmitter<'a> {
    fn build_attrs(&self, extra: Option<&str>) -> Map<String, Value> {
        let mut attrs = Map::new();
        let mut unique_marks: Vec<String> = self.marks.0.iter().map(|(m, _)| m.clone()).collect();
        if let Some(ex) = extra {
            if !unique_marks.iter().any(|m| m == ex) {
                unique_marks.push(ex.to_string());
            }
        }
        if !unique_marks.is_empty() {
            attrs.insert("marks".to_string(), json!(unique_marks));
        }
        if let Some(url) = self.links.iter().rev().flatten().next() {
            attrs.insert(
                "action".to_string(),
                json!({
                    "functionCall": {
                        "call": "openUrl",
                        "args": { "url": url }
                    }
                }),
            );
        }
        attrs
    }

    fn emit(&mut self, text: &str, extra: Option<&str>) {
        if text.is_empty() {
            return;
        }
        for piece in split_by_chars(text, MAX_SPAN_LENGTH) {
            let attrs = self.build_attrs(extra);
            let mut span_obj = Map::new();
            span_obj.insert("text".to_string(), Value::String(piece.to_string()));
            for (k, v) in &attrs {
                span_obj.insert(k.clone(), v.clone());
            }

            let can_merge = if let Some(Value::Object(prev)) = self.spans.last() {
                let prev_len = prev
                    .get("text")
                    .and_then(Value::as_str)
                    .map(|s| s.chars().count())
                    .unwrap_or(0);
                let new_len = piece.chars().count();
                prev_len + new_len <= MAX_SPAN_LENGTH && same_non_text_attrs(prev, &span_obj)
            } else {
                false
            };

            if can_merge {
                if let Some(Value::Object(prev)) = self.spans.last_mut()
                    && let Some(Value::String(prev_text)) = prev.get_mut("text")
                {
                    prev_text.push_str(piece);
                }
            } else {
                self.spans.push(Value::Object(span_obj));
            }
        }
    }

    fn emit_tagged_text(&mut self, text: &str) {
        let mut rest = text;
        while let Some(open_idx) = rest.find(SENTINEL_OPEN) {
            self.emit(&rest[..open_idx], None);
            let after_open = &rest[open_idx + SENTINEL_OPEN.len_utf8()..];
            if let Some(close_idx) = after_open.find(SENTINEL_CLOSE) {
                let num = &after_open[..close_idx];
                if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(idx) = num.parse::<usize>()
                        && let Some(tag) = self.tags.get(idx)
                    {
                        self.apply_inline_tag(tag);
                    }
                    rest = &after_open[close_idx + SENTINEL_CLOSE.len_utf8()..];
                    continue;
                }
            }
            self.emit("\u{E000}", None);
            rest = after_open;
        }
        self.emit(rest, None);
    }

    fn apply_inline_tag(&mut self, tag: &InlineTag) {
        match tag.action.as_str() {
            "mark+" => {
                if let Some(val) = &tag.value {
                    self.marks.open(val);
                }
            }
            "mark-" => {
                if let Some(val) = &tag.value {
                    self.marks.close(val);
                }
            }
            "link+" => self.links.push(tag.value.clone()),
            "link-" => {
                self.links.pop();
            }
            "cite" => {
                if let Some(raw) = &tag.value
                    && let Ok(payload) = serde_json::from_str::<Value>(raw)
                    && let (Some(source_id), Some(idx)) = (
                        payload.get("sourceId").and_then(Value::as_str),
                        payload.get("index").and_then(Value::as_i64),
                    )
                {
                    self.spans.push(json!({
                        "text": format!("[{idx}]"),
                        "cite": {
                            "sourceId": source_id,
                            "index": idx,
                            "sources": { "path": "/answer/sources" },
                        },
                    }));
                }
            }
            "entity" => {
                if let Some(raw) = &tag.value
                    && let Ok(payload) = serde_json::from_str::<Value>(raw)
                    && let (Some(entity_id), Some(name)) = (
                        payload.get("entityId").and_then(Value::as_str),
                        payload.get("name").and_then(Value::as_str),
                    )
                {
                    self.spans.push(json!({
                        "text": name,
                        "entity": {
                            "entityId": entity_id,
                            "entities": { "path": "/answer/entities" },
                        },
                    }));
                }
            }
            _ => {}
        }
    }

    fn visit(&mut self, node: &Node, leading_skip: usize) {
        let mut work = vec![Step::Visit(node, leading_skip)];
        while let Some(step) = work.pop() {
            match step {
                Step::Visit(node, skip) => self.visit_one(node, skip, &mut work),
                Step::CloseMark(mark) => self.marks.close(mark),
                Step::CloseLink => {
                    self.links.pop();
                }
            }
        }
    }

    /// Emit one node, or open its marks and queue its children ahead of their closing.
    fn visit_one<'n>(&mut self, node: &'n Node, leading_skip: usize, work: &mut Vec<Step<'n>>) {
        fn enter<'n>(work: &mut Vec<Step<'n>>, node: &'n Node, close: Step<'n>) {
            work.push(close);
            work.extend(node.children.iter().rev().map(|child| Step::Visit(child, 0)));
        }
        if let Some(t) = node.cast::<Text>() {
            let end = t.content.len() - self.trailing_skip;
            let slice = &t.content[leading_skip.min(end)..end];
            if !self.tags.is_empty() && slice.contains(SENTINEL_OPEN) {
                self.emit_tagged_text(slice);
            } else {
                self.emit(slice, None);
            }
        } else if let Some(ts) = node.cast::<TextSpecial>() {
            if self.in_image {
                return;
            }
            let slice = &ts.content[leading_skip..];
            if !self.tags.is_empty() && slice.contains(SENTINEL_OPEN) {
                self.emit_tagged_text(slice);
            } else {
                self.emit(slice, None);
            }
        } else if node.is::<Softbreak>() {
            self.emit(" ", None);
        } else if node.is::<Hardbreak>() {
            self.emit("\n", None);
        } else if node.is::<CodeInline>() {
            let raw = collect_inline_raw_text(&node.children);
            let restored = restore_sentinels(&raw, self.tags);
            self.emit(&restored, Some("code"));
        } else if let Some(mi) = node.cast::<MathInline>() {
            let tex = restore_sentinels(&mi.content, self.tags);
            let delim = if mi.double { "$$" } else { "$" };
            if self.math && !tex.trim_matches(is_py_space).is_empty() {
                let mut span_obj = Map::new();
                span_obj.insert("text".to_string(), json!(format!("{delim}{tex}{delim}")));
                for (k, v) in self.build_attrs(None) {
                    span_obj.insert(k, v);
                }
                span_obj.insert(
                    "math".to_string(),
                    json!({ "tex": tex, "display": mi.double }),
                );
                self.spans.push(Value::Object(span_obj));
            } else {
                self.emit(&format!("{delim}{tex}{delim}"), None);
            }
        } else if node.is::<Strong>() {
            self.marks.open("bold");
            enter(work, node, Step::CloseMark("bold"));
        } else if node.is::<Em>() {
            self.marks.open("italic");
            enter(work, node, Step::CloseMark("italic"));
        } else if node.is::<Strikethrough>() {
            self.marks.open("strikethrough");
            enter(work, node, Step::CloseMark("strikethrough"));
        } else if let Some(link) = node.cast::<Link>() {
            let href = restore_sentinels(&link.url, self.tags);
            self.links.push(link_target(&href));
            enter(work, node, Step::CloseLink);
        } else if let Some(auto) = node.cast::<Autolink>() {
            let href = restore_sentinels(&auto.url, self.tags);
            self.links.push(link_target(&href));
            enter(work, node, Step::CloseLink);
        } else if let Some(img) = node.cast::<Image>() {
            let alt = if self.image_depth < MAX_IMAGE_DEPTH {
                let depth = self.image_depth + 1;
                plain_spans_text(&collect_spans(&node.children, self.tags, false, 0, 0, true, depth))
            } else {
                String::new()
            };
            let raw_src = restore_sentinels(&img.url, self.tags);
            let source = image_reference(&raw_src, None);
            let target = source.as_deref().and_then(link_target);
            self.links.push(target);
            self.emit(&alt, None);
            self.links.pop();
        } else {
            work.extend(node.children.iter().rev().map(|child| Step::Visit(child, 0)));
        }
    }
}

fn collect_inline_raw_text(children: &[Node]) -> String {
    let mut out = String::new();
    for child in children {
        if let Some(t) = child.cast::<Text>() {
            out.push_str(&t.content);
        } else if let Some(ts) = child.cast::<TextSpecial>() {
            out.push_str(&ts.content);
        } else {
            out.push_str(&collect_inline_raw_text(&child.children));
        }
    }
    out
}

fn same_non_text_attrs(a: &Map<String, Value>, b: &Map<String, Value>) -> bool {
    let a_count = a.keys().filter(|k| k.as_str() != "text").count();
    let b_count = b.keys().filter(|k| k.as_str() != "text").count();
    if a_count != b_count {
        return false;
    }
    for (k, v) in a {
        if k == "text" {
            continue;
        }
        if b.get(k) != Some(v) {
            return false;
        }
    }
    true
}

fn nth_char_byte_idx(s: &str, n: usize) -> usize {
    s.char_indices()
        .nth(n)
        .map(|(idx, _)| idx)
        .unwrap_or(s.len())
}

fn split_by_chars(s: &str, max_chars: usize) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut rest = s;
    while !rest.is_empty() {
        let cut = nth_char_byte_idx(rest, max_chars);
        parts.push(&rest[..cut]);
        rest = &rest[cut..];
    }
    parts
}

/// Python's line boundaries: `\r\n` and each of these characters.
fn is_py_line_break(ch: char) -> bool {
    matches!(
        ch,
        '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{1c}' | '\u{1d}' | '\u{1e}' | '\u{85}' | '\u{2028}' | '\u{2029}'
    )
}

/// Python's `str.splitlines(keepends=True)`, which ends a line at every Unicode line
/// boundary (U+2028, U+000C, ...), not only at `\n` and `\r`.
pub(crate) fn splitlines_keepends(s: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut start = 0;
    let mut chars = s.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if !is_py_line_break(ch) {
            continue;
        }
        let mut end = at + ch.len_utf8();
        if ch == '\r' && chars.peek().is_some_and(|(_, next)| *next == '\n') {
            chars.next();
            end += 1;
        }
        lines.push(&s[start..end]);
        start = end;
    }
    if start < s.len() {
        lines.push(&s[start..]);
    }
    lines
}

/// Python's `str.splitlines()`: the lines without their line boundaries.
pub(crate) fn splitlines(s: &str) -> Vec<&str> {
    splitlines_keepends(s)
        .into_iter()
        .map(|line| {
            let body = line.strip_suffix("\r\n").unwrap_or(line);
            body.strip_suffix(is_py_line_break).unwrap_or(body)
        })
        .collect()
}
