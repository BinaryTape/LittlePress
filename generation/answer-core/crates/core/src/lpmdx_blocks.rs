//! LP-MDX block rules that keep markdown-it-py's semantics when the indented-code rule is off.
//!
//! markdown-it-py gates "a line indented 4+ columns cannot start a block" on the `code` rule
//! being enabled (`StateBlock.is_code_block`), but three limits stay hard-coded at 4 whatever
//! the configuration: the paragraph lazy-continuation check (`sCount - blkIndent > 3`), the
//! list "deeper indented marker inside an item is a continuation" special case, and the
//! "marker followed by 5+ spaces" content offset. The Rust `markdown-it` crate drives all of
//! them from one `MarkdownIt::max_indent`, so with the code rule off LP-MDX must raise
//! `max_indent` (block starts) and run these two rules with the constant pinned.
//!
//! `LpListScanner` and `LpParagraphScanner` are the crate's `ListScanner` / `ParagraphScanner`
//! (markdown-it 0.6.1, MIT) with those constants fixed; they build the crate's own node types so
//! the rest of the compiler is unaffected. With `max_indent` at 4 they behave exactly like the
//! originals, so both parsers use them: the list rule also keeps a tight paragraph's `srcmap`
//! on its inline root, which the originals drop.
//!
//! Both parsers also count blockquote and list nesting here (`MAX_BLOCK_NESTING`), which the
//! crate's own rules never do, and track markdown-it's `state.parentType` (`ParentType`), which
//! the crate drops.

use markdown_it::common::utils::find_indent_of;
use markdown_it::parser::block::{BlockRule, BlockState};
use markdown_it::parser::inline::InlineRoot;
use markdown_it::plugins::cmark::block::blockquote::BlockquoteScanner;
use markdown_it::plugins::cmark::block::hr::HrScanner;
use markdown_it::plugins::cmark::block::lheading::LHeadingScanner;
use markdown_it::plugins::cmark::block::list::{BulletList, ListItem, OrderedList};
use markdown_it::plugins::cmark::block::reference::ReferenceScanner;
use markdown_it::plugins::cmark::block::paragraph::Paragraph;
use markdown_it::plugins::extra::tables::{ColumnAlignment, Table, TableBody, TableHead, TableRow};
use markdown_it::{MarkdownIt, Node};

/// CommonMark's indented-code threshold, kept even when the code rule is not registered.
const CODE_INDENT: i32 = 4;

/// Block nesting limit, the `maxNesting` of markdown-it's `commonmark` preset that the
/// Python and TypeScript compilers use.
///
/// markdown-it-py raises `state.level` once per container token it opens: one for a
/// blockquote, two for a list item (the list and the item). Block tokenizing stops at this
/// level and drops the rest of the container. markdown-it 0.6.1 keeps the check in
/// `BlockParser::tokenize` but no rule raises `state.level`, so without the counting below
/// `"> " * 16000` builds a 16000-deep tree that overflows the stack in the recursive walks.
pub const MAX_BLOCK_NESTING: u32 = 20;

/// markdown-it's `state.parentType`, as far as the list rule reads it: a list item can interrupt
/// a paragraph only if it is not empty and an ordered one starts at 1, but markdown-it applies
/// that limit only when the rule asking is a paragraph or setext heading
/// (`parentType === 'paragraph'`). Asked by a blockquote, list, table or reference definition, any
/// list marker ends it, so `> a\n1.` closes the quote and starts a list. The crate applies the
/// limit to every caller, which kept `1.` inside the quote as lazy paragraph text.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ParentType {
    Paragraph,
    Reference,
    Other,
}

thread_local! {
    static PARENT_TYPE: std::cell::Cell<ParentType> = const { std::cell::Cell::new(ParentType::Other) };
}

/// Runs `f` with `parentType` set, restoring the previous value afterwards (also on unwind).
fn with_parent<T>(parent: ParentType, f: impl FnOnce() -> T) -> T {
    struct Restore(ParentType);
    impl Drop for Restore {
        fn drop(&mut self) {
            PARENT_TYPE.with(|cell| cell.set(self.0));
        }
    }
    let _restore = Restore(PARENT_TYPE.with(|cell| cell.replace(parent)));
    f()
}

