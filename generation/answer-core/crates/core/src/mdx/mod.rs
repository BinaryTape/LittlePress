//! Full LP-MDX compiler entrypoint, formula typesetting pass, and source/entity finalization.
//!
//! Mirrors `compile_lpmdx` and helpers in `generation/src/littlepress_generation/answer/mdx.py`
//! (lines 3547–3867) and `typeset_formulas` in `typeset.py` (lines 349–470).

pub mod blocks;
pub mod icons;
pub mod interactive;
pub mod scan;
pub mod state;

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::HostCallbacks;
use crate::host_values::{MAX_HTTPS_URL_LENGTH, image_reference, link_reference};
use crate::markdown::{
    Compiled, MATH, MAX_SPAN_LENGTH, RICH_TEXT, SENTINEL_CLOSE, SENTINEL_OPEN, TABLE,
};
use crate::mdx::interactive::{MAX_SCRIPT_BLOCKS, unfenced};
use crate::mdx::scan::{is_py_space, 
    AstNode, AttrRaw, Element, RAW_TAGS, Scan, ScanItem, Tag, TagKind, TextSpan, build_tree,
    name_re, scan, splice,
};
use crate::mdx::state::{
    AEGIS, AnswerAction, AnswerEntity, AnswerSource, DATA_KEY, FormScope, IMAGE_DATA_KEY,
    JournalVec, MAX_DIAGNOSTICS, MAX_PROGRAM_BYTES, MdxBuilder, Note, SOURCES_PANEL,
    ScriptCheckOutput, call_action, control_default, declared_paths, format_diagnostic,
    is_binding_control, tag_attributes_ok,
};
use crate::registry::{BLOCK_TAGS, INLINE_TAGS};
use crate::svg::svg_program;

pub const GLYPH_DATA_KEY: &str = "answer";
pub const GLYPH_GROUP: &str = "glyphs";
pub const GLYPHS_PATH: &str = "/answer/glyphs";
pub const MAX_TEX_LENGTH: usize = 1000;
pub const MAX_ANSWER_FORMULAS: usize = 200;
pub const MAX_ANSWER_GEOMETRY_BYTES: usize = 224 * 1024;
pub const MAX_ANSWER_CJK_BYTES: usize = 48 * 1024;

/// Options supplied by the Host when compiling an LP-MDX answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LpMdxOptions {
    pub final_frame: bool,
    pub actions: Vec<AnswerAction>,
    pub data: Value,
    pub sources: Vec<AnswerSource>,
    pub entities: Vec<AnswerEntity>,
    pub exports: Vec<String>,
    pub defer_typeset: bool,
}

impl Default for LpMdxOptions {
    fn default() -> Self {
        Self {
            final_frame: true,
            actions: Vec::new(),
            data: Value::Object(Map::new()),
            sources: Vec::new(),
            entities: Vec::new(),
            exports: Vec::new(),
            defer_typeset: false,
        }
    }
}

/// Extract up to `MAX_SCRIPT_BLOCKS` complete script/SVG programs from `raw_text` (respecting the
/// streaming cut when `!final_frame`), so Python `ThreadPoolExecutor` or async JS hosts can
/// prefetch verdicts before calling `compile_lpmdx` / `compile_partial`.
pub fn extract_script_programs(raw_text: &str, final_frame: bool) -> Vec<String> {
    let sanitized = raw_text
        .replace(SENTINEL_OPEN, "\u{FFFD}")
        .replace(SENTINEL_CLOSE, "\u{FFFD}");
    let mut text = sanitized.as_str();
    let mut scanned = scan(text, final_frame);
    let mut tree = build_tree(text, &scanned.items);
    if !final_frame {
        loop {
            let open_block_start = tree
                .open_at_end
                .iter()
                .find(|el| el.is_block())
                .map(|el| el.tag.start);
            let cut = match (scanned.partial, open_block_start) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            let Some(cut_pos) = cut else {
                break;
            };
            text = &text[..cut_pos];
            scanned = scan(text, true);
            tree = build_tree(text, &scanned.items);
        }
    }
    let programs = collect_programs(text, &scanned);
    programs.into_iter().take(MAX_SCRIPT_BLOCKS).collect()
}

/// Compile an LP-MDX answer (streaming or final) into a `Compiled` surface bundle.
/// markdown-it's `normalize` core rule: `\r\n` and `\r` become `\n`, NUL becomes U+FFFD.
pub fn normalize_source(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push('\n');
            }
            '\0' => out.push('\u{FFFD}'),
            other => out.push(other),
        }
    }
    out
}

