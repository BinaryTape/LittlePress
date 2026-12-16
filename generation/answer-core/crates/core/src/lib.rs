//! Pure Rust deterministic Answer compiler core.
//!
//! Zero Python, Node, or WASM dependencies live here so the compiler can be
//! tested natively via `cargo test` and bound identically to PyO3 and WASM.

pub mod compiler;
pub mod download;
pub mod guide;
pub mod host_values;
pub mod inline_link;
pub mod json_pointer;
pub mod markdown;
pub mod lpmdx_blocks;
pub mod markdown_parser;
pub mod mdx;
pub mod registry;
pub mod streaming;
pub mod svg;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

pub use json_pointer::{PointerResult, pointer_exists, resolve_pointer, resolve_pointer_ref};
pub use markdown::CodeToken;

pub const ENGINE_ID: &str = "littlepress.answer-rust-core";
pub const PROTOCOL_VERSION: &str = "v1.0";
pub const STACK_COMPONENT: &str = "LPStack_Default";
pub const RICH_TEXT_COMPONENT: &str = "LPRichText_Default";
pub const MATH_COMPONENT: &str = "LPMath_Default";

/// Metadata identifying the compiled Rust core.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineInfo {
    pub id: String,
    pub version: String,
    pub protocol_version: String,
    pub formats: Vec<String>,
}

/// Structured error crossing the FFI boundary without leaking untrusted user data.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CoreError {
    pub code: String,
    pub path: String,
    pub message: String,
}

impl CoreError {
    pub fn new(
        code: impl Into<String>,
        path: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            code: code.into(),
            path: path.into(),
            message: message.into(),
        }
    }
}

/// Output returned by a host-provided formula typesetter callback.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TypesetOutput {
    pub status: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub depth: f64,
    #[serde(default)]
    pub paths: String,
    #[serde(default)]
    pub glyphs: Vec<(String, String)>,
}

/// Host callbacks supplied by Python or JS/WASM wrappers for external runtimes.
pub trait HostCallbacks {
    fn typeset_formula(&self, _tex: &str, _display: bool) -> Option<TypesetOutput> {
        None
    }

    fn highlight_code(&self, _code: &str, _language: &str) -> Option<Vec<CodeToken>> {
        None
    }

    fn check_script(&self, _program: &str) -> Option<mdx::state::ScriptCheckOutput> {
        None
    }

    fn prefetch_scripts(
        &self,
        programs: &[String],
    ) -> Vec<(String, mdx::state::ScriptCheckOutput)> {
        let mut out = Vec::new();
        for program in programs {
            if let Some(verdict) = self.check_script(program) {
                out.push((program.clone(), verdict));
            }
        }
        out
    }

    fn validate_payload(&self, schema: &Value, payload: &Value) -> Result<(), String> {
        mdx::interactive::validate_payload_default(schema, payload)
    }

    /// Whether a host callback raised an error during the current call.
    ///
    /// Stateful callers (`AnswerStream`) check this before recording emitted components or
    /// advancing sealed prefixes, so a failed frame never marks unsent components as sent.
    fn has_error(&self) -> bool {
        false
    }
}

/// No-op host callbacks used when callers do not supply external hooks.
#[derive(Debug, Default)]
pub struct NoopCallbacks;

impl HostCallbacks for NoopCallbacks {}

/// Minimal compilation request exercising the JSON FFI contract.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmokeCompileRequest {
    pub surface_id: String,
    pub catalog_id: String,
    pub answer: String,
    #[serde(default = "default_format")]
    pub format: String,
    #[serde(default = "default_done")]
    pub done: bool,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub data: Option<Map<String, Value>>,
}

fn default_format() -> String {
    "lp-mdx".to_string()
}

fn default_done() -> bool {
    true
}

/// Minimal compilation result matching the A2UI message bundle shape.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SmokeCompileResult {
    pub artifact_id: String,
    pub run_id: String,
    pub engine: String,
    pub messages: Vec<Value>,
    pub diagnostics: Vec<Value>,
}

pub fn engine_info() -> EngineInfo {
    EngineInfo {
        id: ENGINE_ID.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        protocol_version: PROTOCOL_VERSION.to_string(),
        formats: vec!["markdown".to_string(), "lp-mdx".to_string()],
    }
}

/// Deterministic SHA-256 digest helper matching `artifact.py:_digest`.
pub fn surface_digest(surface_id: &str, revision: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{surface_id}\n{revision}").as_bytes());
    let bytes = hasher.finalize();
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    hex[..32].to_string()
}