/// The crate's reference-definition rule, run as markdown-it runs it: with `parentType`
/// `reference`, which lets a table end it (see `LpTableScanner::check`).
pub fn add_reference(md: &mut MarkdownIt) {
    md.block.add_rule::<LpReferenceScanner>();
}

#[doc(hidden)]
pub struct LpReferenceScanner;
impl BlockRule for LpReferenceScanner {
    fn check(state: &mut BlockState) -> Option<()> {
        ReferenceScanner::check(state)
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        with_parent(ParentType::Reference, || ReferenceScanner::run(state))
    }
}

/// The crate's setext-heading rule, run as markdown-it runs it: with `parentType` `paragraph`.
pub fn add_lheading(md: &mut MarkdownIt) {
    md.block.add_rule::<LpLHeadingScanner>().after_all();
}

#[doc(hidden)]
pub struct LpLHeadingScanner;
impl BlockRule for LpLHeadingScanner {
    fn check(_: &mut BlockState) -> Option<()> {
        None
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        with_parent(ParentType::Paragraph, || LHeadingScanner::run(state))
    }
}

/// The crate's blockquote rule, counted towards `state.level` like markdown-it-py's
/// `blockquote_open`.
pub fn add_blockquote(md: &mut MarkdownIt) {
    md.max_nesting = MAX_BLOCK_NESTING;
    md.block.add_rule::<LpBlockquoteScanner>();
}

#[doc(hidden)]
pub struct LpBlockquoteScanner;
impl BlockRule for LpBlockquoteScanner {
    fn check(state: &mut BlockState) -> Option<()> {
        BlockquoteScanner::check(state)
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        state.level += 1;
        let result = with_parent(ParentType::Other, || BlockquoteScanner::run(state));
        state.level -= 1;
        result
    }
}

pub fn add_list(md: &mut MarkdownIt) {
    md.block.add_rule::<LpListScanner>().after::<HrScanner>();
}

/// Register last: the crate's setext-heading rule orders itself `before::<ParagraphScanner>`,
/// which no longer exists here, so the paragraph rule has to be added after it explicitly
/// (rules in the `after_all` group keep insertion order).
pub fn add_paragraph(md: &mut MarkdownIt) {
    md.block.add_rule::<LpParagraphScanner>().after_all();
}

#[doc(hidden)]
pub struct LpParagraphScanner;

impl BlockRule for LpParagraphScanner {
    fn check(_: &mut BlockState) -> Option<()> {
        None // can't interrupt anything
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        let start_line = state.line;
        let mut next_line = start_line;

        'outer: loop {
            next_line += 1;
            if next_line >= state.line_max || state.is_empty(next_line) {
                break;
            }
            // this would be a code block normally, but after paragraph it's considered a lazy
            // continuation regardless of what's there (hard-coded in markdown-it-py)
            if state.line_indent(next_line) >= CODE_INDENT {
                continue;
            }
            // quirk for blockquotes, this line should already be checked by that rule
            if state.line_offsets[next_line].indent_nonspace < 0 {
                continue;
            }
            // Some tags can terminate paragraph without empty line.
            let old_state_line = state.line;
            state.line = next_line;
            if with_parent(ParentType::Paragraph, || state.test_rules_at_line()) {
                state.line = old_state_line;
                break 'outer;
            }
            state.line = old_state_line;
        }

        let (content, mapping) = paragraph_lines(state, start_line, next_line);
        let mut node = Node::new(Paragraph);
        node.children.push(Node::new(InlineRoot::new(content, mapping)));
        Some((node, next_line - start_line))
    }
}

