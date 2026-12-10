//! LP-MDX compiler state machine, `O(1)` rollback journal, inline sentinels,
//! data-path resolution/slicing, and top-level element dispatch.
//!
//! Mirrors lines 980–1572 and 3090–3530 of `generation/src/littlepress_generation/answer/mdx.py`.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::HostCallbacks;
use crate::json_pointer::resolve_pointer_ref;
use crate::markdown::{
    BLOCKQUOTE, Compiled, DIVIDER, IdJournal, InlineTag, MarkdownBuilder, SENTINEL_CLOSE,
    SENTINEL_OPEN, inline_spans, link_target,
};
use crate::markdown_parser::{mdx_parser, parse_inline_mdx};
use crate::mdx::scan::{is_py_space, 
    AstNode, AttrRaw, Element, RAW_TAGS, ScanItem, Tag, TagKind, WRITING_BLOCK, is_submit_element, py_split_whitespace,
};
use crate::registry::{
    Attr, AttrKind, BLOCK_TAGS, CONTROL_TAGS, INLINE_TAGS, MAX_FOLLOW_UPS, TEXT_TAGS, tag_attrs,
};

pub const CARD: &str = "LPCard_Default";
pub const GRID: &str = "LPGrid_Default";
pub const FLOW: &str = "LPFlow_Default";
pub const CHIP: &str = "LPChip_Default";
pub const ICON: &str = "LPIcon_Default";
pub const MEDIA_FRAME: &str = "LPMediaFrame_Default";
pub const PAGER: &str = "LPPager_Default";
pub const BUTTON: &str = "LPButton_Default";
pub const INPUT: &str = "LPInputField_Default";
pub const SELECT: &str = "LPSelect_Default";
pub const CHECKBOX: &str = "LPCheckbox_Default";
pub const CHOICE_GROUP: &str = "LPChoiceGroup_Default";
pub const SLIDER: &str = "LPSlider_Default";
pub const FORM: &str = "LPForm_Default";
pub const TABS: &str = "LPTabs_Default";
pub const POPOVER: &str = "LPPopover_Default";
pub const LIST_ROW: &str = "LPListRow_Default";
pub const BAR_CHART: &str = "InsightChart_BarChart";
pub const LINE_CHART: &str = "InsightChart_LineChart";
pub const AREA_CHART: &str = "InsightChart_AreaChart";
pub const PIE_CHART: &str = "InsightChart_PieChart";
pub const SCATTER_CHART: &str = "InsightChart_ScatterChart";
pub const MAP: &str = "LPMap_Default";
pub const AEGIS: &str = "LPAegisBlock_Default";
pub const DOWNLOAD: &str = "LPDownload_Default";
pub const SOURCES_PANEL: &str = "SourcesPanel_Default";

pub const IMAGE_DATA_KEY: &str = "answer";
pub const DATA_KEY: &str = "data";
pub const DATA_PREFIX: &str = "/data/";
pub const MAX_DIAGNOSTICS: usize = 32;
pub const MAX_HEADER_ROWS: usize = 4;
pub const MAX_FOOTER_ROWS: usize = 4;
pub const MAX_LIST_ITEMS: usize = 200;
pub const MAX_POPOVER_LABEL: usize = 120;
pub const MAX_POPOVER_CLOSE_LABEL: usize = 80;
pub const MAX_PATH_LENGTH: usize = 512;
pub const MAX_COPY_LENGTH: usize = 4096;
pub const MAX_SCATTER_MAGNITUDE: f64 = 1e300;
pub const MAX_CAROUSEL_LABEL: usize = 200;
pub const MAX_MARK_LABEL: usize = 80;
pub const MAX_DOWNLOAD_COLUMNS: usize = 50;
pub const MAX_COLUMN_NAME: usize = 120;
pub const MAX_DOWNLOAD_LABEL: usize = 80;
pub const MAX_PROGRAM_BYTES: usize = 262_144;
pub const MAX_COMPILED_BYTES: usize = 1_048_576;

pub const TAP_ATTRIBUTES: &[&str] = &["action", "toggle", "set", "copy", "href"];
pub const TAPPABLE_LOOKING: &[&str] = &["card", "box", "row", "col", WRITING_BLOCK];
pub const NOT_COMPONENTS: &[&str] = &[
    "table-section",
    "table-row",
    "table-cell",
    "popover-trigger",
    "popover-content",
    "segment",
    "option",
    "radio",
];
pub const CAROUSEL_ITEMS: &[&str] = &["carousel-item", "carousel-media-item"];
pub const TEXT_ATTRIBUTES: &[&str] = &["label", "alt", "title", "text"];

// -----------------------------------------------------------------------------
// Public Host-supplied contract structs (deserialized from JSON)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnswerAction {
    pub name: String,
    #[serde(default = "default_risk")]
    pub risk: String,
    #[serde(default = "default_loading_behavior")]
    pub loading_behavior: String,
    #[serde(default)]
    pub invokes_model: bool,
    #[serde(default = "default_payload_schema")]
    pub payload_schema: Value,
}

fn default_risk() -> String {
    "low".to_string()
}

fn default_loading_behavior() -> String {
    "component".to_string()
}

