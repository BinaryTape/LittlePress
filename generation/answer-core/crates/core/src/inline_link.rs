//! Links and images, as markdown-it-py parses them.
//!
//! markdown-it 0.6.1's `full_link` raises `link_level` but never `level`, so its label scan
//! never meets `max_nesting` and `![![![…a](u)…](u)` builds an image tree as deep as the input
//! (2,000 levels overflow a 1 MiB stack). markdown-it-py bounds it: `skipToken` raises
//! `state.level` around every validation-mode rule call and, at `maxNesting`, skips to the end
//! of the range, remembering each skipped position in `state.cache`. An image tokenizes its
//! description in a fresh `StateInline` (level 0, empty cache), and a link tokenizes its text
//! one level deeper (`link_open`). This module ports `link.py`, `image.py` and
//! `parseLinkLabel` with that bookkeeping, and keeps the crate's `Link` and `Image` nodes,
//! destination and title parsers and reference map.

use std::collections::HashMap;

use markdown_it::generics::inline::full_link::{
    parse_link_destination, parse_link_title, LinkScannerEnd,
};
use markdown_it::parser::extset::InlineRootExt;
use markdown_it::parser::inline::{InlineRule, InlineState};
use markdown_it::plugins::cmark::block::reference::ReferenceMap;
use markdown_it::plugins::cmark::inline::image::Image;
use markdown_it::plugins::cmark::inline::link::Link;
use markdown_it::{MarkdownIt, Node};

/// markdown-it-py's `state.cache`, one map per `StateInline`: the inline root's and one more
/// for each image description being tokenized.
#[derive(Debug, Default)]
struct SkipCache(Vec<HashMap<usize, usize>>);
impl InlineRootExt for SkipCache {}

fn cache_get(state: &mut InlineState, pos: usize) -> Option<usize> {
    let cache = state.inline_ext.get_or_insert_default::<SkipCache>();
    if cache.0.is_empty() {
        cache.0.push(HashMap::new());
    }
    cache.0.last().and_then(|map| map.get(&pos).copied())
}

fn cache_set(state: &mut InlineState, pos: usize, end: usize) {
    let cache = state.inline_ext.get_or_insert_default::<SkipCache>();
    if cache.0.is_empty() {
        cache.0.push(HashMap::new());
    }
    if let Some(map) = cache.0.last_mut() {
        map.insert(pos, end);
    }
}

/// markdown-it-py's `skipToken`. The `level` raise around each rule happens in the link and
/// image `check`s, the only rules that recurse; at `max_nesting` it skips past the range end
/// (`pos_max + 1`), as Python does.
fn skip_token(state: &mut InlineState) {
    let pos = state.pos;
    if let Some(end) = cache_get(state, pos) {
        state.pos = end;
        return;
    }
    if state.level < state.md.max_nesting {
        state.md.inline.skip_token(state);
    } else {
        state.pos = state.pos_max + 1;
    }
    let end = state.pos;
    cache_set(state, pos, end);
}

fn in_range(state: &InlineState) -> bool {
    state.pos < state.pos_max && state.src.is_char_boundary(state.pos)
}

/// markdown-it-py's `parseLinkLabel`: the position of the `]` closing the label opened at
/// `start`.
fn parse_link_label(state: &mut InlineState, start: usize, disable_nested: bool) -> Option<usize> {
    let old_pos = state.pos;
    let mut found = false;
    let mut level = 1;
    state.pos = start + 1;
    while in_range(state) {
        let marker = state.src.as_bytes()[state.pos];
        if marker == b']' {
            level -= 1;
            if level == 0 {
                found = true;
                break;
            }
        }
        let prev_pos = state.pos;
        skip_token(state);
        if marker == b'[' {
            if prev_pos + 1 == state.pos {
                level += 1;
            } else if disable_nested {
                state.pos = old_pos;
                return None;
            }
        }
    }
    let label_end = found.then_some(state.pos);
    state.pos = old_pos;
    label_end
}

struct ParsedLink {
    label_start: usize,
    label_end: usize,
    href: String,
    title: Option<String>,
    end: usize,
}

fn skip_spaces(state: &InlineState, mut pos: usize) -> usize {
    while pos < state.pos_max && matches!(state.src.as_bytes()[pos], b' ' | b'\t' | b'\n') {
        pos += 1;
    }
    pos
}