/// `state.get_lines(begin, end, blk_indent, false)` with markdown-it's handling of lazy
/// continuation lines (`indent_nonspace < 0`, set by the blockquote rule).
///
/// markdown-it's `StateBlock.getLines` strips at most `indent` columns of leading whitespace
/// from the line start, so a lazy line keeps the rest: `>`a\n b`` gives the code span `a  b`.
/// The crate computes the strip from `indent_nonspace - indent`, which is negative for a lazy
/// line, and drops all of it.
fn paragraph_lines(state: &BlockState, begin: usize, end: usize) -> (String, Vec<(usize, usize)>) {
    let indent = state.blk_indent as i32;
    let mut content = String::new();
    let mut mapping = Vec::new();
    for line in begin..end {
        let offsets = &state.line_offsets[line];
        let last_lf = line + 1 < end;
        if offsets.indent_nonspace >= 0 {
            let (text, map) = state.get_lines(line, line + 1, state.blk_indent, last_lf);
            mapping.extend(map.into_iter().map(|(at, src)| (content.len() + at, src)));
            content += &text;
            continue;
        }
        // The crate keeps `line_start` at the raw line start; markdown-it moves `bMarks` past
        // each enclosing quote's `>` and the one space (or a tab ending at a tab stop) after it.
        let head = &state.src[offsets.line_start..offsets.first_nonspace];
        let (mut start, mut start_column, mut column) = (0usize, 0i32, 0i32);
        let mut after_marker = false;
        for (at, ch) in head.char_indices() {
            if after_marker && (ch == ' ' || (ch == '\t' && column % 4 == 3)) {
                start = at + 1;
                start_column = column + 1;
            }
            after_marker = ch == '>';
            if after_marker {
                start = at + 1;
                start_column = column + 1;
            }
            column += if ch == '\t' { 4 - column % 4 } else { 1 };
        }
        let (mut line_indent, mut first) = (0i32, start);
        for ch in head[start..].chars() {
            if line_indent >= indent {
                break;
            }
            line_indent += if ch == '\t' { 4 - (start_column + line_indent) % 4 } else { 1 };
            first += ch.len_utf8();
        }
        mapping.push((content.len(), offsets.line_start + first));
        if line_indent > indent {
            content += &" ".repeat((line_indent - indent) as usize);
        }
        content += &state.src[offsets.line_start + first..offsets.line_end];
        if last_lf {
            content.push('\n');
        }
    }
    (content, mapping)
}

#[doc(hidden)]
pub struct LpListScanner;

impl LpListScanner {
    // Search `[-+*][\n ]`, returns next pos after marker on success
    fn skip_bullet_list_marker(src: &str) -> Option<usize> {
        let mut chars = src.chars();
        let Some('*' | '-' | '+') = chars.next() else {
            return None;
        };
        match chars.next() {
            Some(' ' | '\t') | None => Some(1),
            Some(_) => None, // " -test " - is not a list item
        }
    }

    // Search `\d+[.)][\n ]`, returns next pos after marker on success
    fn skip_ordered_list_marker(src: &str) -> Option<usize> {
        let mut chars = src.chars();
        let Some('0'..='9') = chars.next() else {
            return None;
        };
        let mut pos = 1;
        loop {
            pos += 1;
            match chars.next() {
                Some('0'..='9') => {
                    // List marker should have no more than 9 digits
                    if pos >= 10 {
                        return None;
                    }
                }
                Some(')' | '.') => break,
                Some(_) | None => return None,
            }
        }
        match chars.next() {
            Some(' ' | '\t') | None => Some(pos),
            Some(_) => None, // " 1.test " - is not a list item
        }
    }

    fn mark_tight_paragraphs(nodes: &mut Vec<Node>) {
        let mut idx = 0;
        while idx < nodes.len() {
            if nodes[idx].is::<Paragraph>() {
                // Keep the paragraph's source range on the inline root it leaves behind, so the
                // paragraph `WrapTightInlineRoots` rebuilds can still trim its raw edges.
                let srcmap = nodes[idx].srcmap.clone();
                let mut children = std::mem::take(&mut nodes[idx].children);
                for child in &mut children {
                    if child.srcmap.is_none() {
                        child.srcmap = srcmap.clone();
                    }
                }
                let len = children.len();
                nodes.splice(idx..idx + 1, children);
                idx += len;
            } else {
                idx += 1;
            }
        }
    }