pub fn compile_lpmdx(
    raw_text: &str,
    options: &LpMdxOptions,
    open_tail_fn: &dyn Fn(&str) -> String,
    callbacks: &dyn HostCallbacks,
) -> Compiled {
    compile_lpmdx_with_counts(raw_text, options, open_tail_fn, callbacks, HashMap::new())
}

pub(crate) fn compile_lpmdx_with_counts(
    raw_text: &str,
    options: &LpMdxOptions,
    open_tail_fn: &dyn Fn(&str) -> String,
    callbacks: &dyn HostCallbacks,
    initial_counts: HashMap<String, usize>,
) -> Compiled {
    let sanitized = raw_text
        .replace(SENTINEL_OPEN, "\u{FFFD}")
        .replace(SENTINEL_CLOSE, "\u{FFFD}");
    let mut text = sanitized.as_str();
    let mut scanned = scan(text, options.final_frame);

    let all_controls: Vec<Tag> = scanned
        .items
        .iter()
        .filter_map(|item| match item {
            ScanItem::Tag(t) if t.kind != TagKind::Close && is_binding_control(t) => {
                Some(t.clone())
            }
            _ => None,
        })
        .collect();
    let own: HashMap<usize, Value> = all_controls
        .iter()
        .map(|t| (t.start, control_default(t)))
        .collect();

    let mut tree = build_tree(text, &scanned.items);
    if !options.final_frame {
        loop {
            let open_block_start = tree
                .open_at_end
                .iter()
                .find(|el| el.is_block())
                .map(|el| el.tag.start);
            let cut = match (scanned.partial, open_block_start) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            let Some(cut_pos) = cut else {
                break;
            };
            text = &text[..cut_pos];
            scanned = scan(text, true);
            tree = build_tree(text, &scanned.items);
        }
    }

    // Prefetch first MAX_SCRIPT_BLOCKS script programs into per-compile cache.
    let mut script_cache: HashMap<String, ScriptCheckOutput> = HashMap::new();
    let programs = collect_programs(text, &scanned);
    let prefetch_slice = &programs[..programs.len().min(MAX_SCRIPT_BLOCKS)];
    if !prefetch_slice.is_empty() {
        for (prog, verdict) in callbacks.prefetch_scripts(prefetch_slice) {
            script_cache.insert(prog, verdict);
        }
    }

    let actions_map: HashMap<String, AnswerAction> = options
        .actions
        .iter()
        .map(|a| (a.name.clone(), a.clone()))
        .collect();
    let sources_by_id: HashMap<String, AnswerSource> = options
        .sources
        .iter()
        .map(|s| (s.id.clone(), s.clone()))
        .collect();
    let entities_by_id: HashMap<String, AnswerEntity> = options
        .entities
        .iter()
        .map(|e| (e.id.clone(), e.clone()))
        .collect();

    let empty_data = Value::Object(Map::new());
    let data_ref = if options.data.is_object() {
        &options.data
    } else {
        &empty_data
    };

    let mut excluded: HashSet<usize> = HashSet::new();
    if all_controls.iter().any(|t| t.start < text.len()) {
        let empty_declared = IndexMap::new();
        let empty_conflicts = HashSet::new();
        let empty_removed = HashMap::new();
        let (_, alone) = compile_text(
            text,
            &scanned,
            options.final_frame,
            &actions_map,
            data_ref,
            open_tail_fn,
            &empty_declared,
            &empty_conflicts,
            &own,
            &empty_removed,
            true,
            &mut script_cache,
            &options.exports,
            &sources_by_id,
            &entities_by_id,
            callbacks,
            initial_counts.clone(),
        );
        let drawn = alone.drawn;
        for tag in &all_controls {
            if tag.start < text.len() && !drawn.contains(&tag.start) {
                excluded.insert(tag.start);
            }
        }
    }

    let beyond_ok: HashSet<usize> = all_controls
        .iter()
        .filter(|t| t.start >= text.len() && tag_attributes_ok(t))
        .map(|t| t.start)
        .collect();

    let mut reserving: Vec<Tag> = all_controls
        .iter()
        .filter(|t| {
            beyond_ok.contains(&t.start) || (t.start < text.len() && !excluded.contains(&t.start))
        })
        .cloned()
        .collect();

    let mut removed: HashMap<usize, (String, String)> = HashMap::new();
    let mut final_compiled = Compiled::default();
    let mut final_meta = CompilePassMeta::default();

    for _ in 0..=all_controls.len() {
        let reserving_refs: Vec<&Tag> = reserving.iter().collect();
        let (declared, conflicts) = declared_paths(&reserving_refs, data_ref);
        let (compiled, meta) = compile_text(
            text,
            &scanned,
            options.final_frame,
            &actions_map,
            data_ref,
            open_tail_fn,
            &declared,
            &conflicts,
            &own,
            &removed,
            false,
            &mut script_cache,
            &options.exports,
            &sources_by_id,
            &entities_by_id,
            callbacks,
            initial_counts.clone(),
        );
        let failed: Vec<usize> = reserving
            .iter()
            .filter(|t| {
                t.start < text.len()
                    && !conflicts.contains(&t.start)
                    && !meta.drawn.contains(&t.start)
            })
            .map(|t| t.start)
            .collect();
        final_compiled = compiled;
        final_meta = meta;
        if failed.is_empty() {
            break;
        }
        for start in failed {
            let reason = final_meta
                .failures
                .get(&start)
                .cloned()
                .unwrap_or_else(|| ("undeclared_path".to_string(), "bind".to_string()));
            removed.insert(start, reason);
        }
        reserving.retain(|t| !removed.contains_key(&t.start));
    }

    finalize_sources_and_entities(
        &mut final_compiled,
        &sources_by_id,
        &entities_by_id,
        final_meta.first_follow_up.as_deref(),
    );

    let mut scripts: IndexMap<String, Vec<u8>> = IndexMap::new();
    for comp in final_compiled.components.values() {
        if comp.get("component").and_then(Value::as_str) == Some(AEGIS)
            && let Some(key) = comp
                .get("artifact")
                .and_then(|a| a.get("source"))
                .and_then(|s| s.get("asset_key"))
                .and_then(Value::as_str)
            && !scripts.contains_key(key)
            && let Some(bytes) = final_meta.assets.get(key)
        {
            scripts.insert(key.to_string(), bytes.clone());
        }
    }
    final_compiled.scripts = scripts;

    let math_notes = if options.defer_typeset || !text.contains('$') {
        Vec::new()
    } else {
        typeset_formulas(&mut final_compiled, callbacks)
    };

    let mut notes = final_meta.notes;
    notes.sort_by_key(|n| n.offset);
    let mut seen: HashSet<(String, String, String)> = HashSet::new();
    for diag in notes
        .iter()
        .map(|n| format_diagnostic(text, n))
        .chain(math_notes.iter().map(math_diagnostic))
    {
        let key = (
            diag["code"].as_str().unwrap_or("").to_string(),
            diag["path"].as_str().unwrap_or("").to_string(),
            diag["message"].as_str().unwrap_or("").to_string(),
        );
        if seen.insert(key) && final_compiled.diagnostics.len() < MAX_DIAGNOSTICS {
            final_compiled.diagnostics.push(diag);
        }
    }

    final_compiled
}