fn default_payload_schema() -> Value {
    json!({ "type": "object", "additionalProperties": false })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnswerSource {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub site: Option<String>,
    #[serde(default)]
    pub favicon_url: Option<String>,
    #[serde(default)]
    pub excerpt: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub line_start: Option<i64>,
    #[serde(default)]
    pub line_end: Option<i64>,
    #[serde(default)]
    pub preview: Option<String>,
    #[serde(default = "default_preview_start_line")]
    pub preview_start_line: Option<i64>,
    #[serde(default)]
    pub file_name: Option<String>,
}

fn default_preview_start_line() -> Option<i64> {
    Some(1)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityField {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnswerEntity {
    pub id: String,
    pub name: String,
    pub category: String,
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub fields: Option<Vec<EntityField>>,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptRuntimePin {
    pub id: String,
    pub version: String,
    pub manifest_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptCheckOutput {
    pub status: String,
    #[serde(default)]
    pub compiled_base64: Option<String>,
    #[serde(default)]
    pub compiled_bytes: Option<Vec<u8>>,
    #[serde(default)]
    pub runtime: Option<ScriptRuntimePin>,
    #[serde(default)]
    pub code: String,
}

// -----------------------------------------------------------------------------
// Internal degradation, diagnostics, and O(1) rollback journal
// -----------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Degrade {
    pub code: String,
    pub attr: String,
    pub detail: String,
}

impl Degrade {
    pub fn code(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            attr: String::new(),
            detail: String::new(),
        }
    }

    pub fn attr(code: impl Into<String>, attr: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            attr: attr.into(),
            detail: String::new(),
        }
    }

    pub fn detail(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            attr: String::new(),
            detail: detail.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Note {
    pub code: String,
    pub offset: usize,
    pub name: String,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub enum JournalEntry {
    Count {
        key: String,
        previous: Option<usize>,
    },
    Drawn {
        start: usize,
        previous: Option<String>,
    },
    AnswerCreated,
    GroupCreated {
        group: String,
    },
    Stored {
        group: String,
        key: String,
    },
    Aegis,
    Cell {
        id: String,
    },
    NormalizedPath {
        path: String,
        previous: Option<Value>,
    },
}

pub struct JournalVec(pub Vec<JournalEntry>);

impl IdJournal for JournalVec {
    fn record_count(&mut self, key: String, previous: Option<usize>) {
        self.0.push(JournalEntry::Count { key, previous });
    }
}

#[derive(Debug, Clone)]
pub struct FormScope {
    pub fields: Vec<(String, String)>,
    pub submit_label: Option<String>,
    pub submit_disabled: bool,
    pub submit_failed: bool,
}

impl Default for FormScope {
    fn default() -> Self {
        Self {
            fields: Vec::new(),
            submit_label: None,
            submit_disabled: false,
            submit_failed: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub components: usize,
    pub top: usize,
    pub uses: usize,
    pub journal: usize,
    pub form: Option<(usize, Option<String>, bool)>,
}

/// Either a concrete JSON value or the sentinel `Assumed` used during lenient pre-pass.
#[derive(Debug, Clone)]
pub enum ReadValue {
    Value(Value),
    Assumed,
}

pub struct MdxBuilder<'a> {
    pub out: Compiled,
    pub counts: HashMap<String, usize>,
    pub tag_list: Vec<InlineTag>,
    pub text: &'a str,
    pub final_frame: bool,
    pub actions: &'a HashMap<String, AnswerAction>,
    pub data: &'a Value,
    pub exports: &'a [String],
    pub sources_by_id: &'a HashMap<String, AnswerSource>,
    pub entities_by_id: &'a HashMap<String, AnswerEntity>,
    pub open_tail_fn: &'a dyn Fn(&str) -> String,
    pub notes: Vec<Note>,
    pub declared: &'a IndexMap<String, Value>,
    pub conflicts: &'a HashSet<usize>,
    pub own: &'a HashMap<usize, Value>,
    pub lenient: bool,
    pub removed: &'a HashMap<usize, (String, String)>,
    pub failures: HashMap<usize, (String, String)>,
    pub drawn_controls: HashMap<usize, String>,
    pub journal: JournalVec,
    pub uses: Vec<String>,
    pub normalized_paths: IndexMap<String, Value>,
    pub form: Option<FormScope>,
    pub in_popover: bool,
    pub script_cache: &'a mut HashMap<String, ScriptCheckOutput>,
    pub aegis_count: usize,
    pub assets: IndexMap<String, Vec<u8>>,
    pub carousel: Option<String>,
    pub carousel_depth: usize,
    pub item_tag: Option<String>,
    pub cell_layouts: HashMap<String, Map<String, Value>>,
    pub follow_up_count: usize,
    pub first_follow_up: Option<String>,
    pub callbacks: &'a dyn HostCallbacks,
}

impl<'a> MdxBuilder<'a> {
    pub fn note(
        &mut self,
        code: impl Into<String>,
        offset: usize,
        name: impl Into<String>,
        detail: impl Into<String>,
    ) {
        self.notes.push(Note {
            code: code.into(),
            offset,
            name: name.into(),
            detail: detail.into(),
        });
    }

    pub fn next_id(&mut self, parent: Option<&str>, kind: &str) -> String {
        let key = match parent {
            None => "/".to_string(),
            Some(p) => format!("{p}/{kind}"),
        };
        let previous = self.counts.get(&key).copied();
        self.journal.0.push(JournalEntry::Count {
            key: key.clone(),
            previous,
        });
        let n = previous.unwrap_or(0) + 1;
        self.counts.insert(key, n);
        match parent {
            None => format!("b{n}"),
            Some(p) => format!("{p}.{kind}{n}"),
        }
    }

    pub fn add(&mut self, parent: Option<&str>, component: Value) -> String {
        let id = component["id"].as_str().unwrap().to_string();
        self.out.components.insert(id.clone(), component);
        if parent.is_none() {
            self.out.top.push(id.clone());
        }
        id
    }

    pub fn drop_block(&mut self, parent: Option<&str>, block_id: &str) {
        self.out.components.shift_remove(block_id);
        if parent.is_none() && self.out.top.last().is_some_and(|last| last == block_id) {
            self.out.top.pop();
        }
    }

    pub fn store(&mut self, group: &str, key: &str, value: Value) {
        if !self.out.data.contains_key(IMAGE_DATA_KEY) {
            self.journal.0.push(JournalEntry::AnswerCreated);
            self.out
                .data
                .insert(IMAGE_DATA_KEY.to_string(), Value::Object(Map::new()));
        }
        let groups = self
            .out
            .data
            .get_mut(IMAGE_DATA_KEY)
            .and_then(Value::as_object_mut)
            .unwrap();
        if !groups.contains_key(group) {
            self.journal.0.push(JournalEntry::GroupCreated {
                group: group.to_string(),
            });
            groups.insert(group.to_string(), Value::Object(Map::new()));
        }
        self.journal.0.push(JournalEntry::Stored {
            group: group.to_string(),
            key: key.to_string(),
        });
        groups
            .get_mut(group)
            .and_then(Value::as_object_mut)
            .unwrap()
            .insert(key.to_string(), value);
    }

    pub fn checkpoint(&self) -> Snapshot {
        Snapshot {
            components: self.out.components.len(),
            top: self.out.top.len(),
            uses: self.uses.len(),
            journal: self.journal.0.len(),
            form: self.form.as_ref().map(|f| {
                (f.fields.len(), f.submit_label.clone(), f.submit_disabled)
            }),
        }
    }

    pub fn roll_back(&mut self, snapshot: Snapshot) {
        while self.out.components.len() > snapshot.components {
            self.out.components.pop();
        }
        self.out.top.truncate(snapshot.top);
        self.uses.truncate(snapshot.uses);
        while self.journal.0.len() > snapshot.journal {
            match self.journal.0.pop().unwrap() {
                JournalEntry::Count { key, previous } => match previous {
                    None => {
                        self.counts.remove(&key);
                    }
                    Some(v) => {
                        self.counts.insert(key, v);
                    }
                },
                JournalEntry::Drawn { start, previous } => match previous {
                    None => {
                        self.drawn_controls.remove(&start);
                    }
                    Some(v) => {
                        self.drawn_controls.insert(start, v);
                    }
                },
                JournalEntry::Stored { group, key } => {
                    if let Some(g) = self
                        .out
                        .data
                        .get_mut(IMAGE_DATA_KEY)
                        .and_then(Value::as_object_mut)
                        .and_then(|m| m.get_mut(&group))
                        .and_then(Value::as_object_mut)
                    {
                        g.shift_remove(&key);
                    }
                }
                JournalEntry::GroupCreated { group } => {
                    if let Some(m) = self
                        .out
                        .data
                        .get_mut(IMAGE_DATA_KEY)
                        .and_then(Value::as_object_mut)
                    {
                        m.shift_remove(&group);
                    }
                }
                JournalEntry::Aegis => {
                    self.aegis_count -= 1;
                }
                JournalEntry::Cell { id } => {
                    self.cell_layouts.remove(&id);
                }
                JournalEntry::NormalizedPath { path, previous } => match previous {
                    None => {
                        self.normalized_paths.shift_remove(&path);
                    }
                    Some(v) => {
                        self.normalized_paths.insert(path, v);
                    }
                },
                JournalEntry::AnswerCreated => {
                    self.out.data.shift_remove(IMAGE_DATA_KEY);
                }
            }
        }
        if let (Some(form), Some((fields_len, label, disabled))) = (&mut self.form, snapshot.form) {
            form.fields.truncate(fields_len);
            form.submit_label = label;
            form.submit_disabled = disabled;
        }
    }

    pub fn drawn(&self) -> HashSet<usize> {
        self.drawn_controls
            .iter()
            .filter(|(_, id)| self.out.components.contains_key(*id))
            .map(|(&start, _)| start)
            .collect()
    }

    // -- block content ------------------------------------------------------------------------

    pub fn block_content(
        &mut self,
        nodes: &[AstNode],
        parent: Option<&str>,
        tail: bool,
    ) -> Vec<String> {
        let mut ids: Vec<String> = Vec::new();
        let mut run_nodes: Vec<AstNode> = Vec::new();
        let mut last_from_run = false;

        for node in nodes {
            if let AstNode::Element(el) = node
                && !INLINE_TAGS.contains(&el.name())
                && (el.tag.line_start || parent.is_some())
            {
                ids.extend(self.run(&run_nodes, parent, false));
                run_nodes.clear();
                ids.extend(self.element(el, parent));
                last_from_run = false;
            } else {
                run_nodes.push(node.clone());
            }
        }
        if !run_nodes.is_empty() {
            let produced = self.run(&run_nodes, parent, tail);
            last_from_run = !produced.is_empty();
            ids.extend(produced);
        }
        if parent.is_none() {
            self.out.open_last = last_from_run;
        }
        ids
    }

    pub fn run(&mut self, nodes: &[AstNode], parent: Option<&str>, tail: bool) -> Vec<String> {
        let source = self.inline_source(nodes, false);
        self.markdown(&source, parent, tail)
    }

    pub fn markdown(&mut self, source: &str, parent: Option<&str>, tail: bool) -> Vec<String> {
        if source.trim_matches(is_py_space).is_empty() {
            return Vec::new();
        }
        let prepared = if tail {
            (self.open_tail_fn)(source)
        } else {
            source.to_string()
        };
        let normalized_src = crate::markdown::normalized_source(&prepared);
        let root = crate::markdown_parser::ParsedTree::parse(mdx_parser(), &normalized_src);
        let mut md = MarkdownBuilder::new(
            &mut self.out,
            &mut self.counts,
            &mut self.journal,
            &self.tag_list,
            true,
            self.callbacks,
        )
        .with_source(&normalized_src);
        md.blocks(&root.children, parent)
    }

    pub fn inline_source(&mut self, nodes: &[AstNode], strip: bool) -> String {
        let mut parts: Vec<String> = Vec::new();
        for node in nodes {
            match node {
                AstNode::Text(t) => {
                    parts.push(self.text[t.start..t.end].to_string());
                }
                AstNode::Element(el) => {
                    if el.name() == "follow-up" {
                        let p = self.plain(&el.children);
                        parts.push(plain_escape(&p));
                        continue;
                    }
                    if RAW_TAGS.contains(&el.name()) {
                        if !strip && el.close.is_some() {
                            self.note("misplaced_tag", el.tag.start, el.name(), "");
                        }
                        let words = plain_escape(&self.raw_fallback(el));
                        let sep = if strip { el.separate() } else { el.is_block() };
                        if sep {
                            parts.push(format!("\n\n{words}\n\n"));
                        } else {
                            parts.push(words);
                        }
                        continue;
                    }
                    let mut inner = self.inline_source(&el.children, strip);
                    if matches!(el.name(), "table-cell" | "option" | "radio")
                        && !inner.is_empty()
                        && !is_py_space(inner.chars().next_back().unwrap())
                    {
                        inner.push(' ');
                    }
                    if strip {
                        if el.name() == "entity"
                            && let Some(raw_id) =
                                el.tag.attrs.get("id").and_then(AttrRaw::as_str)
                            && let Some(entity) = self.entities_by_id.get(raw_id)
                        {
                            parts.push(entity.name.clone());
                            continue;
                        }
                        if el.name() == "cite" {
                            parts.push(inner);
                            continue;
                        }
                        if inner.trim_matches(is_py_space).is_empty() {
                            inner = attribute_text(el);
                        }
                        if el.separate() {
                            parts.push(format!("\n\n{inner}\n\n"));
                        } else {
                            parts.push(inner);
                        }
                        continue;
                    }
                    if el.name() == "cite" {
                        let cited = self.inline_cite(el);
                        parts.push(format!("{cited}{inner}"));
                        continue;
                    }
                    if el.name() == "entity" {
                        let ent = self.inline_entity(el, &inner);
                        parts.push(ent);
                        continue;
                    }
                    match self.inline_marks(el) {
                        None => {
                            if inner.trim_matches(is_py_space).is_empty() {
                                inner = attribute_text(el);
                            }
                            if el.is_block() {
                                parts.push(format!("\n\n{inner}\n\n"));
                            } else {
                                parts.push(inner);
                            }
                        }
                        Some((open_tag, close_tag)) => {
                            let s_open = self.sentinel(open_tag);
                            let s_close = self.sentinel(close_tag);
                            parts.push(format!("{s_open}{inner}{s_close}"));
                        }
                    }
                }
            }
        }
        parts.concat()
    }

    pub fn sentinel(&mut self, tag: InlineTag) -> String {
        self.tag_list.push(tag);
        format!("{SENTINEL_OPEN}{}{SENTINEL_CLOSE}", self.tag_list.len() - 1)
    }

    fn inline_cite(&mut self, node: &Element) -> String {
        let open_source = self.text[node.tag.start..node.tag.end].to_string();
        let values = match self.attributes(node) {
            Ok(v) => v,
            Err(reason) => {
                self.note(reason.code, node.tag.start, node.name(), reason.attr);
                return String::new();
            }
        };
        let raw = values
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("");
        if raw.trim_matches(is_py_space).is_empty() {
            self.note("invalid_attribute", node.tag.start, node.name(), "source");
            return String::new();
        }
        let ids: Vec<&str> = raw
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect();
        if ids.is_empty() {
            self.note("invalid_attribute", node.tag.start, node.name(), "source");
            return String::new();
        }
        let mut emitted = String::new();
        let mut seen = HashSet::new();
        for sid in ids {
            if !seen.insert(sid) {
                continue;
            }
            if !self.sources_by_id.contains_key(sid) {
                self.note("unknown_source", node.tag.start, node.name(), sid);
                continue;
            }
            let payload = json!({ "sourceId": sid, "index": 1 }).to_string();
            emitted.push_str(&self.sentinel(InlineTag {
                action: "cite".to_string(),
                value: Some(payload),
                source: open_source.clone(),
            }));
        }
        emitted
    }

    fn inline_entity(&mut self, node: &Element, inner: &str) -> String {
        let open_source = self.text[node.tag.start..node.tag.end].to_string();
        let values = match self.attributes(node) {
            Ok(v) => v,
            Err(reason) => {
                self.note(reason.code, node.tag.start, node.name(), reason.attr);
                return inner.to_string();
            }
        };
        let eid = values.get("id").and_then(Value::as_str).unwrap_or("").trim_matches(is_py_space);
        if eid.is_empty() {
            self.note("invalid_attribute", node.tag.start, node.name(), "id");
            return inner.to_string();
        }
        let Some(entity) = self.entities_by_id.get(eid) else {
            self.note("unknown_entity", node.tag.start, node.name(), eid);
            return inner.to_string();
        };
        let payload = json!({ "entityId": eid, "name": entity.name }).to_string();
        self.sentinel(InlineTag {
            action: "entity".to_string(),
            value: Some(payload),
            source: open_source,
        })
    }

    fn inline_marks(&mut self, node: &Element) -> Option<(InlineTag, InlineTag)> {
        let close_source = node
            .close
            .as_ref()
            .map(|c| self.text[c.start..c.end].to_string())
            .unwrap_or_default();
        let open_source = self.text[node.tag.start..node.tag.end].to_string();
        if !INLINE_TAGS.contains(&node.name()) {
            let code = if BLOCK_TAGS.contains(&node.name()) {
                "misplaced_tag"
            } else {
                "unknown_tag"
            };
            self.note(code, node.tag.start, node.name(), "");
            return None;
        }
        let values = match self.attributes(node) {
            Ok(v) => v,
            Err(reason) => {
                self.note(reason.code, node.tag.start, node.name(), reason.attr);
                return None;
            }
        };
        if node.name() == "Link" {
            let href = values
                .get("url")
                .or_else(|| values.get("href"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if href.is_empty() {
                self.note("invalid_attribute", node.tag.start, node.name(), "url");
                return None;
            }
            let target = link_target(href);
            return Some((
                InlineTag {
                    action: "link+".to_string(),
                    value: target,
                    source: open_source,
                },
                InlineTag {
                    action: "link-".to_string(),
                    value: None,
                    source: close_source,
                },
            ));
        }
        let mark = node.name().to_string();
        Some((
            InlineTag {
                action: "mark+".to_string(),
                value: Some(mark.clone()),
                source: open_source,
            },
            InlineTag {
                action: "mark-".to_string(),
                value: Some(mark),
                source: close_source,
            },
        ))
    }

    pub fn inline_content(&mut self, nodes: &[AstNode]) -> Vec<Value> {
        let source = self.inline_source(nodes, false);
        let trimmed = source.trim_matches(crate::mdx::scan::is_py_space);
        if trimmed.is_empty() {
            return Vec::new();
        }
        let root = parse_inline_mdx(trimmed);
        inline_spans(&root.children, &self.tag_list, true)
    }

    pub fn plain(&mut self, nodes: &[AstNode]) -> String {
        let spans = self.inline_content(nodes);
        let mut raw = String::new();
        for span in &spans {
            if let Some(t) = span.get("text").and_then(Value::as_str) {
                raw.push_str(t);
            }
        }
        py_split_whitespace(&raw).collect::<Vec<_>>().join(" ")
    }

    // -- data paths ---------------------------------------------------------------------------

    pub fn read_path(
        &mut self,
        attr: &str,
        raw: &Value,
        own: Option<usize>,
        assume: Option<Value>,
    ) -> Result<ReadValue, Degrade> {
        let Some(path) = raw.as_str() else {
            return Err(Degrade::attr("invalid_path", attr));
        };
        if data_segments(path).is_none() {
            return Err(Degrade::attr("invalid_path", attr));
        }
        let sub_pointer = &path[DATA_PREFIX.len() - 1..];
        let resolved = resolve_pointer_ref(self.data, sub_pointer);
        let result = if let Some(val) = resolved {
            ReadValue::Value(val.clone())
        } else if self.lenient {
            if let Some(start) = own
                && let Some(own_val) = self.own.get(&start)
            {
                ReadValue::Value(own_val.clone())
            } else if let Some(assumed_val) = assume {
                ReadValue::Value(assumed_val)
            } else {
                ReadValue::Assumed
            }
        } else if let Some(decl_val) = self.declared.get(path) {
            ReadValue::Value(decl_val.clone())
        } else if let Some(start) = own
            && let Some(own_val) = self.own.get(&start)
        {
            ReadValue::Value(own_val.clone())
        } else {
            let code = if overlaps_any(path, self.declared.keys().map(String::as_str)) {
                "conflicting_path"
            } else {
                "undeclared_path"
            };
            return Err(Degrade::attr(code, attr));
        };
        self.uses.push(path.to_string());
        Ok(result)
    }

    pub fn flag(&mut self, attr: &str, raw: &Value) -> Result<Value, Degrade> {
        if raw == &Value::Bool(true) || raw.as_str() == Some("true") {
            return Ok(Value::Bool(true));
        }
        if raw.as_str() == Some("false") {
            return Ok(Value::Bool(false));
        }
        if let Some(s) = raw.as_str()
            && s.starts_with('/')
        {
            let ReadValue::Value(val) = self.read_path(attr, raw, None, Some(Value::Bool(false)))?
            else {
                return Err(Degrade::attr("invalid_attribute", attr));
            };
            if !val.is_boolean() {
                return Err(Degrade::attr("invalid_attribute", attr));
            }
            return Ok(json!({ "path": s }));
        }
        Err(Degrade::attr("invalid_attribute", attr))
    }

    pub fn data_slice(&self) -> Map<String, Value> {
        let mut out = Map::new();
        let data_obj = self.data.as_object();
        for path in &self.uses {
            if let Some(segs) = data_segments(path)
                && let Some(key) = segs.first()
                && let Some(dobj) = data_obj
                && let Some(val) = dobj.get(key)
                && !out.contains_key(key)
            {
                out.insert(key.clone(), val.clone());
            }
        }
        for path in &self.uses {
            if let Some(decl_val) = self.declared.get(path)
                && resolve_pointer_ref(self.data, &path[DATA_PREFIX.len() - 1..]).is_none()
                && let Some(segs) = data_segments(path)
            {
                put_missing(&mut out, &segs, decl_val);
            }
        }
        for (path, val) in &self.normalized_paths {
            if let Some(segs) = data_segments(path) {
                set_existing_pointer(&mut out, &segs, val.clone());
            }
        }
        out
    }

    // -- elements -----------------------------------------------------------------------------

    pub fn attributes(&mut self, node: &Element) -> Result<IndexMap<String, Value>, Degrade> {
        if let Some((code, attr)) = node.tag.problems.first() {
            return Err(Degrade::attr(code.clone(), attr.clone()));
        }
        let registry = tag_attrs();
        let spec = registry.get(node.name());
        let mut values = IndexMap::new();
        for (attr, raw) in &node.tag.attrs {
            let Some(rule) = spec.and_then(|s| s.get(attr.as_str())) else {
                return Err(Degrade::attr("invalid_attribute", attr.clone()));
            };
            let Some(value) = attribute_value(rule, raw) else {
                return Err(Degrade::attr("invalid_attribute", attr.clone()));
            };
            if !rule.drawn {
                self.note("ignored_attribute", node.tag.start, node.name(), attr.clone());
                continue;
            }
            values.insert(attr.clone(), value);
        }
        Ok(values)
    }

    pub fn element(&mut self, node: &Element, parent: Option<&str>) -> Vec<String> {
        if node.name() == "follow-up" {
            return self.follow_up(node, parent);
        }
        if RAW_TAGS.contains(&node.name()) && node.close.is_none() {
            return self.fallback(node, parent);
        }
        let snapshot = self.checkpoint();
        let uses_before = snapshot.uses;
        let allowed = self.item_tag.take();

        let result = self.try_element(node, parent, allowed.as_deref(), uses_before);
        self.item_tag = allowed;

        match result {
            Ok(ids) => ids,
            Err(reason) => {
                self.roll_back(snapshot);
                if let Some(form) = &mut self.form
                    && is_submit_element(node)
                {
                    form.submit_failed = true;
                }
                let detail = if !reason.attr.is_empty() {
                    reason.attr.clone()
                } else {
                    reason.detail.clone()
                };
                self.note(reason.code.clone(), node.tag.start, node.name(), detail.clone());
                for start in control_starts(node) {
                    self.failures
                        .entry(start)
                        .or_insert_with(|| (reason.code.clone(), detail.clone()));
                }
                self.fallback(node, parent)
            }
        }
    }

    fn try_element(
        &mut self,
        node: &Element,
        parent: Option<&str>,
        allowed_item_tag: Option<&str>,
        uses_before: usize,
    ) -> Result<Vec<String>, Degrade> {
        if let Some((code, detail)) = self.removed.get(&node.tag.start)
            && is_binding_control(&node.tag)
        {
            return Err(Degrade::attr(code.clone(), detail.clone()));
        }
        if !tag_attrs().contains_key(node.name()) {
            return Err(Degrade::code("unknown_tag"));
        }
        if TAPPABLE_LOOKING.contains(&node.name()) {
            if let Some(&tap) = TAP_ATTRIBUTES
                .iter()
                .find(|&&attr| node.tag.attrs.contains_key(attr))
            {
                return Err(Degrade::attr("tap_not_allowed", tap));
            }
        }
        if node.name() == "svg" {
            if let Some((code, attr)) = node.tag.problems.first() {
                return Err(Degrade::attr(code.clone(), attr.clone()));
            }
        }
        let mut values = if node.name() == "svg" {
            IndexMap::new()
        } else {
            self.attributes(node)?
        };
        if node.name() == "list-item"
            || NOT_COMPONENTS.contains(&node.name())
            || (matches!(node.name(), "grid-item" | "flow-item")
                && allowed_item_tag != Some(node.name()))
        {
            return Err(Degrade::code("misplaced_tag"));
        }
        if CAROUSEL_ITEMS.contains(&node.name())
            && (self.carousel.is_none() || parent != self.carousel.as_deref())
        {
            return Err(Degrade::code("misplaced_tag"));
        }
        let visible = if let Some(raw_vis) = values.shift_remove("visible") {
            Some(self.flag("visible", &raw_vis)?)
        } else {
            None
        };
        let ids = self.draw(node, values, parent)?;
        if ids.is_empty() {
            self.uses.truncate(uses_before);
        } else if let Some(vis) = visible {
            for block_id in &ids {
                if let Some(comp) = self.out.components.get_mut(block_id) {
                    comp["visible"] = vis.clone();
                }
            }
        }
        Ok(ids)
    }

    pub fn fallback(&mut self, node: &Element, parent: Option<&str>) -> Vec<String> {
        if RAW_TAGS.contains(&node.name()) {
            let escaped = plain_escape(&self.raw_fallback(node));
            return self.markdown(&escaped, parent, false);
        }
        let mut source = self.inline_source(&node.children, true);
        if source.trim_matches(is_py_space).is_empty() {
            source = attribute_text(node);
        }
        self.markdown(&source, parent, false)
    }

    fn draw(
        &mut self,
        node: &Element,
        values: IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let name = node.name();
        if TEXT_TAGS.contains(&name) {
            return Ok(self.text_block(node, &values, parent));
        }
        match name {
            "blockquote" => Ok(self.container(
                node,
                parent,
                "q",
                json!({ "component": BLOCKQUOTE }),
                None,
                None,
            )),
            "badge" => Ok(self.badge(node, &values, parent)),
            "icon" => self.icon(&values, parent),
            "box" | "row" | "col" => Ok(self.stack(node, &values, parent)),
            "spacer" => Ok(Vec::new()),
            "divider" => {
                let id = self.next_id(parent, "d");
                let emphasis = values
                    .get("emphasis")
                    .and_then(Value::as_str)
                    .unwrap_or("normal");
                let mut div = Map::new();
                div.insert("id".to_string(), json!(id));
                div.insert("component".to_string(), json!(DIVIDER));
                div.insert("emphasis".to_string(), json!(emphasis));
                if let Some(spacing) = values.get("spacing") {
                    div.insert("spacing".to_string(), spacing.clone());
                }
                Ok(vec![self.add(parent, Value::Object(div))])
            }
            "card" => Ok(self.card(node, &values, parent, &node.children)),
            WRITING_BLOCK => Ok(self.writing_block(node, &values, parent)),
            "grid" => Ok(self.grid(node, &values, parent, "medium")),
            "flow" => Ok(self.flow(node, &values, parent)),
            "grid-item" | "flow-item" => Ok(self.cell(node, &values, parent)),
            "popover" => self.popover_block(node, &values, parent),
            "segmented-control" => self.segmented_control(node, &values, parent),
            "list" => self.bullet_list(node, &values, parent),
            "file-list" => self.file_list_block(&values, parent),
            "table" => self.table_block(node, parent),
            "image" => self.image_block(&values, parent),
            "image-group" => self.image_group(node, &values, parent),
            "video" => self.video_block(node, &values, parent),
            "carousel" => self.carousel_block(node, &values, parent, None),
            "carousel-item" => Ok(self.carousel_item(node, parent)),
            "carousel-media-item" => {
                let mut merged = values;
                merged.insert("ratio".to_string(), json!("feature"));
                merged.insert("preview".to_string(), json!(true));
                self.image_block(&merged, parent)
            }
            "button" => self.button_block(node, &values, parent),
            n if CONTROL_TAGS.contains(&n) => self.control_block(node, &values, parent),
            "form" => self.form_block(node, &values, parent),
            "chart" | "pie-chart" => self.chart_block(node, &values, parent),
            "download" => self.download_block(node, &values, parent),
            "map" => self.map_block(&values, parent),
            "script-block" => self.script_block(node, &values, parent),
            "svg" => self.svg_block(node, parent),
            _ => Err(Degrade::code("misplaced_tag")),
        }
    }
}

// -----------------------------------------------------------------------------
// Shared pure helper functions
// -----------------------------------------------------------------------------

pub fn number_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,6})?$").unwrap())
}

pub fn field_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z0-9_.-]{0,79}$").unwrap())
}

pub fn field_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$").unwrap())
}

pub fn attribute_text(node: &Element) -> String {
    for &name in TEXT_ATTRIBUTES {
        if let Some(AttrRaw::Str(val)) = node.tag.attrs.get(name)
            && !val.trim_matches(is_py_space).is_empty()
        {
            return plain_escape(val);
        }
    }
    String::new()
}

pub fn plain_escape(value: &str) -> String {
    let collapsed = py_split_whitespace(value).collect::<Vec<_>>().join(" ");
    let mut out = String::with_capacity(collapsed.len());
    for ch in collapsed.chars() {
        let b = ch as u32;
        if (0x21..=0x2F).contains(&b)
            || (0x3A..=0x40).contains(&b)
            || (0x5B..=0x60).contains(&b)
            || (0x7B..=0x7E).contains(&b)
        {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn attribute_value(rule: &Attr, raw: &AttrRaw) -> Option<Value> {
    match rule.kind {
        AttrKind::Raw => match raw {
            AttrRaw::Str(s) => Some(Value::String(s.clone())),
            AttrRaw::Bool(b) => Some(Value::Bool(*b)),
        },
        AttrKind::Bool => match raw {
            AttrRaw::Bool(b) => Some(Value::Bool(*b)),
            AttrRaw::Str(s) if s == "true" => Some(Value::Bool(true)),
            AttrRaw::Str(s) if s == "false" => Some(Value::Bool(false)),
            _ => None,
        },
        _ => {
            let AttrRaw::Str(s) = raw else {
                return None;
            };
            match rule.kind {
                AttrKind::Text => Some(Value::String(s.clone())),
                AttrKind::Enum => {
                    if rule.values.contains(&s.as_str()) {
                        Some(Value::String(s.clone()))
                    } else {
                        None
                    }
                }
                AttrKind::Int => {
                    if s.is_empty() || s.len() > 7 || !s.bytes().all(|b| b.is_ascii_digit()) {
                        return None;
                    }
                    let number: i64 = s.parse().ok()?;
                    if number >= rule.low && number <= rule.high {
                        Some(json!(number))
                    } else {
                        None
                    }
                }
                AttrKind::Number => {
                    if !number_re().is_match(s) {
                        return None;
                    }
                    parse_json_number(s)
                }
                AttrKind::Raw | AttrKind::Bool => unreachable!(),
            }
        }
    }
}

pub fn parse_json_number(s: &str) -> Option<Value> {
    let parsed: f64 = s.parse().ok()?;
    if !parsed.is_finite() {
        return None;
    }
    if parsed.fract() == 0.0 && parsed >= (i64::MIN as f64) && parsed <= (i64::MAX as f64) {
        Some(json!(parsed as i64))
    } else {
        serde_json::Number::from_f64(parsed).map(Value::Number)
    }
}

pub fn is_finite_number(value: &Value) -> bool {
    value.as_f64().is_some_and(f64::is_finite)
}

pub fn value_as_f64(value: &Value) -> Option<f64> {
    value.as_f64().filter(|f| f.is_finite())
}

pub fn is_binding_control(tag: &Tag) -> bool {
    CONTROL_TAGS.contains(&tag.name.as_str())
        && (tag.name != "segmented-control" || tag.attrs.contains_key("bind"))
}

pub fn tag_attributes_ok(tag: &Tag) -> bool {
    if !tag.problems.is_empty() {
        return false;
    }
    let Some(spec) = tag_attrs().get(tag.name.as_str()) else {
        return tag.attrs.is_empty();
    };
    tag.attrs
        .iter()
        .all(|(attr, raw)| spec.get(attr.as_str()).is_some_and(|rule| attribute_value(rule, raw).is_some()))
}

pub fn control_starts(node: &Element) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut pending: Vec<&Element> = vec![node];
    while let Some(el) = pending.pop() {
        if is_binding_control(&el.tag) {
            starts.push(el.tag.start);
        }
        for child in &el.children {
            if let AstNode::Element(child_el) = child {
                pending.push(child_el);
            }
        }
    }
    starts
}

pub fn data_segments(path: &str) -> Option<Vec<String>> {
    if !path.starts_with(DATA_PREFIX) || path.chars().count() > MAX_PATH_LENGTH {
        return None;
    }
    let mut segments = Vec::new();
    for part in path[DATA_PREFIX.len()..].split('/') {
        if part.is_empty() || has_invalid_tilde_escape(part) {
            return None;
        }
        segments.push(part.replace("~1", "/").replace("~0", "~"));
    }
    Some(segments)
}

fn has_invalid_tilde_escape(part: &str) -> bool {
    let bytes = part.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'~'
            && !matches!(bytes.get(i + 1), Some(b'0' | b'1'))
        {
            return true;
        }
    }
    false
}

pub fn can_declare(data: &Value, segments: &[String]) -> bool {
    let mut current = data;
    for (index, segment) in segments.iter().enumerate() {
        match current {
            Value::Object(map) => match map.get(segment) {
                None => return true,
                Some(next) => current = next,
            },
            Value::Array(items)
                if !segment.is_empty()
                    && segment.bytes().all(|b| b.is_ascii_digit())
                    && index + 1 < segments.len() =>
            {
                if let Ok(i) = segment.parse::<usize>()
                    && i < items.len()
                {
                    current = &items[i];
                } else {
                    return false;
                }
            }
            _ => return false,
        }
    }
    false
}

pub fn put_missing(document: &mut Map<String, Value>, segments: &[String], value: &Value) {
    if segments.is_empty() {
        return;
    }
    if segments.len() == 1 {
        document
            .entry(segments[0].clone())
            .or_insert_with(|| value.clone());
        return;
    }
    let entry = document
        .entry(segments[0].clone())
        .or_insert_with(|| Value::Object(Map::new()));
    put_missing_value(entry, &segments[1..], value);
}

fn put_missing_value(current: &mut Value, segments: &[String], value: &Value) {
    if segments.is_empty() {
        return;
    }
    if segments.len() == 1 {
        if let Value::Object(map) = current {
            map.entry(segments[0].clone())
                .or_insert_with(|| value.clone());
        }
        return;
    }
    let seg = &segments[0];
    match current {
        Value::Object(map) => {
            let next = map
                .entry(seg.clone())
                .or_insert_with(|| Value::Object(Map::new()));
            put_missing_value(next, &segments[1..], value);
        }
        Value::Array(items)
            if !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()) =>
        {
            if let Ok(i) = seg.parse::<usize>()
                && i < items.len()
            {
                put_missing_value(&mut items[i], &segments[1..], value);
            }
        }
        _ => {}
    }
}

pub fn set_existing_pointer(root: &mut Map<String, Value>, segments: &[String], value: Value) {
    if segments.is_empty() {
        return;
    }
    if segments.len() == 1 {
        if root.contains_key(&segments[0]) {
            root.insert(segments[0].clone(), value);
        }
        return;
    }
    if let Some(next) = root.get_mut(&segments[0]) {
        set_existing_value(next, &segments[1..], value);
    }
}

fn set_existing_value(current: &mut Value, segments: &[String], value: Value) {
    if segments.is_empty() {
        return;
    }
    let seg = &segments[0];
    if segments.len() == 1 {
        match current {
            Value::Object(map) => {
                if map.contains_key(seg) {
                    map.insert(seg.clone(), value);
                }
            }
            Value::Array(items)
                if !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()) =>
            {
                if let Ok(i) = seg.parse::<usize>()
                    && i < items.len()
                {
                    items[i] = value;
                }
            }
            _ => {}
        }
        return;
    }
    match current {
        Value::Object(map) => {
            if let Some(next) = map.get_mut(seg) {
                set_existing_value(next, &segments[1..], value);
            }
        }
        Value::Array(items)
            if !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()) =>
        {
            if let Ok(i) = seg.parse::<usize>()
                && i < items.len()
            {
                set_existing_value(&mut items[i], &segments[1..], value);
            }
        }
        _ => {}
    }
}