    fn find_marker(state: &mut BlockState, silent: bool) -> Option<(usize, Option<u32>, char)> {
        // Block-start indent gate: follows `max_indent`, which LP-MDX leaves unbounded
        // (markdown-it-py: `is_code_block` is false when the code rule is disabled).
        if state.line_indent(state.line) >= state.md.max_indent {
            return None;
        }

        // Special case (hard-coded 4 in markdown-it-py):
        //  - item 1
        //   - item 2
        //    - item 3
        //     - item 4
        //      - this one is a paragraph continuation
        if let Some(list_indent) = state.list_indent {
            let indent_nonspace = state.line_offsets[state.line].indent_nonspace;
            if indent_nonspace - list_indent as i32 >= CODE_INDENT
                && indent_nonspace < state.blk_indent as i32
            {
                return None;
            }
        }

        let mut is_terminating_paragraph = false;

        // limit conditions when list can interrupt a paragraph (validation mode only)
        if silent
            && PARENT_TYPE.with(|cell| cell.get()) == ParentType::Paragraph
            && state.line_indent(state.line) >= 0
        {
            is_terminating_paragraph = true;
        }

        let current_line = state.get_line(state.line);

        let marker_value;
        let pos_after_marker;

        if let Some(p) = Self::skip_ordered_list_marker(current_line) {
            pos_after_marker = p;
            let int: u32 = current_line[..pos_after_marker - 1].parse().ok()?;
            marker_value = Some(int);

            // If we're starting a new ordered list right after a paragraph, it should start with 1.
            if is_terminating_paragraph && int != 1 {
                return None;
            }
        } else if let Some(p) = Self::skip_bullet_list_marker(current_line) {
            pos_after_marker = p;
            marker_value = None;
        } else {
            return None;
        }

        // If we're starting a new unordered list right after a paragraph, first line should not be empty.
        if is_terminating_paragraph {
            let mut chars = current_line[pos_after_marker..].chars();
            loop {
                match chars.next() {
                    Some(' ' | '\t') => {}
                    Some(_) => break,
                    None => return None,
                }
            }
        }

        // We should terminate list on style change. Remember first one to compare.
        let marker_char = current_line[..pos_after_marker].chars().next_back()?;
        Some((pos_after_marker, marker_value, marker_char))
    }
}

impl BlockRule for LpListScanner {
    fn check(state: &mut BlockState) -> Option<()> {
        if state.node.is::<BulletList>() || state.node.is::<OrderedList>() {
            return None;
        }
        Self::find_marker(state, true).map(|_| ())
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        with_parent(ParentType::Other, || Self::run_list(state))
    }
}

