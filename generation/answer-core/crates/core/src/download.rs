//! What an LP-MDX `<download>` may save, and the name it saves under.
//!
//! Mirrors `generation/src/littlepress_generation/answer/download.py` and is verified
//! against `ui-foundation/surface/contracts/fixtures/renderer/download-export.json`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

pub const DEFAULT_FILENAME: &str = "download";
pub const MAX_FILENAME_BASE: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableShape {
    Objects,
    Rows,
}

fn is_safe_ascii(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, ' ' | '.' | '_' | '-' | '(' | ')')
}

fn is_denied_code_point(cp: u32) -> bool {
    matches!(
        cp,
        0x200B..=0x200F | 0x2028 | 0x2029 | 0x202A..=0x202E | 0x2066..=0x2069 | 0xFEFF
    )
}

fn is_kept(ch: char) -> bool {
    if is_safe_ascii(ch) {
        return true;
    }
    let cp = ch as u32;
    cp >= 0xA0 && !is_denied_code_point(cp)
}

/// Clean `name` to a safe filename with `.csv` or `.json` extension.
pub fn safe_filename(name: &str, format: &str) -> String {
    let extension = if format == "json" { ".json" } else { ".csv" };
    let mut base: String = name.chars().filter(|&ch| is_kept(ch)).collect();

    for known in [".csv", ".json"] {
        if base.len() >= known.len()
            && base.is_char_boundary(base.len() - known.len())
            && base[base.len() - known.len()..].eq_ignore_ascii_case(known)
        {
            base.truncate(base.len() - known.len());
            break;
        }
    }

    let trimmed = base.trim_matches(|ch| ch == ' ' || ch == '.');
    let capped: String = trimmed.chars().take(MAX_FILENAME_BASE).collect();
    let final_base = capped.trim_end_matches(|ch| ch == ' ' || ch == '.');

    if final_base.is_empty() {
        format!("{DEFAULT_FILENAME}{extension}")
    } else {
        format!("{final_base}{extension}")
    }
}

fn is_scalar(value: &Value) -> bool {
    matches!(
        value,
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_)
    )
}

/// `Objects` for a list of flat objects, `Rows` for a list of flat lists (empty list is `Rows`),
/// `None` for anything a CSV/JSON download cannot hold.
pub fn table_shape(value: &Value) -> Option<TableShape> {
    let items = value.as_array()?;
    if items.iter().all(|row| {
        row.as_array()
            .is_some_and(|cells| cells.iter().all(is_scalar))
    }) {
        return Some(TableShape::Rows);
    }
    if items.iter().all(|row| {
        row.as_object()
            .is_some_and(|obj| obj.values().all(is_scalar))
    }) {
        return Some(TableShape::Objects);
    }
    None
}

/// Detect Unicode NFC collisions among `columns`, keys within a row, or a row key vs column.
pub fn unicode_clash(rows: &[Value], columns: &[String]) -> Option<&'static str> {
    let mut named: HashMap<String, &str> = HashMap::new();
    for column in columns {
        let form: String = column.nfc().collect();
        let entry = named.entry(form).or_insert(column.as_str());
        if *entry != column.as_str() {
            return Some("columns");
        }
    }
    for row in rows {
        let Some(obj) = row.as_object() else {
            continue;
        };
        let mut seen: HashSet<String> = HashSet::new();
        for key in obj.keys() {
            let form: String = key.nfc().collect();
            if seen.contains(&form) {
                return Some("keys");
            }
            if let Some(&expected) = named.get(&form)
                && expected != key.as_str()
            {
                return Some("column");
            }
            seen.insert(form);
        }
    }
    None
}

/// Whether any column, object key, or string cell starts with U+FEFF.
pub fn leading_bom(rows: &[Value], columns: &[String]) -> bool {
    if columns.iter().any(|col| col.starts_with('\u{FEFF}')) {
        return true;
    }
    for row in rows {
        match row {
            Value::Object(map) => {
                for (k, v) in map {
                    if k.starts_with('\u{FEFF}') {
                        return true;
                    }
                    if v.as_str().is_some_and(|s| s.starts_with('\u{FEFF}')) {
                        return true;
                    }
                }
            }
            Value::Array(cells) => {
                if cells
                    .iter()
                    .any(|v| v.as_str().is_some_and(|s| s.starts_with('\u{FEFF}')))
                {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

/// Whether `path` is one of the Host's `exports` or lies below one.
pub fn exported(path: &str, exports: &[String]) -> bool {
    exports.iter().any(|allowed| {
        path == allowed
            || (path.starts_with(allowed.as_str())
                && path.as_bytes().get(allowed.len()) == Some(&b'/'))
    })
}