pub fn control_default(tag: &Tag) -> Value {
    if tag.name == "checkbox" {
        return Value::Bool(false);
    }
    if tag.name == "slider" {
        if let Some(AttrRaw::Str(low)) = tag.attrs.get("min")
            && number_re().is_match(low)
            && let Some(n) = parse_json_number(low)
        {
            return n;
        }
        return json!(0);
    }
    Value::String(String::new())
}

fn value_kind(val: &Value) -> &'static str {
    if val.is_boolean() {
        "boolean"
    } else if is_finite_number(val) {
        "number"
    } else {
        "string"
    }
}

pub fn overlaps_any<'a>(path: &str, paths: impl IntoIterator<Item = &'a str>) -> bool {
    let prefix = format!("{path}/");
    paths
        .into_iter()
        .any(|other| path.starts_with(&format!("{other}/")) || other.starts_with(&prefix))
}

pub fn declared_paths(items: &[&Tag], data: &Value) -> (IndexMap<String, Value>, HashSet<usize>) {
    let mut declared: IndexMap<String, Value> = IndexMap::new();
    let mut conflicts: HashSet<usize> = HashSet::new();
    for tag in items {
        if tag.kind == TagKind::Close || !is_binding_control(tag) {
            continue;
        }
        let Some(AttrRaw::Str(path)) = tag.attrs.get("bind") else {
            continue;
        };
        let Some(segments) = data_segments(path) else {
            continue;
        };
        if resolve_pointer_ref(data, &path[DATA_PREFIX.len() - 1..]).is_some() {
            continue;
        }
        if let Some(existing) = declared.get(path) {
            if value_kind(existing) != value_kind(&control_default(tag)) {
                conflicts.insert(tag.start);
            }
        } else if !can_declare(data, &segments)
            || overlaps_any(path, declared.keys().map(String::as_str))
        {
            conflicts.insert(tag.start);
        } else {
            declared.insert(path.clone(), control_default(tag));
        }
    }
    (declared, conflicts)
}

