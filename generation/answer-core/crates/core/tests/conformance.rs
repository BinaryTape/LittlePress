use std::path::PathBuf;

use littlepress_answer_core::{
    CodeToken, HostCallbacks, NoopCallbacks, TypesetOutput,
    compiler::{CompileAnswerRequest, compile_answer_request, compile_markdown_answer},
    download::{TableShape, exported, leading_bom, safe_filename, table_shape, unicode_clash},
    guide::{authoring_guide, authoring_guide_sha256},
    host_values::{
        MAX_HTTPS_URL_LENGTH, MAX_STABLE_ID_LENGTH, ascii_https_url, display_text,
        has_duplicate_nfc_ids, https_url, image_reference, link_reference, stable_id,
    },
    mdx::{
        LpMdxOptions, compile_lpmdx,
        icons::ICON_NAMES,
        state::{AnswerAction, AnswerEntity, AnswerSource, EntityField, ScriptCheckOutput, ScriptRuntimePin},
    },
    streaming::{AnswerStream, compile_partial, compile_partial_markdown},
    svg::{svg_fallback, svg_program},
};
use regex::{Captures, Regex};
use serde_json::{Value, json};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(4)
        .expect("repo root")
        .to_path_buf()
}

#[test]
fn host_values_matches_cross_platform_conformance_fixture() {
    let fixture_path =
        repo_root().join("ui-foundation/surface/contracts/fixtures/renderer/host-values.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read host-values.json");
    let fixture: Value = serde_json::from_str(&raw).expect("parse host-values.json");

    for case in fixture["compiler"]["httpsUrlCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let max_len = case
            .get("maxLen")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .unwrap_or(MAX_HTTPS_URL_LENGTH);
        let expected = case["expected"].as_str().map(str::to_string);
        assert_eq!(
            https_url(value, max_len),
            expected,
            "compiler.httpsUrlCases failed: {name} (input={value:?})"
        );
    }

    for case in fixture["compiler"]["displayTextCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let max_len = case["maxLen"].as_u64().unwrap() as usize;
        let valid = case["valid"].as_bool().unwrap();
        assert_eq!(
            display_text(value, max_len).is_some(),
            valid,
            "compiler.displayTextCases failed: {name}"
        );
    }

    for case in fixture["renderer"]["httpsUrlCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let max_len = case
            .get("maxLen")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .unwrap_or(MAX_HTTPS_URL_LENGTH);
        let valid = case["valid"].as_bool().unwrap();
        assert_eq!(
            ascii_https_url(value, max_len).is_some(),
            valid,
            "renderer.httpsUrlCases failed: {name} (input={value:?})"
        );
    }

    for case in fixture["renderer"]["displayTextCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let max_len = case["maxLen"].as_u64().unwrap() as usize;
        let valid = case["valid"].as_bool().unwrap();
        assert_eq!(
            display_text(value, max_len).is_some(),
            valid,
            "renderer.displayTextCases failed: {name}"
        );
    }

    for case in fixture["renderer"]["stableIdCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let max_len = case
            .get("maxLen")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .unwrap_or(MAX_STABLE_ID_LENGTH);
        let valid = case["valid"].as_bool().unwrap();
        assert_eq!(
            stable_id(value, max_len).is_some(),
            valid,
            "renderer.stableIdCases failed: {name} (input={value:?})"
        );
    }

    for case in fixture["renderer"]["nfcDedupeCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let ids: Vec<&str> = case["ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        let unique = case["unique"].as_bool().unwrap();
        assert_eq!(
            !has_duplicate_nfc_ids(ids),
            unique,
            "renderer.nfcDedupeCases failed: {name}"
        );
    }
}

#[test]
fn image_and_link_references_enforce_schemes() {
    assert_eq!(
        image_reference("HTTPS://Example.COM/a.png", None).as_deref(),
        Some("https://example.com/a.png")
    );
    assert!(image_reference("data:image/png;base64,abc", None).is_some());
    assert!(image_reference("data:text/html,<script>", None).is_none());
    assert!(link_reference("javascript:alert(1)", MAX_HTTPS_URL_LENGTH).is_none());
    assert!(link_reference("data:image/svg+xml,<svg/>", MAX_HTTPS_URL_LENGTH).is_none());
    assert!(link_reference("data:image/png;base64,abc", MAX_HTTPS_URL_LENGTH).is_some());
    assert_eq!(
        link_reference("tel:+15551234567", MAX_HTTPS_URL_LENGTH).as_deref(),
        Some("tel:+15551234567")
    );
}

#[test]
fn download_matches_conformance_filenames_and_helpers() {
    let fixture_path =
        repo_root().join("ui-foundation/surface/contracts/fixtures/renderer/download-export.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read download-export.json");
    let fixture: Value = serde_json::from_str(&raw).expect("parse download-export.json");

    for case in fixture["filenames"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        let format = case["format"].as_str().unwrap();
        let expected = case["expected"].as_str().unwrap();
        assert_eq!(
            safe_filename(input, format),
            expected,
            "download filename failed: input={input:?} format={format:?}"
        );
    }

    assert_eq!(table_shape(&json!([])), Some(TableShape::Rows));
    assert_eq!(
        table_shape(&json!([[1, "a", true, null]])),
        Some(TableShape::Rows)
    );
    assert_eq!(
        table_shape(&json!([{"a": 1, "b": "x"}])),
        Some(TableShape::Objects)
    );
    assert_eq!(table_shape(&json!([{"a": [1]}])), None);
    assert_eq!(
        unicode_clash(&[json!({"caf\u{00e9}": 1})], &["cafe\u{0301}".to_string()]),
        Some("column")
    );
    assert!(leading_bom(
        &[json!({"a": "\u{feff}x"})],
        &["a".to_string()]
    ));
    assert!(exported("/data/sales/q1", &["/data/sales".to_string()]));
    assert!(!exported("/data/sales2", &["/data/sales".to_string()]));
}

