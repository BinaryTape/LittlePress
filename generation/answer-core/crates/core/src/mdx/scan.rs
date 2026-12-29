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
    #[serde(skip)]
    pub open_fence: bool,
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

/// Return the byte offset of the first blank line (`\n[ \t]*\n`) in `s`, if any.
#[inline]
fn find_blank_line(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let rel = s[i..].find('\n')?;
        let nl = i + rel;
        let mut p = nl + 1;
        while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
            p += 1;
        }
        if p < bytes.len() && bytes[p] == b'\n' {
            return Some(nl);
        }
        i = p;
    }
    None
}

/// Return true if `s` contains a blank line (`\n[ \t]*\n`).
#[inline]
fn has_blank_line(s: &str) -> bool {
    find_blank_line(s).is_some()
}

/// Return true if `s` starts with `\n[ \t]*\n`.
#[inline]
fn starts_with_blank_line(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'\n') {
        return false;
    }
    let mut p = 1;
    while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
        p += 1;
    }
    p < bytes.len() && bytes[p] == b'\n'
}

/// Match `^[A-Za-z][A-Za-z0-9-]*` at the start of `bytes`, returning matched byte length.
#[inline]
fn scan_tag_name(bytes: &[u8]) -> Option<usize> {
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let mut i = 1;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-') {
        i += 1;
    }
    Some(i)
}

/// Match `^[A-Za-z_:][A-Za-z0-9_:.-]*` at the start of `bytes`, returning matched byte length.
#[inline]
fn scan_attr_name(bytes: &[u8]) -> Option<usize> {
    if bytes.is_empty()
        || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_' || bytes[0] == b':')
    {
        return None;
    }
    let mut i = 1;
    while i < bytes.len()
        && (bytes[i].is_ascii_alphanumeric()
            || matches!(bytes[i], b'_' | b':' | b'.' | b'-'))
    {
        i += 1;
    }
    Some(i)
}

/// Match `^[^\s"'=<>`/{}]+` at the start of `s`, returning matched byte length.
#[inline]
fn scan_unquoted_value(s: &str) -> Option<usize> {
    let mut end = 0;
    for (idx, ch) in s.char_indices() {
        if is_py_space(ch) || matches!(ch, '"' | '\'' | '=' | '<' | '>' | '`' | '/' | '{' | '}')
        {
            break;
        }
        end = idx + ch.len_utf8();
    }
    (end > 0).then_some(end)
}

/// Match `^[ \t]*(`{3,}|~{3,})` at `bytes[start..]`, returning `(marker_start, marker_end)`.
#[inline]
fn match_fence_start(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    let mut p = start;
    while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
        p += 1;
    }
    if p >= bytes.len() {
        return None;
    }
    let b = bytes[p];
    if b != b'`' && b != b'~' {
        return None;
    }
    let run_start = p;
    while p < bytes.len() && bytes[p] == b {
        p += 1;
    }
    if p - run_start >= 3 {
        Some((run_start, p))
    } else {
        None
    }
}

/// Match `^(?:import|export)[ \t]` at `bytes[start..]`.
#[inline]
fn is_esm_start(bytes: &[u8], start: usize) -> bool {
    let slice = &bytes[start..];
    slice.len() >= 7
        && (slice.starts_with(b"import") || slice.starts_with(b"export"))
        && matches!(slice[6], b' ' | b'\t')
}

pub fn name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z0-9-]*").unwrap())
}

