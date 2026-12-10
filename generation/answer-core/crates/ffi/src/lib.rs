//! C ABI over `littlepress-answer-core` for native mobile hosts.
//!
//! Every call takes and returns UTF-8 C strings; each returned string is owned by the caller and
//! must be released with [`lp_answer_string_free`]. Compile results are one JSON object, either
//! `{"ok": <SurfaceArtifact>}` or `{"error": {"code", "path", "message"}}`, so no Rust error or
//! panic crosses the boundary.
//!
//! Formulas stay untypeset (`LPMath_Default` keeps its TeX) and code is not highlighted. Script
//! blocks run only when the Host checked them first: it lists the programs with
//! [`lp_answer_extract_script_programs`], checks each with the Aegis UI checker, and passes the
//! verdicts in the request's `script_verdicts`. A program without a verdict degrades as
//! `unavailable`.

use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};

use littlepress_answer_core::mdx::interactive::encode_base64;
use littlepress_answer_core::mdx::state::ScriptCheckOutput;
use littlepress_answer_core::{CoreError, HostCallbacks, compiler, guide, mdx, surface_digest};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

/// Host callbacks of a device: the Aegis verdicts the Host collected before this compile.
struct DeviceCallbacks {
    verdicts: HashMap<String, ScriptCheckOutput>,
}

impl HostCallbacks for DeviceCallbacks {
    fn check_script(&self, program: &str) -> Option<ScriptCheckOutput> {
        self.verdicts.get(program).cloned()
    }
}

/// `SurfaceArtifact.contract_version` (ui-foundation contracts `CONTRACT_VERSION`).
const CONTRACT_VERSION: &str = "1.0";
/// The pinned A2UI protocol (ui-foundation contracts `A2UI_PROTOCOL_DESCRIPTOR`).
const PROTOCOL_VERSION: &str = "v1.0";
const PROTOCOL_SCHEMA: &str = "agent_to_renderer";
const PROTOCOL_SCHEMA_COMMIT: &str = "05437cb7283a5f6e09eec4c4cd627d3f88072e48";
const PROTOCOL_MEDIA_TYPE: &str = "application/a2ui+json";
/// The LittlePress catalog (ui-foundation contracts `LITTLEPRESS_CATALOG_ID` / `_VERSION`).
const CATALOG_ID: &str = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json";
const CATALOG_VERSION: &str = "1.0.0";
/// Producer and authoring descriptors, as `generation/answer/src/artifact.ts` writes them.
const SOURCE_ID: &str = "littlepress.answer-compiler";
const DESCRIPTOR_VERSION: &str = "0.1";