#[test]
fn svg_compiles_use_symbol_and_rejects_declarations() {
    let markup = r##"<svg viewBox="0 0 100 50" onclick="bad()" style="fill: red; STROKE: blue">
      <title>Sales Chart</title>
      <defs><symbol id="dot" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></symbol></defs>
      <use xlink:href="#dot" x="10" y="20" width="12" height="12"/>
    </svg>"##;
    let compiled = svg_program(markup).expect("svg compiles");
    assert_eq!(compiled.fallback, "Sales Chart");
    assert!(!compiled.program.contains("onclick"));
    assert!(compiled.program.contains("\"max-width\":\"100%\""));
    assert!(compiled.program.contains("\"height\":\"auto\""));
    assert!(compiled.program.contains("\"aria-label\":\"Sales Chart\""));

    let bad = "<!DOCTYPE svg><svg/>";
    let err = svg_program(bad).expect_err("declaration rejected");
    assert_eq!(err.code, "script_invalid");
    assert_eq!(err.detail, "declaration");

    assert_eq!(
        svg_fallback("<svg><title><![CDATA[A & B]]> &amp; <b>C</b></title><broken"),
        "A & B & C"
    );
}

#[test]
fn authoring_guide_is_nonempty_and_sha256_is_stable() {
    let text = authoring_guide();
    assert!(text.starts_with("# Writing the answer in LP-MDX\n"));
    assert!(text.contains("## Tags\n"));
    assert!(text.contains("## Programs\n"));
    assert_eq!(authoring_guide_sha256().len(), 64);
}

#[test]
fn cjk_emphasis_matches_all_shared_cases() {
    let fixture_path = repo_root().join("generation/tests/fixtures/answer/cjk-emphasis.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read cjk-emphasis.json");
    let cases: Vec<Value> = serde_json::from_str(&raw).expect("parse cjk-emphasis.json");
    assert!(!cases.is_empty());

    for case in &cases {
        let id = case["id"].as_str().unwrap();
        let source = case["source"].as_str().unwrap();
        let expected_spans = &case["spans"];
        for final_frame in [false, true] {
            let compiled = compile_partial_markdown(source, final_frame, &NoopCallbacks);
            let actual = &compiled.components["b1"]["content"];
            assert_eq!(
                actual, expected_spans,
                "cjk-emphasis failed on id={id} final={final_frame}"
            );
        }
        let compiled = compile_partial(source, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        assert_eq!(
            &compiled.components["b1"]["content"], expected_spans,
            "cjk-emphasis failed on id={id} format=lp-mdx"
        );
    }
}

fn strip_code_tokens(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if k == "tokens" {
                    continue;
                }
                out.insert(k.clone(), strip_code_tokens(v));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(strip_code_tokens).collect()),
        other => other.clone(),
    }
}

#[test]
fn markdown_goldens_matches_all_streaming_and_final_cuts() {
    let fixture_path = repo_root().join("generation/tests/fixtures/answer/markdown-goldens.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read markdown-goldens.json");
    let fixture: Value = serde_json::from_str(&raw).expect("parse markdown-goldens.json");
    let answers = fixture["answers"].as_object().unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(!cases.is_empty());

    for case in cases {
        let answer_key = case["answer"].as_str().unwrap();
        let cut = case["cut"].as_u64().unwrap() as usize;
        let done = case["done"].as_bool().unwrap();
        let full_text = answers[answer_key].as_str().unwrap();
        let slice: String = full_text.chars().take(cut).collect();

        let expected_artifact = &case["artifact"];
        let surface_id = expected_artifact["surface_id"].as_str().unwrap();
        let catalog_id = expected_artifact["catalog"]["id"].as_str().unwrap();

        let bundle = compile_markdown_answer(
            &slice,
            surface_id,
            catalog_id,
            done,
            None,
            &NoopCallbacks,
        )
        .expect("compile succeeds");

        let expected_messages = strip_code_tokens(&expected_artifact["messages"]);
        let actual_messages = strip_code_tokens(&json!(bundle.messages));
        assert_eq!(
            actual_messages, expected_messages,
            "markdown-goldens mismatch on answer={answer_key} cut={cut} done={done}"
        );
    }
}

#[test]
fn answer_stream_emits_incremental_diffs_and_widget_merges() {
    let mut stream = AnswerStream::new("s-stream", "cat-1").with_min_interval(0.0);
    let m1 = stream.feed("Hello **wor", 0.1, &NoopCallbacks);
    assert_eq!(m1.len(), 2); // createSurface + updateComponents
    assert_eq!(m1[1]["updateComponents"]["components"][0]["content"][0]["text"], "Hello wor");
    assert_eq!(m1[1]["updateComponents"]["components"][0]["streaming"], true);

    let m2 = stream.feed("ld**\n\nSecond", 0.2, &NoopCallbacks);
    assert_eq!(m2.len(), 1);
    let comps = m2[0]["updateComponents"]["components"].as_array().unwrap();
    // Root comes last (children before parent).
    assert_eq!(comps.last().unwrap()["id"], "root");

    let m3 = stream.finish(&NoopCallbacks);
    assert_eq!(m3.last().unwrap()["updateDataModel"]["value"], "done");

    // Widget append & conflict check
    let widget = vec![json!({
        "version": "v1.0",
        "createSurface": {
            "surfaceId": "w1",
            "catalogId": "cat-1",
            "components": [
                {"id": "root", "component": "LPCard_Default", "children": ["t1"]},
                {"id": "t1", "component": "LPRichText_Default", "role": "body", "content": [{"text": "Card"}]}
            ],
            "dataModel": {"data": {"price": 42}}
        }
    })];
    let merged = compile_markdown_answer("Hi", "s-merge", "cat-1", true, Some(&widget), &NoopCallbacks)
        .expect("widget merges");
    let cs = &merged.messages[0]["createSurface"];
    assert_eq!(cs["components"][0]["children"], json!(["b1", "w.root"]));
    assert_eq!(cs["components"][2]["id"], "w.root");
    assert_eq!(cs["components"][2]["children"], json!(["w.t1"]));
    assert_eq!(cs["dataModel"]["data"]["price"], 42);
}

