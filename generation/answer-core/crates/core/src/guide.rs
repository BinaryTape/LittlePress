//! The LP-MDX authoring guide rendered directly from `registry::tag_attrs()`.
//!
//! Mirrors `generation/src/littlepress_generation/answer/guide.py` byte-for-byte.

use std::collections::HashSet;
use std::sync::OnceLock;

use sha2::{Digest, Sha256};

use crate::registry::{
    Attr, AttrKind, BLOCK_TAGS, MAX_CAROUSEL_ITEMS, MAX_FILE_LIST_ITEMS, MAX_FOLLOW_UPS,
    MAX_MAP_PLACES, MAX_OPTIONS, MAX_SCRIPT_BLOCKS, MAX_SEGMENTS, MAX_SLIDER_MARKS, TONES,
    tag_attrs,
};

const TONE: &str = "<tone>";
const ANY_TEXT: &str = "\"…\"";

struct Section {
    title: &'static str,
    tags: &'static [&'static str],
    shared: bool,
}

const SECTIONS: &[Section] = &[
    Section {
        title: "Text blocks",
        tags: &["text", "title", "caption", "label"],
        shared: true,
    },
    Section {
        title: "Text",
        tags: &["blockquote", "badge", "icon"],
        shared: false,
    },
    Section {
        title: "Inline",
        tags: &[
            "bold",
            "italic",
            "underline",
            "strikethrough",
            "code",
            "Link",
            "cite",
            "entity",
        ],
        shared: false,
    },
    Section {
        title: "Stacks (`row` horizontal, `col` vertical, `box` either)",
        tags: &["row", "col", "box"],
        shared: true,
    },
    Section {
        title: "Layout",
        tags: &[
            "card",
            "grid",
            "grid-item",
            "flow",
            "flow-item",
            "spacer",
            "divider",
            "writing-block",
            "popover",
            "popover-trigger",
            "popover-content",
        ],
        shared: false,
    },
    Section {
        title: "Lists and tables",
        tags: &[
            "list",
            "list-item",
            "file-list",
            "table",
            "table-section",
            "table-row",
            "table-cell",
        ],
        shared: false,
    },
    Section {
        title: "Media",
        tags: &[
            "image",
            "image-group",
            "video",
            "carousel",
            "carousel-item",
            "carousel-media-item",
            "download",
        ],
        shared: false,
    },
    Section {
        title: "Buttons and forms",
        tags: &["button", "form", "follow-up"],
        shared: false,
    },
    Section {
        title: "Controls",
        tags: &[
            "input",
            "textarea",
            "date-picker",
            "select",
            "checkbox",
            "radio-group",
            "segmented-control",
            "slider",
        ],
        shared: true,
    },
    Section {
        title: "Choices",
        tags: &["option", "radio", "segment"],
        shared: false,
    },
    Section {
        title: "Charts",
        tags: &["chart", "pie-chart"],
        shared: true,
    },
    Section {
        title: "Maps",
        tags: &["map"],
        shared: false,
    },
    Section {
        title: "Programs",
        tags: &["script-block", "svg"],
        shared: false,
    },
];

const PROGRAM_COMPONENTS: &[&str] = &[
    "Column",
    "Row",
    "Grid",
    "Card",
    "Text",
    "Badge",
    "Stat",
    "Button",
    "Slider",
    "Switch",
    "Checkbox",
    "Select",
    "TextInput",
    "NumberInput",
    "Tabs",
    "Progress",
    "LineChart",
    "BarChart",
    "PieChart",
    "Canvas",
];