#[derive(Default)]
struct CompilePassMeta {
    drawn: HashSet<usize>,
    failures: HashMap<usize, (String, String)>,
    notes: Vec<Note>,
    assets: IndexMap<String, Vec<u8>>,
    first_follow_up: Option<String>,
}

#[allow(clippy::too_many_arguments)]
fn compile_text(
    text: &str,
    scanned: &Scan,
    final_frame: bool,
    actions: &HashMap<String, AnswerAction>,
    data: &Value,
    open_tail_fn: &dyn Fn(&str) -> String,
    declared: &IndexMap<String, Value>,
    conflicts: &HashSet<usize>,
    own: &HashMap<usize, Value>,
    removed: &HashMap<usize, (String, String)>,
    lenient: bool,
    script_cache: &mut HashMap<String, ScriptCheckOutput>,
    exports: &[String],
    sources_by_id: &HashMap<String, AnswerSource>,
    entities_by_id: &HashMap<String, AnswerEntity>,
    callbacks: &dyn HostCallbacks,
    initial_counts: HashMap<String, usize>,
) -> (Compiled, CompilePassMeta) {
    let mut tree = build_tree(text, &scanned.items);
    let open_at_end_starts: HashSet<usize> =
        tree.open_at_end.iter().map(|el| el.tag.start).collect();

    let mut builder = MdxBuilder {
        out: Compiled::default(),
        counts: initial_counts,
        tag_list: Vec::new(),
        text,
        final_frame,
        actions,
        data,
        exports,
        sources_by_id,
        entities_by_id,
        open_tail_fn,
        notes: Vec::new(),
        declared,
        conflicts,
        own,
        lenient,
        removed,
        failures: HashMap::new(),
        drawn_controls: HashMap::new(),
        journal: JournalVec(Vec::new()),
        uses: Vec::new(),
        normalized_paths: IndexMap::new(),
        form: None::<FormScope>,
        in_popover: false,
        script_cache,
        aegis_count: 0,
        assets: IndexMap::new(),
        carousel: None,
        carousel_depth: 0,
        item_tag: None,
        cell_layouts: HashMap::new(),
        follow_up_count: 0,
        first_follow_up: None,
        callbacks,
    };

    if final_frame {
        if let Some(ref tag) = scanned.raw_unclosed {
            builder.note("unclosed_tag", tag.start, &tag.name, "");
            tree.nodes.push(AstNode::Element(Element::new(tag.clone())));
        } else if let Some(partial) = scanned.partial {
            let rest = &text[partial..];
            let offset = if rest.starts_with("</") { 2 } else { 1 };
            let matched = rest.get(offset..).and_then(|s| name_re().find(s));
            if let Some(m) = matched
                && (BLOCK_TAGS.iter().any(|k| k.starts_with(m.as_str()))
                    || INLINE_TAGS.iter().any(|k| k.starts_with(m.as_str())))
            {
                builder.note("truncated_tag", partial, m.as_str(), "");
            } else {
                tree.nodes.push(AstNode::Text(TextSpan {
                    start: partial,
                    end: text.len(),
                }));
            }
        }
    }

    let mut follow_ups: HashSet<usize> = HashSet::new();
    for node in tree.nodes.iter().rev() {
        match node {
            AstNode::Text(t) if text[t.start..t.end].trim_matches(is_py_space).is_empty() => continue,
            AstNode::Element(el) if el.name() == "follow-up" => {
                if el.tag.line_start {
                    follow_ups.insert(el.tag.start);
                }
            }
            _ => break,
        }
    }

    let mut broken: Vec<Element> = Vec::new();
    let (nodes, _) = splice(tree.nodes, &mut broken, &follow_ups, false);
    builder.block_content(&nodes, None, !final_frame);

    let mut local = builder.data_slice();
    bind_writing_copies(&mut builder.out, &mut local);
    if !local.is_empty() {
        builder
            .out
            .data
            .insert(DATA_KEY.to_string(), Value::Object(local));
    }

    for element in &broken {
        if final_frame
            || element.broken.as_deref() != Some("unclosed_tag")
            || !open_at_end_starts.contains(&element.tag.start)
        {
            let code = element.broken.as_deref().unwrap_or("unclosed_tag");
            builder.note(code, element.tag.start, element.name(), "");
        }
    }
    for tag in &tree.stray {
        builder.note("stray_close_tag", tag.start, &tag.name, "");
    }
    for &offset in &scanned.esm {
        builder.note("unsupported_syntax", offset, "", "");
    }

    let meta = CompilePassMeta {
        drawn: builder.drawn(),
        failures: builder.failures,
        notes: builder.notes,
        assets: builder.assets,
        first_follow_up: builder.first_follow_up,
    };
    (builder.out, meta)
}

