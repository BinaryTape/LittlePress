//! Shared validation and normalization rules for Host-supplied URLs, display text, and stable IDs.
//!
//! Mirrors `ui-foundation/surface/python/src/littlepress_contracts/contracts/host_values.py`
//! and is verified against `ui-foundation/surface/contracts/fixtures/renderer/host-values.json`.

use std::collections::HashSet;
use std::net::Ipv6Addr;
use std::str::FromStr;

use idna::uts46::{AsciiDenyList, DnsLength, Hyphens, Uts46};
use unicode_general_category::{GeneralCategory, get_general_category};
use unicode_normalization::UnicodeNormalization;

pub const MAX_HTTPS_URL_LENGTH: usize = 2048;
pub const MAX_STABLE_ID_LENGTH: usize = 120;

fn is_control(cp: u32) -> bool {
    cp <= 0x1F || (0x7F..=0x9F).contains(&cp)
}

fn is_disallowed_display_control(cp: u32) -> bool {
    is_control(cp) && !matches!(cp, 0x09 | 0x0A | 0x0D)
}

fn is_whitespace(cp: u32) -> bool {
    matches!(
        cp,
        0x09 | 0x0A
            | 0x0B
            | 0x0C
            | 0x0D
            | 0x20
            | 0x85
            | 0xA0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
            | 0xFEFF
    )
}

fn is_format_char(ch: char) -> bool {
    get_general_category(ch) == GeneralCategory::Format
}

fn is_forbidden_host_char(ch: char) -> bool {
    matches!(
        ch,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '\x0B'
            | '\x0C'
            | '|'
            | '\\'
            | '/'
            | '?'
            | '#'
            | '@'
            | '%'
            | '['
            | ']'
            | '<'
            | '>'
            | '"'
            | '\''
            | '`'
            | '{'
            | '}'
            | '^'
            | '!'
            | '$'
            | '&'
            | '('
            | ')'
            | '*'
            | '+'
            | ','
            | ';'
            | '='
            | '~'
            | ':'
    )
}

fn is_ascii_label(label: &str) -> bool {
    let bytes = label.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() || !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
}

fn is_ipv4_octet(label: &str) -> bool {
    let bytes = label.as_bytes();
    if bytes.is_empty() || bytes.len() > 3 {
        return false;
    }
    if bytes.len() > 1 && bytes[0] == b'0' {
        return false;
    }
    if !bytes.iter().all(|b| b.is_ascii_digit()) {
        return false;
    }
    label.parse::<u16>().is_ok_and(|n| n <= 255)
}

fn valid_ipv4(labels: &[&str]) -> bool {
    labels.len() == 4 && labels.iter().all(|label| is_ipv4_octet(label))
}

fn ends_in_number(label: &str) -> bool {
    if label.is_empty() {
        return false;
    }
    if label.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    if let Some(rest) = label.strip_prefix("0x").or_else(|| label.strip_prefix("0X")) {
        return rest.bytes().all(|b| b.is_ascii_hexdigit());
    }
    false
}

fn valid_ipv6(host: &str) -> bool {
    if host.is_empty() || host.contains('%') {
        return false;
    }
    Ipv6Addr::from_str(host).is_ok()
}

fn valid_port(port: &str) -> bool {
    let bytes = port.as_bytes();
    if bytes.is_empty() || bytes.len() > 5 || !bytes.iter().all(|b| b.is_ascii_digit()) {
        return false;
    }
    port.parse::<u32>().is_ok_and(|p| p <= 65535)
}

fn is_unicode_label_char(ch: char) -> bool {
    if ch == '-' {
        return true;
    }
    if ch.is_ascii() {
        return ch.is_ascii_alphanumeric();
    }
    matches!(
        get_general_category(ch),
        GeneralCategory::UppercaseLetter
            | GeneralCategory::LowercaseLetter
            | GeneralCategory::TitlecaseLetter
            | GeneralCategory::ModifierLetter
            | GeneralCategory::OtherLetter
            | GeneralCategory::DecimalNumber
            | GeneralCategory::LetterNumber
            | GeneralCategory::OtherNumber
            | GeneralCategory::NonspacingMark
            | GeneralCategory::SpacingMark
            | GeneralCategory::EnclosingMark
    )
}