fn tag_note(tag: &str) -> Option<String> {
    let text = match tag {
        "badge" => "a short chip".to_string(),
        "image-group" => format!(
            "up to {MAX_CAROUSEL_ITEMS} direct `image` children; grid by default; carousel images preview by default"
        ),
        "video" => {
            "Host data with id, title, optional image poster and absolute url; plays through the Host, or opens url"
                .to_string()
        }
        "carousel" => format!("up to {MAX_CAROUSEL_ITEMS} items"),
        "carousel-item" => "inside `carousel`; any blocks".to_string(),
        "carousel-media-item" => "inside `carousel`; enlarges on tap".to_string(),
        "popover" => "anchored panel with trigger and content".to_string(),
        "popover-trigger" => "inside `popover`".to_string(),
        "popover-content" => "inside `popover`".to_string(),
        "grid-item" => "inside `grid`".to_string(),
        "flow-item" => "in `flow`, a masonry; span>1: full width".to_string(),
        "spacer" => "in a row: pushes apart".to_string(),
        "cite" => "Host source IDs, comma-separated; self-closing".to_string(),
        "entity" => "Host entity id; displays Host name, body text only as fallback".to_string(),
        "writing-block" => {
            "a draft with Markdown and Copy; component tags inside are text; email adds a subject divider"
                .to_string()
        }
        "list-item" => "inside `list`".to_string(),
        "file-list" => format!(
            "up to {MAX_FILE_LIST_ITEMS} items of {{id, name, subtitle?, kind?, url?}}; kind is code|doc|pdf|image|spreadsheet|archive|folder|file"
        ),
        "table-section" => {
            "inside `table`; `label` heads its rows; `header`/`footer` make them header or total rows"
                .to_string()
        }
        "table-row" => "inside `table` or `table-section`".to_string(),
        "table-cell" => {
            "inside `table-row`; text only; spans stay in their section, never overlapping"
                .to_string()
        }
        "option" => format!("inside `select` or `segmented-control`; up to {MAX_OPTIONS}"),
        "radio" => "inside `radio-group`".to_string(),
        "segmented-control" => "bound choices or `<segment>` panels without `bind`".to_string(),
        "segment" => format!("inside `segmented-control`; up to {MAX_SEGMENTS}"),
        "slider" => format!("`marks` is a JSON list or a `/data/` path, up to {MAX_SLIDER_MARKS}"),
        "form" => {
            "wraps controls; add `<button submit>Label</button>` or `submitLabel`; `progress` counts required fields done"
                .to_string()
        }
        "follow-up" => format!(
            "`<follow-up query=\"…\">Label</follow-up>` with nonempty `query`; omitting the body uses `query` as the label; up to {MAX_FOLLOW_UPS}, each on its own line at the answer end; sends `followUp {{query}}` to a supporting Host on click"
        ),
        "chart" => "scatter: `xAxis` is numeric; a row may lack a series".to_string(),
        "pie-chart" => "one series".to_string(),
        "download" => "objects need `columns`".to_string(),
        "map" => format!(
            "1 to {MAX_MAP_PLACES} places from `/data/` with id, name, lat, lng and optional address, day, order and an absolute url"
        ),
        "svg" => "its own SVG attributes".to_string(),
        _ => return None,
    };
    Some(text)
}

fn value_hint(tag: &str, name: &str) -> Option<&'static str> {
    match (tag, name) {
        ("date-picker", "min") | ("date-picker", "max") => Some("\"YYYY-MM-DD\""),
        ("file-list", "data") => Some("\"/data/files\""),
        ("button", "disabled") => Some("true|false|/data/flag"),
        ("icon", "name") => Some("\"lucide-name\""),
        ("cite", "source") => Some("\"s1,s2\""),
        ("entity", "id") => Some("\"e1\""),
        ("map", "data") => Some("\"/data/places\""),
        _ => match name {
            "bind" => Some("\"/data/…\""),
            "data" => Some("\"/data/rows\""),
            "options" => Some("\"/data/list of {value, label}\""),
            "toggle" => Some("\"/data/flag\""),
            "set" => Some("\"/data/…\""),
            "value" => Some("\"…\""),
            "copy" => Some("\"text or /data/…\""),
            "href" => Some("\"https://…\""),
            "url" => Some("\"https://…\""),
            "src" => Some("\"URL or /data/…\""),
            "action" => Some("\"declared_action\""),
            "payload" => Some("'{…}'"),
            "marks" => Some("'[{\"value\": 0, \"label\": \"…\"}]'"),
            "xAxis" => Some("\"field\""),
            "columns" => Some("\"field,field\""),
            "series" => Some("\"field,field\""),
            "seriesLabels" => Some("\"Label,Label\""),
            "fallback" => Some("\"one sentence\""),
            _ => None,
        },
    }
}

