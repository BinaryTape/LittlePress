//! Configured `markdown-it` parser matching `generation/src/littlepress_generation/answer/markdown.py`.
//!
//! Includes:
//! - CommonMark without raw HTML plugins (`html: false`)
//! - GFM tables and strikethrough
//! - CJK punctuation boundary relaxation on `*` emphasis and `~` strikethrough
//! - `dollarmath` block (`$$...$$`) and inline (`$...$` / `$$...$$`) rules
//! - Permissive `validate_link` so `inline_spans` decides which link targets are tappable
//! - LP-MDX mode disabling 4-space indented code blocks

use std::cmp::min;
use std::sync::OnceLock;

use icu_properties::CodePointMapData;
use icu_properties::props::EastAsianWidth;
use markdown_it::common::sourcemap::SourcePos;
use markdown_it::parser::block::builtin::BlockParserRule;
use markdown_it::parser::block::{BlockRule, BlockState};
use markdown_it::parser::core::{CoreRule, Root};
use markdown_it::parser::extset::{MarkdownItExt, NodeExt};
use markdown_it::parser::inline::builtin::InlineParserRule;
use markdown_it::parser::inline::{InlineRoot, InlineRule, InlineState, Text, TextSpecial};
use markdown_it::plugins::cmark::inline::image::Image;
use markdown_it::parser::linkfmt::{LinkFormatter, MDLinkFormatter};
use markdown_it::plugins::cmark;
use markdown_it::plugins::cmark::block::fence::FenceScanner;
use markdown_it::plugins::cmark::block::blockquote::Blockquote;
use markdown_it::plugins::cmark::block::fence::CodeFence;
use markdown_it::plugins::cmark::block::list::ListItem;
use markdown_it::plugins::cmark::block::paragraph::Paragraph;
use markdown_it::plugins::cmark::inline::emphasis::{Em, Strong};
use markdown_it::plugins::cmark::inline::escape::EscapeScanner;
use markdown_it::plugins::extra::strikethrough::Strikethrough;
use markdown_it::{MarkdownIt, Node, NodeValue};
use unicode_general_category::{GeneralCategory, get_general_category};

// -----------------------------------------------------------------------------
// Custom AST nodes for dollarmath
// -----------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct MathBlock {
    pub content: String,
    pub label: Option<String>,
}

impl NodeValue for MathBlock {}

#[derive(Debug, Clone)]
pub struct MathInline {
    pub content: String,
    pub double: bool,
}

impl NodeValue for MathInline {}

// -----------------------------------------------------------------------------
// Permissive LinkFormatter (matches `md.validateLink = lambda url: True`)
// -----------------------------------------------------------------------------

#[derive(Debug, Default)]
struct AllowAllLinksFormatter(MDLinkFormatter);

impl LinkFormatter for AllowAllLinksFormatter {
    fn validate_link(&self, _url: &str) -> Option<()> {
        Some(())
    }

    fn normalize_link(&self, url: &str) -> String {
        self.0.normalize_link(&punycode_host(mdurl_trim(url)))
    }

    fn normalize_link_text(&self, url: &str) -> String {
        percent_decode_text(&unicode_host(mdurl_trim(url)))
    }
}

/// markdown-it-py's `normalizeLink` and `normalizeLinkText` start with `mdurl.parse`, which
/// `strip()`s the URL, so Unicode whitespace at either end of a link destination, an image
/// source or an autolink (`[a](https://x/y\u{a0})`) is left out before encoding. Whitespace
/// inside the URL stays and is percent-encoded.
fn mdurl_trim(url: &str) -> &str {
    url.trim_matches(crate::mdx::scan::is_py_space)
}

/// markdown-it (JS and Python) `normalizeLinkText` shows an autolink's text with the punycode
/// labels of its host decoded (`<http://xn--p1ai.com>` reads `http://рф.com`) for `http:`,
/// `https:` and `mailto:` links, then percent-decodes it except for `;/?:@&=+$,#%`. The Rust
/// crate shows the URL as written. The host is found as `mdurl.parse` finds it: after `//` (or
/// right after `mailto:`), past the last `@` before the path, up to the first of `%/?;#` or a
/// character `mdurl` escapes, without the port; only its leading labels that `mdurl` accepts as a
/// hostname are decoded, and a label that does not decode keeps the whole host as written.
fn unicode_host(url: &str) -> std::borrow::Cow<'_, str> {
    let Some(colon) = url.find(':') else {
        return std::borrow::Cow::Borrowed(url);
    };
    let scheme = &url[..colon];
    if scheme.is_empty() || !scheme.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-')) {
        return std::borrow::Cow::Borrowed(url);
    }
    // mdurl compares the protocol case-sensitively, so `HTTP://xn--p1ai.com` stays as written.
    let after = &url[colon + 1..];
    let start = match scheme {
        "http" | "https" if after.starts_with("//") => colon + 3,
        "mailto" => colon + 1 + if after.starts_with("//") { 2 } else { 0 },
        _ => return std::borrow::Cow::Borrowed(url),
    };
    let rest = &url[start..];
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host_start = rest[..host_end].rfind('@').map_or(0, |at| at + 1);
    let tail = &rest[host_start..];
    let mut end = tail
        .find(|ch: char| "%/?;#'{}|\\^`<>\" \r\n\t".contains(ch))
        .unwrap_or(tail.len());
    if end > 0 && tail.as_bytes()[end - 1] == b':' {
        end -= 1;
    }
    let mut host = &tail[..end];
    if let Some(port) = host.rfind(':') {
        if host[port + 1..].bytes().all(|b| b.is_ascii_digit()) {
            host = &host[..port];
        }
    }
    if host.len() > 255 || host.starts_with('[') {
        return std::borrow::Cow::Borrowed(url);
    }
    let labels: Vec<&str> = host.split('.').collect();
    let valid = labels
        .iter()
        .take_while(|label| {
            label.chars().count() <= 63
                && label.chars().all(|ch| !ch.is_ascii() || ch.is_ascii_alphanumeric() || matches!(ch, '+' | '_' | '-'))
        })
        .count();
    let hostname_len = labels[..valid].iter().map(|l| l.len()).sum::<usize>() + valid.saturating_sub(1);
    let hostname = &host[..hostname_len];
    // `_punycode.to_unicode` rewrites the ideographic full stops `。．｡` to `.` in every
    // hostname, punycode or not.
    if !hostname.split(['.', '\u{3002}', '\u{FF0E}', '\u{FF61}']).any(|l| l.starts_with("xn--"))
        && !hostname.contains(['\u{3002}', '\u{FF0E}', '\u{FF61}'])
    {
        return std::borrow::Cow::Borrowed(url);
    }
    let mut decoded = String::new();
    let mut pos = 0;
    for label in hostname.split_inclusive(['.', '\u{3002}', '\u{FF0E}', '\u{FF61}']) {
        let sep = label.chars().last().filter(|ch| matches!(ch, '.' | '\u{3002}' | '\u{FF0E}' | '\u{FF61}'));
        let body = sep.map_or(label, |ch| &label[..label.len() - ch.len_utf8()]);
        if let Some(code) = body.strip_prefix("xn--") {
            match idna::punycode::decode_to_string(&code.to_lowercase()) {
                Some(text) => decoded.push_str(&text),
                None => return std::borrow::Cow::Borrowed(url),
            }
        } else {
            decoded.push_str(body);
        }
        if sep.is_some() {
            decoded.push('.');
        }
        pos += label.len();
    }
    debug_assert_eq!(pos, hostname.len());
    let at = start + host_start;
    std::borrow::Cow::Owned(format!("{}{decoded}{}", &url[..at], &url[at + hostname.len()..]))
}

