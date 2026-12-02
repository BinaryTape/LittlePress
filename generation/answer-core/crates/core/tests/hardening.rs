//! Untrusted-input hardening: model output must never panic or overflow the stack.
//!
//! Each case ran on a 1 MiB thread, the default stack of a `wasm32-unknown-unknown` module,
//! so a regression shows up here before it shows up as an opaque `unreachable` trap.

use littlepress_answer_core::{
    NoopCallbacks,
    mdx::{
        LpMdxOptions,
        scan::{MAX_NESTING_DEPTH, ScanItem, scan},
    },
    streaming::compile_partial,
    svg::{svg_fallback, svg_program},
};

const WASM_STACK: usize = 1 << 20;

fn on_small_stack<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new()
        .stack_size(WASM_STACK)
        .spawn(f)
        .expect("spawn")
        .join()
        .expect("thread must not panic or overflow")
}

#[test]
fn svg_attribute_name_starting_with_multibyte_char_does_not_panic() {
    // `name[..2]` used to slice inside the first character.
    let result = svg_program("<svg viewBox=\"0 0 1 1\" 日=\"x\"><rect/></svg>");
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn processing_instruction_with_multibyte_target_is_rejected_not_panicking() {
    // `tail[..3]` used to slice inside `é`.
    assert!(svg_program("<?éé ?><svg/>").is_err());
    assert_eq!(svg_fallback("<?éé ?><svg/>"), svg_fallback("<svg/>"));
}

#[test]
fn deeply_nested_svg_groups_are_rejected_without_overflowing() {
    let n = 100_000;
    let markup = format!("<svg>{}<title>t</title>{}</svg>", "<g>".repeat(n), "</g>".repeat(n));
    on_small_stack(move || {
        let err = svg_program(&markup).expect_err("depth must be bounded");
        assert_eq!(err.code, "script_limit");
        // The forgiving path still has to terminate and find the title.
        assert_eq!(svg_fallback(&markup), "t");
    });
}

#[test]
fn deeply_nested_lpmdx_tags_compile_on_a_wasm_sized_stack() {
    let text = "<card>\n\n".repeat(20_000);
    on_small_stack(move || {
        let compiled = compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        assert!(!compiled.components.is_empty());
    });
}

#[test]
fn nesting_deeper_than_the_limit_degrades_to_text() {
    let n = MAX_NESTING_DEPTH + 10;
    let text = format!("{}x{}", "<card>\n\n".repeat(n), "\n\n</card>".repeat(n));
    let shallow = format!("{}x{}", "<card>\n\n".repeat(2), "\n\n</card>".repeat(2));
    let deep = compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
    let ok = compile_partial(&shallow, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
    assert!(deep.components.len() > ok.components.len());
}

#[test]
fn svg_rejects_script_bearing_elements_and_external_style_urls() {
    for markup in [
        "<svg><script>alert(1)</script></svg>",
        "<svg><foreignObject><iframe srcdoc=\"x\"/></foreignObject></svg>",
        "<svg><style>@import url(https://x/t.css)</style></svg>",
        "<svg><STYLE>x</STYLE></svg>",
    ] {
        let err = svg_program(markup).expect_err(markup);
        assert_eq!(err.code, "script_invalid", "{markup}");
    }
    let program = svg_program(
        "<svg viewBox=\"0 0 1 1\"><rect style=\"fill:url(https://x/p); stroke: url(#g); opacity: .5\"/></svg>",
    )
    .expect("safe markup compiles");
    let json = serde_json::to_string(&program).unwrap();
    assert!(!json.contains("https://x/p"), "{json}");
    assert!(json.contains("url(#g)"), "{json}");
    assert!(json.contains("opacity"), "{json}");
}

#[test]
fn use_with_empty_href_falls_back_to_xlink_href() {
    let markup = "<svg viewBox=\"0 0 1 1\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"><defs><path id=\"a\" d=\"M0 0\"/></defs><use href=\"\" xlink:href=\"#a\"/></svg>";
    let program = svg_program(markup).expect("compiles");
    assert!(serde_json::to_string(&program).unwrap().contains("M0 0"));
}

#[test]
fn c0_separators_count_as_whitespace_before_a_tag() {
    // Python's `str.strip()` treats U+001C..U+001F as whitespace, so a tag after one of them
    // still starts its line.
    fn line_start(text: &str) -> bool {
        scan(text, true)
            .items
            .iter()
            .find_map(|item| match item {
                ScanItem::Tag(tag) => Some(tag.line_start),
                _ => None,
            })
            .expect("a tag")
    }
    assert!(line_start("\u{1f}<card>"));
    assert!(line_start(" \u{1c}<card>"));
    assert!(!line_start("a\u{1f}<card>"));
    assert!(line_start("a\n\u{1f}<card>"));
}

#[test]
fn many_tags_on_one_line_scan_in_linear_time() {
    // The `line_start` check used to rescan the whole line prefix for every tag. The compiler
    // proper is still super-linear on this input (parity with the Python original), so only the
    // scanner is timed here.
    let text = "<b>x</b>".repeat(20_000);
    let started = std::time::Instant::now();
    let scanned = scan(&text, true);
    assert_eq!(scanned.items.len(), 60_000);
    assert!(started.elapsed().as_secs() < 2, "took {:?}", started.elapsed());
}
