//! Canonical LP-MDX tag registry (`TAG_ATTRS`) and compile-time limits.
//!
//! Mirrors `generation/src/littlepress_generation/answer/mdx.py` so both the
//! compiler and the model-facing authoring guide derive from one table.

use std::collections::HashSet;
use std::sync::OnceLock;

use indexmap::IndexMap;
use serde_json::{Map, Value, json};

pub const MAX_GRID_COLUMNS: i64 = 4;
pub const MAX_TABLE_COLUMNS: i64 = 16;
pub const MAX_ROW_SPAN: i64 = 16;
pub const MAX_CAROUSEL_ITEMS: usize = 12;
pub const MAX_FILE_LIST_ITEMS: usize = 50;
pub const MAX_MAP_PLACES: usize = 50;
pub const MAX_FOLLOW_UPS: usize = 4;
pub const MAX_OPTIONS: usize = 50;
pub const MAX_SEGMENTS: usize = 12;
pub const MAX_SLIDER_MARKS: usize = 20;
pub const MAX_SCRIPT_BLOCKS: usize = 3;

pub const TONES: &[&str] = &["info", "positive", "success", "warning", "danger"];
pub const SIZES: &[&str] = &["sm", "md", "lg"];
pub const GAPS: &[&str] = &["xs", "sm", "md", "lg"];
pub const DOWNLOAD_FORMATS: &[&str] = &["csv", "json"];

pub const MARK_TAGS: &[&str] = &["bold", "italic", "underline", "strikethrough", "code"];
pub const INLINE_TAGS: &[&str] = &[
    "bold",
    "italic",
    "underline",
    "strikethrough",
    "code",
    "Link",
    "cite",
    "entity",
];
pub const TEXT_TAGS: &[&str] = &["text", "title", "caption", "label"];
pub const CONTROL_TAGS: &[&str] = &[
    "input",
    "textarea",
    "date-picker",
    "select",
    "checkbox",
    "radio-group",
    "slider",
    "segmented-control",
];
pub const BLOCK_TAGS: &[&str] = &[
    "text",
    "title",
    "caption",
    "label",
    "blockquote",
    "badge",
    "icon",
    "box",
    "row",
    "col",
    "divider",
    "spacer",
    "card",
    "grid",
    "flow",
    "grid-item",
    "flow-item",
    "writing-block",
    "popover",
    "popover-trigger",
    "popover-content",
    "segment",
    "list",
    "list-item",
    "file-list",
    "table",
    "table-section",
    "table-row",
    "table-cell",
    "image",
    "image-group",
    "video",
    "carousel",
    "carousel-item",
    "carousel-media-item",
    "button",
    "follow-up",
    "input",
    "textarea",
    "date-picker",
    "select",
    "checkbox",
    "radio-group",
    "slider",
    "segmented-control",
    "option",
    "radio",
    "form",
    "chart",
    "pie-chart",
    "download",
    "map",
    "script-block",
    "svg",
];

