//! LP-MDX block, layout, table, media, popover, segmented-control, writing-block,
//! and follow-up component emitters.
//!
//! Mirrors lines 1573–2441 and 3113–3148 of
//! `generation/src/littlepress_generation/answer/mdx.py`.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::{Map, Value, json};

use crate::host_values::{
    MAX_HTTPS_URL_LENGTH, display_text, image_reference, link_reference, stable_id,
};
use crate::json_pointer::resolve_pointer_ref;
use crate::markdown::{
    CODE_BLOCK, DIVIDER, IMAGE, LIST, LIST_ITEM, MATH, MAX_CELL_SPANS, MAX_SPANS,
    MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, MarkdownBuilder, RICH_TEXT, STACK, TABLE, plain_text,
};
use crate::markdown_parser::{mdx_parser, softbreaks_to_hardbreaks};
use crate::mdx::icons::is_valid_icon;
use crate::mdx::scan::{is_py_space, AstNode, AttrRaw, Element, py_split_whitespace};
use crate::mdx::state::{
    AEGIS, BUTTON, CARD, CAROUSEL_ITEMS, CHECKBOX, CHIP, CHOICE_GROUP, DATA_KEY, DATA_PREFIX,
    Degrade, FLOW, FORM, GRID, ICON, IMAGE_DATA_KEY, INPUT, JournalEntry, MAX_CAROUSEL_LABEL,
    MAX_FOOTER_ROWS, MAX_HEADER_ROWS, MAX_LIST_ITEMS, MAX_POPOVER_CLOSE_LABEL, MAX_POPOVER_LABEL,
    MEDIA_FRAME, MdxBuilder, PAGER, POPOVER, ReadValue, SELECT, SLIDER, TABS, TAP_ATTRIBUTES,
    plain_escape,
};
use crate::registry::{MAX_CAROUSEL_ITEMS, MAX_FOLLOW_UPS, MAX_SEGMENTS};

const GAPS: &[&str] = &["xs", "sm", "md", "lg"];

fn text_tone(color: &str) -> &'static str {
    match color {
        "default" => "default",
        "muted" | "secondary" => "muted",
        "accent" => "accent",
        "info" => "info",
        "positive" | "success" => "positive",
        "warning" => "warning",
        "danger" => "danger",
        _ => "default",
    }
}

fn chip_tone(color: &str) -> &'static str {
    match color {
        "default" | "secondary" => "default",
        "accent" => "accent",
        "info" => "info",
        "positive" | "success" => "positive",
        "warning" => "warning",
        "danger" => "danger",
        _ => "default",
    }
}

fn icon_tone(color: &str) -> &'static str {
    text_tone(color)
}

fn card_tone(background: &str) -> &'static str {
    match background {
        "surface" => "default",
        "muted" => "tonal",
        "accent" => "accent",
        "info" => "info",
        "positive" | "success" => "positive",
        "warning" => "warning",
        "danger" => "danger",
        _ => "default",
    }
}

fn card_padding(padding: &str) -> &'static str {
    match padding {
        "sm" => "compact",
        "md" => "standard",
        "lg" => "spacious",
        _ => "standard",
    }
}

fn stack_background(bg: &str) -> &str {
    if bg == "success" { "positive" } else { bg }
}

fn is_control_component(name: &str) -> bool {
    matches!(name, INPUT | SELECT | CHECKBOX | CHOICE_GROUP | SLIDER)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

/// Python `textwrap.dedent` equivalent.
pub fn dedent(text: &str) -> String {
    let mut cleaned = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let (body, nl) = match line.strip_suffix('\n') {
            Some(b) => (b, "\n"),
            None => (line, ""),
        };
        if body.bytes().all(|b| b == b' ' || b == b'\t') {
            cleaned.push_str(nl);
        } else {
            cleaned.push_str(body);
            cleaned.push_str(nl);
        }
    }

    let mut margin: Option<&str> = None;
    for line in cleaned.split('\n') {
        if line.is_empty() {
            continue;
        }
        let indent_len = line
            .bytes()
            .take_while(|&b| b == b' ' || b == b'\t')
            .count();
        if indent_len == line.len() {
            continue;
        }
        let indent = &line[..indent_len];
        margin = match margin {
            None => Some(indent),
            Some(m) if indent.starts_with(m) => Some(m),
            Some(m) if m.starts_with(indent) => Some(indent),
            Some(m) => {
                let common = m
                    .bytes()
                    .zip(indent.bytes())
                    .take_while(|(a, b)| a == b)
                    .count();
                Some(&m[..common])
            }
        };
    }

    let Some(margin) = margin else {
        return cleaned;
    };
    if margin.is_empty() {
        return cleaned;
    }

    let mut out = String::with_capacity(cleaned.len());
    for line in cleaned.split_inclusive('\n') {
        if let Some(stripped) = line.strip_prefix(margin) {
            out.push_str(stripped);
        } else {
            out.push_str(line);
        }
    }
    out
}

impl<'a> MdxBuilder<'a> {
    pub fn text_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let (role, level, kind) = match node.name() {
            "text" => {
                let size = values.get("size").and_then(Value::as_str).unwrap_or("md");
                let role = match size {
                    "xs" | "sm" => "caption",
                    "lg" => "heading",
                    _ => "body",
                };
                (role, None, "p")
            }
            "title" => {
                let size = values.get("size").and_then(Value::as_str).unwrap_or("md");
                let role = match size {
                    "sm" | "md" => "heading",
                    "lg" => "title",
                    "xl" => "display",
                    _ => "heading",
                };
                let level = if role == "heading" { 2 } else { 1 };
                (role, Some(level), "h")
            }
            _ => ("caption", None, "p"),
        };

        let mut look: IndexMap<&str, Value> = IndexMap::new();
        if let Some(color) = values.get("color").and_then(Value::as_str) {
            look.insert("tone", json!(text_tone(color)));
        }
        if let Some(align) = values.get("align").or_else(|| values.get("textAlign")) {
            look.insert("align", align.clone());
        }