impl LpListScanner {
    fn run_list(state: &mut BlockState) -> Option<(Node, usize)> {
        let (mut pos_after_marker, marker_value, marker_char) = Self::find_marker(state, false)?;

        let new_node = if let Some(int) = marker_value {
            Node::new(OrderedList {
                start: int,
                marker: marker_char,
            })
        } else {
            Node::new(BulletList {
                marker: marker_char,
            })
        };
        let old_node = std::mem::replace(&mut state.node, new_node);

        let start_line = state.line;
        let mut next_line = state.line;
        let mut prev_empty_end = false;
        let mut tight = true;
        let mut current_line;

        while next_line < state.line_max {
            let offsets = &state.line_offsets[next_line];
            let initial = offsets.indent_nonspace as usize + pos_after_marker;
            let (mut indent_after_marker, first_nonspace) = find_indent_of(
                &state.src[offsets.line_start..offsets.line_end],
                pos_after_marker + offsets.first_nonspace - offsets.line_start,
            );
            let reached_end_of_line = first_nonspace == offsets.line_end - offsets.line_start;
            let indent_nonspace = initial + indent_after_marker;

            if reached_end_of_line {
                // trimming space in "-    \n  3" case, indent is 1 here
                indent_after_marker = 1;
            } else if indent_after_marker as i32 > CODE_INDENT {
                // If we have more than the max indent, the indent is 1
                // (the rest is just indented code block); hard-coded 4 in markdown-it-py
                indent_after_marker = 1;
            }

            // "  -  test"
            //  ^^^^^ - calculating total length of this thing
            let indent = initial + indent_after_marker;

            // Run subparser & write tokens
            let old_node = std::mem::replace(&mut state.node, Node::new(ListItem));

            // change current state, then restore it after parser subcall
            let old_tight = state.tight;
            let old_lineoffset = offsets.clone();

            //  - example list
            // ^ listIndent position will be here
            //   ^ blkIndent position will be here
            let old_list_indent = state.list_indent;
            state.list_indent = Some(state.blk_indent as u32);
            state.blk_indent = indent;

            state.tight = true;
            state.line_offsets[next_line].first_nonspace =
                first_nonspace + state.line_offsets[next_line].line_start;
            state.line_offsets[next_line].indent_nonspace = indent_nonspace as i32;

            if reached_end_of_line && state.is_empty(next_line + 1) {
                // workaround: list item is empty, list terminates before "foo"
                state.line = if state.line + 2 < state.line_max {
                    state.line + 2
                } else {
                    state.line_max
                }
            } else {
                state.line = next_line;
                // `bullet_list_open` + `list_item_open` in markdown-it-py.
                state.level += 2;
                state.md.block.tokenize(state);
                state.level -= 2;
            }

            // If any of list item is tight, mark list as tight
            if !state.tight || prev_empty_end {
                tight = false;
            }

            // Item become loose if finish with empty line,
            // but we should filter last element, because it means list finish
            prev_empty_end = (state.line - next_line) > 1 && state.is_empty(state.line - 1);

            state.blk_indent = state.list_indent.unwrap_or(0) as usize;
            state.list_indent = old_list_indent;
            state.line_offsets[next_line] = old_lineoffset;
            state.tight = old_tight;

            let end_line = state.line;
            let mut node = std::mem::replace(&mut state.node, old_node);
            node.srcmap = state.get_map(next_line, end_line - 1);
            state.node.children.push(node);

            next_line = state.line;
            if next_line >= state.line_max {
                break;
            }

            // Try to check if list is terminated or continued.
            if state.line_indent(next_line) < 0 {
                break;
            }
            // Block-start gate again (follows `max_indent`, see `find_marker`).
            if state.line_indent(next_line) >= state.md.max_indent {
                break;
            }

            // fail if terminating block found
            if state.test_rules_at_line() {
                break;
            }

            current_line = state.get_line(state.line).to_owned();

            // fail if list has another type
            if marker_value.is_some() {
                match Self::skip_ordered_list_marker(&current_line) {
                    Some(p) => pos_after_marker = p,
                    None => break,
                }
            } else {
                match Self::skip_bullet_list_marker(&current_line) {
                    Some(p) => pos_after_marker = p,
                    None => break,
                }
            }

            let Some(next_marker_char) = current_line[..pos_after_marker].chars().next_back() else {
                break;
            };
            if next_marker_char != marker_char {
                break;
            }
        }

        // mark paragraphs tight if needed
        if tight {
            for child in state.node.children.iter_mut() {
                Self::mark_tight_paragraphs(&mut child.children);
            }
        }

        // Finalize list
        state.line = start_line;
        let node = std::mem::replace(&mut state.node, old_node);
        Some((node, next_line - state.line))
    }
}

/// markdown-it-py 4's GFM table rule, which the Python and TypeScript compilers use. The crate's
/// own rule differs in ways a model's output reaches: it takes a header line without a `|`
/// (`}\ns\n|-\n:-` became a table), refuses a delimiter row of only dashes (`|a\n---`), trims
/// cells and blank body lines by ASCII whitespace only (markdown-it-py `strip()`s, so a line of
/// U+3000 ends the table) and reads `-\t` as a delimiter. This port follows `table.py` step by
/// step, keeps the crate's node types, and leaves body termination to the crate's rules, as
/// the crate does. It runs first, as `table` leads markdown-it-py's block rules (`table, code,
/// math_block, fence, blockquote, hr, list, …`), so `> a|b\n-|-` and `- a|b\n-|-` are tables.
pub fn add_table(md: &mut MarkdownIt) {
    md.block.add_rule::<LpTableScanner>().before_all();
}