#[test]
fn icon_table_matches_base_catalog_manifest() {
    let catalog_path = repo_root().join("ui-foundation/surface/contracts/catalog/base-catalog.json");
    let raw = std::fs::read_to_string(&catalog_path).expect("read base-catalog.json");
    let catalog: Value = serde_json::from_str(&raw).expect("parse base-catalog.json");
    let icon_comp = catalog["components"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["wire_name"].as_str() == Some("LPIcon_Default"))
        .expect("LPIcon_Default in base-catalog.json");
    let mut expected: Vec<&str> = icon_comp["props_schema"]["properties"]["name"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    expected.sort_unstable();
    assert_eq!(ICON_NAMES, expected.as_slice());
}

struct StubRuntimeCallbacks;

impl HostCallbacks for StubRuntimeCallbacks {
    fn typeset_formula(&self, tex: &str, display: bool) -> Option<TypesetOutput> {
        if tex == "\\bad" {
            return Some(TypesetOutput {
                status: "invalid".to_string(),
                code: "PARSE_ERROR".to_string(),
                width: 0.0,
                height: 0.0,
                depth: 0.0,
                paths: String::new(),
                glyphs: Vec::new(),
            });
        }
        Some(TypesetOutput {
            status: "ok".to_string(),
            code: String::new(),
            width: if display { 3.5 } else { 1.2 },
            height: 0.8,
            depth: 0.2,
            paths: "g Math-Italic.78 0 0.8".to_string(),
            glyphs: vec![("Math-Italic.78".to_string(), "f M 0 0 L 1 1 Z".to_string())],
        })
    }

    fn check_script(&self, _program: &str) -> Option<ScriptCheckOutput> {
        Some(ScriptCheckOutput {
            status: "ok".to_string(),
            compiled_base64: None,
            compiled_bytes: Some(b"function App(){return null;}".to_vec()),
            runtime: Some(ScriptRuntimePin {
                id: "aegis-quickjs-ui".to_string(),
                version: "2.0.0".to_string(),
                manifest_sha256: "a".repeat(64),
            }),
            code: String::new(),
        })
    }
}

#[test]
fn lpmdx_full_feature_conformance() {
    let text = r#"# Report

Revenue rose 14% <cite source="s1"/> for <entity id="e1">Acme</entity>.
Inline $x$ and bad $\bad$ stay clean.

<card padding="lg" background="muted">
  <title size="lg">Summary</title>
  <row gap="sm">
    <icon name="check" color="success"/>
    <spacer minSize="md"/>
    <badge color="info">Verified</badge>
  </row>
</card>

<form action="submit_order" submitLabel="Confirm">
  <input bind="/data/note" label="Note" name="note"/>
  <checkbox bind="/data/agree" label="Agree" name="agree"/>
</form>

<chart type="bar" data="/data/sales" title="Quarterly"/>
<download data="/data/sales" format="csv" filename="q1.csv" columns="label,amount"/>
<map data="/data/places" title="Stops"/>
<file-list data="/data/files"/>

<writing-block subject="Hello" variant="email">
  Line one
  Line two
</writing-block>

<script-block fallback="Interactive counter">
function App() { return null; }
</script-block>

<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5" cy="5" r="4"/></svg>

<follow-up query="Show details">See details</follow-up>
"#;

    let opts = LpMdxOptions {
        final_frame: true,
        actions: vec![AnswerAction {
            name: "submit_order".to_string(),
            risk: "medium".to_string(),
            loading_behavior: "component".to_string(),
            invokes_model: false,
            payload_schema: json!({
                "type": "object",
                "additionalProperties": false,
                "required": ["note", "agree"],
                "properties": {
                    "note": {"type": "string"},
                    "agree": {"type": "boolean"}
                }
            }),
        }],
        data: json!({
            "sales": [{"label": "Q1", "amount": 120}, {"label": "Q2", "amount": 180}],
            "places": [{"id": "p1", "name": "Tokyo", "lat": 35.68, "lng": 139.76, "order": 1}],
            "files": [{"id": "f1", "name": "plan.pdf", "kind": "pdf", "subtitle": "1.2 MB"}],
            "unused": "must-not-leak"
        }),
        sources: vec![AnswerSource {
            id: "s1".to_string(),
            kind: "web".to_string(),
            title: "Annual Filing".to_string(),
            url: Some("https://example.com/filing".to_string()),
            site: Some("example.com".to_string()),
            favicon_url: None,
            excerpt: None,
            path: None,
            line_start: None,
            line_end: None,
            preview: None,
            preview_start_line: Some(1),
            file_name: None,
        }],
        entities: vec![AnswerEntity {
            id: "e1".to_string(),
            name: "Acme Corp".to_string(),
            category: "Company".to_string(),
            image_url: None,
            subtitle: Some("NYSE: ACME".to_string()),
            fields: Some(vec![EntityField {
                label: "HQ".to_string(),
                value: "SF".to_string(),
            }]),
            url: Some("https://example.com/acme".to_string()),
        }],
        exports: vec!["/data/sales".to_string()],
        defer_typeset: false,
    };

    let compiled = compile_lpmdx(text, &opts, &|s| s.to_string(), &StubRuntimeCallbacks);
    // Data slice must only include referenced keys + control-declared keys + __lp_writing
    let local_data = compiled.data["data"].as_object().unwrap();
    assert!(!local_data.contains_key("unused"));
    assert_eq!(local_data["note"], "");
    assert_eq!(local_data["agree"], false);
    assert!(local_data.contains_key("__lp_writing"));

    // Sources panel inserted right before follow-up button
    let sources_pos = compiled.top.iter().position(|id| id == "sources").unwrap();
    assert_eq!(sources_pos, compiled.top.len() - 2);
    assert_eq!(
        compiled.components[compiled.top.last().unwrap()]["tapAction"]["event"]["name"],
        "followUp"
    );

    // Math glyphs populated and bad formula reported as diagnostic
    assert!(compiled.data["answer"]["glyphs"]["Math-Italic.78"].is_string());
    assert_eq!(compiled.diagnostics.len(), 1);
    assert_eq!(compiled.diagnostics[0]["code"], "math_invalid");

    // Both script-block and svg compiled to LPAegisBlock_Default with content-addressed asset
    assert_eq!(compiled.scripts.len(), 1); // deduplicated identical compiled bytes

    // Streaming LP-MDX AnswerStream holds open block tags until closed
    let mut stream = AnswerStream::new("s-lp", "cat-1")
        .with_min_interval(0.0)
        .with_format("lp-mdx")
        .with_options(opts);
    let m1 = stream.feed("<card><text>hi", 0.1, &StubRuntimeCallbacks);
    assert_eq!(m1.len(), 1); // only createSurface while <card> is unclosed
    let m2 = stream.feed("</text></card>", 0.2, &StubRuntimeCallbacks);
    assert!(m2.iter().any(|m| m.get("updateComponents").is_some()));
    let m3 = stream.finish(&StubRuntimeCallbacks);
    assert_eq!(m3.last().unwrap()["updateDataModel"]["value"], "done");
}

#[test]
fn lpmdx_committed_parity_corpus_matches() {
    let parity_dir = repo_root().join("generation/answer/test/parity");
    // The recorder writes half of a surrogate pair as a `\udXXX` escape. A Rust string cannot hold
    // one, so each face replaces it with U+FFFD before calling the core, and so does this test.
    let escape = Regex::new(r"\\(?:ud[0-9a-f]{3}|.)").unwrap();
    let mut checked = 0usize;

    for entry in ["compile_markdown", "compile_lpmdx", "compile_partial", "compile_answer"] {
        let dir = parity_dir.join(entry);
        let mut files: Vec<_> = std::fs::read_dir(&dir)
            .expect("read parity dir")
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|e| e == "json"))
            .collect();
        files.sort();

        for path in files {
            let raw = std::fs::read_to_string(&path).expect("read parity file");
            let raw = escape.replace_all(&raw, |found: &Captures| {
                if found[0].len() > 2 { "\u{fffd}".to_string() } else { found[0].to_string() }
            });
            let case: Value = serde_json::from_str(&raw).expect("parse parity json");
            let expected = &case["expected"];
            if expected.get("error").is_some() {
                if entry == "compile_answer" {
                    let inp = &case["input"];
                    let req = CompileAnswerRequest {
                        text: inp["markdown"].as_str().unwrap().to_string(),
                        surface_id: inp["surface_id"].as_str().unwrap().to_string(),
                        catalog_id: inp["catalog_id"].as_str().unwrap().to_string(),
                        format: inp["format"].as_str().unwrap_or("markdown").to_string(),
                        done: inp["done"].as_bool().unwrap_or(true),
                        actions: serde_json::from_value(
                            inp.get("actions")
                                .filter(|v| !v.is_null())
                                .cloned()
                                .unwrap_or_else(|| json!([])),
                        )
                        .unwrap(),
                        data: inp
                            .get("data")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or_else(|| json!({})),
                        sources: serde_json::from_value(
                            inp.get("sources")
                                .filter(|v| !v.is_null())
                                .cloned()
                                .unwrap_or_else(|| json!([])),
                        )
                        .unwrap(),
                        entities: serde_json::from_value(
                            inp.get("entities")
                                .filter(|v| !v.is_null())
                                .cloned()
                                .unwrap_or_else(|| json!([])),
                        )
                        .unwrap(),
                        exports: serde_json::from_value(
                            inp.get("exports")
                                .filter(|v| !v.is_null())
                                .cloned()
                                .unwrap_or_else(|| json!([])),
                        )
                        .unwrap(),
                        widget_messages: inp
                            .get("widget_messages")
                            .filter(|v| !v.is_null())
                            .map(|v| serde_json::from_value(v.clone()).unwrap()),
                        defer_typeset: false,
                    };
                    let err = compile_answer_request(&req, &NoopCallbacks)
                        .expect_err("expected error case");
                    assert_eq!(
                        err.message,
                        expected["error"]["message"].as_str().unwrap(),
                        "error message mismatch in {path:?}"
                    );
                    checked += 1;
                }
                continue;
            }

            let ok = &expected["ok"];
            // Skip the 2 goldens whose expected output came from live external Node workers
            // (aegis-check compiled JS or RaTeX glyph outlines).
            let ok_str = ok.to_string();
            if ok_str.contains("\"LPAegisBlock_Default\"") || ok_str.contains("\"/answer/glyphs\"")
            {
                continue;
            }

            let inp = &case["input"];
            let parse_opts = |final_flag: bool| -> LpMdxOptions {
                LpMdxOptions {
                    final_frame: final_flag,
                    actions: serde_json::from_value(
                        inp.get("actions")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or_else(|| json!([])),
                    )
                    .unwrap(),
                    data: inp
                        .get("data")
                        .filter(|v| !v.is_null())
                        .cloned()
                        .unwrap_or_else(|| json!({})),
                    sources: serde_json::from_value(
                        inp.get("sources")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or_else(|| json!([])),
                    )
                    .unwrap(),
                    entities: serde_json::from_value(
                        inp.get("entities")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or_else(|| json!([])),
                    )
                    .unwrap(),
                    exports: serde_json::from_value(
                        inp.get("exports")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or_else(|| json!([])),
                    )
                    .unwrap(),
                    defer_typeset: false,
                }
            };

            let (got, exp) = match entry {
                "compile_markdown" => {
                    let opts = LpMdxOptions {
                        final_frame: true,
                        ..Default::default()
                    };
                    let c = compile_partial(
                        inp["text"].as_str().unwrap(),
                        "markdown",
                        &opts,
                        &NoopCallbacks,
                    );
                    (
                        json!({
                            "top": c.top,
                            "components": c.components,
                            "data": c.data,
                            "diagnostics": c.diagnostics,
                            "open_last": c.open_last,
                        }),
                        json!({
                            "top": ok["top"],
                            "components": ok["components"],
                            "data": ok["data"],
                            "diagnostics": ok["diagnostics"],
                            "open_last": ok["open_last"],
                        }),
                    )
                }
                "compile_lpmdx" => {
                    let opts = parse_opts(inp["final"].as_bool().unwrap());
                    let c = compile_lpmdx(
                        inp["text"].as_str().unwrap(),
                        &opts,
                        &|s| s.to_string(),
                        &NoopCallbacks,
                    );
                    (
                        json!({
                            "top": c.top,
                            "components": c.components,
                            "data": c.data,
                            "diagnostics": c.diagnostics,
                            "open_last": c.open_last,
                        }),
                        json!({
                            "top": ok["top"],
                            "components": ok["components"],
                            "data": ok["data"],
                            "diagnostics": ok["diagnostics"],
                            "open_last": ok["open_last"],
                        }),
                    )
                }
                "compile_partial" => {
                    let opts = parse_opts(inp["final"].as_bool().unwrap());
                    let c = compile_partial(
                        inp["text"].as_str().unwrap(),
                        inp["format"].as_str().unwrap_or("markdown"),
                        &opts,
                        &NoopCallbacks,
                    );
                    (
                        json!({
                            "top": c.top,
                            "components": c.components,
                            "data": c.data,
                            "diagnostics": c.diagnostics,
                            "open_last": c.open_last,
                        }),
                        json!({
                            "top": ok["top"],
                            "components": ok["components"],
                            "data": ok["data"],
                            "diagnostics": ok["diagnostics"],
                            "open_last": ok["open_last"],
                        }),
                    )
                }
                "compile_answer" => {
                    let format = inp["format"].as_str().unwrap_or("markdown").to_string();
                    let opts = parse_opts(inp["done"].as_bool().unwrap_or(true));
                    let req = CompileAnswerRequest {
                        text: inp["markdown"].as_str().unwrap().to_string(),
                        surface_id: inp["surface_id"].as_str().unwrap().to_string(),
                        catalog_id: inp["catalog_id"].as_str().unwrap().to_string(),
                        format: format.clone(),
                        done: opts.final_frame,
                        actions: opts.actions,
                        data: opts.data,
                        sources: opts.sources,
                        entities: opts.entities,
                        exports: opts.exports,
                        widget_messages: inp
                            .get("widget_messages")
                            .filter(|v| !v.is_null())
                            .map(|v| serde_json::from_value(v.clone()).unwrap()),
                        defer_typeset: false,
                    };
                    let res = compile_answer_request(&req, &NoopCallbacks).expect("compile_answer");
                    let got_val = if format == "lp-mdx" {
                        json!({
                            "messages": res.messages,
                            "diagnostics": res.diagnostics,
                            "scripts": res.scripts_base64,
                        })
                    } else {
                        json!({ "messages": res.messages })
                    };
                    (got_val, ok.clone())
                }
                _ => unreachable!(),
            };

            assert_eq!(
                strip_code_tokens(&got),
                strip_code_tokens(&exp),
                "committed parity mismatch in {entry}/{:?}",
                path.file_name().unwrap()
            );
            checked += 1;
        }
    }
    assert!(checked >= 450, "expected >= 450 parity cases, got {checked}");
}