/// `mdurl.decode(text, ";/?:@&=+$,#%")`: decodes each run of `%XX` as UTF-8, keeping the excluded
/// ASCII characters as upper-case `%XX` and turning a malformed sequence into U+FFFD per byte.
fn percent_decode_text(text: &str) -> String {
    fn hex(b: u8) -> Option<u8> {
        (b as char).to_digit(16).map(|d| d as u8)
    }
    let bytes = text.as_bytes();
    let byte_at = |i: usize| -> Option<u8> {
        if i + 2 < bytes.len() && bytes[i] == b'%' {
            Some(hex(bytes[i + 1])? * 16 + hex(bytes[i + 2])?)
        } else {
            None
        }
    };
    if !text.contains('%') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut plain = 0;
    while i < bytes.len() {
        let Some(b1) = byte_at(i) else {
            i += 1;
            continue;
        };
        out.push_str(&text[plain..i]);
        // One `%XX` run, decoded like mdurl's replacer.
        let mut run = Vec::new();
        let mut j = i;
        while let Some(b) = byte_at(j) {
            run.push(b);
            j += 3;
        }
        let _ = b1;
        let mut k = 0;
        while k < run.len() {
            let b1 = run[k];
            if b1 < 0x80 {
                if ";/?:@&=+$,#%".as_bytes().contains(&b1) {
                    out.push_str(&format!("%{b1:02X}"));
                } else {
                    out.push(b1 as char);
                }
                k += 1;
                continue;
            }
            let width = if b1 & 0xE0 == 0xC0 {
                2
            } else if b1 & 0xF0 == 0xE0 {
                3
            } else if b1 & 0xF8 == 0xF0 {
                4
            } else {
                0
            };
            if width > 0 && k + width <= run.len() && run[k + 1..k + width].iter().all(|b| b & 0xC0 == 0x80) {
                match std::str::from_utf8(&run[k..k + width]) {
                    Ok(ch) => out.push_str(ch),
                    Err(_) => (0..width).for_each(|_| out.push('\u{FFFD}')),
                }
                k += width;
                continue;
            }
            out.push('\u{FFFD}');
            k += 1;
        }
        i = j;
        plain = j;
    }
    out.push_str(&text[plain..]);
    out
}

/// markdown-it (JS and Python) `normalizeLink` punycodes the host of an `http(s)://` or
/// protocol-relative link before percent-encoding the rest. The Rust crate only percent-encodes,
/// which turns `https://例え.jp/パス` into `https://%E4%BE%8B%E3%81%88.jp/...`, a host the IDNA
/// check downstream rejects, so the link was dropped.
fn punycode_host(url: &str) -> std::borrow::Cow<'_, str> {
    let Some(slashes) = url.find("//") else {
        return std::borrow::Cow::Borrowed(url);
    };
    let scheme = &url[..slashes];
    if !(scheme.is_empty() || scheme.eq_ignore_ascii_case("http:") || scheme.eq_ignore_ascii_case("https:")) {
        return std::borrow::Cow::Borrowed(url);
    }
    let rest = &url[slashes + 2..];
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    if authority.is_ascii() {
        return std::borrow::Cow::Borrowed(url);
    }
    let (userinfo, hostport) = match authority.rfind('@') {
        Some(at) => (&authority[..=at], &authority[at + 1..]),
        None => ("", authority),
    };
    let (host, port) = match hostport.rfind(':') {
        Some(colon) if hostport[colon + 1..].chars().all(|ch| ch.is_ascii_digit()) => {
            (&hostport[..colon], &hostport[colon..])
        }
        _ => (hostport, ""),
    };
    match idna::domain_to_ascii(host) {
        Ok(ascii) if !ascii.is_empty() => std::borrow::Cow::Owned(format!(
            "{}//{userinfo}{ascii}{port}{}",
            scheme,
            &rest[end..]
        )),
        _ => std::borrow::Cow::Borrowed(url),
    }
}

// -----------------------------------------------------------------------------
// CJK-aware emphasis / strikethrough delimiter pairing
// -----------------------------------------------------------------------------