/// Smoke compile: a minimal vertical slice proving the JSON FFI and the host callbacks through
/// every binding (`scripts/verify-core.sh`). The compilers proper are `compiler` and `streaming`.
pub fn compile_smoke(
    request: &SmokeCompileRequest,
    callbacks: &dyn HostCallbacks,
) -> Result<SmokeCompileResult, CoreError> {
    if request.surface_id.trim().is_empty() {
        return Err(CoreError::new(
            "invalid_surface_id",
            "/surface_id",
            "surface_id must be non-empty",
        ));
    }
    if request.format != "markdown" && request.format != "lp-mdx" {
        return Err(CoreError::new(
            "unsupported_format",
            "/format",
            "format must be 'markdown' or 'lp-mdx'",
        ));
    }

    let mut top_ids: Vec<String> = Vec::new();
    let mut blocks: Vec<Value> = Vec::new();
    let mut diagnostics: Vec<Value> = Vec::new();

    for paragraph in request.answer.split("\n\n") {
        let trimmed = paragraph.trim();
        if trimmed.is_empty() {
            continue;
        }
        let id = format!("b{}", top_ids.len() + 1);
        top_ids.push(id.clone());

        if let Some(tex) = extract_display_math(trimmed) {
            let mut component = Map::new();
            component.insert("id".to_string(), json!(id));
            component.insert("component".to_string(), json!(MATH_COMPONENT));
            component.insert("tex".to_string(), json!(tex));
            component.insert("display".to_string(), json!(true));

            if let Some(typeset) = callbacks.typeset_formula(tex, true) {
                if typeset.status == "ok" {
                    component.insert("width".to_string(), json!(typeset.width));
                    component.insert("height".to_string(), json!(typeset.height));
                    component.insert("depth".to_string(), json!(typeset.depth));
                    component.insert("paths".to_string(), json!(typeset.paths));
                } else {
                    diagnostics.push(json!({
                        "code": "math_typeset_fallback",
                        "reason": typeset.status,
                    }));
                }
            }
            blocks.push(Value::Object(component));
        } else {
            blocks.push(json!({
                "id": id,
                "component": RICH_TEXT_COMPONENT,
                "spans": [{ "text": trimmed }],
            }));
        }
    }

    let mut components = Vec::with_capacity(blocks.len() + 1);
    components.push(json!({
        "id": "root",
        "component": STACK_COMPONENT,
        "axis": "vertical",
        "gap": "md",
        "align": "stretch",
        "justify": "start",
        "wrap": false,
        "children": top_ids,
    }));
    components.extend(blocks);

    let mut data_model = Map::new();
    data_model.insert(
        "runtimeState".to_string(),
        json!({ "answerState": if request.done { "done" } else { "streaming" } }),
    );
    if let Some(host_data) = &request.data {
        data_model.insert("data".to_string(), Value::Object(host_data.clone()));
    }

    let digest = surface_digest(&request.surface_id, request.revision);
    let create_surface = json!({
        "version": PROTOCOL_VERSION,
        "createSurface": {
            "surfaceId": request.surface_id,
            "catalogId": request.catalog_id,
            "components": components,
            "dataModel": Value::Object(data_model),
        }
    });

    Ok(SmokeCompileResult {
        artifact_id: format!("answer.{digest}"),
        run_id: format!("compile.{digest}"),
        engine: ENGINE_ID.to_string(),
        messages: vec![create_surface],
        diagnostics,
    })
}

fn extract_display_math(block: &str) -> Option<&str> {
    let inner = block.strip_prefix("$$")?.strip_suffix("$$")?.trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct StubTypesetter;
    impl HostCallbacks for StubTypesetter {
        fn typeset_formula(&self, tex: &str, display: bool) -> Option<TypesetOutput> {
            assert!(display);
            Some(TypesetOutput {
                status: "ok".to_string(),
                code: String::new(),
                width: 4.5,
                height: 1.2,
                depth: 0.3,
                paths: format!("stub:{tex}"),
                glyphs: Vec::new(),
            })
        }
    }

    #[test]
    fn resolve_pointer_handles_nested_and_escaped_keys() {
        let doc = json!({
            "a/b": { "c~d": [10, 20] }
        });
        assert_eq!(
            resolve_pointer(&doc, "/a~1b/c~0d/1"),
            PointerResult {
                found: true,
                value: Some(json!(20)),
            }
        );
        assert_eq!(
            resolve_pointer(&doc, "missing-slash"),
            PointerResult {
                found: false,
                value: None,
            }
        );
    }

    #[test]
    fn compile_smoke_emits_a2ui_and_invokes_callback() {
        let req = SmokeCompileRequest {
            surface_id: "s-1".to_string(),
            catalog_id: "littlepress.catalog".to_string(),
            answer: "Hello LittlePress\n\n$$E = mc^2$$".to_string(),
            format: "lp-mdx".to_string(),
            done: true,
            revision: 3,
            data: None,
        };
        let result = compile_smoke(&req, &StubTypesetter).expect("compile succeeds");
        assert_eq!(result.engine, ENGINE_ID);
        assert!(result.diagnostics.is_empty());
        let components = result.messages[0]["createSurface"]["components"]
            .as_array()
            .expect("components array");
        assert_eq!(components.len(), 3);
        assert_eq!(components[0]["children"], json!(["b1", "b2"]));
        assert_eq!(components[1]["component"], RICH_TEXT_COMPONENT);
        assert_eq!(components[2]["component"], MATH_COMPONENT);
        assert_eq!(components[2]["paths"], "stub:E = mc^2");
    }

    #[test]
    fn compile_smoke_rejects_invalid_format() {
        let req = SmokeCompileRequest {
            surface_id: "s-1".to_string(),
            catalog_id: "littlepress.catalog".to_string(),
            answer: "hi".to_string(),
            format: "html".to_string(),
            done: true,
            revision: 0,
            data: None,
        };
        let err = compile_smoke(&req, &NoopCallbacks).expect_err("format rejected");
        assert_eq!(err.code, "unsupported_format");
        assert_eq!(err.path, "/format");
    }
}