fn format_enum_values(rule: &Attr) -> String {
    let values = rule.drawn_values();
    if values.len() >= TONES.len() {
        for at in 0..=values.len() - TONES.len() {
            if &values[at..at + TONES.len()] == TONES {
                let mut collapsed = Vec::with_capacity(values.len() - TONES.len() + 1);
                collapsed.extend_from_slice(&values[..at]);
                collapsed.push(TONE);
                collapsed.extend_from_slice(&values[at + TONES.len()..]);
                return collapsed.join("|");
            }
        }
    }
    values.join("|")
}

fn format_attribute(tag: &str, name: &str, rule: &Attr) -> String {
    let hint = value_hint(tag, name);
    match rule.kind {
        AttrKind::Enum => format!("{name}={}", format_enum_values(rule)),
        AttrKind::Bool => name.to_string(),
        AttrKind::Int => {
            if rule.high < 10_000 {
                format!("{name}={}-{}", rule.low, rule.high)
            } else {
                format!("{name}=N")
            }
        }
        AttrKind::Number => format!("{name}=N"),
        AttrKind::Text | AttrKind::Raw => format!("{name}={}", hint.unwrap_or(ANY_TEXT)),
    }
}

fn tag_parts(tag: &str) -> Vec<String> {
    let attrs = &tag_attrs()[tag];
    attrs
        .iter()
        .filter(|(name, rule)| rule.drawn && rule.alias.is_empty() && **name != "visible")
        .map(|(name, rule)| format_attribute(tag, name, rule))
        .collect()
}

fn format_line(label: &str, parts: &[String], note: Option<&str>) -> String {
    let mut line = format!("- {label}");
    if !parts.is_empty() {
        line.push_str(": ");
        line.push_str(&parts.join(" "));
    }
    if let Some(n) = note {
        line.push_str(&format!(" ({n})"));
    }
    line
}

pub fn tag_reference() -> String {
    let mut lines = vec![format!(
        "{TONE} is {}. A bare name is a flag; N is a number.",
        TONES.join("|")
    )];

    for section in SECTIONS {
        let mut common: Vec<String> = Vec::new();
        if section.shared {
            let others: Vec<HashSet<String>> = section.tags[1..]
                .iter()
                .map(|t| tag_parts(t).into_iter().collect())
                .collect();
            common = tag_parts(section.tags[0])
                .into_iter()
                .filter(|part| others.iter().all(|other| other.contains(part)))
                .collect();
            let names = section.tags.join(", ");
            lines.push(format!(
                "{}. {names} all take: {}",
                section.title,
                common.join(" ")
            ));
        } else {
            lines.push(format!("{}:", section.title));
        }

        let mut groups: Vec<(Vec<&str>, Vec<String>, Option<String>)> = Vec::new();
        for &tag in section.tags {
            let parts: Vec<String> = tag_parts(tag)
                .into_iter()
                .filter(|part| !common.contains(part))
                .collect();
            let note = tag_note(tag);
            if section.shared && parts.is_empty() && note.is_none() {
                continue;
            }
            if let Some(last) = groups.last_mut()
                && last.1 == parts
                && last.2 == note
            {
                last.0.push(tag);
            } else {
                groups.push((vec![tag], parts, note));
            }
        }
        for (tags, parts, note) in groups {
            lines.push(format_line(&tags.join(", "), &parts, note.as_deref()));
        }
    }

    lines.join("\n")
}