fn is_cjk_punctuation(ch: char) -> bool {
    if matches!(ch, '“' | '”' | '‘' | '’' | '—' | '…') {
        return true;
    }
    let is_punct = matches!(
        get_general_category(ch),
        GeneralCategory::ConnectorPunctuation
            | GeneralCategory::DashPunctuation
            | GeneralCategory::OpenPunctuation
            | GeneralCategory::ClosePunctuation
            | GeneralCategory::InitialPunctuation
            | GeneralCategory::FinalPunctuation
            | GeneralCategory::OtherPunctuation
    );
    if !is_punct {
        return false;
    }
    matches!(
        CodePointMapData::<EastAsianWidth>::new().get(ch),
        EastAsianWidth::Wide | EastAsianWidth::Fullwidth
    )
}

/// markdown-it's `isWhiteSpace` (markdown-it 14, markdown-it-py 4): narrower than
/// `char::is_whitespace`, which also counts U+0085, U+2028 and U+2029.
fn is_mdit_flanking_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
    )
}

/// CommonMark 0.31.2 "Unicode punctuation character": general category P* or S*.
/// markdown-it 0.6.1's `is_punct_char` only counts P*, so `**Note:**✅` would not close.
fn is_flanking_punctuation(ch: char) -> bool {
    ch.is_ascii_punctuation()
        || matches!(
            get_general_category(ch),
            GeneralCategory::ConnectorPunctuation
                | GeneralCategory::DashPunctuation
                | GeneralCategory::OpenPunctuation
                | GeneralCategory::ClosePunctuation
                | GeneralCategory::InitialPunctuation
                | GeneralCategory::FinalPunctuation
                | GeneralCategory::OtherPunctuation
                | GeneralCategory::MathSymbol
                | GeneralCategory::CurrencySymbol
                | GeneralCategory::ModifierSymbol
                | GeneralCategory::OtherSymbol
        )
}

/// `StateInline.scanDelims` from markdown-it 14 / markdown-it-py 4: left- and right-flanking
/// for the delimiter run `start..end`, returned as `(can_open, can_close)`.
fn commonmark_flanking(
    state: &InlineState,
    start: usize,
    end: usize,
    can_split_word: bool,
) -> (bool, bool) {
    // Start and end of the inline content count as a space.
    let last = state.src[..start].chars().next_back().unwrap_or(' ');
    let next = state.src[end..state.pos_max].chars().next().unwrap_or(' ');
    let last_punct = is_flanking_punctuation(last);
    let next_punct = is_flanking_punctuation(next);
    let last_space = is_mdit_flanking_whitespace(last);
    let next_space = is_mdit_flanking_whitespace(next);

    let left = !next_space && (!next_punct || last_space || last_punct);
    let right = !last_space && (!last_punct || next_space || next_punct);
    if can_split_word {
        (left, right)
    } else {
        (left && (!right || last_punct), right && (!left || next_punct))
    }
}

#[derive(Debug, Default)]
struct PairConfig<const MARKER: char> {
    inserted: bool,
    fns: [Option<fn() -> Node>; 3],
}
impl<const MARKER: char> MarkdownItExt for PairConfig<MARKER> {}

impl<const MARKER: char> PairConfig<MARKER> {
    /// The fewest markers any pair of this kind takes from each side: 1 for `*` and `_`
    /// (emphasis), 2 for `~` (strikethrough has no one-marker form).
    fn min_pair_len(&self) -> usize {
        self.fns.iter().position(Option::is_some).map_or(usize::MAX, |i| i + 1)
    }
}

#[derive(Debug, Default)]
struct OpenersBottom<const MARKER: char>([usize; 6]);
impl<const MARKER: char> NodeExt for OpenersBottom<MARKER> {}

#[derive(Debug, Clone)]
struct CjkEmphMarker {
    marker: char,
    length: usize,
    remaining: usize,
    open: bool,
    close: bool,
}
impl NodeValue for CjkEmphMarker {}

fn add_emph_pair<const MARKER: char, const LENGTH: u8, const CAN_SPLIT_WORD: bool>(
    md: &mut MarkdownIt,
    f: fn() -> Node,
) {
    let pair_config = md.ext.get_or_insert_default::<PairConfig<MARKER>>();
    pair_config.fns[LENGTH as usize - 1] = Some(f);

    if !pair_config.inserted {
        pair_config.inserted = true;
        md.inline
            .add_rule::<CjkEmphPairScanner<MARKER, CAN_SPLIT_WORD>>();
    }

    if !md.has_rule::<CjkFragmentsJoin>() {
        md.add_rule::<CjkFragmentsJoin>()
            .before_all()
            .after::<InlineParserRule>();
    }
}

struct CjkEmphPairScanner<const MARKER: char, const CAN_SPLIT_WORD: bool>;

impl<const MARKER: char, const CAN_SPLIT_WORD: bool> InlineRule
    for CjkEmphPairScanner<MARKER, CAN_SPLIT_WORD>
{
    const MARKER: char = MARKER;

    fn check(_: &mut InlineState) -> Option<usize> {
        None
    }

    fn run(state: &mut InlineState) -> Option<(Node, usize)> {
        let mut chars = state.src[state.pos..state.pos_max].chars();
        if chars.next()? != MARKER {
            return None;
        }

        let start = state.pos;
        let mut scanned = state.scan_delims(start, CAN_SPLIT_WORD);
        let end = start + scanned.length;
        (scanned.can_open, scanned.can_close) =
            commonmark_flanking(state, start, end, CAN_SPLIT_WORD);

        // Matches `_with_cjk_boundaries` in `markdown.py` (applies to `*` and `~`, never `_`).
        if (MARKER == '*' || MARKER == '~') && start > 0 && end < state.pos_max {
            if let (Some(before), Some(after)) = (
                state.src[..start].chars().next_back(),
                state.src[end..state.pos_max].chars().next(),
            ) {
                if is_cjk_punctuation(after) {
                    scanned.can_open = true;
                }
                if is_cjk_punctuation(before) {
                    scanned.can_close = true;
                }
            }
        }

        let mut node = Node::new(CjkEmphMarker {
            marker: MARKER,
            length: scanned.length,
            remaining: scanned.length,
            open: scanned.can_open,
            close: scanned.can_close,
        });
        node.srcmap = state.get_map(start, end);
        node = scan_and_match_delimiters::<MARKER>(state, node);
        let map = node.srcmap.unwrap().get_byte_offsets();
        state.pos += scanned.length;
        let token_len = map.1 - map.0;
        state.pos -= token_len;
        Some((node, token_len))
    }
}