#[test]
fn parser_parity_matches_all_shared_cases() {
    let fixture_path = repo_root().join("generation/tests/fixtures/answer/parser-parity.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read parser-parity.json");
    let cases: Vec<Value> = serde_json::from_str(&raw).expect("parse parser-parity.json");
    assert!(!cases.is_empty());

    for case in &cases {
        let id = case["id"].as_str().unwrap();
        let source = case["source"].as_str().unwrap();
        for (key, expected) in case["expected"].as_object().unwrap() {
            let (format, frame) = key.split_once('/').unwrap();
            let final_frame = frame == "final";
            let compiled = if format == "markdown" {
                compile_partial_markdown(source, final_frame, &NoopCallbacks)
            } else {
                let options = LpMdxOptions { final_frame, ..LpMdxOptions::default() };
                compile_partial(source, format, &options, &NoopCallbacks)
            };
            let actual = json!({ "top": compiled.top, "components": compiled.components });
            assert_eq!(&actual, expected, "parser-parity failed on id={id} {key}");
        }
    }
}

/// Records every program handed to the checker and passes it, as `StubRuntimeCallbacks` does.
#[derive(Default)]
struct RecordingChecker(std::cell::RefCell<Vec<String>>);

impl HostCallbacks for RecordingChecker {
    fn check_script(&self, program: &str) -> Option<ScriptCheckOutput> {
        self.0.borrow_mut().push(program.to_string());
        StubRuntimeCallbacks.check_script(program)
    }
}