fn code_list(names: &[&str]) -> String {
    names
        .iter()
        .map(|name| format!("`{name}`"))
        .collect::<Vec<_>>()
        .join(", ")
}

const EXAMPLES: &[(&str, &str)] = &[
    (
        "Host actions: `choose_plan {plan: string}`. Host data: `/data/sales`: rows of {month, revenue}.",
        "Revenue grew **42%** this quarter.\n\n\
<chart type=\"bar\" data=\"/data/sales\" xAxis=\"month\" series=\"revenue\" title=\"Revenue by month\" unit=\"k$\"/>\n\n\
<grid columns=\"2\" gap=\"md\">\n\
<card padding=\"md\">\n\
<title size=\"sm\">Plan A</title>\n\
<text color=\"muted\">From $5 a month.</text>\n\
<button action=\"choose_plan\" payload='{\"plan\": \"A\"}'>Choose A</button>\n\
</card>\n\
<card padding=\"md\" background=\"muted\">\n\
<title size=\"sm\">Plan B</title>\n\
<text color=\"muted\">From $9 a month, with support.</text>\n\
<button action=\"choose_plan\" payload='{\"plan\": \"B\"}' variant=\"outline\">Choose B</button>\n\
</card>\n\
</grid>",
    ),
    (
        "Host actions: `book_table {date: string, guests: integer}`. No Host data.",
        "<form action=\"book_table\" submitLabel=\"Book\">\n\
<date-picker bind=\"/data/date\" name=\"date\" label=\"Date\"/>\n\
<slider bind=\"/data/guests\" name=\"guests\" label=\"Guests\" min=\"1\" max=\"8\"/>\n\
</form>\n\n\
<checkbox bind=\"/data/showTips\">Show tips</checkbox>\n\n\
<box visible=\"/data/showTips\" padding=\"sm\" background=\"muted\" radius=\"md\">\n\
<text size=\"sm\">Book a week ahead in summer.</text>\n\
</box>",
    ),
    (
        "No Host actions or data: a program for a calculation tags cannot do.",
        r#"<script-block fallback="A loan calculator: the monthly payment for an amount and a term at 4%.">
function App() {
  const [amount, setAmount] = useState(200000);
  const [years, setYears] = useState(20);
  const rate = 0.04 / 12;
  const monthly = (amount * rate) / (1 - Math.pow(1 + rate, -years * 12));
  return (
    <Column>
      <Slider label="Amount" min={50000} max={500000} step={10000} value={amount} onChange={setAmount} />
      <Slider label="Years" min={5} max={30} value={years} onChange={setYears} />
      <Stat label="Monthly payment" value={monthly.toFixed(0)} />
    </Column>
  );
}
</script-block>"#,
    ),
];