fn scan_and_match_delimiters<const MARKER: char>(
    state: &mut InlineState,
    mut closer_token: Node,
) -> Node {
    if state.node.children.is_empty() {
        return closer_token;
    }

    let mut closer = closer_token.cast_mut::<CjkEmphMarker>().unwrap().clone();
    if !closer.close {
        return closer_token;
    }
    // A closer with fewer markers left than any pair takes is spent: it can match nothing. For
    // `~` that is a lone `~`, which markdown-it-py's strikethrough keeps as text and never puts
    // on the delimiter list, so it must neither scan nor record an openers bottom.
    let min_pair_len = state.md.ext.get::<PairConfig<MARKER>>().unwrap().min_pair_len();
    if closer.remaining < min_pair_len {
        return closer_token;
    }

    let openers_for_marker = state
        .node
        .ext
        .get_or_insert_default::<OpenersBottom<MARKER>>();
    let openers_parameter = (closer.open as usize) * 3 + closer.length % 3;
    let min_opener_idx = openers_for_marker.0[openers_parameter];

    let mut idx = state.node.children.len() - 1;
    let mut new_min_opener_idx = idx;
    while idx > min_opener_idx {
        idx -= 1;

        let Some(opener) = state.node.children[idx].cast::<CjkEmphMarker>() else {
            continue;
        };

        let mut opener = opener.clone();
        if opener.open && opener.marker == closer.marker && !is_odd_match(&opener, &closer) {
            while closer.remaining > 0 && opener.remaining > 0 {
                let max_marker_len = min(3, min(opener.remaining, closer.remaining));
                let mut matched_rule = None;
                let fns = &state.md.ext.get::<PairConfig<MARKER>>().unwrap().fns;
                for marker_len in (1..=max_marker_len).rev() {
                    if let Some(f) = fns[marker_len - 1] {
                        matched_rule = Some((marker_len, f));
                        break;
                    }
                }
                let Some((marker_len, marker_fn)) = matched_rule else {
                    break;
                };

                closer.remaining -= marker_len;
                opener.remaining -= marker_len;

                let mut new_token = marker_fn();
                new_token.children = state.node.children.split_off(idx + 1);
                clamp_openers_bottom(&mut state.node, idx);

                let mut end_map_pos = 0;
                if let Some(map) = closer_token.srcmap {
                    let (start, end) = map.get_byte_offsets();
                    closer_token.srcmap = Some(SourcePos::new(start + marker_len, end));
                    end_map_pos = start + marker_len;
                }

                let mut start_map_pos = 0;
                let opener_token = state.node.children.last_mut().unwrap();
                if let Some(map) = opener_token.srcmap {
                    let (start, end) = map.get_byte_offsets();
                    opener_token.srcmap = Some(SourcePos::new(start, end - marker_len));
                    start_map_pos = end - marker_len;
                }

                new_token.srcmap = state.get_map(start_map_pos, end_map_pos);

                if opener.remaining == 0 {
                    state.node.children.pop();
                }

                new_min_opener_idx = 0;
                state.node.children.push(new_token);
            }
        }

        if opener.remaining > 0 {
            state.node.children[idx].replace(opener);
        }
        // A spent closer can match nothing further down. Scanning on would only rewrite each
        // older marker unchanged, which made nested emphasis quadratic in its depth.
        if closer.remaining < min_pair_len {
            break;
        }
    }

    // A match zeroes the bottom, but a closer longer than its opener is still unspent after
    // scanning to the old bottom. Record the bottom then too, as markdown-it does when the next
    // marker of the closer run finds nothing, so later closers skip those leftovers instead of
    // rescanning them (quadratic on `" *b***"` repeated). This is sound because the closer is not
    // spent, so it examined every opener down to the old bottom, and each one it left behind can
    // never match a closer with the same `openers_parameter`: it cannot open, fails the rule of 3
    // for this closer length and openness, or has fewer markers left than any pair takes. The same
    // holds for the bottom recorded below after a scan that matched nothing. A closer that ran out
    // of usable markers stopped early and records nothing, and a lone `~` returned before
    // scanning, so it can no longer hide a `~~` opener from a later `~~~~` closer (`~~a~a~~~~`).
    if closer.remaining >= min_pair_len && new_min_opener_idx == 0 {
        new_min_opener_idx = state.node.children.len() - 1;
    }

    if new_min_opener_idx != 0 {
        let openers_for_marker = state
            .node
            .ext
            .get_or_insert_default::<OpenersBottom<MARKER>>();
        openers_for_marker.0[openers_parameter] = new_min_opener_idx;
    }

    if closer.remaining > 0 {
        closer_token.replace(closer);
        closer_token
    } else {
        state.node.children.pop().unwrap()
    }
}

/// Keeps every `OpenersBottom` below the children a match just folded into one node.
///
/// A bottom is an index into `state.node.children`, but markdown-it's `balance_pairs` indexes
/// a delimiter list that never shrinks. Folding the children after `index` into an emphasis node
/// renumbers everything later, so a bottom left above `index` would skip openers pushed after
/// the fold: in `**a_ b_ c_** _x_` the failed `_` closers inside the strong left the `_` bottom
/// past the fresh `_` opener, and `_x_` stayed literal.
fn clamp_openers_bottom(node: &mut Node, index: usize) {
    fn clamp<const MARKER: char>(node: &mut Node, index: usize) {
        if let Some(bottom) = node.ext.get_mut::<OpenersBottom<MARKER>>() {
            for value in &mut bottom.0 {
                *value = (*value).min(index);
            }
        }
    }
    clamp::<'*'>(node, index);
    clamp::<'_'>(node, index);
    clamp::<'~'>(node, index);
}