#[test]
fn an_svg_with_forbidden_elements_is_drawn_without_them() {
    // #44 acceptance, cause 5: the pure-Python compiler drew this chart (the Aegis display hid
    // the `<style>`); the core leaves each forbidden element and its subtree out of the program
    // and keeps the drawing instead of refusing it with `script_invalid`.
    let text = "<svg viewBox=\"0 0 100 40\"><title>Sales chart</title><style>text{font-family:sans-serif}</style>\
                <g><script>alert(1)</script><foreignObject><div onclick=\"x()\">hi</div></foreignObject>\
                <rect width=\"10\" height=\"10\"/></g></svg>";
    let checker = RecordingChecker::default();
    let compiled = compile_lpmdx(text, &LpMdxOptions::default(), &|s| s.to_string(), &checker);
    assert!(compiled.diagnostics.is_empty(), "{:?}", compiled.diagnostics);
    let [id] = compiled.top.as_slice() else { panic!("{:?}", compiled.top) };
    assert_eq!(compiled.components[id]["component"], "LPAegisBlock_Default");
    let programs = checker.0.borrow();
    let [program] = programs.as_slice() else { panic!("{programs:?}") };
    for gone in ["font-family", "alert", "[\"style\"", "[\"script\"", "foreignObject", "onclick", "hi"] {
        assert!(!program.contains(gone), "{gone}: {program}");
    }
    assert!(program.contains("[\"rect\""), "{program}");
    assert!(program.contains("\"aria-label\":\"Sales chart\""), "{program}");
}

#[test]
fn inline_math_before_a_comparison_is_typeset() {
    // #44 acceptance, cause 4, accepted as new behaviour, so the pure-Python reference cannot
    // record it: old Python left `$2$>1` and `$>$\` as text, while old TypeScript and the core
    // typeset the formula (the guide's only rule is no space just inside the dollars).
    for (text, tex) in [("$2$>1", "2"), ("$>$\\", ">")] {
        let compiled = compile_lpmdx(text, &LpMdxOptions::default(), &|s| s.to_string(), &StubRuntimeCallbacks);
        let [id] = compiled.top.as_slice() else { panic!("{:?}", compiled.top) };
        let first = &compiled.components[id]["content"][0];
        assert_eq!(first["math"]["tex"], tex, "{text}: {first}");
    }
}

