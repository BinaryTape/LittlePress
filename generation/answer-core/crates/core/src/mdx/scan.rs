//! LP-MDX tag scanner and tag-nesting tree builder.
//!
//! Mirrors lines 450–980 of `generation/src/littlepress_generation/answer/mdx.py`.
//! All offsets (`start`, `end`, `partial`, `esm`) are UTF-8 byte offsets into `text`.

use std::collections::HashSet;
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;

use crate::registry::{BLOCK_TAGS, INLINE_TAGS};

pub const MAX_TAG_LENGTH: usize = 4000;
/// Maximum depth of nested LP-MDX elements kept as elements; deeper open tags become text.
pub const MAX_NESTING_DEPTH: usize = 64;
pub const WRITING_BLOCK: &str = "writing-block";
pub const RAW_TAGS: &[&str] = &["script-block", "svg"];
pub const PHRASE_TAGS: &[&str] = &[
    "badge",
    "icon",
    "button",
    "download",
    "image",
    "table-cell",
    "popover-trigger",
    "option",
    "radio",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TagKind {
    Open,
    Close,
    #[serde(rename = "self")]
    SelfClosing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum AttrRaw {
    Str(String),
    Bool(bool),
}

impl AttrRaw {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Str(s) => Some(s.as_str()),
            Self::Bool(_) => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextSpan {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Tag {
    pub kind: TagKind,
    pub name: String,
    pub start: usize,
    pub end: usize,
    pub attrs: IndexMap<String, AttrRaw>,
    pub problems: Vec<(String, String)>,
    pub line_start: bool,
}

impl Tag {
    pub fn new(kind: TagKind, name: String, start: usize, end: usize) -> Self {
        Self {
            kind,
            name,
            start,
            end,
            attrs: IndexMap::new(),
            problems: Vec::new(),
            line_start: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type")]
pub enum ScanItem {
    #[serde(rename = "text")]
    Text(TextSpan),
    #[serde(rename = "tag")]
    Tag(Tag),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Scan {
    pub items: Vec<ScanItem>,
    pub partial: Option<usize>,
    pub esm: Vec<usize>,
    pub raw_unclosed: Option<Tag>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseStatus {
    Ok,
    Partial,
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Element {
    pub tag: Tag,
    pub children: Vec<AstNode>,
    pub close: Option<Tag>,
    pub broken: Option<String>,
    pub lost_submit: bool,
}

impl Element {
    pub fn new(tag: Tag) -> Self {
        Self {
            tag,
            children: Vec::new(),
            close: None,
            broken: None,
            lost_submit: false,
        }
    }

    pub fn name(&self) -> &str {
        &self.tag.name
    }

    pub fn is_block(&self) -> bool {
        self.tag.line_start && !INLINE_TAGS.contains(&self.name())
    }

    pub fn phrasing(&self) -> bool {
        let n = self.name();
        INLINE_TAGS.contains(&n) || (!self.tag.line_start && !BLOCK_TAGS.contains(&n))
    }

    pub fn separate(&self) -> bool {
        let n = self.name();
        self.is_block() || (BLOCK_TAGS.contains(&n) && !PHRASE_TAGS.contains(&n))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AstNode {
    Text(TextSpan),
    Element(Element),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tree {
    pub nodes: Vec<AstNode>,
    pub open_at_end: Vec<Element>,
    pub stray: Vec<Tag>,
}

/// Python's `str.isspace()` / `\s`: Unicode `White_Space` plus the C0 separators U+001C–U+001F.
/// `char::is_whitespace` alone excludes the latter, which changed `line_start` decisions.
pub fn is_py_space(ch: char) -> bool {
    ch.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&ch)
}

/// Python's `str.split()`: words separated by any run of `is_py_space` characters.
/// `str::split_whitespace` would keep U+001C..U+001F inside words.
pub fn py_split_whitespace(s: &str) -> impl Iterator<Item = &str> {
    s.split(is_py_space).filter(|word| !word.is_empty())
}

fn is_ascii_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

fn skip_space(text: &str, mut index: usize) -> usize {
    let bytes = text.as_bytes();
    while index < bytes.len() && is_ascii_space(bytes[index]) {
        index += 1;
    }
    index
}

fn blank_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\n[ \t]*\n").unwrap())
}

pub fn name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z0-9-]*").unwrap())
}

fn attr_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z_:][A-Za-z0-9_:.-]*").unwrap())
}

fn unquoted_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"^[^\s"'=<>`/{}]+"#).unwrap())
}

fn fence_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[ \t]*(`{3,}|~{3,})").unwrap())
}

fn esm_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:import|export)[ \t]").unwrap())
}

fn script_close_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"</script-block[ \t\r\n]*>").unwrap())
}

fn xml_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z_:][A-Za-z0-9_:.-]*").unwrap())
}

fn close_end_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[ \t\r\n]*>").unwrap())
}

fn skip_expression(text: &str, index: usize) -> (ParseStatus, usize) {
    let mut depth: usize = 0;
    let mut quote: Option<char> = None;
    let mut position = index;
    let mut chars_seen: usize = 0;

    while position < text.len() {
        let ch = text[position..].chars().next().unwrap();
        if chars_seen > MAX_TAG_LENGTH {
            return (ParseStatus::Invalid, position);
        }
        if let Some(q) = quote {
            if ch == '\\' {
                position += 1;
                chars_seen += 1;
                if position < text.len() {
                    let esc = text[position..].chars().next().unwrap();
                    position += esc.len_utf8();
                    chars_seen += 1;
                }
                continue;
            } else if ch == q {
                quote = None;
            }
        } else if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
        } else if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return (ParseStatus::Ok, position + 1);
            }
        } else if ch == '\n'
            && blank_line_re()
                .find(&text[position..])
                .is_some_and(|m| m.start() == 0)
        {
            return (ParseStatus::Invalid, position);
        }
        position += ch.len_utf8();
        chars_seen += 1;
    }
    (ParseStatus::Partial, position)
}

/// Read the tag at `text[start..]` starting with `<`.
pub fn parse_tag(text: &str, start: usize) -> (ParseStatus, Option<Tag>) {
    let bytes = text.as_bytes();
    let length = bytes.len();
    let mut position = start + 1;
    let closing = position < length && bytes[position] == b'/';
    if closing {
        position += 1;
    }
    if position >= length {
        return (ParseStatus::Partial, None);
    }
    let Some(name_match) = name_re().find(&text[position..]) else {
        return (ParseStatus::Invalid, None);
    };
    let name = name_match.as_str().to_string();
    position += name_match.end();
    if position >= length {
        return (ParseStatus::Partial, None);
    }
    if closing {
        position = skip_space(text, position);
        if position >= length {
            return (ParseStatus::Partial, None);
        }
        if bytes[position] != b'>' {
            return (ParseStatus::Invalid, None);
        }
        return (
            ParseStatus::Ok,
            Some(Tag::new(TagKind::Close, name, start, position + 1)),
        );
    }

    let mut tag = Tag::new(TagKind::Open, name, start, start);
    loop {
        let spaced = position;
        position = skip_space(text, position);
        if text[start..position].chars().count() > MAX_TAG_LENGTH
            || blank_line_re().is_match(&text[spaced..position])
        {
            return (ParseStatus::Invalid, None);
        }
        if position >= length {
            return (ParseStatus::Partial, None);
        }
        let ch = bytes[position];
        if ch == b'>' {
            tag.end = position + 1;
            return (ParseStatus::Ok, Some(tag));
        }
        if ch == b'/' {
            if position + 1 >= length {
                return (ParseStatus::Partial, None);
            }
            if bytes[position + 1] != b'>' {
                return (ParseStatus::Invalid, None);
            }
            tag.kind = TagKind::SelfClosing;
            tag.end = position + 2;
            return (ParseStatus::Ok, Some(tag));
        }
        if position == spaced {
            return (ParseStatus::Invalid, None);
        }
        if ch == b'{' {
            let (status, next_pos) = skip_expression(text, position);
            position = next_pos;
            if status != ParseStatus::Ok {
                return (status, None);
            }
            tag.problems
                .push(("expression_attribute".to_string(), "{…}".to_string()));
            continue;
        }
        let Some(attr_match) = attr_name_re().find(&text[position..]) else {
            return (ParseStatus::Invalid, None);
        };
        let attr = attr_match.as_str().to_string();
        position += attr_match.end();
        let after = position;
        position = skip_space(text, position);
        if position >= length {
            return (ParseStatus::Partial, None);
        }
        let value = if bytes[position] != b'=' {
            position = after;
            AttrRaw::Bool(true)
        } else {
            position = skip_space(text, position + 1);
            if position >= length {
                return (ParseStatus::Partial, None);
            }
            let quote = bytes[position];
            if quote == b'"' || quote == b'\'' {
                let limit_byte = nth_char_offset_from(text, start, MAX_TAG_LENGTH);
                let search_end = limit_byte.min(length);
                let val_start = position + 1;
                let close = if val_start <= search_end {
                    text[val_start..search_end]
                        .find(quote as char)
                        .map(|rel| val_start + rel)
                } else {
                    None
                };
                let Some(close) = close else {
                    if text[start..].chars().count() <= MAX_TAG_LENGTH
                        && !blank_line_re().is_match(&text[position..])
                    {
                        return (ParseStatus::Partial, None);
                    }
                    return (ParseStatus::Invalid, None);
                };
                let val_str = &text[val_start..close];
                if blank_line_re().is_match(val_str)
                    || text[start..close].chars().count() > MAX_TAG_LENGTH
                {
                    return (ParseStatus::Invalid, None);
                }
                position = close + 1;
                AttrRaw::Str(val_str.to_string())
            } else if quote == b'{' {
                let (status, next_pos) = skip_expression(text, position);
                position = next_pos;
                if status != ParseStatus::Ok {
                    return (status, None);
                }
                tag.problems
                    .push(("expression_attribute".to_string(), attr.clone()));
                AttrRaw::Str(String::new())
            } else {
                let Some(unquoted) = unquoted_re().find(&text[position..]) else {
                    return (ParseStatus::Invalid, None);
                };
                tag.problems
                    .push(("invalid_attribute".to_string(), attr.clone()));
                let val = unquoted.as_str().to_string();
                position += unquoted.end();
                AttrRaw::Str(val)
            }
        };
        if tag.attrs.contains_key(&attr) {
            tag.problems
                .push(("invalid_attribute".to_string(), attr.clone()));
        }
        tag.attrs.insert(attr, value);
    }
}

fn nth_char_offset_from(text: &str, start: usize, n: usize) -> usize {
    text[start..]
        .char_indices()
        .nth(n)
        .map(|(rel, _)| start + rel)
        .unwrap_or(text.len())
}

/// Split `text` into plain text and tags, skipping code fences, inline code, and escapes.
pub fn scan(text: &str, final_frame: bool) -> Scan {
    let mut items: Vec<ScanItem> = Vec::new();
    let mut esm: Vec<usize> = Vec::new();
    let bytes = text.as_bytes();
    let length = bytes.len();
    let mut index: usize = 0;
    let mut text_start: usize = 0;
    let mut partial: Option<usize> = None;
    let mut raw_unclosed: Option<Tag> = None;
    let mut writing: Option<Tag> = None;
    let mut spans = CodeSpans::new(text);

    while index < length {
        if index == 0 || bytes[index - 1] == b'\n' {
            if let Some(cap) = fence_re().captures(&text[index..]) {
                let full = cap.get(0).unwrap();
                let marker = cap.get(1).unwrap().as_str();
                let after_marker = index + full.end();
                let line_end = text[after_marker..]
                    .find('\n')
                    .map(|rel| after_marker + rel);
                let info = &text[after_marker..line_end.unwrap_or(length)];
                if !(marker.starts_with('`') && info.contains('`')) {
                    index = fence_end(text, line_end, marker);
                    continue;
                }
            }
            if writing.is_none() && esm_re().is_match(&text[index..]) {
                esm.push(index);
            }
        }

        let b = bytes[index];
        if b == b'\\' {
            index += 1;
            if index < length {
                let next_ch = text[index..].chars().next().unwrap();
                index += next_ch.len_utf8();
            }
        } else if b == b'`' {
            index = spans.end(index);
        } else if b == b'<'
            && (index + 1 >= length
                || bytes[index + 1] == b'/'
                || bytes[index + 1].is_ascii_alphabetic())
        {
            if writing.is_some() && !text[index..].starts_with("</writing-block") {
                index += 1;
                continue;
            }
            let (status, maybe_tag) = parse_tag(text, index);
            if writing.is_some()
                && !maybe_tag
                    .as_ref()
                    .is_some_and(|t| t.name == WRITING_BLOCK && t.kind == TagKind::Close)
            {
                index += 1;
                continue;
            }
            if status == ParseStatus::Ok
                && let Some(mut tag) = maybe_tag
            {
                let mut raw = if tag.kind == TagKind::Open && RAW_TAGS.contains(&tag.name.as_str())
                {
                    raw_end(text, &tag, false)
                } else {
                    RawEnd::NotRaw
                };
                if matches!(raw, RawEnd::Partial) && final_frame && tag.name == "svg" {
                    raw = raw_end(text, &tag, true);
                }
                if matches!(raw, RawEnd::Partial) {
                    partial = Some(index);
                    raw_unclosed = Some(tag);
                    break;
                }
                if text_start < index {
                    items.push(ScanItem::Text(TextSpan {
                        start: text_start,
                        end: index,
                    }));
                }
                // Walk back only over the whitespace run before the tag. `rfind('\n')` plus
                // `trim()` over the whole line prefix is quadratic on a long single line with
                // many tags.
                tag.line_start = text[..index]
                    .chars()
                    .rev()
                    .take_while(|ch| *ch != '\n')
                    .all(is_py_space);
                let tag_end = tag.end;
                let is_writing = tag.name == WRITING_BLOCK;
                let tag_kind = tag.kind;
                let tag_clone_for_writing = if is_writing && tag_kind == TagKind::Open {
                    Some(tag.clone())
                } else {
                    None
                };
                items.push(ScanItem::Tag(tag));
                index = tag_end;
                text_start = tag_end;
                if is_writing {
                    writing = tag_clone_for_writing;
                }
                if let RawEnd::Close(close_tag) = raw {
                    if tag_end < close_tag.start {
                        items.push(ScanItem::Text(TextSpan {
                            start: tag_end,
                            end: close_tag.start,
                        }));
                    }
                    let close_end = close_tag.end;
                    items.push(ScanItem::Tag(close_tag));
                    index = close_end;
                    text_start = close_end;
                }
            } else if status == ParseStatus::Partial {
                partial = Some(index);
                break;
            } else {
                index += 1;
            }
        } else {
            let ch = text[index..].chars().next().unwrap();
            index += ch.len_utf8();
        }
    }

    if let Some(w) = writing
        && !final_frame
    {
        items.pop();
        partial = Some(w.start);
    }
    let end = partial.unwrap_or(length);
    if text_start < end {
        items.push(ScanItem::Text(TextSpan {
            start: text_start,
            end,
        }));
    }
    Scan {
        items,
        partial,
        esm,
        raw_unclosed,
    }
}

enum RawEnd {
    NotRaw,
    Partial,
    Close(Tag),
}

fn raw_end(text: &str, tag: &Tag, recover: bool) -> RawEnd {
    if tag.name == "script-block" {
        return match script_close_re().find(&text[tag.end..]) {
            None => RawEnd::Partial,
            Some(m) => RawEnd::Close(Tag::new(
                TagKind::Close,
                tag.name.clone(),
                tag.end + m.start(),
                tag.end + m.end(),
            )),
        };
    }

    let mut depth: usize = 1;
    let mut position = tag.end;
    let bytes = text.as_bytes();
    loop {
        let Some(rel) = text[position..].find('<') else {
            return RawEnd::Partial;
        };
        let start = position + rel;
        if text[start..].starts_with("<!--") {
            let Some(end_rel) = text[start + 4..].find("-->") else {
                return RawEnd::Partial;
            };
            position = start + 4 + end_rel + 3;
        } else if text[start..].starts_with("<![CDATA[") {
            let Some(end_rel) = text[start + 9..].find("]]>") else {
                return RawEnd::Partial;
            };
            position = start + 9 + end_rel + 3;
        } else if text[start..].starts_with("<!") || text[start..].starts_with("<?") {
            let Some(end) = markup_end(text, start + 2, recover) else {
                return RawEnd::Partial;
            };
            position = end;
        } else if text[start..].starts_with("</") {
            let Some(name_m) = xml_name_re().find(&text[start + 2..]) else {
                position = start + 2;
                continue;
            };
            let after_name = start + 2 + name_m.end();
            let Some(close_m) = close_end_re().find(&text[after_name..]) else {
                if text[after_name..].trim().is_empty() {
                    return RawEnd::Partial;
                }
                position = after_name;
                continue;
            };
            let close_end = after_name + close_m.end();
            if name_m.as_str() == "svg" {
                depth -= 1;
                if depth == 0 {
                    return RawEnd::Close(Tag::new(
                        TagKind::Close,
                        tag.name.clone(),
                        start,
                        close_end,
                    ));
                }
            }
            position = close_end;
        } else {
            let Some(name_m) = xml_name_re().find(&text[start + 1..]) else {
                position = start + 1;
                continue;
            };
            let after_name = start + 1 + name_m.end();
            let Some(end) = markup_end(text, after_name, recover) else {
                return RawEnd::Partial;
            };
            if name_m.as_str() == "svg"
                && end >= 2
                && bytes[end - 1] == b'>'
                && bytes[end - 2] != b'/'
            {
                depth += 1;
            }
            position = end;
        }
    }
}

fn markup_end(text: &str, mut position: usize, recover: bool) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut quote: Option<u8> = None;
    while position < bytes.len() {
        let b = bytes[position];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            } else if recover && b == b'<' {
                return Some(position);
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(position + 1);
        }
        position += 1;
    }
    None
}

fn fence_end(text: &str, line_end: Option<usize>, marker: &str) -> usize {
    let Some(le) = line_end else {
        return text.len();
    };
    let marker_byte = marker.as_bytes()[0];
    let min_len = marker.len();
    let bytes = text.as_bytes();
    let mut position = le + 1;
    while position < bytes.len() {
        let mut p = position;
        while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
            p += 1;
        }
        let run_start = p;
        while p < bytes.len() && bytes[p] == marker_byte {
            p += 1;
        }
        if p - run_start >= min_len {
            while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
                p += 1;
            }
            if p == bytes.len() {
                return p;
            }
            if bytes[p] == b'\n' {
                return p + 1;
            }
        }
        match text[position..].find('\n') {
            Some(rel) => position += rel + 1,
            None => return text.len(),
        }
    }
    text.len()
}