/// CommonMark's "multiple of 3" rule. markdown-it-py's strikethrough pushes each `~~` as a
/// delimiter of length 0, so the rule never holds for `~`: in `x ~~~~** a~~b c~~d` the `~~`
/// after `a` closes half of the `~~~~` run though their lengths add up to 6.
fn is_odd_match(opener: &CjkEmphMarker, closer: &CjkEmphMarker) -> bool {
    if opener.marker == '~' {
        return false;
    }
    if (opener.close || closer.open)
        && (opener.length + closer.length).is_multiple_of(3)
        && (!opener.length.is_multiple_of(3) || !closer.length.is_multiple_of(3))
    {
        return true;
    }
    false
}

struct CjkFragmentsJoin;
impl CoreRule for CjkFragmentsJoin {
    fn run(node: &mut Node, _: &MarkdownIt) {
        text_special_to_text(node);
        walk_mut(node, |node| {
            fragments_join(node);
            true
        });
    }
}

/// Pre-order walk like `Node::walk_mut`, on a heap stack: emphasis nests as deep as the
/// input, and the crate's recursive walk only grows the stack where `stacker` can (not on
/// WASM). `f` returns whether to descend into the node's children.
pub fn walk_mut(root: &mut Node, mut f: impl FnMut(&mut Node) -> bool) {
    let mut stack: Vec<&mut Node> = vec![root];
    while let Some(node) = stack.pop() {
        if f(node) {
            stack.extend(node.children.iter_mut().rev());
        }
    }
}

/// Drop every descendant of `node` without recursing. markdown-it's `Drop for Node` walks
/// the tree recursively, so a deep tree must lose its children bottom-up before it drops.
pub fn drain_children(node: &mut Node) {
    let mut pending = std::mem::take(&mut node.children);
    while let Some(mut child) = pending.pop() {
        pending.append(&mut child.children);
    }
}

/// A parsed document that drops without recursion (see [`drain_children`]).
pub struct ParsedTree(Node);

impl ParsedTree {
    pub fn parse(md: &MarkdownIt, source: &str) -> Self {
        Self(md.parse(source))
    }
}

impl std::ops::Deref for ParsedTree {
    type Target = Node;
    fn deref(&self) -> &Node {
        &self.0
    }
}

impl std::ops::DerefMut for ParsedTree {
    fn deref_mut(&mut self) -> &mut Node {
        &mut self.0
    }
}

impl Drop for ParsedTree {
    fn drop(&mut self) {
        drain_children(&mut self.0);
    }
}

/// markdown-it's `text_join`: entities and backslash escapes (`text_special`) become plain
/// text, so they join the text around them. Like markdown-it, leave an image's description
/// alone: its tokens nest under the image token, out of `text_join`'s reach.
fn text_special_to_text(node: &mut Node) {
    walk_mut(node, |node| {
        if node.is::<Image>() {
            return false;
        }
        for child in node.children.iter_mut() {
            if let Some(special) = child.cast::<TextSpecial>() {
                let content = special.content.clone();
                child.replace(Text { content });
            }
        }
        true
    });
}

fn fragments_join(node: &mut Node) {
    for token in node.children.iter_mut() {
        if let Some(data) = token.cast::<CjkEmphMarker>() {
            let content = data.marker.to_string().repeat(data.remaining);
            token.replace(Text { content });
        }
    }

    for idx in 1..node.children.len() {
        let (tokens1, tokens2) = node.children.split_at_mut(idx);
        let token1 = tokens1.last_mut().unwrap();
        let Some(t1_data) = token1.cast_mut::<Text>() else {
            continue;
        };
        let token2 = tokens2.first_mut().unwrap();
        let Some(t2_data) = token2.cast_mut::<Text>() else {
            continue;
        };
        let t2_content = std::mem::take(&mut t2_data.content);
        t1_data.content += &t2_content;

        if let (Some(map1), Some(map2)) = (token1.srcmap, token2.srcmap) {
            token1.srcmap = Some(SourcePos::new(
                map1.get_byte_offsets().0,
                map2.get_byte_offsets().1,
            ));
        }
        node.children.swap(idx - 1, idx);
    }

    node.children.retain(|token| {
        if let Some(data) = token.cast::<Text>() {
            !data.content.is_empty()
        } else {
            true
        }
    });
}

// -----------------------------------------------------------------------------
// DollarMath plugin (mirrors `mdit_py_plugins.dollarmath`)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct DollarMathConfig {
    allow_space: bool,
    allow_digits: bool,
    double_inline: bool,
}
impl MarkdownItExt for DollarMathConfig {}

fn is_mdit_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\t' | '\n'
            | '\x0b'
            | '\x0c'
            | '\r'
            | ' '
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
    )
}

fn is_escaped_at(src: &str, byte_pos: usize) -> bool {
    let bytes = src.as_bytes();
    let mut backslashes = 0usize;
    let mut i = byte_pos;
    while i > 0 {
        i -= 1;
        if bytes[i] == b'\\' {
            backslashes += 1;
        } else {
            break;
        }
    }
    backslashes % 2 == 1
}

struct DollarMathInlineScanner;

impl InlineRule for DollarMathInlineScanner {
    const MARKER: char = '$';

