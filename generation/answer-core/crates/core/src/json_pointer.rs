//! Small RFC 6901 reader shared by A2UI validation and LP-MDX compilation.
//!
//! Mirrors `generation/src/littlepress_generation/json_pointer.py`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Result of resolving an absolute JSON Pointer against a JSON document.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PointerResult {
    pub found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

/// Resolve an absolute JSON Pointer, returning `None` when it dangles.
pub fn resolve_pointer_ref<'a>(document: &'a Value, pointer: &str) -> Option<&'a Value> {
    if pointer.is_empty() {
        return Some(document);
    }
    if !pointer.starts_with('/') {
        return None;
    }

    let mut current = document;
    // Matches Python `pointer.lstrip("/").split("/")` and TS `pointer.replace(/^\/+/, '').split('/')`.
    let trimmed = pointer.trim_start_matches('/');
    for raw_token in trimmed.split('/') {
        let token = unescape_token(raw_token);
        match current {
            Value::Object(map) => {
                current = map.get(&token)?;
            }
            Value::Array(items) => {
                // Matches Python `token.lstrip("-").isdigit()` followed by `0 <= int(token) < len`.
                let digits = token.trim_start_matches('-');
                if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                let index: i64 = token.parse().ok()?;
                if index < 0 {
                    return None;
                }
                current = items.get(index as usize)?;
            }
            _ => return None,
        }
    }
    Some(current)
}

/// Resolve an absolute JSON Pointer into an owned `PointerResult`.
pub fn resolve_pointer(document: &Value, pointer: &str) -> PointerResult {
    match resolve_pointer_ref(document, pointer) {
        Some(value) => PointerResult {
            found: true,
            value: Some(value.clone()),
        },
        None => PointerResult {
            found: false,
            value: None,
        },
    }
}

/// Return whether an absolute JSON Pointer resolves inside `document`.
pub fn pointer_exists(document: &Value, pointer: &str) -> bool {
    resolve_pointer_ref(document, pointer).is_some()
}

fn unescape_token(raw: &str) -> String {
    raw.replace("~1", "/").replace("~0", "~")
}