/// The shared body of `link.py` and `image.py`: `label_open` is the label's `[`.
fn parse_link(state: &mut InlineState, label_open: usize, disable_nested: bool) -> Option<ParsedLink> {
    let max = state.pos_max;
    let label_start = label_open + 1;
    let label_end = parse_link_label(state, label_open, disable_nested)?;
    let mut pos = label_end + 1;
    let mut href = String::new();
    let mut title = None;
    let mut parse_reference = true;

    if pos < max && state.src.as_bytes()[pos] == b'(' {
        parse_reference = false;
        pos = skip_spaces(state, pos + 1);
        if pos >= max {
            return None;
        }
        if let Some(res) = parse_link_destination(&state.src, pos, max) {
            let candidate = state.md.link_formatter.normalize_link(&res.str);
            if state.md.link_formatter.validate_link(&candidate).is_some() {
                href = candidate;
                pos = res.pos;
            }
            let start = pos;
            pos = skip_spaces(state, pos);
            if pos < max && start != pos
                && let Some(res) = parse_link_title(&state.src, pos, max)
            {
                title = Some(res.str);
                pos = skip_spaces(state, res.pos);
            }
        }
        if pos >= max || state.src.as_bytes()[pos] != b')' {
            parse_reference = true;
        }
        pos += 1;
    }

    if parse_reference {
        state.root_ext.get::<ReferenceMap>()?;
        let mut label = None;
        if pos < max && state.src.as_bytes()[pos] == b'[' {
            let start = pos + 1;
            match parse_link_label(state, pos, false) {
                Some(end) => {
                    label = Some((start, end));
                    pos = end + 1;
                }
                None => pos = label_end + 1,
            }
        } else {
            pos = label_end + 1;
        }
        let (start, end) = label.filter(|(s, e)| s < e).unwrap_or((label_start, label_end));
        let references = state.root_ext.get::<ReferenceMap>()?;
        let (destination, ref_title) = references.get(&state.src[start..end])?;
        href = destination.to_owned();
        title = ref_title.map(str::to_owned);
    }

    Some(ParsedLink { label_start, label_end, href, title, end: pos })
}

/// `[text](href)`, which may not contain another link.
pub struct LpLinkScanner;
impl InlineRule for LpLinkScanner {
    const MARKER: char = '[';

    fn check(state: &mut InlineState) -> Option<usize> {
        if !state.src[state.pos..state.pos_max].starts_with('[') {
            return None;
        }
        state.level += 1;
        let found = parse_link(state, state.pos, true);
        state.level -= 1;
        found.map(|link| link.end - state.pos)
    }

    fn run(state: &mut InlineState) -> Option<(Node, usize)> {
        if !state.src[state.pos..state.pos_max].starts_with('[') {
            return None;
        }
        let start = state.pos;
        let link = parse_link(state, start, true)?;
        let node = Node::new(Link { url: link.href, title: link.title });
        let old_node = std::mem::replace(&mut state.node, node);
        let max = state.pos_max;
        state.pos = link.label_start;
        state.pos_max = link.label_end;
        state.level += 1;
        state.link_level += 1;
        state.md.inline.tokenize(state);
        state.link_level -= 1;
        state.level -= 1;
        state.pos = start;
        state.pos_max = max;
        let node = std::mem::replace(&mut state.node, old_node);
        Some((node, link.end - start))
    }
}

/// `![description](src)`. The description is tokenized as markdown-it-py's fresh
/// `StateInline` would: at level 0 with its own skip cache.
pub struct LpImageScanner;
impl InlineRule for LpImageScanner {
    const MARKER: char = '!';

    fn check(state: &mut InlineState) -> Option<usize> {
        if !state.src[state.pos..state.pos_max].starts_with("![") {
            return None;
        }
        state.level += 1;
        let found = parse_link(state, state.pos + 1, false);
        state.level -= 1;
        found.map(|link| link.end - state.pos)
    }

    fn run(state: &mut InlineState) -> Option<(Node, usize)> {
        if !state.src[state.pos..state.pos_max].starts_with("![") {
            return None;
        }
        let start = state.pos;
        let link = parse_link(state, start + 1, false)?;
        let node = Node::new(Image { url: link.href, title: link.title });
        let old_node = std::mem::replace(&mut state.node, node);
        let (max, level, link_level) = (state.pos_max, state.level, state.link_level);
        state.pos = link.label_start;
        state.pos_max = link.label_end;
        state.level = 0;
        state.link_level = 0;
        state.inline_ext.get_or_insert_default::<SkipCache>().0.push(HashMap::new());
        state.md.inline.tokenize(state);
        state.inline_ext.get_or_insert_default::<SkipCache>().0.pop();
        state.level = level;
        state.link_level = link_level;
        state.pos = start;
        state.pos_max = max;
        let node = std::mem::replace(&mut state.node, old_node);
        Some((node, link.end - start))
    }
}

pub fn add(md: &mut MarkdownIt) {
    md.inline.add_rule::<LpLinkScanner>();
    md.inline.add_rule::<LpImageScanner>();
    md.inline.add_rule::<LinkScannerEnd>();
}