fn collect_programs(text: &str, scanned: &Scan) -> Vec<String> {
    let mut programs: Vec<String> = Vec::new();
    let items = &scanned.items;
    for (index, item) in items.iter().enumerate() {
        let ScanItem::Tag(open) = item else {
            continue;
        };
        if open.kind != TagKind::Open || !RAW_TAGS.contains(&open.name.as_str()) {
            continue;
        }
        let end_slice = (index + 3).min(items.len());
        let close = items[index + 1..end_slice].iter().find_map(|later| match later {
            ScanItem::Tag(t) if t.kind == TagKind::Close && t.name == open.name => Some(t),
            _ => None,
        });
        let Some(close) = close else {
            continue;
        };
        let program = if open.name == "svg" {
            if !open.problems.is_empty() {
                continue;
            }
            match svg_program(&text[open.start..close.end]) {
                Ok(svg) => svg.program,
                Err(_) => continue,
            }
        } else {
            let prog = unfenced(&text[open.end..close.start]);
            let fallback_ok = matches!(
                open.attrs.get("fallback"),
                Some(AttrRaw::Str(s)) if !s.trim_matches(is_py_space).is_empty()
            );
            if !tag_attributes_ok(open) || !fallback_ok || prog.trim_matches(is_py_space).is_empty() {
                continue;
            }
            prog
        };
        if program.len() <= MAX_PROGRAM_BYTES {
            programs.push(program);
        }
    }
    programs
}

fn bind_writing_copies(compiled: &mut Compiled, local: &mut Map<String, Value>) {
    let drafts = compiled
        .data
        .get_mut(IMAGE_DATA_KEY)
        .and_then(Value::as_object_mut)
        .and_then(|generated| generated.remove("writing"));
    let Some(Value::Object(drafts_map)) = drafts else {
        return;
    };
    if drafts_map.is_empty() {
        return;
    }
    if compiled
        .data
        .get(IMAGE_DATA_KEY)
        .and_then(Value::as_object)
        .is_some_and(Map::is_empty)
    {
        compiled.data.remove(IMAGE_DATA_KEY);
    }

    let mut key = "__lp_writing".to_string();
    while local.contains_key(&key) {
        key.push('_');
    }
    let button_ids: Vec<String> = drafts_map.keys().cloned().collect();
    local.insert(key.clone(), Value::Object(drafts_map));
    for button_id in button_ids {
        if let Some(comp) = compiled
            .components
            .get_mut(&button_id)
            .and_then(Value::as_object_mut)
        {
            comp.insert(
                "tapAction".to_string(),
                call_action(
                    "copyText",
                    json!({"text": {"path": format!("/data/{key}/{button_id}")}}),
                ),
            );
        }
    }
}