    fn run(state: &mut InlineState) -> Option<(Node, usize)> {
        let cfg = *state.md.ext.get::<DollarMathConfig>()?;
        let src = &state.src[..state.pos_max];
        let start = state.pos;
        if !src[start..].starts_with('$') {
            return None;
        }

        if !cfg.allow_space {
            let next_ch = src[start + 1..].chars().next()?;
            if is_mdit_whitespace(next_ch) {
                return None;
            }
        }

        if !cfg.allow_digits && start > 0 {
            if let Some(prev_ch) = src[..start].chars().next_back()
                && prev_ch.is_ascii_digit()
            {
                return None;
            }
        }

        if is_escaped_at(src, start) {
            return None;
        }

        let is_double = cfg.double_inline && src[start + 1..].starts_with('$');
        let mut search = start + if is_double { 2 } else { 1 };
        if search >= src.len() {
            return None;
        }

        let mut end = None;
        while let Some(rel) = src[search..].find('$') {
            let candidate = search + rel;
            if is_escaped_at(src, candidate) {
                search = candidate + 1;
                continue;
            }
            if is_double {
                if !src[candidate + 1..].starts_with('$') {
                    search = candidate + 1;
                    continue;
                }
                end = Some(candidate + 1);
            } else {
                end = Some(candidate);
            }
            break;
        }

        let end = end?;

        // Both plugins test the character before `end`, which for `$$` is the first closing `$`,
        // so a space before a closing `$$` is allowed.
        if !cfg.allow_space {
            let prev_ch = src[..end].chars().next_back()?;
            if is_mdit_whitespace(prev_ch) {
                return None;
            }
        }

        if !cfg.allow_digits && end + 1 < src.len() {
            if let Some(after_ch) = src[end + 1..].chars().next()
                && after_ch.is_ascii_digit()
            {
                return None;
            }
        }

        let content_start = start + if is_double { 2 } else { 1 };
        let content_end = if is_double { end - 1 } else { end };
        if content_end <= content_start {
            return None;
        }
        let text = src[content_start..content_end].to_string();
        if text.is_empty() {
            return None;
        }

        let consumed = end + 1 - start;
        let node = Node::new(MathInline {
            content: text,
            double: is_double,
        });
        Some((node, consumed))
    }
}

struct DollarMathBlockScanner;

fn match_dollar_eqno(line: &str) -> Option<(usize, String)> {
    // Matches `$$  (label)` at end of line (same as reversed `^\s*\)([^)$\r\n]+?)\(\s*\${2}`).
    let trimmed_end = line.trim_end();
    let without_close_paren = trimmed_end.strip_suffix(')')?;
    let open_paren = without_close_paren.rfind('(')?;
    let label = &without_close_paren[open_paren + 1..];
    if label.is_empty() || label.contains(['$', ')', '\r', '\n']) {
        return None;
    }
    let before_paren = without_close_paren[..open_paren].trim_end();
    let before_dollars = before_paren.strip_suffix("$$")?;
    Some((before_dollars.len(), label.to_string()))
}

impl BlockRule for DollarMathBlockScanner {
    /// Both plugins register `math_block` without `alt`, so it never ends a paragraph,
    /// blockquote or list: `a\n$$x$$` is one paragraph.
    fn check(_: &mut BlockState) -> Option<()> {
        None
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        let start_line = state.line;
        if state.line_indent(start_line) >= state.md.max_indent {
            return None;
        }
        let start_pos = state.line_offsets[start_line].first_nonspace;
        let mut end_pos = state.line_offsets[start_line].line_end;
        if start_pos + 2 > end_pos {
            return None;
        }
        let first_line = &state.src[start_pos..end_pos];
        if !first_line.starts_with("$$") {
            return None;
        }

        let mut have_end = false;
        let mut next_line = start_line;
        let mut label: Option<String> = None;

        let trimmed = first_line.trim();
        if trimmed.len() > 3 {
            if trimmed.ends_with("$$") {
                have_end = true;
                let trailing_ws = first_line.len() - first_line.trim_end().len();
                end_pos -= 2 + trailing_ws;
            } else if let Some((cut, eq_label)) = match_dollar_eqno(first_line) {
                have_end = true;
                label = Some(eq_label);
                end_pos = start_pos + cut;
            }
        }

        if !have_end {
            while next_line + 1 < state.line_max {
                next_line += 1;
                let line_start = state.line_offsets[next_line].first_nonspace;
                let line_end = state.line_offsets[next_line].line_end;
                let line_text = &state.src[line_start..line_end];
                if line_text.trim().ends_with("$$") {
                    have_end = true;
                    let trailing_ws = line_text.len() - line_text.trim_end().len();
                    end_pos = line_end - 2 - trailing_ws;
                    break;
                }
                if let Some((cut, eq_label)) = match_dollar_eqno(line_text) {
                    have_end = true;
                    label = Some(eq_label);
                    end_pos = line_start + cut;
                    break;
                }
            }
        }

        if !have_end {
            return None;
        }

        let content_start = start_pos + 2;
        let content = if end_pos >= content_start {
            state.src[content_start..end_pos].to_string()
        } else {
            String::new()
        };

        let lines_consumed = next_line - start_line + 1;
        let node = Node::new(MathBlock { content, label });
        Some((node, lines_consumed))
    }
}

/// Match `markdown-it-py`: an unclosed code fence at EOF without a trailing `\n` does not gain
/// a synthetic trailing `\n` on its content.
struct TrimUnclosedFenceNewline;

/// Whether `line`, the source's last line, closes a fence nested in `quotes` blockquotes.
///
/// Exactly `quotes` `>` markers are container syntax; any further `>` is fence content, so
/// `|\n~~~\n>~~~~` stays unclosed with the content `>~~~~`, as in markdown-it-py.
fn is_closing_fence_line(line: &str, quotes: usize, marker: char, marker_len: usize) -> bool {
    let mut s = line;
    for _ in 0..quotes {
        match s.trim_start_matches([' ', '\t']).strip_prefix('>') {
            Some(rest) => s = rest,
            None => return false,
        }
    }
    let s = s.trim_start_matches([' ', '\t']);
    let count = s.chars().take_while(|&c| c == marker).count();
    if count < marker_len {
        return false;
    }
    s[count * marker.len_utf8()..]
        .bytes()
        .all(|b| b == b' ' || b == b'\t')
}

impl CoreRule for TrimUnclosedFenceNewline {
    fn run(root: &mut Node, _: &MarkdownIt) {
        let src = root
            .cast::<markdown_it::parser::core::Root>()
            .map(|r| r.content.clone())
            .unwrap_or_default();
        if src.is_empty() || src.ends_with('\n') {
            return;
        }
        let last_line = src.rsplit('\n').next().unwrap_or("");
        let src_len = src.len();
        fn walk(node: &mut Node, quotes: usize, last_line: &str, src_len: usize) {
            if let Some(map) = node.srcmap
                && map.get_byte_offsets().1 >= src_len
                && let Some(fence) = node.cast_mut::<CodeFence>()
                && fence.content.ends_with('\n')
                && !is_closing_fence_line(last_line, quotes, fence.marker, fence.marker_len)
            {
                fence.content.pop();
            }
            let quotes = quotes + usize::from(node.is::<Blockquote>());
            for child in &mut node.children {
                walk(child, quotes, last_line, src_len);
            }
        }
        walk(root, 0, last_line, src_len);
    }
}