/// markdown-it-py's `MAX_AUTOCOMPLETED_CELLS`: a body stops once this many cells were missing.
const MAX_AUTOCOMPLETED_CELLS: i64 = 0x10000;

pub struct LpTableScanner;

/// One cell: its text with escaped pipes unescaped, and the source offset of each character.
type CellChars = Vec<(char, usize)>;

/// `escapedSplit` over `line`, whose first byte sits at `base` in the source.
fn escaped_split(line: &str, base: usize) -> Vec<CellChars> {
    let mut result = Vec::new();
    let mut current: CellChars = Vec::new();
    let mut is_escaped = false;
    for (at, ch) in line.char_indices() {
        if ch == '|' {
            if is_escaped {
                current.pop();
                current.push((ch, base + at));
            } else {
                result.push(std::mem::take(&mut current));
            }
        } else {
            current.push((ch, base + at));
        }
        is_escaped = ch == '\\';
    }
    result.push(current);
    result
}

/// Python's `str.strip()` on a line, with the byte offset of what is left.
fn py_strip_at(line: &str) -> (&str, usize) {
    let rest = line.trim_start_matches(crate::mdx::scan::is_py_space);
    let lead = line.len() - rest.len();
    (rest.trim_end_matches(crate::mdx::scan::is_py_space), lead)
}

/// The row's cells after dropping one empty cell at each end, as `table.py` does.
fn row_cells(state: &BlockState, line: usize) -> Vec<CellChars> {
    let (text, lead) = py_strip_at(state.get_line(line));
    let mut columns = escaped_split(text, state.line_offsets[line].first_nonspace + lead);
    if columns.first().is_some_and(Vec::is_empty) {
        columns.remove(0);
    }
    if columns.last().is_some_and(Vec::is_empty) {
        columns.pop();
    }
    columns
}

fn add_cell(row: &mut Node, chars: &[(char, usize)], fallback: usize) {
    let is_space = |c: &(char, usize)| crate::mdx::scan::is_py_space(c.0);
    let start = chars.iter().position(|c| !is_space(c)).unwrap_or(chars.len());
    let end = chars.iter().rposition(|c| !is_space(c)).map_or(start, |i| i + 1);
    let chars = &chars[start..end];
    let mut cell = Node::new(markdown_it::plugins::extra::tables::TableCell);
    let (first, last) = match (chars.first(), chars.last()) {
        (Some(f), Some(l)) => (f.1, l.1 + l.0.len_utf8()),
        _ => (fallback, fallback),
    };
    cell.srcmap = Some(markdown_it::common::sourcemap::SourcePos::new(first, last));
    if !chars.is_empty() {
        let mut content = String::new();
        let mut mapping = Vec::new();
        let mut next_src = usize::MAX;
        for &(ch, src) in chars {
            if src != next_src {
                mapping.push((content.len(), src));
            }
            content.push(ch);
            next_src = src + ch.len_utf8();
        }
        cell.children.push(Node::new(InlineRoot::new(content, mapping)));
    }
    row.children.push(cell);
}

impl LpTableScanner {
    fn is_code_block(state: &BlockState, line: usize) -> bool {
        state.line_indent(line) >= state.md.max_indent
    }