fn finalize_sources_and_entities(
    compiled: &mut Compiled,
    sources_by_id: &HashMap<String, AnswerSource>,
    entities_by_id: &HashMap<String, AnswerEntity>,
    first_follow_up: Option<&str>,
) {
    let mut cited_order: IndexMap<String, usize> = IndexMap::new();
    let mut used_entities: Vec<String> = Vec::new();
    let mut seen_entities: HashSet<String> = HashSet::new();
    let mut visited: HashSet<String> = HashSet::new();

    fn scan_spans(
        spans: &mut [Value],
        sources_by_id: &HashMap<String, AnswerSource>,
        entities_by_id: &HashMap<String, AnswerEntity>,
        cited_order: &mut IndexMap<String, usize>,
        used_entities: &mut Vec<String>,
        seen_entities: &mut HashSet<String>,
    ) {
        for span in spans {
            let Some(span_obj) = span.as_object_mut() else {
                continue;
            };
            if let Some(cite_obj) = span_obj.get_mut("cite").and_then(Value::as_object_mut)
                && let Some(sid) = cite_obj.get("sourceId").and_then(Value::as_str)
                && sources_by_id.contains_key(sid)
            {
                let next_idx = cited_order.len() + 1;
                let idx = *cited_order.entry(sid.to_string()).or_insert(next_idx);
                cite_obj.insert("index".to_string(), json!(idx));
                span_obj.insert("text".to_string(), json!(format!("[{idx}]")));
            }
            if let Some(ent_obj) = span_obj.get("entity").and_then(Value::as_object)
                && let Some(eid) = ent_obj.get("entityId").and_then(Value::as_str)
                && entities_by_id.contains_key(eid)
                && seen_entities.insert(eid.to_string())
            {
                used_entities.push(eid.to_string());
            }
        }
    }

    fn walk(
        component_id: &str,
        compiled: &mut Compiled,
        sources_by_id: &HashMap<String, AnswerSource>,
        entities_by_id: &HashMap<String, AnswerEntity>,
        cited_order: &mut IndexMap<String, usize>,
        used_entities: &mut Vec<String>,
        seen_entities: &mut HashSet<String>,
        visited: &mut HashSet<String>,
    ) {
        if !visited.insert(component_id.to_string()) {
            return;
        }
        let child_ids: Vec<String> = {
            let Some(comp) = compiled
                .components
                .get_mut(component_id)
                .and_then(Value::as_object_mut)
            else {
                return;
            };
            let kind = comp
                .get("component")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if kind == RICH_TEXT {
                if let Some(spans) = comp.get_mut("content").and_then(Value::as_array_mut) {
                    scan_spans(
                        spans,
                        sources_by_id,
                        entities_by_id,
                        cited_order,
                        used_entities,
                        seen_entities,
                    );
                }
            } else if kind == TABLE {
                for section in ["header", "rows"] {
                    if let Some(rows) = comp.get_mut(section).and_then(Value::as_array_mut) {
                        for row in rows {
                            if let Some(cells) = row.as_array_mut() {
                                for cell in cells {
                                    if let Some(spans) =
                                        cell.get_mut("content").and_then(Value::as_array_mut)
                                    {
                                        scan_spans(
                                            spans,
                                            sources_by_id,
                                            entities_by_id,
                                            cited_order,
                                            used_entities,
                                            seen_entities,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
            comp.get("children")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        for cid in child_ids {
            walk(
                &cid,
                compiled,
                sources_by_id,
                entities_by_id,
                cited_order,
                used_entities,
                seen_entities,
                visited,
            );
        }
    }

    let tops = compiled.top.clone();
    for top_id in tops {
        walk(
            &top_id,
            compiled,
            sources_by_id,
            entities_by_id,
            &mut cited_order,
            &mut used_entities,
            &mut seen_entities,
            &mut visited,
        );
    }

    if !cited_order.is_empty() {
        let mut cited_list: Vec<Value> = Vec::with_capacity(cited_order.len());
        for (sid, idx) in cited_order {
            let s = &sources_by_id[&sid];
            let mut entry = Map::new();
            entry.insert("id".to_string(), json!(s.id));
            entry.insert("kind".to_string(), json!(s.kind));
            entry.insert("index".to_string(), json!(idx));
            entry.insert("title".to_string(), json!(s.title));
            if let Some(ref url) = s.url
                && !url.is_empty()
            {
                let norm = link_reference(url, MAX_HTTPS_URL_LENGTH);
                entry.insert("url".to_string(), json!(norm));
            }
            if let Some(ref site) = s.site
                && !site.is_empty()
            {
                entry.insert("site".to_string(), json!(site));
            }
            if let Some(ref fav) = s.favicon_url
                && !fav.is_empty()
            {
                let norm = image_reference(fav, None);
                entry.insert("faviconUrl".to_string(), json!(norm));
            }
            if let Some(ref excerpt) = s.excerpt
                && !excerpt.is_empty()
            {
                entry.insert("excerpt".to_string(), json!(excerpt));
            }
            if let Some(ref path) = s.path
                && !path.is_empty()
            {
                entry.insert("path".to_string(), json!(path));
            }
            if let Some(ls) = s.line_start {
                entry.insert("lineStart".to_string(), json!(ls));
            }
            if let Some(le) = s.line_end {
                entry.insert("lineEnd".to_string(), json!(le));
            }
            if let Some(ref preview) = s.preview {
                entry.insert("preview".to_string(), json!(preview));
                entry.insert(
                    "previewStartLine".to_string(),
                    json!(s.preview_start_line.unwrap_or(1)),
                );
            }
            if let Some(ref fname) = s.file_name
                && !fname.is_empty()
            {
                entry.insert("fileName".to_string(), json!(fname));
            }
            cited_list.push(Value::Object(entry));
        }

        let answer_obj = compiled
            .data
            .entry(IMAGE_DATA_KEY.to_string())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .unwrap();
        answer_obj.insert("sources".to_string(), Value::Array(cited_list));

        let panel_id = "sources".to_string();
        compiled.components.insert(
            panel_id.clone(),
            json!({
                "id": panel_id,
                "component": SOURCES_PANEL,
                "items": {"path": "/answer/sources"},
                "itemAction": {"functionCall": {"call": "openUrl", "args": {"url": {"path": "url"}}}},
            }),
        );
        let insert_idx = first_follow_up
            .and_then(|id| compiled.top.iter().position(|t| t == id))
            .unwrap_or(compiled.top.len());
        compiled.top.insert(insert_idx, panel_id);
    }

    if !used_entities.is_empty() {
        let mut entity_map = Map::new();
        for eid in used_entities {
            let e = &entities_by_id[&eid];
            let mut entry = Map::new();
            entry.insert("id".to_string(), json!(e.id));
            entry.insert("name".to_string(), json!(e.name));
            entry.insert("category".to_string(), json!(e.category));
            if let Some(ref img) = e.image_url
                && !img.is_empty()
            {
                let norm = image_reference(img, None);
                entry.insert("imageUrl".to_string(), json!(norm));
            }
            if let Some(ref sub) = e.subtitle
                && !sub.is_empty()
            {
                entry.insert("subtitle".to_string(), json!(sub));
            }
            if let Some(ref raw_fields) = e.fields
                && !raw_fields.is_empty()
            {
                let fields: Vec<Value> = raw_fields
                    .iter()
                    .map(|f| json!({"label": f.label, "value": f.value}))
                    .collect();
                entry.insert("fields".to_string(), Value::Array(fields));
            }
            if let Some(ref url) = e.url
                && !url.is_empty()
            {
                let norm = link_reference(url, MAX_HTTPS_URL_LENGTH);
                entry.insert("url".to_string(), json!(norm));
            }
            entity_map.insert(eid, Value::Object(entry));
        }

        let answer_obj = compiled
            .data
            .entry(IMAGE_DATA_KEY.to_string())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .unwrap();
        answer_obj.insert("entities".to_string(), Value::Object(entity_map));
    }
}

// -----------------------------------------------------------------------------
// Formula typesetting pass (mirrors typeset.py:349-470)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MathNote {
    pub code: String,
    pub ordinal: usize,
    pub display: bool,
    pub detail: String,
}

fn math_note_code(status: &str) -> &'static str {
    match status {
        "invalid" => "math_invalid",
        "limit" => "math_limit",
        "unsupported" => "math_unsupported",
        "timeout" => "math_timeout",
        _ => "math_unavailable",
    }
}

fn math_reason(code: &str) -> &'static str {
    match code {
        "math_invalid" => "is TeX the typesetter refuses; its source is shown instead",
        "math_limit" => "is over a typesetting limit; its source is shown instead",
        "math_unsupported" => {
            "uses a construct the typesetter does not draw like KaTeX yet; its source is shown instead"
        }
        "math_timeout" => "was not typeset in time; its source is shown instead",
        _ => "could not be typeset because the typesetter is not available; its source is shown instead",
    }
}

pub fn math_diagnostic(note: &MathNote) -> Value {
    let kind = if note.display { "block" } else { "inline" };
    let detail = if note.detail.is_empty() {
        String::new()
    } else {
        format!(" ({})", note.detail)
    };
    json!({
        "code": note.code,
        "path": "/answer",
        "message": format!("formula {} ({kind}) {}{detail}", note.ordinal, math_reason(&note.code)),
    })
}

struct TypesetCtx<'a> {
    glyphs: Map<String, Value>,
    spent: usize,
    cjk_spent: usize,
    notes: Vec<MathNote>,
    ordinal: usize,
    callbacks: &'a dyn HostCallbacks,
}

impl<'a> TypesetCtx<'a> {
    fn decide(&mut self, tex: &str, display: bool, block: bool) -> Option<Value> {
        self.ordinal += 1;
        let result = if tex.chars().count() > MAX_TEX_LENGTH {
            crate::TypesetOutput {
                status: "limit".to_string(),
                code: "TEX_LENGTH".to_string(),
                width: 0.0,
                height: 0.0,
                depth: 0.0,
                paths: String::new(),
                glyphs: Vec::new(),
            }
        } else if self.ordinal > MAX_ANSWER_FORMULAS {
            crate::TypesetOutput {
                status: "limit".to_string(),
                code: "ANSWER_FORMULAS".to_string(),
                width: 0.0,
                height: 0.0,
                depth: 0.0,
                paths: String::new(),
                glyphs: Vec::new(),
            }
        } else {
            self.callbacks
                .typeset_formula(tex, display)
                .unwrap_or(crate::TypesetOutput {
                    status: "unavailable".to_string(),
                    code: "NOT_INSTALLED".to_string(),
                    width: 0.0,
                    height: 0.0,
                    depth: 0.0,
                    paths: String::new(),
                    glyphs: Vec::new(),
                })
        };

        if result.status == "ok" {
            let new_glyphs: Vec<(&str, &str)> = result
                .glyphs
                .iter()
                .filter(|(name, _)| !self.glyphs.contains_key(name))
                .map(|(n, o)| (n.as_str(), o.as_str()))
                .collect();
            let cost = result.paths.len()
                + new_glyphs
                    .iter()
                    .map(|(n, o)| n.len() + o.len())
                    .sum::<usize>();
            let cjk_cost: usize = new_glyphs
                .iter()
                .filter(|(n, _)| n.starts_with("CJK-"))
                .map(|(_, o)| o.len())
                .sum();
            if self.spent + cost > MAX_ANSWER_GEOMETRY_BYTES {
                self.notes.push(MathNote {
                    code: "math_limit".to_string(),
                    ordinal: self.ordinal,
                    display: block,
                    detail: "ANSWER_BYTES".to_string(),
                });
                return None;
            }
            if self.cjk_spent + cjk_cost > MAX_ANSWER_CJK_BYTES {
                self.notes.push(MathNote {
                    code: "math_limit".to_string(),
                    ordinal: self.ordinal,
                    display: block,
                    detail: "CJK_BYTES".to_string(),
                });
                return None;
            }
            self.spent += cost;
            self.cjk_spent += cjk_cost;
            for (name, outline) in new_glyphs {
                self.glyphs
                    .insert(name.to_string(), Value::String(outline.to_string()));
            }
            let mut geom = Map::new();
            geom.insert("width".to_string(), json!(result.width));
            geom.insert("height".to_string(), json!(result.height));
            geom.insert("depth".to_string(), json!(result.depth));
            geom.insert("paths".to_string(), json!(result.paths));
            if !result.glyphs.is_empty() {
                geom.insert("glyphs".to_string(), json!({"path": GLYPHS_PATH}));
            }
            return Some(Value::Object(geom));
        }

        self.notes.push(MathNote {
            code: math_note_code(&result.status).to_string(),
            ordinal: self.ordinal,
            display: block,
            detail: result.code,
        });
        None
    }
}

pub fn typeset_formulas(compiled: &mut Compiled, callbacks: &dyn HostCallbacks) -> Vec<MathNote> {
    let mut ctx = TypesetCtx {
        glyphs: Map::new(),
        spent: 0,
        cjk_spent: 0,
        notes: Vec::new(),
        ordinal: 0,
        callbacks,
    };

    let overflow_ids: HashSet<String> = compiled.math_overflow.iter().cloned().collect();

    for (id, comp) in compiled.components.iter_mut() {
        let Some(comp_obj) = comp.as_object_mut() else {
            continue;
        };
        let kind = comp_obj
            .get("component")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if overflow_ids.contains(id) {
            ctx.ordinal += 1;
            ctx.notes.push(MathNote {
                code: "math_limit".to_string(),
                ordinal: ctx.ordinal,
                display: true,
                detail: "TEX_LENGTH".to_string(),
            });
        } else if kind == MATH {
            let tex = comp_obj
                .get("tex")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if let Some(geom) = ctx.decide(&tex, true, true) {
                comp_obj.insert("geometry".to_string(), geom);
            }
        } else if kind == RICH_TEXT {
            if let Some(spans) = comp_obj.get_mut("content").and_then(Value::as_array_mut)
                && spans.iter().any(|s| {
                    s.get("math")
                        .and_then(Value::as_object)
                        .is_some_and(|m| m.contains_key("display"))
                })
            {
                let taken = std::mem::take(spans);
                *spans = typeset_spans(taken, &mut |tex, disp, blk| ctx.decide(tex, disp, blk));
            }
        } else if kind == TABLE {
            for section in ["header", "rows"] {
                if let Some(rows) = comp_obj.get_mut(section).and_then(Value::as_array_mut) {
                    for row in rows {
                        if let Some(cells) = row.as_array_mut() {
                            for cell in cells {
                                if let Some(spans) =
                                    cell.get_mut("content").and_then(Value::as_array_mut)
                                    && spans.iter().any(|s| {
                                        s.get("math")
                                            .and_then(Value::as_object)
                                            .is_some_and(|m| m.contains_key("display"))
                                    })
                                {
                                    let taken = std::mem::take(spans);
                                    *spans = typeset_spans(taken, &mut |tex, disp, blk| {
                                        ctx.decide(tex, disp, blk)
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if !ctx.glyphs.is_empty() {
        let answer_obj = compiled
            .data
            .entry(GLYPH_DATA_KEY.to_string())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .unwrap();
        answer_obj.insert(GLYPH_GROUP.to_string(), Value::Object(ctx.glyphs));
    }

    ctx.notes
}

fn typeset_spans<F>(spans: Vec<Value>, decide: &mut F) -> Vec<Value>
where
    F: FnMut(&str, bool, bool) -> Option<Value>,
{
    let mut out: Vec<Value> = Vec::with_capacity(spans.len());
    for mut span in spans {
        let pending = span
            .get("math")
            .and_then(Value::as_object)
            .filter(|m| m.contains_key("display"))
            .map(|m| {
                let tex = m
                    .get("tex")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let display = m.get("display").and_then(Value::as_bool).unwrap_or(false);
                (tex, display)
            });

        if let Some((tex, display)) = pending {
            if let Some(geom) = decide(&tex, display, false) {
                if let Some(obj) = span.as_object_mut() {
                    obj.insert("math".to_string(), json!({"tex": tex, "geometry": geom}));
                }
                out.push(span);
                continue;
            }
            if let Some(obj) = span.as_object_mut() {
                obj.shift_remove("math");
            }
            let text = span
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let chars: Vec<char> = text.chars().collect();
            let mut offset = 0;
            while chars.len().saturating_sub(offset) > MAX_SPAN_LENGTH {
                let chunk: String = chars[offset..offset + MAX_SPAN_LENGTH].iter().collect();
                let mut piece = span.clone();
                if let Some(obj) = piece.as_object_mut() {
                    obj.insert("text".to_string(), Value::String(chunk));
                }
                out.push(piece);
                offset += MAX_SPAN_LENGTH;
            }
            let tail: String = chars[offset..].iter().collect();
            if let Some(obj) = span.as_object_mut() {
                obj.insert("text".to_string(), Value::String(tail));
            }
        }

        let can_merge = if let (Some(prev_obj), Some(curr_obj)) =
            (out.last().and_then(Value::as_object), span.as_object())
        {
            !prev_obj.contains_key("math")
                && !curr_obj.contains_key("math")
                && same_non_text_props(prev_obj, curr_obj)
                && prev_obj
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .chars()
                    .count()
                    + curr_obj
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .chars()
                        .count()
                    <= MAX_SPAN_LENGTH
        } else {
            false
        };

        if can_merge {
            let add_text = span
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if let Some(prev_obj) = out.last_mut().and_then(Value::as_object_mut) {
                let mut merged = prev_obj
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                merged.push_str(&add_text);
                prev_obj.insert("text".to_string(), Value::String(merged));
            }
        } else {
            out.push(span);
        }
    }
    out
}

fn same_non_text_props(a: &Map<String, Value>, b: &Map<String, Value>) -> bool {
    let a_count = a.keys().filter(|k| k.as_str() != "text").count();
    let b_count = b.keys().filter(|k| k.as_str() != "text").count();
    if a_count != b_count {
        return false;
    }
    a.iter()
        .filter(|(k, _)| k.as_str() != "text")
        .all(|(k, v)| b.get(k) == Some(v))
}