fn into_c(value: String) -> *mut c_char {
    // Interior NULs cannot occur in serde_json output or the guide, but never panic across FFI.
    CString::new(value.replace('\0', "\u{FFFD}"))
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

fn error_json(err: CoreError) -> String {
    json!({ "error": { "code": err.code, "path": err.path, "message": err.message } }).to_string()
}

/// Compiles one whole-text request into a `SurfaceArtifact` value.
///
/// The request is an `AnswerCompileRequest` (`text`, `surface_id`, `format`, `done`, `actions`,
/// `data`, `sources`, `entities`, `exports`) plus the Host's `revision` (default 1), optional
/// `request_id`, and `script_verdicts`: each checked program's source mapped to its
/// `ScriptCheckOutput` (`status`, `compiled_base64`, `runtime`, `code`). `catalog_id` defaults to
/// the LittlePress catalog.
pub fn compile_artifact(request_json: &str) -> Result<Value, CoreError> {
    let mut raw: Map<String, Value> = serde_json::from_str(request_json)
        .map_err(|err| CoreError::new("invalid_request", "", err.to_string()))?;
    let revision = match raw.remove("revision") {
        None => 1,
        Some(value) => value
            .as_u64()
            .filter(|revision| *revision >= 1)
            .ok_or_else(|| CoreError::new("invalid_request", "/revision", "revision must be a positive integer"))?,
    };
    let request_id = match raw.remove("request_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) => Some(id),
        Some(_) => return Err(CoreError::new("invalid_request", "/request_id", "request_id must be a string")),
    };
    let verdicts: HashMap<String, ScriptCheckOutput> = match raw.remove("script_verdicts") {
        None | Some(Value::Null) => HashMap::new(),
        Some(value) => serde_json::from_value(value)
            .map_err(|err| CoreError::new("invalid_request", "/script_verdicts", err.to_string()))?,
    };
    raw.entry("catalog_id").or_insert_with(|| json!(CATALOG_ID));
    let request: compiler::CompileAnswerRequest = serde_json::from_value(Value::Object(raw))
        .map_err(|err| CoreError::new("invalid_request", "", err.to_string()))?;

    let bundle = compiler::compile_answer(
        &request.text,
        &request.surface_id,
        &request.catalog_id,
        &request.format,
        &request.to_options(),
        request.widget_messages.as_deref(),
        &DeviceCallbacks { verdicts },
    )?;
    let id = surface_digest(&request.surface_id, revision);
    let authoring_id = if request.format == "lp-mdx" {
        "littlepress.answer-lp-mdx"
    } else {
        "littlepress.answer-markdown"
    };

    let mut artifact = Map::new();
    artifact.insert("contract_version".into(), json!(CONTRACT_VERSION));
    artifact.insert("artifact_id".into(), json!(format!("answer.{id}")));
    if let Some(request_id) = request_id {
        artifact.insert("request_id".into(), json!(request_id));
    }
    artifact.insert("run_id".into(), json!(format!("compile.{id}")));
    artifact.insert("surface_id".into(), json!(request.surface_id));
    artifact.insert("revision".into(), json!(revision));
    artifact.insert(
        "protocol".into(),
        json!({
            "version": PROTOCOL_VERSION,
            "schema": PROTOCOL_SCHEMA,
            "schema_commit": PROTOCOL_SCHEMA_COMMIT,
            "media_type": PROTOCOL_MEDIA_TYPE,
        }),
    );
    artifact.insert("catalog".into(), json!({ "id": CATALOG_ID, "version": CATALOG_VERSION }));
    artifact.insert("messages".into(), Value::Array(bundle.messages));
    artifact.insert("source".into(), json!({ "id": SOURCE_ID, "version": DESCRIPTOR_VERSION }));
    artifact.insert("authoring".into(), json!({ "id": authoring_id, "version": DESCRIPTOR_VERSION }));
    if !bundle.diagnostics.is_empty() {
        artifact.insert("diagnostics".into(), Value::Array(bundle.diagnostics));
    }
    // Programs the Host keeps with the answer; the blocks in `messages` name them by asset key.
    if !bundle.scripts.is_empty() {
        let scripts: Vec<Value> = bundle
            .scripts
            .iter()
            .map(|(key, program)| {
                let sha: String = Sha256::digest(program).iter().map(|b| format!("{b:02x}")).collect();
                json!({
                    "asset_key": key,
                    "media_type": "text/javascript",
                    "size_bytes": program.len(),
                    "sha256": sha,
                    "content_base64": encode_base64(program),
                })
            })
            .collect();
        artifact.insert("scripts".into(), Value::Array(scripts));
    }
    Ok(Value::Object(artifact))
}

/// The LP-MDX authoring guide, rendered from the compiler's own tag registry.
#[unsafe(no_mangle)]
pub extern "C" fn lp_answer_authoring_guide() -> *mut c_char {
    into_c(guide::authoring_guide().to_string())
}

/// SHA-256 of [`lp_answer_authoring_guide`], hex encoded.
#[unsafe(no_mangle)]
pub extern "C" fn lp_answer_authoring_guide_sha256() -> *mut c_char {
    into_c(guide::authoring_guide_sha256())
}

/// Compiles `request_json` (see [`compile_artifact`]) into `{"ok": artifact}` or `{"error": …}`.
///
/// # Safety
/// `request_json` must be null or a valid NUL-terminated string that stays alive for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lp_answer_compile_artifact(request_json: *const c_char) -> *mut c_char {
    if request_json.is_null() {
        return into_c(error_json(CoreError::new("invalid_request", "", "request is null")));
    }
    // SAFETY: the caller guarantees a valid NUL-terminated string.
    let raw = unsafe { CStr::from_ptr(request_json) };
    let Ok(text) = raw.to_str() else {
        return into_c(error_json(CoreError::new("invalid_request", "", "request is not UTF-8")));
    };
    let outcome = catch_unwind(AssertUnwindSafe(|| compile_artifact(text)));
    into_c(match outcome {
        Ok(Ok(artifact)) => json!({ "ok": artifact }).to_string(),
        Ok(Err(err)) => error_json(err),
        Err(_) => error_json(CoreError::new("internal", "", "the compiler stopped unexpectedly")),
    })
}