struct CodeSpans<'a> {
    text: &'a str,
    blanks: Vec<usize>,
    failed: std::collections::HashMap<usize, usize>,
}

impl<'a> CodeSpans<'a> {
    fn new(text: &'a str) -> Self {
        let blanks = blank_line_re().find_iter(text).map(|m| m.start()).collect();
        Self {
            text,
            blanks,
            failed: std::collections::HashMap::new(),
        }
    }

    fn end(&mut self, start: usize) -> usize {
        let bytes = self.text.as_bytes();
        let mut run_end = start;
        while run_end < bytes.len() && bytes[run_end] == b'`' {
            run_end += 1;
        }
        let size = run_end - start;
        let idx = self.blanks.partition_point(|&b| b < run_end);
        let limit = self.blanks.get(idx).copied().unwrap_or(bytes.len());
        if self.failed.get(&size).copied() == Some(limit) {
            return run_end;
        }
        let mut position = run_end;
        loop {
            let Some(rel) = self.text[position..limit].find('`') else {
                self.failed.insert(size, limit);
                return run_end;
            };
            let found = position + rel;
            let mut end = found;
            while end < limit && bytes[end] == b'`' {
                end += 1;
            }
            if end - found == size {
                return end;
            }
            position = end;
        }
    }
}

/// Nest scanned tags into a tree; an inline/phrasing tag never spans a blank line.
pub fn build_tree(text: &str, items: &[ScanItem]) -> Tree {
    let mut root: Vec<AstNode> = Vec::new();
    let mut stack: Vec<Element> = Vec::new();
    let mut stray: Vec<Tag> = Vec::new();
    // Open tags past `MAX_NESTING_DEPTH`: kept as childless, dropped elements so the
    // compiler reports `unclosed_tag` and keeps the content, as the Python original did for
    // tags it could not close.
    let mut over_limit: Vec<Element> = Vec::new();

    fn push_node(root: &mut Vec<AstNode>, stack: &mut [Element], node: AstNode) {
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        } else {
            root.push(node);
        }
    }

    fn pop_into_parent(root: &mut Vec<AstNode>, stack: &mut Vec<Element>, el: Element) {
        push_node(root, stack, AstNode::Element(el));
    }

    for item in items {
        match item {
            ScanItem::Text(span) => {
                let mut start = span.start;
                while stack.last().is_some_and(Element::phrasing) {
                    let Some(blank) = blank_line_re().find(&text[start..span.end]) else {
                        break;
                    };
                    let blank_start = start + blank.start();
                    if start < blank_start {
                        push_node(
                            &mut root,
                            &mut stack,
                            AstNode::Text(TextSpan {
                                start,
                                end: blank_start,
                            }),
                        );
                    }
                    while stack.last().is_some_and(Element::phrasing) {
                        let mut el = stack.pop().unwrap();
                        el.broken = Some("unclosed_tag".to_string());
                        pop_into_parent(&mut root, &mut stack, el);
                    }
                    start = blank_start;
                }
                if start < span.end {
                    push_node(
                        &mut root,
                        &mut stack,
                        AstNode::Text(TextSpan {
                            start,
                            end: span.end,
                        }),
                    );
                }
            }
            ScanItem::Tag(tag) => match tag.kind {
                TagKind::Open => {
                    if stack.len() >= MAX_NESTING_DEPTH {
                        // Bound element nesting: the compiler (`element` → `draw` → ...) and
                        // the AST `Drop` are recursive, and ~1000 nested tags overflow a 1 MiB
                        // WASM stack. A deeper open tag is dropped and its content kept.
                        let mut el = Element::new(tag.clone());
                        el.broken = Some("unclosed_tag".to_string());
                        over_limit.push(el.clone());
                        push_node(&mut root, &mut stack, AstNode::Element(el));
                        continue;
                    }
                    stack.push(Element::new(tag.clone()));
                }
                TagKind::SelfClosing => {
                    let mut el = Element::new(tag.clone());
                    el.close = Some(tag.clone());
                    push_node(&mut root, &mut stack, AstNode::Element(el));
                }
                TagKind::Close => {
                    let match_idx = stack.iter().rposition(|el| el.name() == tag.name);
                    let Some(idx) = match_idx else {
                        stray.push(tag.clone());
                        continue;
                    };
                    while stack.len() - 1 > idx {
                        let mut el = stack.pop().unwrap();
                        el.broken = Some("misnested_tag".to_string());
                        pop_into_parent(&mut root, &mut stack, el);
                    }
                    let mut matched = stack.pop().unwrap();
                    matched.close = Some(tag.clone());
                    pop_into_parent(&mut root, &mut stack, matched);
                }
            },
        }
    }

    // Elements still open at EOF (outermost first).
    let mut open_at_end: Vec<Element> = Vec::with_capacity(stack.len());
    // Mark all open elements as unclosed_tag, record copies outermost-first, and fold back into root.
    for el in &mut stack {
        el.broken = Some("unclosed_tag".to_string());
    }
    for el in &stack {
        open_at_end.push(el.clone());
    }
    while let Some(el) = stack.pop() {
        pop_into_parent(&mut root, &mut stack, el);
    }
    if !over_limit.is_empty() {
        open_at_end.extend(over_limit);
        open_at_end.sort_by_key(|el| el.tag.start);
    }

    Tree {
        nodes: root,
        open_at_end,
        stray,
    }
}