/// Restore `Paragraph` wrappers around tight-list `InlineRoot` children before inline parsing,
/// matching `markdown-it-py` (which emits `paragraph_open` with `hidden=True`).
struct WrapTightInlineRoots;

impl CoreRule for WrapTightInlineRoots {
    fn run(root: &mut Node, _: &MarkdownIt) {
        fn walk(node: &mut Node) {
            if node.is::<ListItem>() {
                for child in &mut node.children {
                    if child.is::<InlineRoot>() {
                        let inline_root = std::mem::take(child);
                        let srcmap = inline_root.srcmap;
                        let mut para = Node::new(Paragraph);
                        para.srcmap = srcmap;
                        para.children.push(inline_root);
                        *child = para;
                    }
                }
            }
            for child in &mut node.children {
                walk(child);
            }
        }
        walk(root);
    }
}

/// markdown-it-py `strip()`s the source of a paragraph, heading or table cell before inline
/// parsing, with Python's whitespace set (U+001C..U+001F, U+3000, U+00A0 and the rest).
/// The crate trims ASCII spaces only, and partly after inline parsing, so a `\x1c*o**`
/// paragraph saw a different left-flanking run. Strip the same characters here first.
struct PyStripInlineRoots;

impl CoreRule for PyStripInlineRoots {
    fn run(root: &mut Node, _: &MarkdownIt) {
        use markdown_it::plugins::cmark::block::heading::ATXHeading;
        use markdown_it::plugins::cmark::block::lheading::SetextHeader;
        use markdown_it::plugins::extra::tables::TableCell;
        fn strip(node: &mut Node) {
            let Some(inline) = node.cast_mut::<InlineRoot>() else { return };
            let start = inline.content.len() - inline.content.trim_start_matches(crate::mdx::scan::is_py_space).len();
            let end = inline.content.trim_end_matches(crate::mdx::scan::is_py_space).len().max(start);
            if start == 0 && end == inline.content.len() {
                return;
            }
            inline.content = inline.content[start..end].to_string();
            // Keep the source map pointing at the same characters.
            let mut mapping: Vec<(usize, usize)> = Vec::with_capacity(inline.mapping.len());
            for &(at, src) in &inline.mapping {
                if at <= start {
                    mapping.clear();
                    mapping.push((0, src + (start - at)));
                } else if at < end {
                    mapping.push((at - start, src));
                }
            }
            if mapping.is_empty() {
                mapping.push((0, inline.mapping.first().map_or(0, |m| m.1)));
            }
            inline.mapping = mapping;
        }
        fn walk(node: &mut Node) {
            let owner = node.is::<Paragraph>() || node.is::<ATXHeading>() || node.is::<SetextHeader>() || node.is::<TableCell>();
            for child in &mut node.children {
                if owner {
                    strip(child);
                }
                walk(child);
            }
        }
        walk(root);
    }
}

// -----------------------------------------------------------------------------
// Parser constructors
// -----------------------------------------------------------------------------

fn build_parser(lpmdx: bool) -> MarkdownIt {
    let mut md = MarkdownIt::new();
    md.link_formatter = Box::new(AllowAllLinksFormatter::default());

    // Inline rules (CommonMark without HTML)
    cmark::inline::newline::add(&mut md);
    cmark::inline::escape::add(&mut md);
    cmark::inline::backticks::add(&mut md);
    // CJK-aware emphasis & strikethrough
    add_emph_pair::<'*', 1, true>(&mut md, || Node::new(Em { marker: '*' }));
    add_emph_pair::<'_', 1, false>(&mut md, || Node::new(Em { marker: '_' }));
    add_emph_pair::<'*', 2, true>(&mut md, || Node::new(Strong { marker: '*' }));
    add_emph_pair::<'_', 2, false>(&mut md, || Node::new(Strong { marker: '_' }));
    add_emph_pair::<'~', 2, true>(&mut md, || Node::new(Strikethrough { marker: '~' }));
    crate::inline_link::add(&mut md);
    cmark::inline::autolink::add(&mut md);
    cmark::inline::entity::add(&mut md);

    // Block rules (CommonMark without HTML; indented code disabled in LP-MDX).
    //
    // LP-MDX mirrors markdown-it-py's `md.disable("code")`: with the code rule off, its
    // `is_code_block` gate is false, so a line indented 4+ columns may still start a list,
    // heading, hr or table (`max_indent` unbounded here does the same). Three limits stay
    // hard-coded at 4 in markdown-it-py regardless: the paragraph lazy-continuation check,
    // the list "deeper marker inside an item is a continuation" special case, and the
    // "marker followed by 5+ spaces" content offset. The crate drives all of them from
    // `max_indent`, so LP-MDX registers its own copies of the list and paragraph rules with
    // those three pinned (`lpmdx_blocks`); that is what makes `- a\n    + b` a lazy
    // continuation while `<card>\n      - one` inside a container is still a list.
    if !lpmdx {
        cmark::block::code::add(&mut md);
    } else {
        md.max_indent = i32::MAX / 2;
    }
    cmark::block::fence::add(&mut md);
    crate::lpmdx_blocks::add_blockquote(&mut md);
    cmark::block::hr::add(&mut md);
    // Both modes: identical to the crate's rules at `max_indent == 4`, and they keep the
    // `srcmap` of tight list paragraphs.
    crate::lpmdx_blocks::add_list(&mut md);
    crate::lpmdx_blocks::add_reference(&mut md);
    cmark::block::heading::add(&mut md);
    crate::lpmdx_blocks::add_lheading(&mut md);
    crate::lpmdx_blocks::add_paragraph(&mut md);

    // GFM tables, as markdown-it-py parses them
    crate::lpmdx_blocks::add_table(&mut md);

    // Dollarmath
    let cfg = if lpmdx {
        DollarMathConfig {
            allow_space: false,
            allow_digits: false,
            double_inline: true,
        }
    } else {
        DollarMathConfig {
            allow_space: true,
            allow_digits: true,
            double_inline: false,
        }
    };
    md.ext.insert(cfg);
    md.inline
        .add_rule::<DollarMathInlineScanner>()
        .before::<EscapeScanner>();
    md.block
        .add_rule::<DollarMathBlockScanner>()
        .before::<FenceScanner>();
    md.add_rule::<WrapTightInlineRoots>()
        .before::<InlineParserRule>();
    md.add_rule::<TrimUnclosedFenceNewline>()
        .before::<InlineParserRule>();
    md.add_rule::<PyStripInlineRoots>()
        .after::<WrapTightInlineRoots>()
        .before::<InlineParserRule>();

    md
}