fn fold_stream_messages(
    messages: &[Value],
    components: &mut indexmap::IndexMap<String, Value>,
    data: &mut serde_json::Map<String, Value>,
) {
    for msg in messages {
        if let Some(cs) = msg.get("createSurface") {
            components.clear();
            if let Some(arr) = cs.get("components").and_then(Value::as_array) {
                for comp in arr {
                    if let Some(id) = comp.get("id").and_then(Value::as_str) {
                        components.insert(id.to_string(), comp.clone());
                    }
                }
            }
            if let Some(dm) = cs.get("dataModel").and_then(Value::as_object) {
                *data = dm.clone();
            }
        } else if let Some(uc) = msg.get("updateComponents") {
            if let Some(arr) = uc.get("components").and_then(Value::as_array) {
                for comp in arr {
                    if let Some(id) = comp.get("id").and_then(Value::as_str) {
                        components.insert(id.to_string(), comp.clone());
                    }
                }
            }
        } else if let Some(ud) = msg.get("updateDataModel") {
            let path = ud.get("path").and_then(Value::as_str).unwrap_or("");
            let value = ud.get("value").cloned().unwrap_or(Value::Null);
            let mut doc = Value::Object(std::mem::take(data));
            doc = littlepress_answer_core::compiler::set_pointer(doc, path, value)
                .expect("set_pointer");
            if let Value::Object(m) = doc {
                *data = m;
            }
        }
    }
}

/// The open leaf skips its highlight; the frame that closes it must not.
///
/// ``NoopCallbacks`` returns no tokens, so the suppression only shows up with a highlighter
/// that answers. The final frame has to carry the same tokens a one-shot compile does.
#[test]
fn a_streamed_code_block_ends_highlighted_and_agrees_with_one_shot() {
    struct Highlighter;
    impl HostCallbacks for Highlighter {
        fn highlight_code(&self, code: &str, language: &str) -> Option<Vec<CodeToken>> {
            Some(vec![CodeToken {
                text: format!("{language}:{code}"),
                kind: "text".to_string(),
            }])
        }
    }

    for (name, format, doc) in [
        ("markdown-fence-last", "markdown", "First.\n\n```python\nx = 1\ny = 2\n```\n"),
        ("markdown-list-with-fence", "markdown", "- a\n\n- b\n\n```js\nlet a = 1\n```\n"),
        ("lpmdx-fence-last", "lp-mdx", "Intro.\n\n```python\nx = 1\ny = 2\n```\n"),
        (
            "markdown-open-fence-then-closed",
            "markdown",
            "A.\n\n```py\nx = 1\n```\n\nB.\n\n```py\nz = 3\n```\n",
        ),
    ] {
        for step in [1usize, 7, 40] {
            let mut stream = AnswerStream::new("ans.code", "cat.1")
                .with_format(format)
                .with_min_interval(0.0);
            let mut components = indexmap::IndexMap::new();
            let mut data = serde_json::Map::new();
            let chars: Vec<char> = doc.chars().collect();
            let mut tick = 0.0;
            for chunk in chars.chunks(step) {
                let delta: String = chunk.iter().collect();
                tick += 1.0;
                let messages = stream.feed(&delta, tick, &Highlighter);
                fold_stream_messages(&messages, &mut components, &mut data);
            }
            fold_stream_messages(&stream.finish(&Highlighter), &mut components, &mut data);

            let expected = compile_partial(
                doc,
                format,
                &LpMdxOptions {
                    final_frame: true,
                    ..LpMdxOptions::default()
                },
                &Highlighter,
            );
            let mut expected_components = indexmap::IndexMap::new();
            expected_components.insert(
                "root".to_string(),
                littlepress_answer_core::streaming::root_component(&expected.top),
            );
            for (id, value) in expected.components {
                expected_components.insert(id, value);
            }
            assert_eq!(
                reachable_components(&components),
                reachable_components(&expected_components),
                "{name} (step={step})"
            );
            assert!(
                components.values().any(|c| c.get("tokens").is_some()),
                "{name} (step={step}): the closed code block lost its tokens"
            );
        }
    }
}

fn reachable_components(components: &indexmap::IndexMap<String, Value>) -> indexmap::IndexMap<String, Value> {
    let mut out = indexmap::IndexMap::new();
    let mut stack = vec!["root".to_string()];
    while let Some(id) = stack.pop() {
        if out.contains_key(&id) {
            continue;
        }
        if let Some(comp) = components.get(&id) {
            if let Some(children) = comp.get("children").and_then(Value::as_array) {
                for c in children {
                    if let Some(cid) = c.as_str() {
                        stack.push(cid.to_string());
                    }
                }
            }
            out.insert(id, comp.clone());
        }
    }
    out
}