pub fn is_submit_element(node: &Element) -> bool {
    if node.name() != "button" {
        return false;
    }
    if node.tag.attrs.get("submit") == Some(&AttrRaw::Bool(true))
        || node.tag.attrs.get("submit") == Some(&AttrRaw::Str("true".to_string()))
    {
        return true;
    }
    node.tag.attrs.get("type") == Some(&AttrRaw::Str("submit".to_string()))
}

/// Replace every element that never closed in order with its own content.
pub fn splice(
    nodes: Vec<AstNode>,
    broken: &mut Vec<Element>,
    follow_ups: &HashSet<usize>,
    in_form: bool,
) -> (Vec<AstNode>, bool) {
    let mut out = Vec::new();
    let mut lost_submit = false;
    for node in nodes {
        match node {
            AstNode::Text(t) => out.push(AstNode::Text(t)),
            AstNode::Element(mut el) => {
                if el.name() == "follow-up" {
                    if el.broken.is_some() || !follow_ups.contains(&el.tag.start) {
                        if el.broken.is_none() {
                            el.broken = Some("misplaced_tag".to_string());
                        }
                        broken.push(el.clone());
                    }
                    out.push(AstNode::Element(el));
                    continue;
                }
                let is_form = el.name() == "form";
                let (spliced_children, child_lost_submit) =
                    splice(el.children, broken, follow_ups, is_form || in_form);
                el.children = spliced_children;
                if is_form {
                    el.lost_submit = el.lost_submit || child_lost_submit;
                } else if child_lost_submit {
                    lost_submit = true;
                }
                if el.broken.is_some() {
                    if in_form && is_submit_element(&el) {
                        lost_submit = true;
                    }
                    broken.push(el.clone());
                    out.extend(el.children);
                    continue;
                }
                out.push(AstNode::Element(el));
            }
        }
    }
    (out, lost_submit)
}
