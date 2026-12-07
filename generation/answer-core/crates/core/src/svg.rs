//! Turn an `<svg>` written in an LP-MDX answer into a script-block program that draws it.
//!
//! Mirrors `generation/src/littlepress_generation/answer/svg.py`.

use crate::mdx::scan::{is_py_space, py_split_whitespace};
use std::collections::HashMap;

use roxmltree::{Document, Node, NodeType};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const SVG_NS: &str = "http://www.w3.org/2000/svg";
pub const XLINK_NS: &str = "http://www.w3.org/1999/xlink";
pub const DEFAULT_FALLBACK: &str = "Image";
pub const MAX_NODES: i32 = 4000;
pub const MAX_DEPTH: usize = 64;
pub const MAX_USE_DEPTH: usize = 8;

/// Error returned when SVG markup cannot become a drawing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SvgError {
    pub code: String,
    pub detail: String,
}

impl SvgError {
    pub fn new(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            detail: detail.into(),
        }
    }
}

/// Result of compiling an `<svg>` element into a React/Aegis program and fallback text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SvgProgram {
    pub program: String,
    pub fallback: String,
}

/// Compile one `<svg>` element into a deterministic Aegis React program and its fallback text.
pub fn svg_program(markup: &str) -> Result<SvgProgram, SvgError> {
    let wrapped = wrap_and_check_declarations(markup)?;
    let doc = Document::parse(&wrapped).map_err(|_| SvgError::new("script_invalid", "xml"))?;
    let root = extract_svg_root(&doc)?;

    let mut ids: HashMap<String, Node<'_, '_>> = HashMap::new();
    collect_ids(root, &mut ids);

    let mut budget = MAX_NODES;
    let Some(mut tree) = convert_node(root, &ids, &mut budget, 0, &[], false)? else {
        return Err(SvgError::new("script_invalid", "root"));
    };

    let fallback = fallback_of(root);
    if let Value::Array(ref mut items) = tree
        && let Some(Value::Object(attributes)) = items.get_mut(1)
    {
        let aria_hidden_true = attributes
            .get("aria-hidden")
            .and_then(Value::as_str)
            .is_some_and(|v| v == "true");
        if !attributes.contains_key("aria-label") && !aria_hidden_true {
            attributes
                .entry("role".to_string())
                .or_insert_with(|| Value::String("img".to_string()));
            attributes.insert("aria-label".to_string(), Value::String(fallback.clone()));
        }
        let has_view_box = attributes.contains_key("viewBox");
        let style_entry = attributes
            .entry("style".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !style_entry.is_object() {
            *style_entry = Value::Object(Map::new());
        }
        if let Some(style) = style_entry.as_object_mut() {
            style
                .entry("max-width".to_string())
                .or_insert_with(|| Value::String("100%".to_string()));
            if has_view_box {
                style
                    .entry("height".to_string())
                    .or_insert_with(|| Value::String("auto".to_string()));
            }
        }
    }

    let tree_json = to_ascii_compact_json(&tree);
    let program = format!(
        "const SVG = {tree_json};\nfunction draw(node) {{\n  return typeof node === \"string\" ? node : React.createElement(node[0], node[1], ...node[2].map(draw));\n}}\nfunction App() {{\n  return draw(SVG);\n}}\n"
    );

    Ok(SvgProgram { program, fallback })
}

/// The fallback words an `<svg>` shows in place of itself, drawn or not.
pub fn svg_fallback(markup: &str) -> String {
    if let Ok(wrapped) = wrap_and_check_declarations(markup)
        && let Ok(doc) = Document::parse(&wrapped)
        && let Ok(root) = extract_svg_root(&doc)
    {
        return fallback_of(root);
    }

    let loose = strip_comments_and_escape_cdata(markup);
    let mut words = String::new();
    if let Some(opening) = match_svg_opening_tag(&loose)
        && let Some(label) = extract_aria_label(opening)
    {
        words = label;
    }
    if words.trim_matches(is_py_space).is_empty()
        && let Some(title_inner) = extract_loose_title(&loose)
    {
        words = strip_tags_to_space(&title_inner);
    }

    let decoded = html_escape::decode_html_entities(&words);
    collapse_and_cap(&decoded)
}

fn wrap_and_check_declarations(markup: &str) -> Result<String, SvgError> {
    let cleaned = strip_comments_and_cdata(markup);
    if has_disallowed_declaration(&cleaned) {
        return Err(SvgError::new("script_invalid", "declaration"));
    }
    Ok(format!(
        "<lp-svg xmlns:xlink=\"{XLINK_NS}\">{markup}</lp-svg>"
    ))
}

fn strip_comments_and_cdata(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("<!--") {
            if let Some(end) = after.find("-->") {
                rest = &after[end + 3..];
                continue;
            }
        } else if let Some(after) = rest.strip_prefix("<![CDATA[") {
            if let Some(end) = after.find("]]>") {
                rest = &after[end + 3..];
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

fn strip_comments_and_escape_cdata(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("<!--") {
            if let Some(end) = after.find("-->") {
                rest = &after[end + 3..];
                continue;
            }
        } else if let Some(after) = rest.strip_prefix("<![CDATA[") {
            if let Some(end) = after.find("]]>") {
                let inner = &after[..end];
                out.push_str(&html_escape::encode_double_quoted_attribute(inner));
                rest = &after[end + 3..];
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

fn has_disallowed_declaration(cleaned: &str) -> bool {
    let bytes = cleaned.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'<' {
            if bytes[i + 1] == b'!' {
                return true;
            }
            if bytes[i + 1] == b'?' {
                // Allowed only for `<?xml` followed by whitespace (case-insensitive).
                // Compare bytes: slicing `cleaned` by byte offsets would panic when the
                // target starts with a multi-byte character (e.g. `<?éé ?>`).
                let tail = &bytes[i + 2..];
                let is_xml_decl = tail.len() >= 4
                    && tail[..3].eq_ignore_ascii_case(b"xml")
                    && cleaned
                        .get(i + 5..)
                        .and_then(|rest| rest.chars().next())
                        .is_some_and(char::is_whitespace);
                if !is_xml_decl {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn extract_svg_root<'a, 'input>(
    doc: &'a Document<'input>,
) -> Result<Node<'a, 'input>, SvgError> {
    let wrapper = doc.root_element();
    let mut element_children = Vec::new();
    for child in wrapper.children() {
        match child.node_type() {
            NodeType::Element => element_children.push(child),
            NodeType::Text => {
                if child.text().is_some_and(|t| !t.trim_matches(is_py_space).is_empty()) {
                    return Err(SvgError::new("script_invalid", "root"));
                }
            }
            _ => {}
        }
    }
    if element_children.len() != 1 || local_name(element_children[0]) != Some("svg") {
        return Err(SvgError::new("script_invalid", "root"));
    }
    Ok(element_children[0])
}

fn local_name<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    if !node.is_element() {
        return None;
    }
    match node.tag_name().namespace() {
        None | Some(SVG_NS) => Some(node.tag_name().name()),
        Some(_) => None,
    }
}

fn collect_ids<'a, 'input>(node: Node<'a, 'input>, ids: &mut HashMap<String, Node<'a, 'input>>) {
    // Iterative: roxmltree has no nesting limit, so recursing here could overflow the stack
    // before `convert_node` ever reaches its `MAX_DEPTH` check.
    for desc in node.descendants().filter(|n| n.is_element()) {
        if let Some(id) = desc.attribute("id")
            && !id.is_empty()
        {
            ids.insert(id.to_string(), desc);
        }
    }
}

fn fallback_of(root: Node<'_, '_>) -> String {
    let mut words = root.attribute("aria-label").unwrap_or("").to_string();
    if words.trim_matches(is_py_space).is_empty()
        && let Some(title) = find_first_title(root)
    {
        words = collect_itertext(title);
    }
    collapse_and_cap(&words)
}

fn find_first_title<'a, 'input>(node: Node<'a, 'input>) -> Option<Node<'a, 'input>> {
    // Document-order walk without recursion (see `collect_ids`).
    node.descendants().find(|n| local_name(*n) == Some("title"))
}

fn collect_itertext(node: Node<'_, '_>) -> String {
    let mut out = String::new();
    for desc in node.descendants() {
        if desc.is_text()
            && let Some(text) = desc.text()
        {
            out.push_str(text);
        }
    }
    out
}

fn collapse_and_cap(words: &str) -> String {
    let collapsed = py_split_whitespace(words).collect::<Vec<_>>().join(" ");
    let capped: String = collapsed.chars().take(4096).collect();
    if capped.is_empty() {
        DEFAULT_FALLBACK.to_string()
    } else {
        capped
    }
}

fn href_of<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    node.attribute("href")
        .filter(|href| !href.is_empty())
        .or_else(|| node.attribute((XLINK_NS, "href")))
}

fn attributes_of(node: Node<'_, '_>, skip_id: bool) -> Map<String, Value> {
    let mut out = Map::new();
    for attr in node.attributes() {
        if attr.namespace().is_some() {
            continue;
        }
        let name = attr.name();
        if skip_id && name == "id" {
            continue;
        }
        // Byte-wise prefix check: `name[..2]` panics on attribute names that start with a
        // multi-byte character, which XML permits.
        if name
            .as_bytes()
            .get(..2)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"on"))
        {
            continue;
        }
        // Exact `href` like the Python original: SVG attribute names are case-sensitive, and the
        // HTML-namespace elements where `HREF` would fold are rejected above.
        if name == "class" || name == "href" {
            continue;
        }
        if name == "style" {
            out.insert(name.to_string(), Value::Object(parse_style(attr.value())));
        } else {
            out.insert(name.to_string(), Value::String(attr.value().to_string()));
        }
    }
    out
}

fn parse_style(value: &str) -> Map<String, Value> {
    let mut declarations = Map::new();
    for part in value.split(';') {
        if let Some((name, setting)) = part.split_once(':') {
            let trimmed_name = name.trim_matches(is_py_space);
            let trimmed_setting = setting.trim_matches(is_py_space);
            if !trimmed_name.is_empty()
                && !trimmed_setting.is_empty()
                && !is_unsafe_style_value(trimmed_setting)
            {
                declarations.insert(
                    trimmed_name.to_ascii_lowercase(),
                    Value::String(trimmed_setting.to_string()),
                );
            }
        }
    }
    declarations
}

/// Elements that can execute script, load external resources, or embed HTML. Model output must
/// never ship these (see AGENTS.md: no arbitrary scripts in surfaces), so `convert_node` drops
/// each one together with its subtree.
fn is_forbidden_element(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "script"
            | "style"
            | "foreignobject"
            | "iframe"
            | "embed"
            | "object"
            | "handler"
            | "link"
            | "meta"
            | "base"
            | "audio"
            | "video"
    )
}

/// A `style` declaration value that could fetch or execute: `url(...)` to anything but a
/// local `#fragment`, `expression(...)`, or a `javascript:` scheme.
fn is_unsafe_style_value(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if lower.contains("expression(") || lower.contains("javascript:") {
        return true;
    }
    let mut rest = lower.as_str();
    while let Some(at) = rest.find("url(") {
        let target = rest[at + 4..]
            .trim_start()
            .trim_start_matches(['"', '\''])
            .trim_start();
        if !target.starts_with('#') {
            return true;
        }
        rest = &rest[at + 4..];
    }
    false
}

fn is_text_tag(name: &str) -> bool {
    matches!(name, "text" | "tspan" | "title")
}

fn add_text(children: &mut Vec<Value>, text: &str, parent: &str) {
    if !text.is_empty() && (!text.trim_matches(is_py_space).is_empty() || (is_text_tag(parent) && !children.is_empty()))
    {
        children.push(Value::String(text.to_string()));
    }
}

fn convert_node(
    node: Node<'_, '_>,
    ids: &HashMap<String, Node<'_, '_>>,
    budget: &mut i32,
    depth: usize,
    uses: &[String],
    skip_id: bool,
) -> Result<Option<Value>, SvgError> {
    let Some(name) = local_name(node) else {
        return Ok(None);
    };
    if matches!(name, "symbol" | "desc" | "metadata") {
        return Ok(None);
    }
    if is_forbidden_element(name) {
        // Left out with everything inside it, and the rest of the drawing is kept. The pure-Python
        // compiler passed these through as data and the Aegis display drew each as a hidden or
        // empty stand-in; leaving them out here keeps their text, CSS and attributes out of the
        // program entirely.
        return Ok(None);
    }
    if name == "use" {
        return expand_use(node, ids, budget, depth, uses);
    }
    *budget -= 1;
    if *budget < 0 || depth >= MAX_DEPTH {
        return Err(SvgError::new("script_limit", "elements"));
    }

    let children = convert_children(node, name, ids, budget, depth, uses)?;
    let attrs = attributes_of(node, skip_id);
    Ok(Some(Value::Array(vec![
        Value::String(name.to_string()),
        Value::Object(attrs),
        Value::Array(children),
    ])))
}

fn convert_children(
    node: Node<'_, '_>,
    parent_name: &str,
    ids: &HashMap<String, Node<'_, '_>>,
    budget: &mut i32,
    depth: usize,
    uses: &[String],
) -> Result<Vec<Value>, SvgError> {
    let mut children: Vec<Value> = Vec::new();
    let mut text_buf = String::new();

    for child in node.children() {
        match child.node_type() {
            NodeType::Text => {
                if let Some(t) = child.text() {
                    text_buf.push_str(t);
                }
            }
            NodeType::Element => {
                if !text_buf.is_empty() {
                    add_text(&mut children, &text_buf, parent_name);
                    text_buf.clear();
                }
                if let Some(converted) = convert_node(child, ids, budget, depth + 1, uses, false)? {
                    children.push(converted);
                }
            }
            _ => {
                // Comments and PIs are dropped; adjacent text merges just like ElementTree.
            }
        }
    }
    if !text_buf.is_empty() {
        add_text(&mut children, &text_buf, parent_name);
    }

    Ok(children)
}

fn expand_use(
    element: Node<'_, '_>,
    ids: &HashMap<String, Node<'_, '_>>,
    budget: &mut i32,
    depth: usize,
    uses: &[String],
) -> Result<Option<Value>, SvgError> {
    let href = href_of(element).unwrap_or("");
    let target = href
        .strip_prefix('#')
        .and_then(|id| ids.get(id))
        .copied();
    let Some(target) = target else {
        return Ok(None);
    };
    if uses.iter().any(|seen| seen == href) || uses.len() >= MAX_USE_DEPTH {
        return Ok(None);
    }

    let mut placement = Map::new();
    for (k, v) in attributes_of(element, false) {
        if !matches!(k.as_str(), "x" | "y" | "width" | "height" | "id") {
            placement.insert(k, v);
        }
    }

    let x = element.attribute("x").unwrap_or("0");
    let y = element.attribute("y").unwrap_or("0");
    let mut next_uses = uses.to_vec();
    next_uses.push(href.to_string());

    if local_name(target) == Some("symbol") {
        let mut attrs = placement;
        attrs.insert("x".to_string(), Value::String(x.to_string()));
        attrs.insert("y".to_string(), Value::String(y.to_string()));
        attrs.insert(
            "width".to_string(),
            Value::String(element.attribute("width").unwrap_or("100%").to_string()),
        );
        attrs.insert(
            "height".to_string(),
            Value::String(element.attribute("height").unwrap_or("100%").to_string()),
        );
        for key in ["viewBox", "preserveAspectRatio"] {
            if let Some(val) = target.attribute(key) {
                attrs.insert(key.to_string(), Value::String(val.to_string()));
            }
        }

        // Matches Python creating a temporary `<g>` containing target's children and calling
        // `_convert(body, ..., depth=depth + 1)`.
        *budget -= 1;
        if *budget < 0 || depth + 1 >= MAX_DEPTH {
            return Err(SvgError::new("script_limit", "elements"));
        }
        let body_children = convert_children(target, "g", ids, budget, depth + 1, &next_uses)?;
        return Ok(Some(Value::Array(vec![
            Value::String("svg".to_string()),
            Value::Object(attrs),
            Value::Array(body_children),
        ])));
    }

    let Some(converted) = convert_node(target, ids, budget, depth + 1, &next_uses, true)? else {
        return Ok(None);
    };
    *budget -= 1;
    let move_part = if x != "0" || y != "0" {
        format!("translate({x} {y})")
    } else {
        String::new()
    };
    let existing_transform = placement
        .shift_remove("transform")
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    let transform = [existing_transform.as_str(), move_part.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if !transform.is_empty() {
        placement.insert("transform".to_string(), Value::String(transform));
    }

    Ok(Some(Value::Array(vec![
        Value::String("g".to_string()),
        Value::Object(placement),
        Value::Array(vec![converted]),
    ])))
}

/// Serialize JSON identically to Python `json.dumps(val, ensure_ascii=True, separators=(",", ":"))`.
pub fn to_ascii_compact_json(value: &Value) -> String {
    let raw = serde_json::to_string(value).expect("Value serialization cannot fail");
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let cp = ch as u32;
        if cp <= 0x7F {
            out.push(ch);
        } else if cp <= 0xFFFF {
            out.push_str(&format!("\\u{cp:04x}"));
        } else {
            let mut buf = [0u16; 2];
            for unit in ch.encode_utf16(&mut buf) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

fn match_svg_opening_tag(loose: &str) -> Option<&str> {
    if !loose.starts_with("<svg") {
        return None;
    }
    let bytes = loose.as_bytes();
    let mut i = 4;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(&loose[..=i]);
        }
        i += 1;
    }
    Some(loose)
}

fn extract_aria_label(opening: &str) -> Option<String> {
    let needle = "aria-label";
    let bytes = opening.as_bytes();
    let mut pos = 0;
    while let Some(rel) = opening[pos..].find(needle) {
        let start = pos + rel;
        let prev_ok = start == 0
            || !(bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'_');
        let after = start + needle.len();
        let next_ok = after >= bytes.len()
            || !(bytes[after].is_ascii_alphanumeric() || bytes[after] == b'_');
        if prev_ok && next_ok {
            let mut i = after;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'=' {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                    let quote = bytes[i];
                    let val_start = i + 1;
                    if let Some(end_rel) = opening[val_start..].find(quote as char) {
                        return Some(opening[val_start..val_start + end_rel].to_string());
                    }
                }
            }
        }
        pos = start + 1;
    }
    None
}

fn extract_loose_title(loose: &str) -> Option<String> {
    let mut pos = 0;
    while let Some(rel) = loose[pos..].find("<title") {
        let start = pos + rel;
        let after = start + 6;
        let rest = &loose[after..];
        let is_tag = rest.starts_with('>')
            || rest.chars().next().is_some_and(char::is_whitespace);
        if is_tag
            && let Some(gt) = rest.find('>')
        {
            let content_start = after + gt + 1;
            let content_rest = &loose[content_start..];
            let mut search = 0;
            while let Some(close_rel) = content_rest[search..].find("</title") {
                let close_start = search + close_rel;
                let after_close = &content_rest[close_start + 7..];
                let trimmed = after_close.trim_start();
                if trimmed.starts_with('>') {
                    return Some(content_rest[..close_start].to_string());
                }
                search = close_start + 1;
            }
        }
        pos = start + 1;
    }
    None
}

fn strip_tags_to_space(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                out.push(' ');
            }
        } else if ch == '<' {
            in_tag = true;
        } else {
            out.push(ch);
        }
    }
    out
}