/// Shared Markdown parser (`format: "markdown"`).
pub fn md_parser() -> &'static MarkdownIt {
    static MD: OnceLock<MarkdownIt> = OnceLock::new();
    MD.get_or_init(|| build_parser(false))
}

/// Shared LP-MDX Markdown parser (`format: "lp-mdx"`).
pub fn mdx_parser() -> &'static MarkdownIt {
    static MDX: OnceLock<MarkdownIt> = OnceLock::new();
    MDX.get_or_init(|| build_parser(true))
}

fn build_block_only_parser(lpmdx: bool) -> MarkdownIt {
    let mut p = build_parser(lpmdx);
    p.remove_rule::<InlineParserRule>();
    p.remove_rule::<WrapTightInlineRoots>();
    p.remove_rule::<PyStripInlineRoots>();
    p
}

/// Block-only Markdown parser for finding top-level block `srcmap` ranges without inline parsing.
pub fn md_block_parser() -> &'static MarkdownIt {
    static MD_BLOCK: OnceLock<MarkdownIt> = OnceLock::new();
    MD_BLOCK.get_or_init(|| build_block_only_parser(false))
}

/// Block-only LP-MDX parser for finding top-level block `srcmap` ranges without inline parsing.
pub fn mdx_block_parser() -> &'static MarkdownIt {
    static MDX_BLOCK: OnceLock<MarkdownIt> = OnceLock::new();
    MDX_BLOCK.get_or_init(|| build_block_only_parser(true))
}

/// Inline-only LP-MDX parser matching `_MDX.parseInline(source)`.
pub fn parse_inline_mdx(source: &str) -> ParsedTree {
    static MDX_INLINE: OnceLock<MarkdownIt> = OnceLock::new();
    let md = MDX_INLINE.get_or_init(|| {
        let mut p = build_parser(true);
        p.remove_rule::<BlockParserRule>();
        p.remove_rule::<WrapTightInlineRoots>();
        p.add_rule::<WrapRootAsInline>().before::<InlineParserRule>();
        p
    });
    // markdown-it's `normalize` core rule, which `parseInline` runs too: every `\r\n` and
    // lone `\r` becomes `\n`, and NUL becomes U+FFFD.
    if source.contains(['\r', '\0']) {
        let normalized = source.replace("\r\n", "\n").replace('\r', "\n").replace('\0', "\u{FFFD}");
        return ParsedTree::parse(md, &normalized);
    }
    ParsedTree::parse(md, source)
}

struct WrapRootAsInline;
impl CoreRule for WrapRootAsInline {
    fn run(root: &mut Node, _: &MarkdownIt) {
        let content = root
            .cast::<Root>()
            .map(|r| r.content.clone())
            .unwrap_or_default();
        let len = content.len();
        let mut inline_root = Node::new(InlineRoot::new(content, vec![(0, 0)]));
        inline_root.srcmap = Some(SourcePos::new(0, len));
        root.children.push(inline_root);
    }
}

/// Convert every `Softbreak` inside `node` into a `Hardbreak` (used by `<writing-block>`).
pub fn softbreaks_to_hardbreaks(node: &mut Node) {
    use markdown_it::plugins::cmark::inline::newline::{Hardbreak, Softbreak};
    walk_mut(node, |n| {
        if n.is::<Softbreak>() {
            n.replace(Hardbreak);
        }
        true
    });
}

/// 0-indexed line ranges `[start, end)` of top-level blocks in `text`, matching `top_level_ranges`.
///
/// markdown-it counts lines after its `normalize` rule, so a lone `\r` starts a line here
/// even though the caller splits its own text on `\n` only.
pub fn top_level_ranges(text: &str, lpmdx: bool) -> Vec<(usize, usize)> {
    let parser = if lpmdx {
        mdx_block_parser()
    } else {
        md_block_parser()
    };
    let normalized = if text.contains(['\r', '\0']) {
        std::borrow::Cow::Owned(crate::mdx::normalize_source(text))
    } else {
        std::borrow::Cow::Borrowed(text)
    };
    let text = normalized.as_ref();
    let root = ParsedTree::parse(parser, text);
    // Precompute byte offsets of each 0-indexed line start.
    let mut line_starts: Vec<usize> = vec![0];
    for (idx, b) in text.bytes().enumerate() {
        if b == b'\n' {
            line_starts.push(idx + 1);
        }
    }
    let byte_to_line = |offset: usize| -> usize {
        match line_starts.binary_search(&offset) {
            Ok(line) => line,
            Err(next_line) => next_line.saturating_sub(1),
        }
    };

    let mut ranges = Vec::new();
    for child in &root.children {
        if let Some(pos) = child.srcmap {
            let (start_byte, end_byte) = pos.get_byte_offsets();
            let start_line = byte_to_line(start_byte);
            let end_line = if end_byte > start_byte {
                let last_byte = end_byte.saturating_sub(1);
                let mut line = byte_to_line(last_byte);
                // If end_byte sits right after a '\n', last_byte is the '\n' on that line,
                // so the exclusive end line is `line + 1`.
                line += 1;
                line
            } else {
                start_line + 1
            };
            ranges.push((start_line, end_line));
        }
    }
    ranges
}