pub fn declared_paths_from_scan(
    items: &[ScanItem],
    data: &Value,
) -> (IndexMap<String, Value>, HashSet<usize>) {
    let tags: Vec<&Tag> = items
        .iter()
        .filter_map(|item| match item {
            ScanItem::Tag(t) => Some(t),
            ScanItem::Text(_) => None,
        })
        .collect();
    declared_paths(&tags, data)
}

pub fn call_action(name: &str, args: Value) -> Value {
    json!({
        "functionCall": {
            "call": name,
            "args": args,
        }
    })
}

pub fn event_metadata(action: &AnswerAction) -> Value {
    json!({
        "handler": "host",
        "risk": action.risk,
        "loadingBehavior": action.loading_behavior,
        "invokesModel": action.invokes_model,
    })
}

pub fn diagnostic_reason(code: &str) -> String {
    match code {
        "unknown_tag" => "is not an LP-MDX tag; its text is shown instead".to_string(),
        "invalid_attribute" => "has an attribute that is not supported here or a value outside its tokens; its text is shown instead".to_string(),
        "expression_attribute" => "uses a {…} expression, which LP-MDX never runs; its text is shown instead".to_string(),
        "ignored_attribute" => "has an attribute the renderers do not draw yet; it was ignored".to_string(),
        "unclosed_tag" => "is never closed; the tag is dropped and its content kept".to_string(),
        "misnested_tag" => "is still open when its parent closes; the tag is dropped and its content kept".to_string(),
        "stray_close_tag" => "closes a tag that is not open; it was dropped".to_string(),
        "truncated_tag" => "is cut off before it ends; it was dropped".to_string(),
        "misplaced_tag" => "is not allowed in this place; its text is shown instead".to_string(),
        "undeclared_action" => "names an action the request does not declare; its text is shown instead".to_string(),
        "invalid_payload" => "has a payload its action's payload_schema refuses; its text is shown instead".to_string(),
        "unsafe_image" => "needs an HTTP, HTTPS, or image data URL; its alt text is shown instead".to_string(),
        "image_source_not_allowed" => "refers to an image data path that did not resolve to a string; its alt text is shown instead".to_string(),
        "too_large" => "holds more than its component can; its text is shown instead".to_string(),
        "invalid_table_span" => "has a cell whose rowSpan or colSpan overlaps another cell or runs past its header, section or footer; its text is shown instead".to_string(),
        "unsupported_syntax" => "is an import or export, which LP-MDX does not run; it is shown as text".to_string(),
        "invalid_path" => "names a data path that is not a JSON Pointer below /data/; its text is shown instead".to_string(),
        "undeclared_path" => "names a data path that neither the request's data nor a control in the answer declares; its text is shown instead".to_string(),
        "unsafe_link" => "needs a valid absolute link target; its text is shown instead".to_string(),
        "tap_not_allowed" => "can be tapped only as a repeated list row, which an answer does not have; its text is shown instead".to_string(),
        "invalid_chart_data" => "points at chart data its component cannot draw; its text is shown instead".to_string(),
        "export_not_allowed" => "offers a data path for download that the request's exports do not list; its text is shown instead".to_string(),
        "invalid_download_data" => "points at data that cannot be saved as a CSV or JSON file; its text is shown instead".to_string(),
        "invalid_map_data" => "points at map place data its component cannot draw; its text is shown instead".to_string(),
        "invalid_file_list_data" => "points at file-list data its component cannot draw; its text is shown instead".to_string(),
        "invalid_follow_up" => "needs a nonempty query and plain text; its text is shown without an action".to_string(),
        "follow_up_limit" => format!("is past the limit of {MAX_FOLLOW_UPS} suggestions; its label is shown without an action"),
        "invalid_video_data" => "points at missing or invalid video metadata".to_string(),
        "conflicting_path" => "binds a data path that overlaps a path bound earlier in the answer or runs through a value in data that is not an object; its text is shown instead".to_string(),
        "script_invalid" => "holds a program or drawing the Aegis checker refuses; its fallback text is shown instead".to_string(),
        "script_timeout" => "was not checked in time; its fallback text is shown instead".to_string(),
        "script_unavailable" => "could not be checked because the Aegis checker is not available; its fallback text is shown instead".to_string(),
        "script_limit" => "is over a script-block limit; its fallback text is shown instead".to_string(),
        "unknown_source" => "names a source id the request does not provide; that id is dropped".to_string(),
        "unknown_entity" => "names an entity id the request does not provide; its fallback text is shown instead".to_string(),
        _ => "could not be drawn; its text is shown instead".to_string(),
    }
}