        let spans = self.inline_content(&node.children);
        let mut ids = Vec::new();
        let mut start = 0;
        while start < spans.len() {
            let end = (start + MAX_SPANS).min(spans.len());
            let mut comp = Map::new();
            comp.insert("id".to_string(), json!(self.next_id(parent, kind)));
            comp.insert("component".to_string(), json!(RICH_TEXT));
            comp.insert("role".to_string(), json!(role));
            for (k, v) in &look {
                comp.insert((*k).to_string(), v.clone());
            }
            comp.insert("content".to_string(), Value::Array(spans[start..end].to_vec()));
            if let Some(lvl) = level {
                comp.insert("headingLevel".to_string(), json!(lvl));
            }
            ids.push(self.add(parent, Value::Object(comp)));
            start = end;
        }
        ids
    }

    pub fn container(
        &mut self,
        node: &Element,
        parent: Option<&str>,
        kind: &str,
        props: Value,
        children: Option<&[AstNode]>,
        item_tag: Option<&str>,
    ) -> Vec<String> {
        let block_id = self.next_id(parent, kind);
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        if let Value::Object(map) = props {
            for (k, v) in map {
                comp.insert(k, v);
            }
        }
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        self.add(parent, Value::Object(comp));

        let outer = self.item_tag.take();
        self.item_tag = item_tag.map(str::to_string);
        let slice = children.unwrap_or(&node.children);
        let child_ids = self.block_content(slice, Some(&block_id), false);
        self.item_tag = outer;

        if child_ids.is_empty() {
            self.drop_block(parent, &block_id);
            return Vec::new();
        }
        if let Some(obj) = self.out.components.get_mut(&block_id).and_then(Value::as_object_mut) {
            obj.insert(
                "children".to_string(),
                Value::Array(child_ids.into_iter().map(Value::String).collect()),
            );
        }
        vec![block_id]
    }

    pub fn stack(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let horizontal = node.name() == "row"
            || (node.name() == "box"
                && values.get("direction").and_then(Value::as_str) == Some("row"));
        let mut props = Map::new();
        props.insert("component".to_string(), json!(STACK));
        props.insert(
            "axis".to_string(),
            json!(if horizontal { "horizontal" } else { "vertical" }),
        );
        props.insert(
            "gap".to_string(),
            values
                .get("gap")
                .cloned()
                .unwrap_or_else(|| json!(if horizontal { "sm" } else { "md" })),
        );
        props.insert(
            "align".to_string(),
            values
                .get("align")
                .cloned()
                .unwrap_or_else(|| json!(if horizontal { "center" } else { "stretch" })),
        );
        props.insert(
            "justify".to_string(),
            values
                .get("justify")
                .cloned()
                .unwrap_or_else(|| json!("start")),
        );
        props.insert(
            "wrap".to_string(),
            values.get("wrap").cloned().unwrap_or_else(|| json!(false)),
        );
        for key in ["padding", "border", "radius"] {
            if let Some(val) = values.get(key) {
                props.insert(key.to_string(), val.clone());
            }
        }
        if let Some(bg) = values.get("background").and_then(Value::as_str) {
            props.insert("background".to_string(), json!(stack_background(bg)));
        }

        if horizontal
            && node
                .children
                .iter()
                .any(|c| matches!(c, AstNode::Element(el) if el.name() == "spacer"))
        {
            return self.spaced_row(node, props, parent);
        }
        self.container(node, parent, "s", Value::Object(props), None, None)
    }

    pub fn spaced_row(
        &mut self,
        node: &Element,
        props: Map<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let mut groups: Vec<Vec<AstNode>> = vec![Vec::new()];
        let mut least: Option<String> = None;

        for child in &node.children {
            match child {
                AstNode::Element(el) if el.name() == "spacer" => {
                    let size = match self.attributes(el) {
                        Ok(vals) => vals.get("minSize").and_then(Value::as_str).map(str::to_string),
                        Err(reason) => {
                            self.note(reason.code, el.tag.start, el.name(), reason.attr);
                            None
                        }
                    };
                    if let Some(s) = size {
                        let s_idx = GAPS.iter().position(|&g| g == s).unwrap_or(0);
                        let l_idx = least
                            .as_deref()
                            .and_then(|l| GAPS.iter().position(|&g| g == l));
                        if l_idx.is_none_or(|li| s_idx > li) {
                            least = Some(s);
                        }
                    }
                    groups.push(Vec::new());
                }
                _ => {
                    groups.last_mut().unwrap().push(child.clone());
                }
            }
        }

        let block_id = self.next_id(parent, "s");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        for (k, v) in &props {
            comp.insert(k.clone(), v.clone());
        }
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        self.add(parent, Value::Object(comp));

        let mut drawn: Vec<(usize, Vec<String>)> = Vec::new();
        for (index, group) in groups.iter().enumerate() {
            let ids = self.block_content(group, Some(&block_id), false);
            if !ids.is_empty() {
                drawn.push((index, ids));
            }
        }

        if drawn.is_empty() {
            self.drop_block(parent, &block_id);
            return Vec::new();
        }

        let (new_justify, new_gap) = if drawn.len() > 1 {
            ("between", least)
        } else {
            let index = drawn[0].0;
            let before = index > 0;
            let after = index < groups.len() - 1;
            let j = if before && after {
                "center"
            } else if before {
                "end"
            } else {
                "start"
            };
            (j, None)
        };

        let mut final_children: Vec<Value> = Vec::new();
        let drawn_len = drawn.len();
        for (order, (_, mut ids)) in drawn.into_iter().enumerate() {
            if ids.len() > 1 && drawn_len > 1 {
                let group_id = self.next_id(Some(&block_id), "s");
                let mut inner = Map::new();
                inner.insert("id".to_string(), json!(group_id));
                for (k, v) in &props {
                    if !matches!(k.as_str(), "padding" | "background" | "border" | "radius") {
                        inner.insert(k.clone(), v.clone());
                    }
                }
                let side = if order == 0 {
                    "start"
                } else if order == drawn_len - 1 {
                    "end"
                } else {
                    "center"
                };
                inner.insert("justify".to_string(), json!(side));
                inner.insert(
                    "children".to_string(),
                    Value::Array(ids.into_iter().map(Value::String).collect()),
                );
                self.out
                    .components
                    .insert(group_id.clone(), Value::Object(inner));
                ids = vec![group_id];
            }
            for id in ids {
                final_children.push(Value::String(id));
            }
        }

        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("justify".to_string(), json!(new_justify));
            if let Some(g) = new_gap {
                obj.insert("gap".to_string(), json!(g));
            }
            obj.insert("children".to_string(), Value::Array(final_children));
        }

        vec![block_id]
    }

    pub fn grid(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
        min_item_width: &str,
    ) -> Vec<String> {
        let columns = values.get("columns").and_then(Value::as_i64).unwrap_or(2);
        let gap = values
            .get("gap")
            .cloned()
            .unwrap_or_else(|| json!("md"));
        let ids = self.container(
            node,
            parent,
            "g",
            json!({
                "component": GRID,
                "columns": columns,
                "gap": gap,
                "minItemWidth": min_item_width,
            }),
            None,
            Some("grid-item"),
        );
        if let Some(gid) = ids.first() {
            let child_ids: Vec<String> = self
                .out
                .components
                .get(gid)
                .and_then(|c| c.get("children"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let spans: Vec<Map<String, Value>> = child_ids
                .iter()
                .map(|c| self.cell_layouts.get(c).cloned().unwrap_or_default())
                .collect();
            if spans.iter().any(|s| !s.is_empty()) {
                let item_spans: Vec<Value> = spans
                    .into_iter()
                    .map(|span| {
                        let mut entry = Map::new();
                        let col_span = span.get("columns").and_then(Value::as_i64).unwrap_or(1);
                        let clamped = col_span.min(columns);
                        if clamped > 1 {
                            entry.insert("columns".to_string(), json!(clamped));
                        }
                        let row_span = span.get("rows").and_then(Value::as_i64).unwrap_or(1);
                        if row_span > 1 {
                            entry.insert("rows".to_string(), json!(row_span));
                        }
                        Value::Object(entry)
                    })
                    .collect();
                if let Some(obj) = self
                    .out
                    .components
                    .get_mut(gid)
                    .and_then(Value::as_object_mut)
                {
                    obj.insert("itemSpans".to_string(), Value::Array(item_spans));
                }
            }
        }
        ids
    }

    pub fn flow(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let columns = values.get("columns").and_then(Value::as_i64).unwrap_or(2);
        let gap = values
            .get("gap")
            .cloned()
            .unwrap_or_else(|| json!("md"));
        let ids = self.container(
            node,
            parent,
            "f",
            json!({
                "component": FLOW,
                "columns": columns,
                "gap": gap,
                "minItemWidth": "medium",
            }),
            None,
            Some("flow-item"),
        );
        if let Some(fid) = ids.first() {
            let child_ids: Vec<String> = self
                .out
                .components
                .get(fid)
                .and_then(|c| c.get("children"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let layouts: Vec<Map<String, Value>> = child_ids
                .iter()
                .map(|c| self.cell_layouts.get(c).cloned().unwrap_or_default())
                .collect();
            if layouts.iter().any(|l| !l.is_empty()) {
                let arr: Vec<Value> = layouts.into_iter().map(Value::Object).collect();
                if let Some(obj) = self
                    .out
                    .components
                    .get_mut(fid)
                    .and_then(Value::as_object_mut)
                {
                    obj.insert("itemLayouts".to_string(), Value::Array(arr));
                }
            }
        }
        ids
    }

    pub fn cell(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let mut ids = self.container(
            node,
            parent,
            "s",
            json!({
                "component": STACK,
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
            }),
            None,
            None,
        );
        if ids.is_empty() {
            return Vec::new();
        }
        let cell_id = ids[0].clone();
        let children: Vec<String> = self
            .out
            .components
            .get(&cell_id)
            .and_then(|c| c.get("children"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        if children.len() == 1 {
            let only_child_id = &children[0];
            let child_has_visible = self
                .out
                .components
                .get(only_child_id)
                .is_some_and(|c| c.get("visible").is_some());
            if !node.tag.attrs.contains_key("visible") || !child_has_visible {
                self.drop_block(parent, &cell_id);
                ids = children;
            }
        }

        let mut layout = Map::new();
        if node.name() == "grid-item" {
            if let Some(span) = values.get("span").and_then(Value::as_i64)
                && span > 1
            {
                layout.insert("columns".to_string(), json!(span));
            }
            if let Some(row_span) = values.get("rowSpan").and_then(Value::as_i64)
                && row_span > 1
            {
                layout.insert("rows".to_string(), json!(row_span));
            }
        } else {
            if let Some(span) = values.get("span").and_then(Value::as_i64)
                && span > 1
            {
                layout.insert("fullWidth".to_string(), json!(true));
            }
            if let Some(ar) = values.get("aspectRatio") {
                layout.insert("aspectRatio".to_string(), ar.clone());
            }
        }
        if !layout.is_empty() {
            self.journal.0.push(JournalEntry::Cell { id: ids[0].clone() });
            self.cell_layouts.insert(ids[0].clone(), layout);
        }
        ids
    }

    pub fn card_props(&self, values: &IndexMap<String, Value>) -> Value {
        let background = values
            .get("background")
            .and_then(Value::as_str)
            .unwrap_or("surface");
        let padding = values
            .get("padding")
            .and_then(Value::as_str)
            .unwrap_or("md");
        let mut props = Map::new();
        props.insert("component".to_string(), json!(CARD));
        props.insert("tone".to_string(), json!(card_tone(background)));
        props.insert("padding".to_string(), json!(card_padding(padding)));
        for key in ["variant", "radius"] {
            if let Some(val) = values.get(key) {
                props.insert(key.to_string(), val.clone());
            }
        }
        Value::Object(props)
    }

    pub fn card(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
        children: &[AstNode],
    ) -> Vec<String> {
        let props = self.card_props(values);
        self.container(node, parent, "k", props, Some(children), None)
    }

    fn subtree_components(&self, root_ids: &[String]) -> Vec<&Value> {
        let mut found = Vec::new();
        let mut pending: Vec<&str> = root_ids.iter().map(String::as_str).collect();
        let mut seen: HashSet<&str> = HashSet::new();
        while let Some(cid) = pending.pop() {
            if !seen.insert(cid) {
                continue;
            }
            let Some(comp) = self.out.components.get(cid) else {
                continue;
            };
            found.push(comp);
            if let Some(children) = comp.get("children").and_then(Value::as_array) {
                for child in children {
                    if let Some(id) = child.as_str() {
                        pending.push(id);
                    }
                }
            }
        }
        found
    }

    fn has_interactive_trigger_content(&self, root_ids: &[String]) -> bool {
        let action_keys = ["tapAction", "action", "itemAction", "submitAction"];
        for comp in self.subtree_components(root_ids) {
            let kind = comp.get("component").and_then(Value::as_str).unwrap_or("");
            if matches!(
                kind,
                BUTTON | POPOVER | FORM | TABS | AEGIS | CODE_BLOCK
            ) || is_control_component(kind)
            {
                return true;
            }
            if action_keys.iter().any(|k| comp.get(*k).is_some()) {
                return true;
            }
            if kind == RICH_TEXT {
                if let Some(spans) = comp.get("content").and_then(Value::as_array)
                    && spans
                        .iter()
                        .any(|s| s.as_object().is_some_and(|o| o.contains_key("action")))
                {
                    return true;
                }
            } else if kind == TABLE {
                for group in ["header", "rows"] {
                    if let Some(rows) = comp.get(group).and_then(Value::as_array) {
                        for row in rows {
                            if let Some(cells) = row.as_array() {
                                for cell in cells {
                                    if let Some(spans) =
                                        cell.get("content").and_then(Value::as_array)
                                        && spans.iter().any(|s| {
                                            s.as_object().is_some_and(|o| o.contains_key("action"))
                                        })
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

    pub fn popover_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        if self.in_popover {
            return Err(Degrade::detail("misplaced_tag", "popover"));
        }
        let mut trigger_node: Option<&Element> = None;
        let mut content_node: Option<&Element> = None;
        for entry in &node.children {
            match entry {
                AstNode::Text(t) => {
                    if !self.text[t.start..t.end].trim_matches(is_py_space).is_empty() {
                        return Err(Degrade::detail("misplaced_tag", "text"));
                    }
                }
                AstNode::Element(el) if el.name() == "popover-trigger" => {
                    if trigger_node.is_some() {
                        return Err(Degrade::detail("misplaced_tag", "popover-trigger"));
                    }
                    trigger_node = Some(el);
                }
                AstNode::Element(el) if el.name() == "popover-content" => {
                    if content_node.is_some() {
                        return Err(Degrade::detail("misplaced_tag", "popover-content"));
                    }
                    content_node = Some(el);
                }
                AstNode::Element(el) => {
                    return Err(Degrade::detail("misplaced_tag", el.name()));
                }
            }
        }
        let trigger_node =
            trigger_node.ok_or_else(|| Degrade::detail("misplaced_tag", "popover-trigger"))?;
        let content_node =
            content_node.ok_or_else(|| Degrade::detail("misplaced_tag", "popover-content"))?;

        self.attributes(trigger_node)?;
        self.attributes(content_node)?;

        let label = match values.get("label").and_then(Value::as_str) {
            Some(raw) => {
                let trimmed = raw.trim_matches(is_py_space);
                if trimmed.is_empty() || trimmed.chars().count() > MAX_POPOVER_LABEL {
                    return Err(Degrade::attr("invalid_attribute", "label"));
                }
                Some(trimmed.to_string())
            }
            None => None,
        };
        let close_label = match values.get("closeLabel").and_then(Value::as_str) {
            Some(raw) => {
                let trimmed = raw.trim_matches(is_py_space);
                if trimmed.is_empty() || trimmed.chars().count() > MAX_POPOVER_CLOSE_LABEL {
                    return Err(Degrade::attr("invalid_attribute", "closeLabel"));
                }
                Some(trimmed.to_string())
            }
            None => None,
        };

        let block_id = self.next_id(parent, "c");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        comp.insert("component".to_string(), json!(POPOVER));
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        if let Some(placement) = values.get("placement") {
            comp.insert("placement".to_string(), placement.clone());
        }
        if let Some(lbl) = label {
            comp.insert("label".to_string(), json!(lbl));
        }
        if let Some(cl) = close_label {
            comp.insert("closeLabel".to_string(), json!(cl));
        }
        self.add(parent, Value::Object(comp));

        self.in_popover = true;
        let result = (|| -> Result<(String, String, Option<Value>, Option<Value>, Option<Value>), Degrade> {
            let non_ws: Vec<&AstNode> = trigger_node
                .children
                .iter()
                .filter(|child| !matches!(child, AstNode::Text(t) if self.text[t.start..t.end].trim_matches(is_py_space).is_empty()))
                .collect();

            let mut trigger_variant = None;
            let mut trigger_intent = None;
            let mut trigger_size = None;

            let trigger_id = if non_ws.len() == 1
                && let AstNode::Element(btn_node) = non_ws[0]
                && btn_node.name() == "button"
            {
                let btn_values = self.attributes(btn_node)?;
                let forbidden_list: Vec<&str> = TAP_ATTRIBUTES
                    .iter()
                    .copied()
                    .chain([
                        "submit",
                        "type",
                        "payload",
                        "value",
                        "disabled",
                        "visible",
                        "block",
                        "fullWidth",
                    ])
                    .collect();
                if let Some(&bad) = forbidden_list.iter().find(|&&a| btn_values.contains_key(a)) {
                    return Err(Degrade::attr("invalid_attribute", bad));
                }
                let btn_label = btn_values
                    .get("label")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| self.plain(&btn_node.children));
                if btn_label.is_empty() {
                    return Err(Degrade::attr("invalid_attribute", "label"));
                }
                trigger_variant = btn_values.get("variant").cloned();
                trigger_intent = btn_values.get("intent").cloned();
                trigger_size = btn_values.get("size").cloned();
                let tid = self.next_id(Some(&block_id), "p");
                self.add(
                    Some(&block_id),
                    json!({
                        "id": tid,
                        "component": RICH_TEXT,
                        "role": "body",
                        "content": [{"text": truncate_chars(&btn_label, 4000)}],
                    }),
                );
                tid
            } else {
                let trigger_ids = self.block_content(&trigger_node.children, Some(&block_id), false);
                if trigger_ids.is_empty() || self.has_interactive_trigger_content(&trigger_ids) {
                    return Err(Degrade::detail("misplaced_tag", "popover-trigger"));
                }
                if trigger_ids.len() == 1 {
                    trigger_ids[0].clone()
                } else {
                    let tid = self.next_id(Some(&block_id), "s");
                    self.add(
                        Some(&block_id),
                        json!({
                            "id": tid,
                            "component": STACK,
                            "axis": "horizontal",
                            "gap": "xs",
                            "align": "center",
                            "justify": "start",
                            "wrap": true,
                            "children": trigger_ids,
                        }),
                    );
                    tid
                }
            };

            let fields_before = self.form.as_ref().map(|f| f.fields.len()).unwrap_or(0);
            let submit_before = self.form.as_ref().and_then(|f| f.submit_label.clone());
            let content_ids = self.block_content(&content_node.children, Some(&block_id), false);
            if content_ids.is_empty() {
                return Err(Degrade::detail("misplaced_tag", "popover-content"));
            }
            if let Some(f) = &self.form
                && (f.fields.len() > fields_before
                    || f.submit_label != submit_before
                    || f.submit_failed)
            {
                return Err(Degrade::detail("misplaced_tag", "popover"));
            }
            let content_id = if content_ids.len() == 1 {
                content_ids[0].clone()
            } else {
                let cid = self.next_id(Some(&block_id), "s");
                self.add(
                    Some(&block_id),
                    json!({
                        "id": cid,
                        "component": STACK,
                        "axis": "vertical",
                        "gap": "sm",
                        "align": "stretch",
                        "justify": "start",
                        "wrap": false,
                        "children": content_ids,
                    }),
                );
                cid
            };
            Ok((
                trigger_id,
                content_id,
                trigger_variant,
                trigger_intent,
                trigger_size,
            ))
        })();
        self.in_popover = false;

        let (trigger_id, content_id, tv, ti, ts) = result?;
        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            if let Some(v) = tv {
                obj.insert("triggerVariant".to_string(), v);
            }
            if let Some(v) = ti {
                obj.insert("triggerIntent".to_string(), v);
            }
            if let Some(v) = ts {
                obj.insert("triggerSize".to_string(), v);
            }
            obj.insert("children".to_string(), json!([trigger_id, content_id]));
        }
        Ok(vec![block_id])
    }

    pub fn segmented_control(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        if values.contains_key("bind") {
            if values.contains_key("default") {
                return Err(Degrade::attr("invalid_attribute", "default"));
            }
            return self.control_block(node, values, parent);
        }
        for attr in ["label", "name", "required", "disabled", "options"] {
            if values.contains_key(attr) {
                return Err(Degrade::attr("invalid_attribute", attr));
            }
        }
        let segments = self.only(node, &["segment"])?;
        if segments.is_empty() {
            return Err(Degrade::detail("misplaced_tag", "segment"));
        }
        if segments.len() > MAX_SEGMENTS {
            return Err(Degrade::code("too_large"));
        }
        let block_id = self.next_id(parent, "w");
        self.add(
            parent,
            json!({
                "id": block_id,
                "component": TABS,
                "labels": [],
                "children": [],
                "initialIndex": 0,
                "variant": "segmented",
            }),
        );

        let mut labels: Vec<String> = Vec::new();
        let mut children: Vec<String> = Vec::new();
        let mut selected_index: Option<usize> = None;

        for (index, seg) in segments.iter().enumerate() {
            let seg_values = self.attributes(seg)?;
            let seg_label = seg_values
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim_matches(is_py_space)
                .to_string();
            if seg_label.is_empty() {
                return Err(Degrade::attr("invalid_attribute", "label"));
            }
            if seg_values
                .get("selected")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                if selected_index.is_some() {
                    return Err(Degrade::attr("invalid_attribute", "selected"));
                }
                if values.contains_key("default") {
                    return Err(Degrade::attr("invalid_attribute", "default"));
                }
                selected_index = Some(index);
            }
            let panel_ids = self.block_content(&seg.children, Some(&block_id), false);
            if panel_ids.is_empty() {
                return Err(Degrade::detail("misplaced_tag", "segment"));
            }
            let child_id = if panel_ids.len() == 1 {
                panel_ids[0].clone()
            } else {
                let stack_id = self.next_id(Some(&block_id), "s");
                self.add(
                    Some(&block_id),
                    json!({
                        "id": stack_id,
                        "component": STACK,
                        "axis": "vertical",
                        "gap": "md",
                        "align": "stretch",
                        "justify": "start",
                        "wrap": false,
                        "children": panel_ids,
                    }),
                );
                stack_id
            };
            labels.push(seg_label);
            children.push(child_id);
        }

        let initial_index = match selected_index {
            Some(idx) => idx,
            None => values.get("default").and_then(Value::as_u64).unwrap_or(0) as usize,
        };
        if initial_index >= children.len() {
            return Err(Degrade::attr("invalid_attribute", "default"));
        }

        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("labels".to_string(), json!(labels));
            obj.insert("children".to_string(), json!(children));
            obj.insert("initialIndex".to_string(), json!(initial_index));
        }
        Ok(vec![block_id])
    }

    pub fn badge(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let label = values
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.plain(&node.children));
        if label.is_empty() {
            return Vec::new();
        }
        let color = values
            .get("color")
            .and_then(Value::as_str)
            .unwrap_or("default");
        let mut chip = Map::new();
        chip.insert("id".to_string(), json!(self.next_id(parent, "x")));
        chip.insert("component".to_string(), json!(CHIP));
        chip.insert("label".to_string(), json!(label));
        chip.insert("tone".to_string(), json!(chip_tone(color)));
        for key in ["variant", "size"] {
            if let Some(val) = values.get(key) {
                chip.insert(key.to_string(), val.clone());
            }
        }
        vec![self.add(parent, Value::Object(chip))]
    }

    pub fn icon(
        &mut self,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let Some(name) = values.get("name").and_then(Value::as_str) else {
            return Err(Degrade::attr("invalid_attribute", "name"));
        };
        if !is_valid_icon(name) {
            return Err(Degrade::attr("invalid_attribute", "name"));
        }
        let size = values.get("size").and_then(Value::as_str).unwrap_or("md");
        let color = values
            .get("color")
            .and_then(Value::as_str)
            .unwrap_or("default");
        let has_label = values.contains_key("label");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "n")));
        comp.insert("component".to_string(), json!(ICON));
        comp.insert("name".to_string(), json!(name));
        comp.insert("size".to_string(), json!(size));
        comp.insert("tone".to_string(), json!(icon_tone(color)));
        comp.insert("decorative".to_string(), json!(!has_label));
        if let Some(lbl) = values.get("label") {
            comp.insert("label".to_string(), lbl.clone());
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    pub fn bullet_list(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let items = self.only(node, &["list-item"])?;
        if items.len() > MAX_LIST_ITEMS {
            return Err(Degrade::code("too_large"));
        }
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let ordered = values.get("ordered").and_then(Value::as_bool).unwrap_or(false)
            || values.get("marker").and_then(Value::as_str) == Some("number");
        let block_id = self.next_id(parent, "l");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        comp.insert("component".to_string(), json!(LIST));
        comp.insert("ordered".to_string(), json!(ordered));
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        if ordered {
            let start = values.get("start").and_then(Value::as_i64).unwrap_or(1);
            comp.insert("start".to_string(), json!(start));
        }
        self.add(parent, Value::Object(comp));

        let mut child_ids = Vec::with_capacity(items.len());
        for item in items {
            child_ids.push(self.list_item(item, &block_id));
        }
        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("children".to_string(), json!(child_ids));
        }
        Ok(vec![block_id])
    }

    pub fn list_item(&mut self, item: &Element, parent: &str) -> String {
        let item_id = self.next_id(Some(parent), "i");
        self.add(
            Some(parent),
            json!({
                "id": item_id,
                "component": LIST_ITEM,
                "children": [],
            }),
        );
        let uses_len = self.uses.len();
        let parsed = (|| -> Result<(IndexMap<String, Value>, Option<Value>), Degrade> {
            let mut vals = self.attributes(item)?;
            let vis = if let Some(v) = vals.shift_remove("visible") {
                Some(self.flag("visible", &v)?)
            } else {
                None
            };
            Ok((vals, vis))
        })();

        let mut children: Vec<String> = Vec::new();
        match parsed {
            Err(reason) => {
                self.uses.truncate(uses_len);
                if let Some(obj) = self
                    .out
                    .components
                    .get_mut(&item_id)
                    .and_then(Value::as_object_mut)
                {
                    obj.shift_remove("visible");
                }
                self.note(reason.code, item.tag.start, item.name(), reason.attr);
                children = self.fallback(item, Some(&item_id));
            }
            Ok((vals, vis)) => {
                if let Some(obj) = self
                    .out
                    .components
                    .get_mut(&item_id)
                    .and_then(Value::as_object_mut)
                {
                    if let Some(v) = vis {
                        obj.insert("visible".to_string(), v);
                    }
                    if let Some(chk) = vals.get("checked") {
                        obj.insert("checked".to_string(), chk.clone());
                    }
                }
                for (key, role) in [("label", "body"), ("description", "caption")] {
                    if let Some(text) = vals.get(key).and_then(Value::as_str)
                        && !text.is_empty()
                    {
                        let pid = self.next_id(Some(&item_id), "p");
                        children.push(self.add(
                            Some(&item_id),
                            json!({
                                "id": pid,
                                "component": RICH_TEXT,
                                "role": role,
                                "content": [{"text": truncate_chars(text, 4000)}],
                            }),
                        ));
                    }
                }
                children.extend(self.block_content(&item.children, Some(&item_id), false));
            }
        }

        if children.is_empty() {
            let text_id = self.next_id(Some(&item_id), "p");
            self.add(
                Some(&item_id),
                json!({
                    "id": text_id,
                    "component": RICH_TEXT,
                    "role": "body",
                    "content": [{"text": " "}],
                }),
            );
            children.push(text_id);
        }

        if let Some(obj) = self
            .out
            .components
            .get_mut(&item_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("children".to_string(), json!(children));
        }
        item_id
    }

    pub fn only<'b>(&self, node: &'b Element, allowed: &[&str]) -> Result<Vec<&'b Element>, Degrade> {
        let mut found = Vec::new();
        for entry in &node.children {
            match entry {
                AstNode::Text(t) => {
                    if !self.text[t.start..t.end].trim_matches(is_py_space).is_empty() {
                        return Err(Degrade::detail("misplaced_tag", "text"));
                    }
                }
                AstNode::Element(el) => {
                    if !allowed.contains(&el.name()) {
                        return Err(Degrade::detail("misplaced_tag", el.name()));
                    }
                    found.push(el);
                }
            }
        }
        Ok(found)
    }

    pub fn table_row(
        &mut self,
        row: &Element,
    ) -> Result<(IndexMap<String, Value>, Vec<Map<String, Value>>), Degrade> {
        let values = self.attributes(row)?;
        let is_header = values.get("header").and_then(Value::as_bool).unwrap_or(false);
        let is_footer = values.get("footer").and_then(Value::as_bool).unwrap_or(false);
        if is_header && is_footer {
            return Err(Degrade::attr("invalid_attribute", "footer"));
        }
        let mut cells = Vec::new();
        for cell in self.only(row, &["table-cell"])? {
            let cell_values = self.attributes(cell)?;
            let content = self.inline_content(&cell.children);
            if content.len() > MAX_CELL_SPANS {
                return Err(Degrade::code("too_large"));
            }
            let mut entry = Map::new();
            entry.insert("content".to_string(), Value::Array(content));
            for span in ["colSpan", "rowSpan"] {
                if let Some(v) = cell_values.get(span).and_then(Value::as_i64)
                    && v > 1
                {
                    entry.insert(span.to_string(), json!(v));
                }
            }
            if let Some(align) = cell_values.get("align") {
                entry.insert("align".to_string(), align.clone());
            }
            cells.push(entry);
        }
        Ok((values, cells))
    }

    pub fn table_block(
        &mut self,
        node: &Element,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let mut header: Vec<Vec<Map<String, Value>>> = Vec::new();
        let mut footer: Vec<Vec<Map<String, Value>>> = Vec::new();
        let mut groups: Vec<(Option<String>, Vec<Vec<Map<String, Value>>>)> = Vec::new();
        let mut labelled = false;
        let mut in_run = false;

        for child in self.only(node, &["table-row", "table-section"])? {
            if child.name() == "table-row" {
                let (values, cells) = self.table_row(child)?;
                let is_header = values.get("header").and_then(Value::as_bool).unwrap_or(false);
                let is_footer = values.get("footer").and_then(Value::as_bool).unwrap_or(false);
                let edge = is_header || is_footer;
                if cells.is_empty() && !edge && (labelled || !in_run) {
                    continue;
                }
                if is_header {
                    header.push(cells);
                } else if is_footer {
                    footer.push(cells);
                } else if labelled {
                    return Err(Degrade::detail("misplaced_tag", "table-row"));
                } else if in_run {
                    groups.last_mut().unwrap().1.push(cells);
                } else {
                    groups.push((None, vec![cells]));
                    in_run = true;
                }
                continue;
            }

            let section = self.attributes(child)?;
            let label = section.get("label").and_then(Value::as_str).map(str::to_string);
            let is_header = section.get("header").and_then(Value::as_bool).unwrap_or(false);
            let is_footer = section.get("footer").and_then(Value::as_bool).unwrap_or(false);
            if is_header && is_footer {
                return Err(Degrade::attr("invalid_attribute", "footer"));
            }
            let kind = if is_header {
                Some("header")
            } else if is_footer {
                Some("footer")
            } else {
                None
            };
            if let Some(ref lbl) = label
                && (kind.is_some() || lbl.trim_matches(is_py_space).is_empty())
            {
                return Err(Degrade::attr("invalid_attribute", "label"));
            }
            let mut rows = Vec::new();
            for row in self.only(child, &["table-row"])? {
                let (values, cells) = self.table_row(row)?;
                if values.get("header").and_then(Value::as_bool).unwrap_or(false)
                    || values.get("footer").and_then(Value::as_bool).unwrap_or(false)
                {
                    return Err(Degrade::detail("misplaced_tag", "table-row"));
                }
                rows.push(cells);
            }
            if kind == Some("header") {
                header.extend(rows);
            } else if kind == Some("footer") {
                footer.extend(rows);
            } else if label.is_none() && labelled && rows.iter().any(|r| !r.is_empty()) {
                return Err(Degrade::detail("misplaced_tag", "table-section"));
            } else {
                labelled = labelled || label.is_some();
                groups.push((label, rows));
                in_run = false;
            }
        }

        header = reached(header);
        for (_, rows) in &mut groups {
            let taken = std::mem::take(rows);
            *rows = reached(taken);
        }
        footer = reached(footer);

        let plain: usize = groups.iter().map(|(_, rows)| rows.len()).sum();
        let sections: usize = groups.iter().filter(|(label, _)| label.is_some()).count();
        if plain == 0 {
            return Err(Degrade::detail("misplaced_tag", "table-row"));
        }
        if header.len() > MAX_HEADER_ROWS
            || footer.len() > MAX_FOOTER_ROWS
            || plain + sections + footer.len() > MAX_TABLE_ROWS
        {
            return Err(Degrade::code("too_large"));
        }

        let header_placed = place_cells(&header)?;
        let mut group_placed = Vec::with_capacity(groups.len());
        for (_, rows) in &groups {
            group_placed.push(place_cells(rows)?);
        }
        let footer_placed = place_cells(&footer)?;

        let mut columns: usize = 0;
        for &(w, _) in &header_placed {
            columns = columns.max(w);
        }
        for gp in &group_placed {
            for &(w, _) in gp {
                columns = columns.max(w);
            }
        }
        for &(w, _) in &footer_placed {
            columns = columns.max(w);
        }
        if columns > MAX_TABLE_COLUMNS {
            return Err(Degrade::code("too_large"));
        }

        let pad_rows = |rows: &mut Vec<Vec<Map<String, Value>>>, widths: &[(usize, usize)]| {
            for (line, &(_, taken)) in rows.iter_mut().zip(widths.iter()) {
                for _ in 0..columns.saturating_sub(taken) {
                    let mut empty = Map::new();
                    empty.insert("content".to_string(), Value::Array(Vec::new()));
                    line.push(empty);
                }
            }
        };
        pad_rows(&mut header, &header_placed);
        for ((_, rows), widths) in groups.iter_mut().zip(group_placed.iter()) {
            pad_rows(rows, widths);
        }
        pad_rows(&mut footer, &footer_placed);

        let mut lines: Vec<Vec<Map<String, Value>>> = Vec::new();
        let mut section_rows: Vec<usize> = Vec::new();
        for (label, rows) in groups {
            if let Some(lbl) = label {
                section_rows.push(lines.len());
                let mut cell = Map::new();
                cell.insert("content".to_string(), json!([{"text": lbl.trim_matches(is_py_space)}]));
                if columns > 1 {
                    cell.insert("colSpan".to_string(), json!(columns));
                }
                lines.push(vec![cell]);
            }
            lines.extend(rows);
        }
        let footer_len = footer.len();
        lines.extend(footer);

        let to_json_rows = |rows: Vec<Vec<Map<String, Value>>>| -> Value {
            Value::Array(
                rows.into_iter()
                    .map(|r| Value::Array(r.into_iter().map(Value::Object).collect()))
                    .collect(),
            )
        };

        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(self.next_id(parent, "t")));
        comp.insert("component".to_string(), json!(TABLE));
        comp.insert(
            "columns".to_string(),
            Value::Array((0..columns).map(|_| json!({"align": "start"})).collect()),
        );
        comp.insert("rows".to_string(), to_json_rows(lines));
        if !header.is_empty() {
            comp.insert("header".to_string(), to_json_rows(header));
        }
        if !section_rows.is_empty() {
            comp.insert("sectionRows".to_string(), json!(section_rows));
        }
        if footer_len > 0 {
            comp.insert("footerRows".to_string(), json!(footer_len));
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    pub fn video_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let Some(data_val) = values.get("data") else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let Some(data_path) = data_val.as_str() else {
            return Err(Degrade::attr("invalid_attribute", "data"));
        };
        let video = self.read_path("data", data_val, None, None)?;
        if let ReadValue::Value(val) = video {
            let Some(obj) = val.as_object() else {
                return Err(Degrade::attr("invalid_video_data", "data"));
            };
            if obj
                .get("id")
                .and_then(Value::as_str)
                .and_then(|s| stable_id(s, 120))
                .is_none()
                || obj
                    .get("title")
                    .and_then(Value::as_str)
                    .and_then(|s| display_text(s, 200))
                    .is_none()
            {
                return Err(Degrade::attr("invalid_video_data", "data"));
            }
            let mut normalized = obj.clone();
            for (key, is_image) in [("poster", true), ("url", false)] {
                let Some(address) = obj.get(key) else {
                    continue;
                };
                if address.is_null() {
                    continue;
                }
                let validated = address.as_str().and_then(|s| {
                    if is_image {
                        image_reference(s, None)
                    } else {
                        link_reference(s, MAX_HTTPS_URL_LENGTH)
                    }
                });
                match validated {
                    None => {
                        self.note("invalid_video_data", node.tag.start, node.name(), key);
                        normalized.remove(key);
                    }
                    Some(url) => {
                        normalized.insert(key.to_string(), Value::String(url));
                    }
                }
            }
            let norm_val = Value::Object(normalized);
            if norm_val != val {
                let previous = self.normalized_paths.get(data_path).cloned();
                self.journal.0.push(JournalEntry::NormalizedPath {
                    path: data_path.to_string(),
                    previous,
                });
                self.normalized_paths
                    .insert(data_path.to_string(), norm_val);
            }
        }
        let id = self.next_id(parent, "v");
        Ok(vec![self.add(
            parent,
            json!({
                "id": id,
                "component": MEDIA_FRAME,
                "media": {"path": format!("{data_path}/poster")},
                "title": {"path": format!("{data_path}/title")},
                "fallbackUrl": {"path": format!("{data_path}/url")},
                "tapAction": {"event": {"name": "playVideo", "context": {
                    "id": {"path": format!("{data_path}/id")},
                    "_littlepress": {
                        "handler": "host",
                        "risk": "low",
                        "loadingBehavior": "component",
                        "invokesModel": false,
                    },
                }}},
            }),
        )])
    }

    pub fn image_block(
        &mut self,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let mut source_val = values.get("src").cloned().unwrap_or(Value::Null);
        if let Some(src_str) = source_val.as_str()
            && src_str.starts_with('/')
        {
            let mut pointer = src_str;
            if src_str.starts_with(DATA_PREFIX)
                && self
                    .data
                    .as_object()
                    .is_some_and(|m| !m.contains_key(DATA_KEY))
            {
                pointer = &src_str[DATA_PREFIX.len() - 1..];
            }
            match resolve_pointer_ref(self.data, pointer) {
                Some(v) if v.is_string() => {
                    source_val = v.clone();
                }
                _ => return Err(Degrade::attr("image_source_not_allowed", "src")),
            }
        }
        let Some(source) = source_val
            .as_str()
            .and_then(|s| image_reference(s, None))
        else {
            return Err(Degrade::attr("unsafe_image", "src"));
        };
        let mut tap: Option<Value> = None;
        if values.contains_key("action") {
            if values.get("preview").and_then(Value::as_bool).unwrap_or(false) {
                return Err(Degrade::attr("invalid_attribute", "preview"));
            }
            let alt = values.get("alt").and_then(Value::as_str).unwrap_or("");
            let caption = values.get("caption").and_then(Value::as_str).unwrap_or("");
            if alt.trim_matches(is_py_space).is_empty() && caption.trim_matches(is_py_space).is_empty() {
                return Err(Degrade::attr("invalid_attribute", "alt"));
            }
            tap = Some(self.host_event(values)?);
        } else if values.contains_key("payload") {
            return Err(Degrade::attr("invalid_attribute", "payload"));
        }

        let block_id = self.next_id(parent, "v");
        self.store("images", &block_id, Value::String(source));
        let alt = values.get("alt").and_then(Value::as_str).unwrap_or("");
        let ratio = values.get("ratio").and_then(Value::as_str).unwrap_or("wide");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        comp.insert("component".to_string(), json!(IMAGE));
        comp.insert(
            "source".to_string(),
            json!({"path": format!("/{IMAGE_DATA_KEY}/images/{block_id}")}),
        );
        comp.insert("alt".to_string(), json!(alt));
        comp.insert("ratio".to_string(), json!(ratio));
        if let Some(caption) = values.get("caption").and_then(Value::as_str)
            && !caption.is_empty()
        {
            comp.insert("caption".to_string(), json!(caption));
        }
        if values.get("preview").and_then(Value::as_bool).unwrap_or(false) {
            comp.insert("preview".to_string(), json!(true));
        }
        if let Some(t) = tap {
            comp.insert("tapAction".to_string(), t);
        }
        Ok(vec![self.add(parent, Value::Object(comp))])
    }

    pub fn media_items<'b>(
        &self,
        node: &'b Element,
        names: &[&str],
    ) -> Result<Vec<&'b Element>, Degrade> {
        let mut items = Vec::new();
        for entry in &node.children {
            match entry {
                AstNode::Text(t) => {
                    if !self.text[t.start..t.end].trim_matches(is_py_space).is_empty() {
                        return Err(Degrade::detail("misplaced_tag", "text"));
                    }
                }
                AstNode::Element(el) => {
                    if !names.contains(&el.name()) {
                        return Err(Degrade::detail("misplaced_tag", el.name()));
                    }
                    items.push(el);
                }
            }
        }
        if items.len() > MAX_CAROUSEL_ITEMS {
            return Err(Degrade::code("too_large"));
        }
        Ok(items)
    }

    pub fn image_group(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Result<Vec<String>, Degrade> {
        let carousel = values.get("layout").and_then(Value::as_str) == Some("carousel");
        let ratio = values
            .get("ratio")
            .and_then(Value::as_str)
            .unwrap_or(if carousel { "feature" } else { "wide" });
        let raw_items = self.media_items(node, &["image"])?;
        let mut images: Vec<Element> = Vec::with_capacity(raw_items.len());
        for item in raw_items {
            let mut cloned = item.clone();
            let mut new_attrs = IndexMap::new();
            new_attrs.insert("ratio".to_string(), AttrRaw::Str(ratio.to_string()));
            for (k, v) in &item.tag.attrs {
                new_attrs.insert(k.clone(), v.clone());
            }
            if carousel && !new_attrs.contains_key("action") {
                new_attrs
                    .entry("preview".to_string())
                    .or_insert(AttrRaw::Bool(true));
            }
            cloned.tag.attrs = new_attrs;
            images.push(cloned);
        }
        if carousel {
            let empty_vals = IndexMap::new();
            return self.carousel_block(node, &empty_vals, parent, Some(&images));
        }
        let mut synthetic = node.clone();
        synthetic.children = images.into_iter().map(AstNode::Element).collect();
        let empty_vals = IndexMap::new();
        Ok(self.grid(&synthetic, &empty_vals, parent, "compact"))
    }

    pub fn carousel_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
        items: Option<&[Element]>,
    ) -> Result<Vec<String>, Degrade> {
        if self.carousel_depth > 0 {
            return Err(Degrade::detail("misplaced_tag", "carousel"));
        }
        let owned_items: Vec<Element> = match items {
            Some(list) => list.to_vec(),
            None => self
                .media_items(node, CAROUSEL_ITEMS)?
                .into_iter()
                .cloned()
                .collect(),
        };
        let label = values.get("label").and_then(Value::as_str).unwrap_or("");
        if label.chars().count() > MAX_CAROUSEL_LABEL {
            return Err(Degrade::attr("invalid_attribute", "label"));
        }
        let block_id = self.next_id(parent, "w");
        let mut comp = Map::new();
        comp.insert("id".to_string(), json!(block_id));
        comp.insert("component".to_string(), json!(PAGER));
        comp.insert("children".to_string(), Value::Array(Vec::new()));
        if !label.trim_matches(is_py_space).is_empty() {
            let collapsed = py_split_whitespace(label).collect::<Vec<_>>().join(" ");
            comp.insert("label".to_string(), json!(collapsed));
        }
        for key in ["gap", "visibleItems", "showArrows"] {
            if let Some(val) = values.get(key) {
                comp.insert(key.to_string(), val.clone());
            }
        }
        self.add(parent, Value::Object(comp));

        self.carousel = Some(block_id.clone());
        self.carousel_depth += 1;
        let mut children: Vec<String> = Vec::new();
        for item in &owned_items {
            children.extend(self.element(item, Some(&block_id)));
        }
        self.carousel = None;
        self.carousel_depth -= 1;

        if children.is_empty() {
            self.drop_block(parent, &block_id);
            return Ok(Vec::new());
        }
        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("children".to_string(), json!(children));
        }
        Ok(vec![block_id])
    }

    pub fn carousel_item(&mut self, node: &Element, parent: Option<&str>) -> Vec<String> {
        let outer = self.carousel.take();
        let ids = self.container(
            node,
            parent,
            "s",
            json!({
                "component": STACK,
                "axis": "vertical",
                "gap": "sm",
                "align": "stretch",
                "justify": "start",
                "wrap": false,
            }),
            None,
            None,
        );
        self.carousel = outer;
        ids
    }

    pub fn writing_block(
        &mut self,
        node: &Element,
        values: &IndexMap<String, Value>,
        parent: Option<&str>,
    ) -> Vec<String> {
        let source = dedent(self.raw_source(node));
        let normalized_src = crate::markdown::normalized_source(&source);
        let mut root = crate::markdown_parser::ParsedTree::parse(mdx_parser(), &normalized_src);
        softbreaks_to_hardbreaks(&mut root);

        let block_id = self.next_id(parent, "w");
        self.add(
            parent,
            json!({
                "id": block_id,
                "component": CARD,
                "tone": "default",
                "padding": "standard",
                "children": [],
            }),
        );

        let children = {
            let mut md = MarkdownBuilder::new(
                &mut self.out,
                &mut self.counts,
                &mut self.journal,
                &self.tag_list,
                true,
                self.callbacks,
            )
            .with_source(&normalized_src);
            md.blocks(&root.children, Some(&block_id))
        };

        let body_text = self.writing_text(&children);
        if body_text.trim_matches(is_py_space).is_empty() {
            self.drop_block(parent, &block_id);
            return Vec::new();
        }

        let subject = values
            .get("subject")
            .and_then(Value::as_str)
            .unwrap_or("");
        let subject = py_split_whitespace(subject).collect::<Vec<_>>().join(" ");

        let mut card_children: Vec<String> = Vec::new();
        if !subject.is_empty() {
            let subject_id = self.next_id(Some(&block_id), "h");
            card_children.push(self.add(
                Some(&block_id),
                json!({
                    "id": subject_id,
                    "component": RICH_TEXT,
                    "role": "heading",
                    "content": [{"text": subject}],
                }),
            ));
        }
        if !subject.is_empty()
            && values.get("variant").and_then(Value::as_str) == Some("email")
        {
            let divider_id = self.next_id(Some(&block_id), "d");
            card_children.push(self.add(
                Some(&block_id),
                json!({
                    "id": divider_id,
                    "component": DIVIDER,
                    "emphasis": "normal",
                }),
            ));
        }
        card_children.extend(children);

        let copy_text = if !subject.is_empty() {
            format!("{subject}\n\n{body_text}")
        } else {
            body_text
        };
        let button_id = self.next_id(Some(&block_id), "u");
        self.store("writing", &button_id, Value::String(copy_text));
        card_children.push(self.add(
            Some(&block_id),
            json!({
                "id": button_id,
                "component": BUTTON,
                "intent": "ghost",
                "label": "Copy",
            }),
        ));

        if let Some(obj) = self
            .out
            .components
            .get_mut(&block_id)
            .and_then(Value::as_object_mut)
        {
            obj.insert("children".to_string(), json!(card_children));
        }
        vec![block_id]
    }

    pub fn writing_text(&self, ids: &[String]) -> String {
        let mut parts: Vec<String> = Vec::new();
        for block_id in ids {
            let Some(comp) = self.out.components.get(block_id) else {
                continue;
            };
            let kind = comp.get("component").and_then(Value::as_str).unwrap_or("");
            match kind {
                RICH_TEXT => parts.push(plain_text(comp)),
                CODE_BLOCK => {
                    let code = comp.get("code").and_then(Value::as_str).unwrap_or("");
                    parts.push(code.trim_end_matches('\n').to_string());
                }
                MATH => {
                    parts.push(
                        comp.get("tex")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    );
                }
                TABLE => {
                    let mut all_rows: Vec<&Value> = Vec::new();
                    if let Some(h) = comp.get("header").and_then(Value::as_array) {
                        all_rows.extend(h.iter());
                    }
                    if let Some(r) = comp.get("rows").and_then(Value::as_array) {
                        all_rows.extend(r.iter());
                    }
                    let rendered = all_rows
                        .into_iter()
                        .map(|row| {
                            row.as_array()
                                .map(|cells| {
                                    cells
                                        .iter()
                                        .map(plain_text)
                                        .collect::<Vec<_>>()
                                        .join("\t")
                                })
                                .unwrap_or_default()
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    parts.push(rendered);
                }
                LIST => {
                    let ordered = comp.get("ordered").and_then(Value::as_bool).unwrap_or(false);
                    let start = comp.get("start").and_then(Value::as_i64).unwrap_or(1);
                    let mut lines = Vec::new();
                    if let Some(children) = comp.get("children").and_then(Value::as_array) {
                        for (index, item_id_val) in children.iter().enumerate() {
                            let Some(item_id) = item_id_val.as_str() else {
                                continue;
                            };
                            let Some(item) = self.out.components.get(item_id) else {
                                continue;
                            };
                            let mut marker = if ordered {
                                format!("{}.", start + index as i64)
                            } else {
                                "-".to_string()
                            };
                            if let Some(checked) = item.get("checked").and_then(Value::as_bool) {
                                marker.push_str(if checked { " [x]" } else { " [ ]" });
                            }
                            let sub_ids: Vec<String> = item
                                .get("children")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|v| v.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let indent = " ".repeat(marker.chars().count() + 1);
                            let content = self
                                .writing_text(&sub_ids)
                                .replace('\n', &format!("\n{indent}"));
                            lines.push(format!("{marker} {content}"));
                        }
                    }
                    parts.push(lines.join("\n"));
                }
                DIVIDER => parts.push("\u{2014}".to_string()),
                _ => {
                    let sub_ids: Vec<String> = comp
                        .get("children")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    parts.push(self.writing_text(&sub_ids));
                }
            }
        }
        parts.join("\n\n").trim_end_matches(is_py_space).to_string()
    }

    pub fn follow_up(&mut self, node: &Element, parent: Option<&str>) -> Vec<String> {
        let body = self.plain(&node.children);
        if node.broken.is_some() {
            let escaped = plain_escape(&body);
            return self.markdown(&escaped, parent, false);
        }
        let mut label = body.clone();
        let validated = (|| -> Result<String, Degrade> {
            let vals = self.attributes(node)?;
            let query = vals
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim_matches(is_py_space)
                .to_string();
            if query.is_empty()
                || node
                    .children
                    .iter()
                    .any(|c| matches!(c, AstNode::Element(_)))
            {
                return Err(Degrade::code("invalid_follow_up"));
            }
            if label.is_empty() {
                label = query.clone();
            }
            if self.follow_up_count == MAX_FOLLOW_UPS {
                return Err(Degrade::code("follow_up_limit"));
            }
            Ok(query)
        })();

        let query = match validated {
            Ok(q) => q,
            Err(reason) => {
                self.note(reason.code, node.tag.start, node.name(), reason.attr);
                let escaped = plain_escape(&label);
                return self.markdown(&escaped, parent, false);
            }
        };

        self.follow_up_count += 1;
        let block_id = self.next_id(parent, "u");
        if self.first_follow_up.is_none() {
            self.first_follow_up = Some(block_id.clone());
        }
        vec![self.add(
            parent,
            json!({
                "id": block_id,
                "component": BUTTON,
                "intent": "ghost",
                "label": label,
                "fullWidth": true,
                "fallback": {"strategy": "hide"},
                "tapAction": {"event": {"name": "followUp", "context": {
                    "query": query,
                    "_littlepress": {
                        "handler": "host",
                        "risk": "low",
                        "loadingBehavior": "component",
                        "invokesModel": false,
                    },
                }}},
            }),
        )]
    }
}

fn reached(rows: Vec<Vec<Map<String, Value>>>) -> Vec<Vec<Map<String, Value>>> {
    let mut kept: Vec<Vec<Map<String, Value>>> = Vec::new();
    let mut reach: usize = 0;
    for row in rows {
        if row.is_empty() && kept.len() >= reach {
            continue;
        }
        let row_idx = kept.len();
        for cell in &row {
            let rs = cell.get("rowSpan").and_then(Value::as_u64).unwrap_or(1) as usize;
            reach = reach.max(row_idx + rs);
        }
        kept.push(row);
    }
    kept
}

fn place_cells(rows: &[Vec<Map<String, Value>>]) -> Result<Vec<(usize, usize)>, Degrade> {
    let mut taken: HashSet<(usize, usize)> = HashSet::new();
    for (at, row) in rows.iter().enumerate() {
        let mut column: usize = 0;
        for cell in row {
            while taken.contains(&(at, column)) {
                column += 1;
            }
            let wide = cell.get("colSpan").and_then(Value::as_u64).unwrap_or(1) as usize;
            let tall = cell.get("rowSpan").and_then(Value::as_u64).unwrap_or(1) as usize;
            if at + tall > rows.len() {
                return Err(Degrade::attr("invalid_table_span", "rowSpan"));
            }
            if (0..wide).any(|step| taken.contains(&(at, column + step))) {
                return Err(Degrade::attr("invalid_table_span", "colSpan"));
            }
            for down in 0..tall {
                for across in 0..wide {
                    taken.insert((at + down, column + across));
                }
            }
            column += wide;
        }
    }
    Ok((0..rows.len())
        .map(|at| {
            let max_col = taken
                .iter()
                .filter(|&&(r, _)| r == at)
                .map(|&(_, c)| c + 1)
                .max()
                .unwrap_or(0);
            let count = taken.iter().filter(|&&(r, _)| r == at).count();
            (max_col, count)
        })
        .collect())
}