fn normalize_domain_or_ipv4(host: &str, allow_unicode: bool) -> Option<String> {
    if host.is_empty() {
        return None;
    }
    if host
        .chars()
        .any(|ch| is_forbidden_host_char(ch) || is_control(ch as u32) || is_whitespace(ch as u32))
    {
        return None;
    }
    let mapped_owned;
    let host_str = if allow_unicode {
        // UTS #46 label separators (ideographic / fullwidth / halfwidth full stop) map to '.'.
        mapped_owned = host.replace(['\u{3002}', '\u{FF0E}', '\u{FF61}'], ".");
        mapped_owned.as_str()
    } else {
        host
    };
    let has_trailing_dot = host_str.ends_with('.');
    let trimmed = if has_trailing_dot {
        &host_str[..host_str.len() - 1]
    } else {
        host_str
    };
    if trimmed.is_empty() {
        return None;
    }
    let labels: Vec<&str> = trimmed.split('.').collect();
    if labels.iter().any(|label| label.is_empty()) {
        return None;
    }
    if ends_in_number(labels.last()?) {
        if !valid_ipv4(&labels) {
            return None;
        }
        return Some(host_str.to_string());
    }

    let mut has_non_ascii = false;
    for label in &labels {
        if label.starts_with('-') || label.ends_with('-') {
            return None;
        }
        if label.is_ascii() {
            if !is_ascii_label(label) {
                return None;
            }
        } else {
            if !allow_unicode {
                return None;
            }
            has_non_ascii = true;
            if !label.chars().all(is_unicode_label_char) {
                return None;
            }
        }
    }

    let mut normalized_host = if has_non_ascii {
        // Matches Python `idna.encode(trimmed, uts46=True, transitional=False, std3_rules=True)`.
        // Reject raw punycode-invalid / context-invalid labels and enforce 63/253 DNS limits.
        let ascii_cow = Uts46::new()
            .to_ascii(
                trimmed.as_bytes(),
                AsciiDenyList::STD3,
                Hyphens::CheckFirstLast,
                DnsLength::Verify,
            )
            .ok()?;
        let ascii_host = ascii_cow.into_owned();
        if ascii_host.is_empty() || ascii_host.len() > 253 {
            return None;
        }
        let ascii_labels: Vec<&str> = ascii_host.split('.').collect();
        if ascii_labels.is_empty() || ascii_labels.iter().any(|lbl| !is_ascii_label(lbl)) {
            return None;
        }
        if ends_in_number(ascii_labels.last()?) {
            return None;
        }
        ascii_host
    } else {
        let joined = if allow_unicode {
            labels
                .iter()
                .map(|l| l.to_ascii_lowercase())
                .collect::<Vec<_>>()
                .join(".")
        } else {
            labels.join(".")
        };
        if joined.is_empty() || joined.len() > 253 {
            return None;
        }
        joined
    };

    if has_trailing_dot {
        normalized_host.push('.');
    }
    Some(normalized_host)
}

fn validate_web_url(
    value: &str,
    scheme: &str,
    max_len: Option<usize>,
    allow_unicode_host: bool,
) -> Option<String> {
    if value.is_empty() || max_len.is_some_and(|limit| value.chars().count() > limit) {
        return None;
    }
    let prefix = format!("{scheme}://");
    let rest = value.strip_prefix(&prefix)?;
    if rest.starts_with('/') {
        return None;
    }
    if value
        .chars()
        .any(|ch| is_control(ch as u32) || is_whitespace(ch as u32))
    {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let suffix = &rest[end..];
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return None;
    }
    if let Some(after_open) = authority.strip_prefix('[') {
        let close = after_open.find(']')?;
        let ipv6_host = &after_open[..close];
        if !valid_ipv6(ipv6_host) {
            return None;
        }
        let tail = &after_open[close + 1..];
        if !tail.is_empty() {
            let port = tail.strip_prefix(':')?;
            if !valid_port(port) {
                return None;
            }
        }
        return Some(value.to_string());
    }
    if authority.contains('[') || authority.contains(']') {
        return None;
    }
    let (host, port_part) = if let Some(colon) = authority.find(':') {
        if authority[colon + 1..].contains(':') {
            return None;
        }
        let port = &authority[colon + 1..];
        if !valid_port(port) {
            return None;
        }
        (&authority[..colon], format!(":{port}"))
    } else {
        (authority, String::new())
    };

    let normalized_host = normalize_domain_or_ipv4(host, allow_unicode_host)?;
    if !allow_unicode_host {
        return Some(value.to_string());
    }
    let normalized_url = format!("{prefix}{normalized_host}{port_part}{suffix}");
    if max_len.is_some_and(|limit| normalized_url.chars().count() > limit) {
        return None;
    }
    Some(normalized_url)
}

/// Validate and normalize a compiler-input `https://` URL.
pub fn https_url(value: &str, max_len: usize) -> Option<String> {
    validate_web_url(value, "https", Some(max_len), true)
}