#[test]
fn incremental_answer_stream_matches_one_shot_on_every_frame_and_edge_case() {
    let docs: Vec<(&str, &str, &str, bool)> = vec![
        (
            "markdown-rich-blocks",
            "markdown",
            "## Overview\n\nRevenue reached **$42.1M** across *core* regions.\n\n| Region | Rev |\n| --- | ---: |\n| NA | $42.1M |\n| EU | $28.7M |\n\n- item one\n\n- item two\n\n```python\ndef f(x):\n    return x + 1\n```\n\n> Quoted insight\n\nFinal paragraph.\n",
            true,
        ),
        (
            "markdown-loose-list-and-indented-code",
            "markdown",
            "    code_line_1()\n\n    code_line_2()\n\n- loose 1\n\n- loose 2\n\nHeading\n---\n\nDone.\n\nTail.\n",
            true,
        ),
        (
            "markdown-late-ref-link-definition",
            "markdown",
            "Read the [guide][doc] carefully.\n\nMiddle paragraph one.\n\nMiddle paragraph two.\n\n[doc]: https://example.com/guide\n",
            false,
        ),
        (
            "lpmdx-markdown-prefix-then-tags",
            "lp-mdx",
            "## Summary\n\nSales hit **$42.1M** in Q4.\n\n| Region | Rev |\n| --- | ---: |\n| NA | $42.1M |\n\n```python\nx = 1\n```\n\n<callout tone=\"info\" title=\"Note\">All numbers audited.</callout>\n\n<follow-up>Show Q1 forecast</follow-up>\n",
            true,
        ),
        (
            "lpmdx-unclosed-card-after-prefix",
            "lp-mdx",
            "Paragraph 1.\n\nParagraph 2.\n\nParagraph 3.\n\n<card><text>Inside card</text></card>\n",
            true,
        ),
        (
            "lpmdx-block-math-spans-blank-lines",
            "lp-mdx",
            "P1.\n\n$$\na\n\nb\n\nc\n\n$$\n",
            false,
        ),
        (
            "lpmdx-block-math-then-markdown",
            "lp-mdx",
            "Intro.\n\n$$\nx = 1\n$$\n\nAfter.\n\nMore text.\n\nStill more.\n",
            false,
        ),
        (
            "lpmdx-double-dollar-inline",
            "lp-mdx",
            "First.\n\nSecond.\n\nCosts $$5 per unit.\n\nThird.\n",
            true,
        ),
        (
            "markdown-block-math-spans-blank-lines",
            "markdown",
            "$$\na\n\nb\n\nc\n\n$$\n\n- a\n\n- b\n\n# Heading\n",
            false,
        ),
        (
            "markdown-list-then-block-math-then-list",
            "markdown",
            "- a\n\n- b\n\n$$\na\n\nb\n\nc\n\n$$\n\n- a\n\n- b\n",
            false,
        ),
    ];

    for (name, format, doc, expect_prefix_commit) in docs {
        for step in [1usize, 3, 11, 37] {
            let mut stream = AnswerStream::new("ans.inc", "cat.1")
                .with_format(format)
                .with_min_interval(0.0);
            let mut folded_components = indexmap::IndexMap::new();
            let mut folded_data = serde_json::Map::new();
            let mut max_committed = 0usize;

            let chars: Vec<char> = doc.chars().collect();
            let mut prefix_so_far = String::new();
            let mut tick = 0.0;
            for chunk in chars.chunks(step) {
                let delta: String = chunk.iter().collect();
                prefix_so_far.push_str(&delta);
                tick += 1.0;
                let msgs = stream.feed(&delta, tick, &NoopCallbacks);
                fold_stream_messages(&msgs, &mut folded_components, &mut folded_data);
                max_committed = max_committed.max(stream.committed_prefix_bytes());

                // Compare every intermediate streaming frame's reachable tree to one-shot compile_partial!
                let expected = compile_partial(
                    &prefix_so_far,
                    format,
                    &LpMdxOptions {
                        final_frame: false,
                        ..LpMdxOptions::default()
                    },
                    &NoopCallbacks,
                );
                let mut exp_map = indexmap::IndexMap::new();
                exp_map.insert(
                    "root".to_string(),
                    littlepress_answer_core::streaming::root_component(&expected.top),
                );
                for (k, v) in expected.components {
                    exp_map.insert(k, v);
                }
                assert_eq!(
                    reachable_components(&folded_components),
                    reachable_components(&exp_map),
                    "intermediate frame mismatch for {name} (step={step}, len={})",
                    prefix_so_far.len()
                );
            }

            let end_msgs = stream.finish(&NoopCallbacks);
            fold_stream_messages(&end_msgs, &mut folded_components, &mut folded_data);
            let expected_final = compile_partial(
                doc,
                format,
                &LpMdxOptions {
                    final_frame: true,
                    ..LpMdxOptions::default()
                },
                &NoopCallbacks,
            );
            let mut exp_final_map = indexmap::IndexMap::new();
            exp_final_map.insert(
                "root".to_string(),
                littlepress_answer_core::streaming::root_component(&expected_final.top),
            );
            for (k, v) in expected_final.components {
                exp_final_map.insert(k, v);
            }
            assert_eq!(
                reachable_components(&folded_components),
                reachable_components(&exp_final_map),
                "final frame mismatch for {name} (step={step})"
            );
            if expect_prefix_commit && step <= 11 {
                assert!(
                    max_committed > 0,
                    "expected incremental prefix commits for {name} (step={step}), got 0"
                );
            }
        }
    }

    // Verify `feed_unless_math` succeeds on currency `$42.1M` and bails cleanly on real math `$x^2$`.
    let mut math_stream = AnswerStream::new("ans.m", "cat.1")
        .with_format("lp-mdx")
        .with_options(LpMdxOptions {
            defer_typeset: true,
            ..LpMdxOptions::default()
        })
        .with_min_interval(0.0);
    let ok = math_stream.feed_unless_math(
        "Revenue is $42.1M.\n\nSecond paragraph.\n\nThird paragraph.\n\n",
        1.0,
        &NoopCallbacks,
    );
    assert!(ok.is_some(), "currency $ should not bail as math");
    assert!(math_stream.committed_prefix_bytes() > 0);
    let bailed = math_stream.feed_unless_math("Formula: $x^2 + 1$.", 2.0, &NoopCallbacks);
    assert!(bailed.is_none(), "real LaTeX math must bail for async typeset");
}