    fn scan_header(state: &BlockState) -> Option<(Vec<CellChars>, Vec<ColumnAlignment>)> {
        let start = state.line;
        if start + 2 > state.line_max {
            return None;
        }
        let next = start + 1;
        if state.line_indent(next) < 0 || Self::is_code_block(state, next) {
            return None;
        }
        let delimiter = state.get_line(next);
        let is_space = |c: char| c == ' ' || c == '\t';
        let mut chars = delimiter.chars();
        let first = chars.next()?;
        if !matches!(first, '|' | '-' | ':') {
            return None;
        }
        let second = chars.next()?;
        if !matches!(second, '|' | '-' | ':') && !is_space(second) {
            return None;
        }
        if first == '-' && is_space(second) {
            return None;
        }
        if !chars.all(|c| matches!(c, '|' | '-' | ':') || is_space(c)) {
            return None;
        }
        let columns: Vec<&str> = delimiter.split('|').collect();
        let mut aligns = Vec::new();
        for (i, column) in columns.iter().enumerate() {
            let t = column.trim_matches(crate::mdx::scan::is_py_space);
            if t.is_empty() {
                if i == 0 || i == columns.len() - 1 {
                    continue;
                }
                return None;
            }
            let body = t.strip_prefix(':').unwrap_or(t);
            let body = body.strip_suffix(':').unwrap_or(body);
            if body.is_empty() || body.contains(|c| c != '-') {
                return None;
            }
            aligns.push(match (t.starts_with(':'), t.ends_with(':')) {
                (true, true) => ColumnAlignment::Center,
                (false, true) => ColumnAlignment::Right,
                (true, false) => ColumnAlignment::Left,
                (false, false) => ColumnAlignment::None,
            });
        }
        if !py_strip_at(state.get_line(start)).0.contains('|') || Self::is_code_block(state, start) {
            return None;
        }
        let header = row_cells(state, start);
        if header.is_empty() || header.len() != aligns.len() {
            return None;
        }
        Some((header, aligns))
    }
}

impl BlockRule for LpTableScanner {
    /// markdown-it-py registers the table rule with `alt=["paragraph", "reference"]`: only a
    /// paragraph (or setext heading) and a reference definition test it as a terminator. A
    /// blockquote or list never does, so `>[\n||\n-:` keeps `||` and `-:` as lazy quote text.
    fn check(state: &mut BlockState) -> Option<()> {
        if state.node.is::<TableBody>()
            || PARENT_TYPE.with(|cell| cell.get()) == ParentType::Other
        {
            return None;
        }
        Self::scan_header(state).map(|_| ())
    }

    fn run(state: &mut BlockState) -> Option<(Node, usize)> {
        let (header, alignments) = Self::scan_header(state)?;
        let column_count = header.len();
        let start_line = state.line;
        let mut table = Node::new(Table { alignments });
        let mut thead = Node::new(TableHead);
        thead.srcmap = state.get_map(start_line, start_line + 1);
        let mut row = Node::new(TableRow);
        row.srcmap = state.get_map(start_line, start_line);
        let row_end = state.line_offsets[start_line].line_end;
        for cell in &header {
            add_cell(&mut row, cell, row_end);
        }
        thead.children.push(row);
        table.children.push(thead);

        let old_node = std::mem::replace(&mut state.node, Node::new(TableBody));
        let mut autocompleted: i64 = 0;
        state.line = start_line + 2;
        while state.line < state.line_max {
            let line = state.line;
            if state.line_indent(line) < 0 || state.test_rules_at_line() {
                break;
            }
            if py_strip_at(state.get_line(line)).0.is_empty() || Self::is_code_block(state, line) {
                break;
            }
            let cells = row_cells(state, line);
            autocompleted += column_count as i64 - cells.len() as i64;
            if autocompleted > MAX_AUTOCOMPLETED_CELLS {
                break;
            }
            let mut row = Node::new(TableRow);
            row.srcmap = state.get_map(line, line);
            let row_end = state.line_offsets[line].line_end;
            for index in 0..column_count {
                add_cell(&mut row, cells.get(index).map_or(&[][..], Vec::as_slice), row_end);
            }
            state.node.children.push(row);
            state.line += 1;
        }
        let mut tbody = std::mem::replace(&mut state.node, old_node);
        if !tbody.children.is_empty() {
            tbody.srcmap = state.get_map(start_line + 2, state.line - 1);
            table.children.push(tbody);
        }
        let line_count = state.line - start_line;
        state.line = start_line;
        Some((table, line_count))
    }
}