/// Validate a renderer-side `https://` URL whose hostname must already be ASCII.
pub fn ascii_https_url(value: &str, max_len: usize) -> Option<String> {
    validate_web_url(value, "https", Some(max_len), false)
}

fn reference_scheme(value: &str, max_len: Option<usize>) -> Option<(String, usize)> {
    let bytes = value.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let colon = bytes.iter().position(|&b| b == b':')?;
    if colon + 1 >= bytes.len() {
        return None;
    }
    if !bytes[1..colon]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
    {
        return None;
    }
    let scheme = value[..colon].to_ascii_lowercase();
    if scheme != "data" && max_len.is_some_and(|limit| value.chars().count() > limit) {
        return None;
    }
    if value
        .chars()
        .any(|ch| is_control(ch as u32) || is_whitespace(ch as u32))
    {
        return None;
    }
    Some((scheme, colon))
}

fn has_valid_image_data_prefix(value: &str, raster_only: bool) -> bool {
    // Matches `^data:image/<subtype>(?:;[^,]*)?,` with non-empty payload after `,`.
    let Some(comma) = value.find(',') else {
        return false;
    };
    if comma + 1 >= value.len() {
        return false;
    }
    let header = &value[..comma];
    let lower_header = header.to_ascii_lowercase();
    let Some(after_image) = lower_header.strip_prefix("data:image/") else {
        return false;
    };
    let subtype = after_image.split(';').next().unwrap_or("");
    if subtype.is_empty() {
        return false;
    }
    if raster_only {
        matches!(subtype, "png" | "jpeg" | "gif" | "webp" | "avif" | "bmp")
    } else {
        let bytes = subtype.as_bytes();
        bytes[0].is_ascii_alphanumeric()
            && bytes[1..]
                .iter()
                .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
    }
}

/// Return a displayable image reference for the Host's loader.
pub fn image_reference(value: &str, max_len: Option<usize>) -> Option<String> {
    let (scheme, colon) = reference_scheme(value, max_len)?;
    if scheme == "http" || scheme == "https" {
        let lowered = format!("{scheme}{}", &value[colon..]);
        return validate_web_url(&lowered, &scheme, max_len, true);
    }
    if scheme == "data" && has_valid_image_data_prefix(value, false) {
        return Some(value.to_string());
    }
    None
}

/// Return an absolute link target for Host dispatch, excluding executable documents.
pub fn link_reference(value: &str, max_len: usize) -> Option<String> {
    let (scheme, colon) = reference_scheme(value, Some(max_len))?;
    if scheme == "javascript" || scheme == "vbscript" {
        return None;
    }
    if scheme == "http" || scheme == "https" {
        let lowered = format!("{scheme}{}", &value[colon..]);
        return validate_web_url(&lowered, &scheme, Some(max_len), true);
    }
    if scheme == "data" && !has_valid_image_data_prefix(value, true) {
        return None;
    }
    Some(value.to_string())
}

/// Return `value` if it is a visible string within `max_len` Unicode scalars, else `None`.
pub fn display_text(value: &str, max_len: usize) -> Option<String> {
    if value.is_empty() || value.chars().count() > max_len {
        return None;
    }
    let mut has_visible = false;
    for ch in value.chars() {
        let cp = ch as u32;
        if is_disallowed_display_control(cp) {
            return None;
        }
        if !is_whitespace(cp) && !is_format_char(ch) {
            has_visible = true;
        }
    }
    if has_visible {
        Some(value.to_string())
    } else {
        None
    }
}

/// Return `value` if it is a valid stable ID within `max_len` Unicode scalars, else `None`.
pub fn stable_id(value: &str, max_len: usize) -> Option<String> {
    if value.is_empty() || value.chars().count() > max_len {
        return None;
    }
    let first = value.chars().next()?;
    let last = value.chars().next_back()?;
    if is_whitespace(first as u32)
        || is_format_char(first)
        || is_whitespace(last as u32)
        || is_format_char(last)
    {
        return None;
    }
    if value.chars().any(|ch| is_control(ch as u32)) {
        return None;
    }
    Some(value.to_string())
}

/// Canonical Unicode NFC key for deduplicating stable IDs across runtimes.
pub fn nfc_key(value: &str) -> String {
    value.nfc().collect()
}

/// Return true if any two IDs collide under Unicode NFC canonical equivalence.
pub fn has_duplicate_nfc_ids<'a>(ids: impl IntoIterator<Item = &'a str>) -> bool {
    let mut seen: HashSet<String> = HashSet::new();
    for item in ids {
        let key = nfc_key(item);
        if !seen.insert(key) {
            return true;
        }
    }
    false
}