/// Return the canonical LP-MDX authoring guide Markdown text.
pub fn authoring_guide() -> &'static str {
    static GUIDE: OnceLock<String> = OnceLock::new();
    GUIDE.get_or_init(|| {
        let registry = tag_attrs();
        let mut hidden: Vec<&str> = BLOCK_TAGS
            .iter()
            .copied()
            .filter(|tag| !registry[*tag].contains_key("visible"))
            .collect();
        hidden.sort_unstable();

        let examples = EXAMPLES
            .iter()
            .enumerate()
            .map(|(idx, (context, text))| {
                format!(
                    "Example {}. {context}\n\n```lp-mdx\n{text}\n```",
                    idx + 1
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n");

        let hidden_code = code_list(&hidden);
        let program_components_code = code_list(PROGRAM_COMPONENTS);
        let reference = tag_reference();

        format!(
            "# Writing the answer in LP-MDX\n\n\
Write Markdown (CommonMark and GFM). Where a component helps the reader, add the tags below; plain Markdown is always fine.\n\n\
## Rules\n\n\
- Put each block tag on its own line, with a blank line around the outermost one, and close every tag: `<tag>…</tag>` or `<tag/>`. Inline tags go inside a line of text.\n\
- Attribute values are quoted strings (`gap=\"md\"`) or bare flags (`ordered`). Never `{{…}}` expressions, `import`, `export`, other HTML, `style`, pixels or colours: only the tokens listed.\n\
- Data paths are JSON Pointers below `/data/` (`/data/sales` is the Host's `data.sales`). Use only paths the Host lists or a control in your answer binds with `bind` (a checkbox holds a boolean, a slider a number, other controls a string).\n\
- `action` (on `button`, `form` or `image`) is one of the Host's actions; `payload` is a JSON object in single quotes with that action's fields. A form also sends each control whose `name` is one of its fields.\n\
- A `button` does one thing: `action`, `toggle=\"/data/flag\"`, `set=\"/data/path\" value=\"…\"`, `copy` or `href` (an absolute link such as HTTPS, `tel:` or a Host deep link). Containers are never tappable.\n\
- `visible=\"/data/flag\"` (or `false`) shows a block only while the flag is true. Every block tag takes it except {hidden_code}.\n\
- Charts and maps read rows or places only from a `/data/` path, never numbers or coordinates you write. An image `src` is an HTTP, HTTPS, or image data URL, or a JSON Pointer into Host data such as `/data/chart`. A standalone Markdown image also draws as a block. Inline images keep their alt text as a link. `preview` enlarges an image on tap. `download` saves only a path the Host lists for download.\n\
- `<cite source=\"s1,s2\"/>` cites Host source IDs (listed below the answer body and above any follow-ups); `<entity id=\"e1\"/>` (or `<entity id=\"e1\">fallback</entity>`) tags a Host entity ID and always displays the Host's name. Never invent IDs.\n\
- Formulas are TeX (KaTeX syntax): `$…$` inside a line, `$$` on lines of their own around a block formula. No space just inside the dollars; `$5 and $10` stays text.\n\
- Tags in code fences or inline code stay text. A tag written wrong shows as plain text; an invalid follow-up shows its label as ordinary text.\n\n\
## Tags\n\n\
{reference}\n\n\
## Programs\n\n\
- `<script-block fallback=\"…\">` holds a small React program, read verbatim up to `</script-block>` (no Markdown, no fence). Define `function App()` with JSX, hooks (`useState`, `useEffect`, `useMemo`, …) and the components {program_components_code}; their `onChange` gets the value, not an event. No imports, network, storage, Host data or actions. `fallback` is one sentence that stands in for it. Use `title` for a plain-text heading and `chrome=\"none\"` for an open block.\n\
- Common program props: `Button` (`onClick`, `variant`), `Switch`/`Checkbox` (`label`, `checked`, `onChange(boolean)`), `Select` (`label`, `options`, `value`, `onChange(value)`), `Tabs` (`tabs`, `value`, `onChange(value)`), `Progress` (`value`, `max`, `label`), `Row`/`Column` (numeric `gap`).\n\
- `<svg viewBox=\"…\">…</svg>` is a drawing; give it a `<title>`.\n\
- At most {MAX_SCRIPT_BLOCKS} programs and drawings per answer, for what tags cannot do, such as a live calculation or an interactive tool, mini app, or small game the user asks for.\n\n\
## Examples (fenced only here)\n\n\
{examples}\n\n\
## The Host's section\n\n\
Below, the Host gives its instructions, the actions you may name and the data you may read. With no actions listed, write no `action`; with no data, use only paths your controls bind.\n"
        )
    })
}

/// SHA-256 hex digest of `authoring_guide()` UTF-8 bytes.
pub fn authoring_guide_sha256() -> String {
    let mut hasher = Sha256::new();
    hasher.update(authoring_guide().as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