const NOT_COMPONENTS: &[&str] = &[
    "table-section",
    "table-row",
    "table-cell",
    "popover-trigger",
    "popover-content",
    "segment",
    "option",
    "radio",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttrKind {
    Enum,
    Bool,
    Text,
    Int,
    Number,
    Raw,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attr {
    pub kind: AttrKind,
    pub values: Vec<&'static str>,
    pub low: i64,
    pub high: i64,
    pub drawn: bool,
    pub ignored: HashSet<&'static str>,
    pub alias: &'static str,
}

impl Attr {
    pub fn text() -> Self {
        Self {
            kind: AttrKind::Text,
            values: Vec::new(),
            low: 0,
            high: 0,
            drawn: true,
            ignored: HashSet::new(),
            alias: "",
        }
    }

    pub fn ignored_text() -> Self {
        Self {
            drawn: false,
            ..Self::text()
        }
    }

    pub fn text_alias(alias: &'static str) -> Self {
        Self {
            alias,
            ..Self::text()
        }
    }

    pub fn bool_() -> Self {
        Self {
            kind: AttrKind::Bool,
            ..Self::text()
        }
    }

    pub fn ignored_bool() -> Self {
        Self {
            drawn: false,
            ..Self::bool_()
        }
    }

    pub fn bool_alias(alias: &'static str) -> Self {
        Self {
            alias,
            ..Self::bool_()
        }
    }

    pub fn raw() -> Self {
        Self {
            kind: AttrKind::Raw,
            ..Self::text()
        }
    }

    pub fn number() -> Self {
        Self {
            kind: AttrKind::Number,
            ..Self::text()
        }
    }

    pub fn int(low: i64, high: i64) -> Self {
        Self {
            kind: AttrKind::Int,
            low,
            high,
            ..Self::text()
        }
    }

    pub fn enum_vals(values: &[&'static str]) -> Self {
        Self {
            kind: AttrKind::Enum,
            values: values.to_vec(),
            ..Self::text()
        }
    }

    pub fn enum_alias(values: &[&'static str], alias: &'static str) -> Self {
        Self {
            alias,
            ..Self::enum_vals(values)
        }
    }

    pub fn ignored_enum(values: &[&'static str]) -> Self {
        Self {
            drawn: false,
            ..Self::enum_vals(values)
        }
    }

    pub fn drawn_values(&self) -> Vec<&'static str> {
        self.values
            .iter()
            .copied()
            .filter(|v| !self.ignored.contains(v))
            .collect()
    }
}

pub type TagAttrMap = IndexMap<&'static str, Attr>;
pub type TagRegistry = IndexMap<&'static str, TagAttrMap>;

fn with_tones(prefix: &[&'static str]) -> Vec<&'static str> {
    let mut out = prefix.to_vec();
    out.extend_from_slice(TONES);
    out
}

fn text_look() -> TagAttrMap {
    let text_colors = with_tones(&["default", "muted", "accent", "secondary"]);
    let align_vals = &["start", "center", "end"];
    let mut m = IndexMap::new();
    m.insert("color", Attr::enum_vals(&text_colors));
    m.insert("align", Attr::enum_vals(align_vals));
    m.insert("textAlign", Attr::enum_alias(align_vals, "align"));
    m
}

fn stack_attrs() -> TagAttrMap {
    let bg = with_tones(&["none", "surface", "muted", "accent"]);
    let mut m = IndexMap::new();
    m.insert("gap", Attr::enum_vals(GAPS));
    m.insert("align", Attr::enum_vals(&["start", "center", "end", "stretch"]));
    m.insert("justify", Attr::enum_vals(&["start", "center", "end", "between"]));
    m.insert("wrap", Attr::bool_());
    m.insert("padding", Attr::enum_vals(&["none", "sm", "md", "lg"]));
    m.insert("background", Attr::enum_vals(&bg));
    m.insert("radius", Attr::enum_vals(&["none", "sm", "md", "lg", "full"]));
    m.insert("border", Attr::enum_vals(&["none", "subtle", "strong"]));
    m
}

fn control_attrs(include_required: bool) -> TagAttrMap {
    let mut m = IndexMap::new();
    m.insert("bind", Attr::text());
    m.insert("label", Attr::text());
    m.insert("name", Attr::text());
    if include_required {
        m.insert("required", Attr::bool_());
    }
    m.insert("disabled", Attr::bool_());
    m
}

fn chart_text_attrs() -> TagAttrMap {
    let mut m = IndexMap::new();
    m.insert("title", Attr::text());
    m.insert("caption", Attr::text());
    m.insert("unit", Attr::text());
    m.insert("summary", Attr::text());
    m.insert("data", Attr::text());
    m.insert("xAxis", Attr::text());
    m.insert("series", Attr::text());
    m.insert("seriesLabels", Attr::text());
    m.insert("height", Attr::ignored_text());
    m
}

fn extend_map(target: &mut TagAttrMap, other: TagAttrMap) {
    for (k, v) in other {
        target.insert(k, v);
    }
}

/// Global canonical `TAG_ATTRS` registry matching `mdx.py`.
pub fn tag_attrs() -> &'static TagRegistry {
    static REGISTRY: OnceLock<TagRegistry> = OnceLock::new();
    REGISTRY.get_or_init(build_tag_attrs)
}

fn build_tag_attrs() -> TagRegistry {
    let image_ratio = &["square", "portrait", "wide", "feature"];
    let align_vals = &["start", "center", "end"];
    let mut r: TagRegistry = IndexMap::new();

    {
        let mut m = IndexMap::new();
        m.insert("size", Attr::enum_vals(&["xs", "sm", "md", "lg"]));
        extend_map(&mut m, text_look());
        r.insert("text", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("size", Attr::enum_vals(&["sm", "md", "lg", "xl"]));
        extend_map(&mut m, text_look());
        r.insert("title", m);
    }
    r.insert("caption", text_look());
    {
        let mut m = text_look();
        m.insert("htmlFor", Attr::ignored_text());
        r.insert("label", m);
    }
    for &mark in MARK_TAGS {
        r.insert(mark, IndexMap::new());
    }
    {
        let mut m = IndexMap::new();
        m.insert("url", Attr::text());
        m.insert("href", Attr::text_alias("url"));
        m.insert("title", Attr::ignored_text());
        r.insert("Link", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("source", Attr::text());
        r.insert("cite", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("id", Attr::text());
        r.insert("entity", m);
    }
    r.insert("blockquote", IndexMap::new());
    {
        let colors = with_tones(&["default", "secondary", "accent"]);
        let mut m = IndexMap::new();
        m.insert("label", Attr::text());
        m.insert("color", Attr::enum_vals(&colors));
        m.insert("variant", Attr::enum_vals(&["soft", "solid", "outline"]));
        m.insert("size", Attr::enum_vals(&["sm", "md"]));
        m.insert("pill", Attr::ignored_bool());
        r.insert("badge", m);
    }
    {
        let colors = with_tones(&["default", "muted", "accent", "secondary"]);
        let mut m = IndexMap::new();
        m.insert("name", Attr::text());
        m.insert("size", Attr::enum_vals(SIZES));
        m.insert("label", Attr::text());
        m.insert("color", Attr::enum_vals(&colors));
        r.insert("icon", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("direction", Attr::enum_vals(&["row", "column"]));
        extend_map(&mut m, stack_attrs());
        r.insert("box", m);
    }
    r.insert("row", stack_attrs());
    r.insert("col", stack_attrs());
    {
        let mut m = IndexMap::new();
        m.insert("emphasis", Attr::enum_vals(&["normal", "strong"]));
        m.insert("spacing", Attr::enum_vals(SIZES));
        r.insert("divider", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("minSize", Attr::enum_vals(GAPS));
        r.insert("spacer", m);
    }
    {
        let bg = with_tones(&["surface", "muted", "accent"]);
        let mut m = IndexMap::new();
        m.insert("padding", Attr::enum_vals(SIZES));
        m.insert("background", Attr::enum_vals(&bg));
        m.insert("radius", Attr::enum_vals(&["none", "sm", "md", "lg", "full"]));
        m.insert("variant", Attr::enum_vals(&["flat", "outline", "elevated"]));
        r.insert("card", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("columns", Attr::int(1, MAX_GRID_COLUMNS));
        m.insert("gap", Attr::enum_vals(GAPS));
        r.insert("grid", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("span", Attr::int(1, MAX_GRID_COLUMNS));
        m.insert("rowSpan", Attr::int(1, MAX_ROW_SPAN));
        r.insert("grid-item", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("columns", Attr::int(1, MAX_GRID_COLUMNS));
        m.insert("gap", Attr::enum_vals(GAPS));
        r.insert("flow", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("span", Attr::int(1, MAX_GRID_COLUMNS));
        m.insert("aspectRatio", Attr::enum_vals(image_ratio));
        r.insert("flow-item", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("subject", Attr::text());
        m.insert("variant", Attr::enum_vals(&["default", "email"]));
        r.insert("writing-block", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("placement", Attr::enum_vals(&["top", "bottom", "start", "end"]));
        m.insert("label", Attr::text());
        m.insert("closeLabel", Attr::text());
        r.insert("popover", m);
    }
    r.insert("popover-trigger", IndexMap::new());
    r.insert("popover-content", IndexMap::new());
    {
        let mut m = IndexMap::new();
        m.insert("ordered", Attr::bool_());
        m.insert("marker", Attr::enum_alias(&["bullet", "number"], "ordered"));
        m.insert("start", Attr::int(0, 1_000_000));
        r.insert("list", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("checked", Attr::bool_());
        m.insert("label", Attr::text());
        m.insert("description", Attr::text());
        r.insert("list-item", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("data", Attr::text());
        r.insert("file-list", m);
    }
    r.insert("table", IndexMap::new());
    {
        let mut m = IndexMap::new();
        m.insert("label", Attr::text());
        m.insert("header", Attr::bool_());
        m.insert("footer", Attr::bool_());
        m.insert("rowDivider", Attr::ignored_bool());
        r.insert("table-section", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("header", Attr::bool_());
        m.insert("footer", Attr::bool_());
        r.insert("table-row", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("colSpan", Attr::int(1, MAX_TABLE_COLUMNS));
        m.insert("rowSpan", Attr::int(1, MAX_ROW_SPAN));
        m.insert("header", Attr::ignored_bool());
        m.insert("align", Attr::enum_vals(align_vals));
        r.insert("table-cell", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("src", Attr::text());
        m.insert("alt", Attr::text());
        m.insert("caption", Attr::text());
        m.insert("ratio", Attr::enum_vals(image_ratio));
        m.insert("preview", Attr::bool_());
        m.insert("action", Attr::text());
        m.insert("payload", Attr::text());
        r.insert("image", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("layout", Attr::enum_vals(&["carousel", "grid"]));
        m.insert("ratio", Attr::enum_vals(image_ratio));
        r.insert("image-group", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("data", Attr::text());
        r.insert("video", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("label", Attr::text());
        m.insert("gap", Attr::enum_vals(GAPS));
        m.insert("showArrows", Attr::bool_());
        m.insert("visibleItems", Attr::int(1, 3));
        r.insert("carousel", m);
    }
    r.insert("carousel-item", IndexMap::new());
    {
        let mut m = IndexMap::new();
        m.insert("src", Attr::text());
        m.insert("alt", Attr::text());
        m.insert("caption", Attr::text());
        r.insert("carousel-media-item", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("action", Attr::text());
        m.insert("payload", Attr::text());
        m.insert("label", Attr::text());
        m.insert("intent", Attr::enum_vals(&["ink", "accent", "ghost", "danger"]));
        m.insert("variant", Attr::enum_vals(&["solid", "soft", "outline", "ghost"]));
        m.insert("disabled", Attr::raw());
        m.insert("block", Attr::bool_());
        m.insert("fullWidth", Attr::bool_alias("block"));
        m.insert("size", Attr::enum_vals(SIZES));
        m.insert("toggle", Attr::text());
        m.insert("set", Attr::text());
        m.insert("value", Attr::raw());
        m.insert("copy", Attr::text());
        m.insert("href", Attr::text());
        m.insert("submit", Attr::bool_());
        m.insert("type", Attr::enum_alias(&["button", "submit"], "submit"));
        r.insert("button", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("query", Attr::text());
        r.insert("follow-up", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("placeholder", Attr::text());
        m.insert(
            "inputType",
            Attr::enum_vals(&["text", "email", "tel", "url", "number", "password"]),
        );
        r.insert("input", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("placeholder", Attr::text());
        m.insert("rows", Attr::int(2, 12));
        r.insert("textarea", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("placeholder", Attr::text());
        m.insert("min", Attr::text());
        m.insert("max", Attr::text());
        r.insert("date-picker", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("options", Attr::text());
        m.insert("placeholder", Attr::text());
        r.insert("select", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("value", Attr::text());
        m.insert("label", Attr::text());
        m.insert("disabled", Attr::bool_());
        r.insert("option", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("lineThrough", Attr::bool_());
        r.insert("checkbox", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("options", Attr::text());
        m.insert("direction", Attr::ignored_enum(&["column", "row"]));
        r.insert("radio-group", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("value", Attr::text());
        m.insert("label", Attr::text());
        m.insert("disabled", Attr::bool_());
        r.insert("radio", m);
    }
    {
        let mut m = control_attrs(true);
        m.insert("options", Attr::text());
        m.insert("default", Attr::int(0, (MAX_SEGMENTS - 1) as i64));
        r.insert("segmented-control", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("label", Attr::text());
        m.insert("selected", Attr::bool_());
        r.insert("segment", m);
    }
    {
        let mut m = control_attrs(false);
        m.insert("min", Attr::number());
        m.insert("max", Attr::number());
        m.insert("step", Attr::number());
        m.insert("marks", Attr::text());
        r.insert("slider", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("action", Attr::text());
        m.insert("payload", Attr::text());
        m.insert("submitLabel", Attr::text());
        m.insert("title", Attr::text());
        m.insert("disabled", Attr::bool_());
        m.insert("progress", Attr::bool_());
        r.insert("form", m);
    }
    {
        let mut m = chart_text_attrs();
        m.insert("type", Attr::enum_vals(&["bar", "line", "area", "scatter"]));
        m.insert("layout", Attr::enum_vals(&["horizontal", "vertical"]));
        m.insert("stacked", Attr::bool_());
        m.insert("xAxisLabel", Attr::text());
        r.insert("chart", m);
    }
    {
        let mut m = chart_text_attrs();
        m.insert("donut", Attr::bool_());
        r.insert("pie-chart", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("data", Attr::text());
        m.insert("format", Attr::enum_vals(DOWNLOAD_FORMATS));
        m.insert("filename", Attr::text());
        m.insert("label", Attr::text());
        m.insert("columns", Attr::text());
        r.insert("download", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("data", Attr::text());
        m.insert("title", Attr::text());
        m.insert("caption", Attr::text());
        r.insert("map", m);
    }
    {
        let mut m = IndexMap::new();
        m.insert("fallback", Attr::text());
        m.insert("maxHeight", Attr::int(120, 4000));
        m.insert("title", Attr::text());
        m.insert("chrome", Attr::enum_vals(&["default", "none"]));
        r.insert("script-block", m);
    }
    r.insert("svg", IndexMap::new());

    for &name in BLOCK_TAGS {
        if !NOT_COMPONENTS.contains(&name) && name != "svg" && name != "follow-up" {
            if let Some(attrs) = r.get_mut(name) {
                attrs.insert("visible", Attr::raw());
            }
        }
    }

    r
}

/// Serialize the canonical `TAG_ATTRS` table to JSON for Python/TS facades.
pub fn tag_attrs_json() -> Value {
    let mut out = Map::new();
    for (&tag, attrs) in tag_attrs() {
        let mut attr_map = Map::new();
        for (&name, rule) in attrs {
            let kind = match rule.kind {
                AttrKind::Enum => "enum",
                AttrKind::Bool => "bool",
                AttrKind::Text => "text",
                AttrKind::Int => "int",
                AttrKind::Number => "number",
                AttrKind::Raw => "raw",
            };
            let ignored: Vec<&str> = rule.ignored.iter().copied().collect();
            attr_map.insert(
                name.to_string(),
                json!({
                    "kind": kind,
                    "values": rule.values,
                    "low": rule.low,
                    "high": rule.high,
                    "drawn": rule.drawn,
                    "ignored": ignored,
                    "alias": rule.alias,
                }),
            );
        }
        out.insert(tag.to_string(), Value::Object(attr_map));
    }
    Value::Object(out)
}