pub fn format_diagnostic(text: &str, note: &Note) -> Value {
    let prefix = &text[..note.offset.min(text.len())];
    let line = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
    let line_start = prefix.rfind('\n').map(|p| p + 1).unwrap_or(0);
    let column = prefix[line_start..].chars().count() + 1;
    let name: String = note.name.chars().take(40).collect();
    let subject = if note.code == "unsupported_syntax" {
        "statement".to_string()
    } else if note.code == "stray_close_tag" {
        format!("</{name}>")
    } else {
        format!("<{name}>")
    };
    let mut reason = diagnostic_reason(&note.code);
    if note.code == "unclosed_tag" && RAW_TAGS.contains(&note.name.as_str()) {
        reason = "is never closed, so nothing of it is run; its fallback text is shown instead"
            .to_string();
    }
    if note.name == "follow-up"
        && matches!(
            note.code.as_str(),
            "invalid_attribute"
                | "expression_attribute"
                | "unclosed_tag"
                | "misnested_tag"
                | "misplaced_tag"
        )
    {
        let head = reason.split(';').next().unwrap_or(&reason);
        reason = format!("{head}; its label is shown without an action");
    }
    let detail = if note.detail.is_empty() {
        String::new()
    } else {
        let capped: String = note.detail.chars().take(80).collect();
        format!(" ({capped})")
    };
    json!({
        "code": note.code,
        "path": "/answer",
        "message": format!("line {line}, column {column}: {subject} {reason}{detail}"),
    })
}