fn script_close_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"</script-block[ \t\r\n]*>").unwrap())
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
        } else if ch == '\n' && starts_with_blank_line(&text[position..]) {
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
    let Some(name_len) = scan_tag_name(&bytes[position..]) else {
        return (ParseStatus::Invalid, None);
    };
    let name = text[position..position + name_len].to_string();
    position += name_len;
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
        if (position - start > MAX_TAG_LENGTH
            && text[start..position].chars().count() > MAX_TAG_LENGTH)
            || has_blank_line(&text[spaced..position])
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
        let Some(attr_len) = scan_attr_name(&bytes[position..]) else {
            return (ParseStatus::Invalid, None);
        };
        let attr = text[position..position + attr_len].to_string();
        position += attr_len;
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
                let val_start = position + 1;
                let close = text[val_start..]
                    .find(quote as char)
                    .map(|rel| val_start + rel);
                let Some(close) = close else {
                    if (length - start <= MAX_TAG_LENGTH
                        || text[start..].chars().count() <= MAX_TAG_LENGTH)
                        && !has_blank_line(&text[position..])
                    {
                        return (ParseStatus::Partial, None);
                    }
                    return (ParseStatus::Invalid, None);
                };
                if close - start > MAX_TAG_LENGTH
                    && text[start..close].chars().count() > MAX_TAG_LENGTH
                {
                    return (ParseStatus::Invalid, None);
                }
                let val_str = &text[val_start..close];
                if has_blank_line(val_str) {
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
                let Some(unquoted_len) = scan_unquoted_value(&text[position..]) else {
                    return (ParseStatus::Invalid, None);
                };
                tag.problems
                    .push(("invalid_attribute".to_string(), attr.clone()));
                let val = text[position..position + unquoted_len].to_string();
                position += unquoted_len;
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
    let mut open_fence = false;
    let mut spans = CodeSpans::new(text);

    while index < length {
        if index == 0 || bytes[index - 1] == b'\n' {
            if let Some((marker_start, after_marker)) = match_fence_start(bytes, index) {
                let marker = &text[marker_start..after_marker];
                let line_end = text[after_marker..]
                    .find('\n')
                    .map(|rel| after_marker + rel);
                let info = &text[after_marker..line_end.unwrap_or(length)];
                if !(marker.starts_with('`') && info.contains('`')) {
                    let (end, closed) = fence_end(text, line_end, marker);
                    if !closed {
                        open_fence = true;
                    }
                    index = end;
                    continue;
                }
            }
            if writing.is_none() && is_esm_start(bytes, index) {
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
        open_fence,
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
            let Some(name_len) = scan_attr_name(&bytes[start + 2..]) else {
                position = start + 2;
                continue;
            };
            let name_str = &text[start + 2..start + 2 + name_len];
            let after_name = start + 2 + name_len;
            let Some(close_m) = close_end_re().find(&text[after_name..]) else {
                if text[after_name..].trim().is_empty() {
                    return RawEnd::Partial;
                }
                position = after_name;
                continue;
            };
            let close_end = after_name + close_m.end();
            if name_str == "svg" {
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
            let Some(name_len) = scan_attr_name(&bytes[start + 1..]) else {
                position = start + 1;
                continue;
            };
            let name_str = &text[start + 1..start + 1 + name_len];
            let after_name = start + 1 + name_len;
            let Some(end) = markup_end(text, after_name, recover) else {
                return RawEnd::Partial;
            };
            if name_str == "svg"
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

fn fence_end(text: &str, line_end: Option<usize>, marker: &str) -> (usize, bool) {
    let Some(le) = line_end else {
        return (text.len(), false);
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
                return (p, true);
            }
            if bytes[p] == b'\n' {
                return (p + 1, true);
            }
        }
        match text[position..].find('\n') {
            Some(rel) => position += rel + 1,
            None => return (text.len(), false),
        }
    }
    (text.len(), false)
}

struct CodeSpans<'a> {
    text: &'a str,
    blanks: Option<Vec<usize>>,
    failed: std::collections::HashMap<usize, usize>,
}

impl<'a> CodeSpans<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            blanks: None,
            failed: std::collections::HashMap::new(),
        }
    }

    fn blanks(&mut self) -> &[usize] {
        self.blanks.get_or_insert_with(|| {
            let mut out = Vec::new();
            let mut pos = 0;
            while pos < self.text.len() {
                let Some(rel) = find_blank_line(&self.text[pos..]) else {
                    break;
                };
                let nl = pos + rel;
                out.push(nl);
                // Advance past the matched blank line (matching Regex::find_iter non-overlapping behavior).
                let bytes = self.text.as_bytes();
                let mut p = nl + 1;
                while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
                    p += 1;
                }
                pos = (p + 1).min(bytes.len());
            }
            out
        })
    }

    fn end(&mut self, start: usize) -> usize {
        let bytes = self.text.as_bytes();
        let mut run_end = start;
        while run_end < bytes.len() && bytes[run_end] == b'`' {
            run_end += 1;
        }
        let size = run_end - start;
        let limit = {
            let blanks = self.blanks();
            let idx = blanks.partition_point(|&b| b < run_end);
            blanks.get(idx).copied().unwrap_or(bytes.len())
        };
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
                    let Some(blank_rel) = find_blank_line(&text[start..span.end]) else {
                        break;
                    };
                    let blank_start = start + blank_rel;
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