/// The complete `<script-block>` / `<svg>` programs in `text` (at most the three an answer runs),
/// as a JSON array of strings: what the Host checks before it compiles. While the answer is still
/// being written (`final_frame` false), a program whose block is not closed yet is left out.
///
/// # Safety
/// `text` must be null or a valid NUL-terminated string that stays alive for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lp_answer_extract_script_programs(text: *const c_char, final_frame: bool) -> *mut c_char {
    if text.is_null() {
        return into_c("[]".to_string());
    }
    // SAFETY: the caller guarantees a valid NUL-terminated string.
    let Ok(text) = unsafe { CStr::from_ptr(text) }.to_str() else {
        return into_c("[]".to_string());
    };
    let programs = catch_unwind(AssertUnwindSafe(|| mdx::extract_script_programs(text, final_frame))).unwrap_or_default();
    into_c(serde_json::to_string(&programs).unwrap_or_else(|_| "[]".to_string()))
}

/// Releases a string returned by this library. Null is ignored.
///
/// # Safety
/// `value` must be null or a pointer returned by this library that was not freed before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lp_answer_string_free(value: *mut c_char) {
    if !value.is_null() {
        // SAFETY: the pointer came from `CString::into_raw` in this library.
        drop(unsafe { CString::from_raw(value) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_an_artifact_with_the_contract_envelope() {
        let artifact = compile_artifact(
            r##"{"text": "# Hi\n\nSome **bold** text.", "surface_id": "answer.local", "revision": 3, "done": true}"##,
        )
        .expect("compiles");
        assert_eq!(artifact["contract_version"], "1.0");
        assert_eq!(artifact["revision"], 3);
        assert_eq!(artifact["surface_id"], "answer.local");
        assert_eq!(artifact["catalog"]["id"], CATALOG_ID);
        assert_eq!(artifact["authoring"]["id"], "littlepress.answer-lp-mdx");
        let id = surface_digest("answer.local", 3);
        assert_eq!(artifact["artifact_id"], format!("answer.{id}"));
        assert!(artifact["messages"][0]["createSurface"].is_object());
        assert!(artifact.get("scripts").is_none());
    }

    const PROGRAM: &str = "function App() { return <Text>Hi</Text>; }";

    fn block(program: &str) -> String {
        format!("Intro.\n\n<script-block fallback=\"A greeting.\">\n{program}\n</script-block>\n")
    }

    #[test]
    fn extracts_only_closed_programs_while_streaming() {
        let whole = block(PROGRAM);
        let open = &whole[..whole.find("</script-block>").unwrap()];
        let list = |text: &str, done: bool| {
            let text = CString::new(text).unwrap();
            let out = unsafe { lp_answer_extract_script_programs(text.as_ptr(), done) };
            let json = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_owned();
            unsafe { lp_answer_string_free(out) };
            serde_json::from_str::<Vec<String>>(&json).unwrap()
        };
        assert_eq!(list(&whole, true).len(), 1);
        assert!(list(open, false).is_empty());
    }

    #[test]
    fn a_checked_program_ships_as_a_script_asset() {
        let text = block(PROGRAM);
        let program = mdx::extract_script_programs(&text, true).remove(0);
        let request = json!({
            "text": text,
            "surface_id": "answer.local",
            "script_verdicts": { program: {
                "status": "ok",
                "compiled_base64": encode_base64(b"globalThis.App = 1;"),
                "runtime": { "id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "a".repeat(64) },
                "code": "",
            }},
        });
        let artifact = compile_artifact(&request.to_string()).expect("compiles");
        let scripts = artifact["scripts"].as_array().expect("scripts");
        assert_eq!(scripts.len(), 1);
        assert_eq!(scripts[0]["media_type"], "text/javascript");
        assert_eq!(scripts[0]["size_bytes"], 19);

        let unchecked = compile_artifact(&json!({ "text": block(PROGRAM), "surface_id": "s" }).to_string()).unwrap();
        assert!(unchecked.get("scripts").is_none());
    }

    #[test]
    fn rejects_a_bad_revision_without_panicking() {
        let err = compile_artifact(r#"{"text": "x", "surface_id": "s", "revision": 0}"#).unwrap_err();
        assert_eq!(err.path, "/revision");
    }

    #[test]
    fn round_trips_through_the_c_abi() {
        let request = CString::new(r#"{"text": "hello", "surface_id": "s"}"#).unwrap();
        let out = unsafe { lp_answer_compile_artifact(request.as_ptr()) };
        let text = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_owned();
        unsafe { lp_answer_string_free(out) };
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["ok"]["revision"], 1);
    }
}