#[test]
fn lpmdx_never_seals_a_prefix_inside_an_unclosed_fence() {
    for (name, first, second) in [
        (
            "list-indented-fence",
            "- item 1\n  ```\n\nPara 2\n\nPara 3\n\nPara 4",
            "\n\n<badge>boom</badge>",
        ),
        (
            "four-space-indented-fence",
            "Para 1\n    ```\n\nPara 2\n\nPara 3",
            "\n\n<badge>boom</badge>",
        ),
        (
            "tilde-fence",
            "- item 1\n  ~~~\n\nPara 2\n\nPara 3\n\nPara 4",
            "\n\n<badge>boom</badge>",
        ),
    ] {
        let mut stream = AnswerStream::new("ans.fence", "cat.1")
            .with_format("lp-mdx")
            .with_min_interval(0.0);
        let mut components = indexmap::IndexMap::new();
        let mut data = serde_json::Map::new();
        fold_stream_messages(&stream.feed(first, 1.0, &NoopCallbacks), &mut components, &mut data);
        assert_eq!(
            stream.committed_prefix_bytes(),
            0,
            "{name} must not seal while mdx::scan has an open fence"
        );
        fold_stream_messages(&stream.feed(second, 2.0, &NoopCallbacks), &mut components, &mut data);
        fold_stream_messages(&stream.finish(&NoopCallbacks), &mut components, &mut data);

        let full = format!("{first}{second}");
        let expected = compile_partial(
            &full,
            "lp-mdx",
            &LpMdxOptions {
                final_frame: true,
                ..LpMdxOptions::default()
            },
            &NoopCallbacks,
        );
        let mut exp_map = indexmap::IndexMap::new();
        exp_map.insert(
            "root".to_string(),
            littlepress_answer_core::streaming::root_component(&expected.top),
        );
        for (k, v) in expected.components {
            exp_map.insert(k, v);
        }
        assert_eq!(
            reachable_components(&components),
            reachable_components(&exp_map),
            "unclosed fence mismatch for {name}"
        );
    }
}

#[test]
fn set_options_preserves_prefix_disqualification() {
    // 1. Reference link definition `]:` survives mid-stream set_options.
    let mut link_stream = AnswerStream::new("ans.ref", "cat.1")
        .with_format("lp-mdx")
        .with_min_interval(0.0);
    let mut components = indexmap::IndexMap::new();
    let mut data = serde_json::Map::new();
    let part1 = "[ref]: https://example.com\n\nPara 1\n\nPara 2\n\nPara 3\n\n";
    fold_stream_messages(&link_stream.feed(part1, 1.0, &NoopCallbacks), &mut components, &mut data);
    link_stream.set_options(LpMdxOptions::default());
    let part2 = "See [click][ref].\n";
    fold_stream_messages(&link_stream.feed(part2, 2.0, &NoopCallbacks), &mut components, &mut data);
    fold_stream_messages(&link_stream.finish(&NoopCallbacks), &mut components, &mut data);
    let full = format!("{part1}{part2}");
    let expected = compile_partial(
        &full,
        "lp-mdx",
        &LpMdxOptions {
            final_frame: true,
            ..LpMdxOptions::default()
        },
        &NoopCallbacks,
    );
    let mut exp_map = indexmap::IndexMap::new();
    exp_map.insert(
        "root".to_string(),
        littlepress_answer_core::streaming::root_component(&expected.top),
    );
    for (k, v) in expected.components {
        exp_map.insert(k, v);
    }
    assert_eq!(reachable_components(&components), reachable_components(&exp_map));

    // 2. LP-MDX sentinel character U+E000 still turns into U+FFFD after mid-stream set_options.
    let mut sentinel_stream = AnswerStream::new("ans.sent", "cat.1")
        .with_format("lp-mdx")
        .with_min_interval(0.0);
    let mut s_components = indexmap::IndexMap::new();
    let mut s_data = serde_json::Map::new();
    let sp1 = "Before \u{E000} marker\n\nPara 2\n\nPara 3\n\n";
    fold_stream_messages(
        &sentinel_stream.feed(sp1, 1.0, &NoopCallbacks),
        &mut s_components,
        &mut s_data,
    );
    sentinel_stream.set_options(LpMdxOptions::default());
    let sp2 = "Para 4\n\nPara 5\n";
    fold_stream_messages(
        &sentinel_stream.feed(sp2, 2.0, &NoopCallbacks),
        &mut s_components,
        &mut s_data,
    );
    fold_stream_messages(&sentinel_stream.finish(&NoopCallbacks), &mut s_components, &mut s_data);
    let rendered = serde_json::to_string(&reachable_components(&s_components)).unwrap();
    assert!(!rendered.contains('\u{E000}'), "sentinel leaked: {rendered}");
    assert!(rendered.contains('\u{FFFD}'), "sentinel not replaced: {rendered}");
}

#[test]
fn callback_error_does_not_mark_unsent_components_as_sent() {
    use std::cell::Cell;

    struct FlakyHighlighter {
        fail: Cell<bool>,
    }
    impl HostCallbacks for FlakyHighlighter {
        fn has_error(&self) -> bool {
            self.fail.get()
        }
        fn highlight_code(&self, code: &str, language: &str) -> Option<Vec<CodeToken>> {
            if self.fail.get() {
                return None;
            }
            Some(vec![CodeToken {
                text: format!("{language}:{code}"),
                kind: "text".to_string(),
            }])
        }
    }

    let cb = FlakyHighlighter {
        fail: Cell::new(false),
    };
    let mut stream = AnswerStream::new("ans.err", "cat.1")
        .with_format("markdown")
        .with_min_interval(0.0);
    let mut components = indexmap::IndexMap::new();
    let mut data = serde_json::Map::new();

    fold_stream_messages(&stream.feed("Intro.\n\n", 1.0, &cb), &mut components, &mut data);
    // Simulate a callback raising during frame 2: messages are discarded by the FFI guard.
    cb.fail.set(true);
    let _discarded = stream.feed("```python\nx = 1\n```\n\nAfter.\n", 2.0, &cb);
    // Frame 3 / finish succeeds: components from frame 2 must NOT have been recorded as sent.
    cb.fail.set(false);
    fold_stream_messages(&stream.finish(&cb), &mut components, &mut data);

    let full = "Intro.\n\n```python\nx = 1\n```\n\nAfter.\n";
    let expected = compile_partial(
        full,
        "markdown",
        &LpMdxOptions {
            final_frame: true,
            ..LpMdxOptions::default()
        },
        &cb,
    );
    let mut exp_map = indexmap::IndexMap::new();
    exp_map.insert(
        "root".to_string(),
        littlepress_answer_core::streaming::root_component(&expected.top),
    );
    for (k, v) in expected.components {
        exp_map.insert(k, v);
    }
    assert_eq!(reachable_components(&components), reachable_components(&exp_map));
}
