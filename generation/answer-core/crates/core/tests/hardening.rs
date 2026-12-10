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
    lpmdx_blocks::MAX_BLOCK_NESTING,
    streaming::{compile_partial, compile_partial_markdown},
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
    let markup = format!(
        "<svg>{}<title>t</title>{}</svg>",
        "<g>".repeat(n),
        "</g>".repeat(n)
    );
    on_small_stack(move || {
        let err = svg_program(&markup).expect_err("depth must be bounded");
        assert_eq!(err.code, "script_limit");
        // The forgiving path still has to terminate and find the title.
        assert_eq!(svg_fallback(&markup), "t");
    });
}

#[test]
fn deeply_nested_lpmdx_tags_compile_on_a_wasm_sized_stack() {
    let text = format!("{}x", "<card>\n\n".repeat(5_000));
    on_small_stack(move || {
        let compiled = compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        // Every tag is dropped as unclosed and the content survives.
        assert_eq!(
            compiled.components.len(),
            1,
            "{:?}",
            compiled.components.keys().collect::<Vec<_>>()
        );
        // Diagnostics are capped (32), and every one of them is the dropped tag.
        assert!(
            compiled.diagnostics.len() >= 32,
            "{}",
            compiled.diagnostics.len()
        );
        assert!(
            compiled
                .diagnostics
                .iter()
                .all(|d| d["code"] == "unclosed_tag")
        );
    });
}

#[test]
fn nesting_deeper_than_the_limit_degrades_to_text() {
    let n = MAX_NESTING_DEPTH + 10;
    let text = format!("{}x{}", "<card>\n\n".repeat(n), "\n\n</card>".repeat(n));
    let shallow = format!("{}x{}", "<card>\n\n".repeat(2), "\n\n</card>".repeat(2));
    let deep = compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
    let ok = compile_partial(&shallow, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
    assert!(ok.diagnostics.is_empty());
    // Tags past the limit are dropped with `unclosed_tag`, their content kept, and their
    // close tags reported as stray; nothing is rendered as literal `<card>` text.
    let codes: Vec<&str> = deep
        .diagnostics
        .iter()
        .filter_map(|d| d["code"].as_str())
        .collect();
    assert!(
        codes.iter().filter(|c| **c == "unclosed_tag").count() >= 10,
        "{codes:?}"
    );
    assert!(codes.contains(&"stray_close_tag"), "{codes:?}");
    let rendered = serde_json::to_string(&deep.components).unwrap();
    assert!(rendered.contains("\"x\""), "{rendered}");
    assert!(!rendered.contains("<card>"), "{rendered}");
}

/// A deliberate difference from the pure compilers, which have no LP-MDX nesting limit (pure
/// Python hits `RecursionError` near 190 levels): tags 65 and 66 are dropped with
/// `unclosed_tag` at their own lines, the two outermost close tags are stray, and the 64 kept
/// cards still hold the text.
#[test]
fn tags_past_the_nesting_limit_are_dropped_at_their_own_lines() {
    let n = MAX_NESTING_DEPTH + 2;
    let text = format!("{}x{}", "<card>\n\n".repeat(n), "\n\n</card>".repeat(n));
    let compiled = on_small_stack(move || compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks));
    let diagnostics: Vec<(String, String)> = compiled
        .diagnostics
        .iter()
        .map(|d| {
            let message = d["message"].as_str().unwrap();
            (d["code"].as_str().unwrap().to_string(), message.split(':').next().unwrap().to_string())
        })
        .collect();
    let expected: Vec<(String, String)> = [
        ("unclosed_tag", "line 129, column 1"),
        ("unclosed_tag", "line 131, column 1"),
        ("stray_close_tag", "line 263, column 1"),
        ("stray_close_tag", "line 265, column 1"),
    ]
    .iter()
    .map(|(c, at)| (c.to_string(), at.to_string()))
    .collect();
    assert_eq!(diagnostics, expected);
    let cards = compiled.components.values().filter(|c| c["component"] == "LPCard_Default").count();
    assert_eq!(cards, MAX_NESTING_DEPTH);
    let rendered = serde_json::to_string(&compiled.components).unwrap();
    assert!(rendered.contains("\"x\""), "{rendered}");
}

#[test]
fn svg_drops_script_bearing_elements_and_external_style_urls() {
    // Each forbidden element goes with its whole subtree and the rest of the drawing stays,
    // as the pure-Python compiler's drawing looked once the Aegis display hid or emptied them.
    for (markup, gone) in [
        ("<svg><script>alert(1)</script><rect/></svg>", "alert"),
        ("<svg><foreignObject><iframe srcdoc=\"x\"/><p>hi</p></foreignObject><rect/></svg>", "srcdoc"),
        ("<svg><style>@import url(https://x/t.css)</style><rect/></svg>", "t.css"),
        ("<svg><STYLE>x{}</STYLE><rect/></svg>", "x{}"),
        ("<svg><g><g><script>evil()</script></g><rect/></g></svg>", "evil"),
        ("<svg><defs><symbol id=\"s\"><script>evil()</script><rect/></symbol></defs><use href=\"#s\"/></svg>", "evil"),
        ("<svg><script id=\"s\">evil()</script><use href=\"#s\"/><rect/></svg>", "evil"),
    ] {
        let compiled = svg_program(markup).expect(markup);
        for tag in ["script", "style", "STYLE", "foreignObject", "iframe", "p"] {
            let element = format!("[\"{tag}\"");
            assert!(!compiled.program.contains(&element), "{markup}: {}", compiled.program);
        }
        assert!(!compiled.program.contains(gone), "{markup}: {}", compiled.program);
        assert!(compiled.program.contains("\"rect\""), "{markup}: {}", compiled.program);
    }
    for name in ["embed", "object", "handler", "link", "meta", "base", "audio", "video", "iframe"] {
        let markup = format!("<svg><{name} src=\"https://x/y\" onload=\"evil()\">z</{name}><rect/></svg>");
        let compiled = svg_program(&markup).expect(&markup);
        assert!(!compiled.program.contains(name), "{markup}: {}", compiled.program);
        assert!(!compiled.program.contains("https://x/y"), "{markup}: {}", compiled.program);
        assert!(compiled.program.contains("\"rect\""), "{markup}: {}", compiled.program);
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
fn c0_separators_end_an_unquoted_attribute_value() {
    // The Python compiler matched unquoted values with `[^\s...]+`, and Python's `\s` includes
    // U+001C..U+001F while the attribute separator (`_skip_space`) is ASCII only. So the value
    // stops at the separator, nothing accepts the separator itself, and the tag is invalid and
    // stays text. The hand-written scanner keeps that; the regex `\s` it replaced (Unicode
    // `White_Space`) excluded U+001C..U+001F and kept the separator inside the value.
    fn first_tag(text: &str) -> Option<(String, Option<String>)> {
        scan(text, true).items.iter().find_map(|item| match item {
            ScanItem::Tag(tag) => Some((
                tag.name.clone(),
                tag.attrs
                    .get("title")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
            )),
            _ => None,
        })
    }
    assert_eq!(
        first_tag("<card title=ab>"),
        Some(("card".into(), Some("ab".into())))
    );
    assert_eq!(first_tag("<card title=ab\u{1c}>"), None);
    assert_eq!(first_tag("<card title=ab\u{1f}cd>"), None);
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
    assert!(
        started.elapsed().as_secs() < 2,
        "took {:?}",
        started.elapsed()
    );
}

#[test]
fn markdown_edges_follow_python_strip_and_nul_normalization() {
    fn first_text(text: &str) -> String {
        let compiled = compile_partial(text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        let component = compiled.components.values().next().expect("one block");
        component["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .to_string()
    }
    assert_eq!(first_text("# \u{3000} x \u{3000}"), "x");
    assert_eq!(first_text("\u{3000} x"), "x");
    assert_eq!(first_text("a\u{0}b"), "a\u{FFFD}b");
    assert_eq!(first_text("a \u{3000} b"), "a \u{3000} b");
    assert_eq!(first_text("&nbsp;"), "\u{a0}");
    // A tight list item's paragraph keeps its source range, so its trailing spaces go too.
    let tight = compile_partial(
        "  - _ x 14%  \n* ) y",
        "lp-mdx",
        &LpMdxOptions::default(),
        &NoopCallbacks,
    );
    let texts: Vec<String> = tight
        .components
        .values()
        .filter_map(|c| c["content"].as_array())
        .map(|s| s.iter().filter_map(|x| x["text"].as_str()).collect())
        .collect();
    assert_eq!(texts, vec!["_ x 14%", ") y"]);
    let task = compile_partial(
        "- [x] a\u{3000}",
        "lp-mdx",
        &LpMdxOptions::default(),
        &NoopCallbacks,
    );
    let task_texts: Vec<String> = task
        .components
        .values()
        .filter_map(|c| c["content"].as_array())
        .map(|s| s.iter().filter_map(|x| x["text"].as_str()).collect())
        .collect();
    assert_eq!(task_texts, vec!["a"]);
    // Setext headings still win over the paragraph rule.
    for (src, role) in [
        ("a\n-", "heading"),
        ("$\n-", "heading"),
        ("a\n===", "title"),
    ] {
        let compiled = compile_partial(src, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        let first = compiled.components.values().next().expect("block");
        assert_eq!(first["role"], role, "{src:?}: {first}");
    }
    assert_eq!(first_text("a\r\n\r\nb"), "a");
    assert_eq!(svg_fallback("<svg aria-label=\"a\u{1c}b\"/>"), "a b");
}

#[test]
fn links_with_idna_hosts_keep_their_action() {
    for text in [
        "[x](https://例え.jp/パス)",
        "<https://例え.jp/パス>",
        "###### a <https://例え.jp/パス>",
    ] {
        let compiled = compile_partial(text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        let json = serde_json::to_string(&compiled.components).unwrap();
        assert!(
            json.contains("https://xn--r8jz45g.jp/%E3%83%91%E3%82%B9"),
            "{text}: {json}"
        );
    }
}

#[test]
fn indented_list_markers_are_lazy_continuations_in_lpmdx() {
    // markdown-it-py with the indented-code rule disabled still treats a line indented 4+
    // columns as a paragraph continuation; the list rule must not interrupt here.
    fn texts(src: &str) -> Vec<String> {
        let compiled = compile_partial(src, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks);
        compiled
            .components
            .values()
            .filter_map(|c| c["content"].as_array())
            .map(|spans| {
                spans
                    .iter()
                    .filter_map(|s| s["text"].as_str())
                    .collect::<String>()
            })
            .collect()
    }
    assert_eq!(texts("   - a\n    + b"), vec!["a + b"]);
    assert_eq!(texts("a\n\t1. b"), vec!["a 1. b"]);
    assert_eq!(texts("a\n    1. b"), vec!["a 1. b"]);
    assert_eq!(
        texts("  - x\n   - y\n    - z\n     - w\n      - lazy"),
        vec!["x", "y - z", "w", "lazy"]
    );
    // With the indented-code rule off, a 6-space indented list inside a container is still a
    // list (markdown-it-py's `is_code_block` gate), and its second marker line is a lazy
    // continuation of the first item.
    assert_eq!(
        texts("<card>\n      Deeply indented **text**\n\n      - one\n      - two\n</card>"),
        vec!["Deeply indented text", "one - two"]
    );
    // A tag indented four spaces inside a list item still belongs to the item.
    let compiled = compile_partial(
        "- item\n\n    <card>\n\n    inner\n\n    </card>",
        "lp-mdx",
        &LpMdxOptions::default(),
        &NoopCallbacks,
    );
    assert!(
        compiled.diagnostics.is_empty(),
        "{:?}",
        compiled.diagnostics
    );
}

/// Compile `text` in both formats as a finished answer, on the WASM-sized stack.
fn compile_both_on_small_stack(text: String) -> [littlepress_answer_core::markdown::Compiled; 2] {
    on_small_stack(move || {
        [
            compile_partial_markdown(&text, true, &NoopCallbacks),
            compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks),
        ]
    })
}

fn max_component_depth(compiled: &littlepress_answer_core::markdown::Compiled) -> usize {
    compiled.components.keys().map(|id| id.matches('.').count()).max().unwrap_or(0)
}

#[test]
fn deeply_nested_blockquotes_stop_at_the_block_nesting_limit() {
    // 16 KB answers; each used to overflow even an 8 MB stack.
    for text in [format!("{}x", "> ".repeat(16_000)), format!("{} x", ">".repeat(16_000))] {
        for compiled in compile_both_on_small_stack(text) {
            // Like markdown-it-py's `maxNesting`: the quotes past the limit and their content
            // are dropped, and a quote with no content renders nothing.
            assert!(compiled.components.is_empty(), "{:?}", compiled.components.keys());
        }
    }
    // Below the limit the content survives.
    let shallow = format!("{}x", "> ".repeat(MAX_BLOCK_NESTING as usize - 1));
    for compiled in compile_both_on_small_stack(shallow) {
        assert!(compiled.components.values().any(|c| c.to_string().contains("\"x\"")));
    }
}

#[test]
fn deeply_nested_lists_stop_at_the_block_nesting_limit() {
    for marker in ["- ", "1. ", "* "] {
        for text in [
            format!("{}x", marker.repeat(16_000)),
            // One item per line, each indented under the previous one.
            (0..500).map(|i| format!("{}{marker}x\n", " ".repeat(i * marker.len()))).collect(),
        ] {
            for compiled in compile_both_on_small_stack(text) {
                // Each list level takes two nesting levels (list + item), as in markdown-it-py.
                let lists = compiled
                    .components
                    .values()
                    .filter(|c| c["component"] == "LPList_Default")
                    .count();
                assert_eq!(lists, MAX_BLOCK_NESTING as usize / 2, "{marker:?}");
                assert!(max_component_depth(&compiled) <= MAX_BLOCK_NESTING as usize + 1);
            }
        }
    }
}

#[test]
fn deep_block_nesting_cost_stays_linear() {
    // `"> " * 8000` took 1.8 s before the limit; 64000 levels would take minutes if quadratic.
    let started = std::time::Instant::now();
    compile_both_on_small_stack(format!("{}x", "> ".repeat(64_000)));
    compile_both_on_small_stack(format!("{}x", "- ".repeat(64_000)));
    assert!(started.elapsed() < std::time::Duration::from_secs(15), "{:?}", started.elapsed());
}

#[test]
fn over_long_closer_runs_do_not_rescan_leftover_openers() {
    // A closer longer than its opener matches once and stays unspent; without recording the
    // openers bottom, every later closer rescanned all earlier leftovers (quadratic). A `~`
    // closer down to one marker is spent, since strikethrough has no one-marker pair.
    let n = 20_000;
    let cases = [
        " *b***".repeat(n),
        "*a** ".repeat(n),
        " ~~a~~~~".repeat(n),
        " _a___".repeat(n),
        format!("{}{}", " _a".repeat(n), " *b***".repeat(n)),
        // A `~~~` closer left with one marker after each match, against `~~~~` openers left with
        // two: the lone marker can pair with nothing, so it must not keep scanning.
        "a ~~~~b~~~ ".repeat(n),
        " ~~a~~~".repeat(n),
        "~~a~ ".repeat(n),
    ];
    for text in cases {
        let started = std::time::Instant::now();
        compile_both_on_small_stack(text.clone());
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "{:?} took {:?}",
            &text[..12],
            started.elapsed()
        );
    }
}

#[test]
fn c0_separators_are_stripped_before_inline_parsing() {
    // Python's `str.strip()` removes U+001C..U+001F from a paragraph, heading or table cell
    // before inline parsing; JavaScript's `trim()` keeps them, so these stay out of the shared
    // parser-parity fixture. Rust follows Python.
    fn spans(text: &str) -> Vec<String> {
        let compiled = compile_partial_markdown(text, true, &NoopCallbacks);
        compiled
            .components
            .values()
            .filter_map(|c| c["content"].as_array())
            .flat_map(|s| s.iter().map(|x| format!("{}{}", x["text"].as_str().unwrap_or(""), x.get("marks").map_or(String::new(), |m| m.to_string()))))
            .collect()
    }
    assert_eq!(spans("\u{1c}*o**"), vec!["o[\"italic\"]", "*"]);
    assert_eq!(spans("~~~\n~~~\n\u{1f} \rx"), vec!["x"]);
    assert_eq!(spans("# #\u{1d}"), vec!["#"]);
}

#[test]
fn deeply_nested_images_and_links_compile_on_a_wasm_sized_stack() {
    for (open, close) in [("![", "](u)"), ("[", "](u)"), ("[![", "](u)")] {
        for n in [2_000, 20_000] {
            let text = format!("{}a{}", open.repeat(n), close.repeat(n));
            for format in ["markdown", "lp-mdx"] {
                let text = text.clone();
                let blocks = on_small_stack(move || {
                    let compiled = if format == "markdown" {
                        compile_partial_markdown(&text, true, &NoopCallbacks)
                    } else {
                        compile_partial(&text, "lp-mdx", &LpMdxOptions::default(), &NoopCallbacks)
                    };
                    compiled.components.len()
                });
                assert!(blocks >= 1, "{open:?} x {n} ({format})");
            }
        }
    }
}

#[test]
fn svg_content_inside_dropped_elements_never_reaches_the_program_or_fallback() {
    // A `use` naming an id inside a dropped element draws nothing.
    for markup in [
        "<svg><foreignObject><g id=\"a\"><text>LEAKED</text></g></foreignObject><use href=\"#a\"/><rect/></svg>",
        "<svg><style><g id=\"a\"><text>LEAKED</text></g></style><use href=\"#a\"/><rect/></svg>",
        "<svg><script><g><g id=\"a\"><text>LEAKED</text></g></g></script><use href=\"#a\"/><rect/></svg>",
        "<svg xmlns:h=\"http://www.w3.org/1999/xhtml\"><h:div><g id=\"a\"><text>LEAKED</text></g></h:div><use href=\"#a\"/><rect/></svg>",
        "<svg><animate><g id=\"a\"><text>LEAKED</text></g></animate><use href=\"#a\"/><rect/></svg>",
    ] {
        let compiled = svg_program(markup).expect(markup);
        assert!(!compiled.program.contains("LEAKED"), "{markup}: {}", compiled.program);
        assert!(compiled.program.contains("\"rect\""), "{markup}: {}", compiled.program);
    }
    // A `title` inside a dropped element is not the fallback or the `aria-label`.
    for markup in [
        "<svg><script><title>LEAKED</title></script><rect/></svg>",
        "<svg><foreignObject><title>LEAKED</title></foreignObject><rect/></svg>",
        "<svg><SCRIPT><g><title>LEAKED</title></g></SCRIPT><title>Kept</title><rect/></svg>",
    ] {
        let compiled = svg_program(markup).expect(markup);
        assert!(!compiled.program.contains("LEAKED"), "{markup}: {}", compiled.program);
        assert!(!compiled.fallback.contains("LEAKED"), "{markup}: {}", compiled.fallback);
        assert!(!svg_fallback(markup).contains("LEAKED"), "{markup}");
    }
    assert_eq!(svg_fallback("<svg><SCRIPT><g><title>LEAKED</title></g></SCRIPT><title>Kept</title><rect/></svg>"), "Kept");
    // Markup that does not parse is read loosely, and loosely the same titles stay out.
    for (markup, expected) in [
        ("<svg><script><title>LEAKED</title></script><title>Kept</title><rect>", "Kept"),
        ("<svg><foreignObject x=\"1\"><title>LEAKED</title></foreignObject><rect>", "Image"),
        ("<svg><script/><title>Kept</title><rect>", "Kept"),
        ("<svg><script><title>LEAKED</title>", "Image"),
        ("<svg><title>Kept</title></script><rect>", "Kept"),
    ] {
        assert_eq!(svg_fallback(markup), expected, "{markup}");
    }
}

#[test]
fn svg_drops_unsafe_presentation_attributes_and_escaped_style_values() {
    let markup = concat!(
        "<svg viewBox=\"0 0 1 1\"><defs><linearGradient id=\"grad\"/></defs>",
        "<rect fill=\"url(https://evil/x.svg#a)\" filter=\"url(https://e/f)\" stroke=\"red\"/>",
        "<rect mask=\"url( 'https://e/m' )\" clip-path=\"url (//e/c)\" marker-start=\"url(data:x)\" marker-mid=\"url(http://e/mm)\" marker-end=\"url(http://e/me)\" cursor=\"url(https://e/cur), auto\"/>",
        "<rect fill=\"url(#grad)\" stroke=\"url( '#grad' )\" filter=\"\\75 rl(https://e/esc)\"/>",
        "<rect style=\"fill:\\75 rl(https://e/style-esc); stroke: image-set('https://e/set' 1x); opacity: .5\"/>",
        "<rect style=\"fill: element(#x); stroke: u/**/rl(https://e/cmt)\" fill=\"javascript:alert(1)\"/>",
        "</svg>",
    );
    let compiled = svg_program(markup).expect("compiles");
    let program = &compiled.program;
    for gone in ["evil", "https://e/", "//e/c", "data:x", "javascript:", "\\\\75", "element(", "image-set"] {
        assert!(!program.contains(gone), "{gone}: {program}");
    }
    assert!(program.contains("\"fill\":\"url(#grad)\""), "{program}");
    assert!(program.contains("\"stroke\":\"url( '#grad' )\""), "{program}");
    assert!(program.contains("\"stroke\":\"red\""), "{program}");
    assert!(program.contains("\"opacity\":\".5\""), "{program}");
}

#[test]
fn svg_drops_animation_elements() {
    for name in ["animate", "set", "animateTransform", "animateMotion", "ANIMATE", "discard"] {
        let markup = format!(
            "<svg><a><{name} attributeName=\"href\" values=\"javascript:alert(1)\" to=\"javascript:alert(2)\"/></a><rect><{name} attributeName=\"fill\" to=\"url(https://e/x)\"><mpath/></{name}></rect></svg>"
        );
        let compiled = svg_program(&markup).expect(&markup);
        assert!(!compiled.program.contains(name), "{markup}: {}", compiled.program);
        assert!(!compiled.program.contains("javascript:"), "{markup}: {}", compiled.program);
        assert!(!compiled.program.contains("https://e/x"), "{markup}: {}", compiled.program);
        assert!(!compiled.program.contains("mpath"), "{markup}: {}", compiled.program);
        assert!(compiled.program.contains("\"rect\""), "{markup}: {}", compiled.program);
    }
}

/// Emphasis, strong and strikethrough nested as deep as the input, plus a long delimiter run
/// on each side of a word. markdown-it-py keeps these flat; the Rust tree nests them, so every
/// walk over it (and dropping it) has to stay iterative.
fn deep_emphasis_inputs(n: usize) -> [(&'static str, String); 4] {
    [
        ("em/em", format!("{}x{}", "*a _b ".repeat(n), " b_ a*".repeat(n))),
        ("strong/strong", format!("{}x{}", "**a __b ".repeat(n), " b__ a**".repeat(n))),
        ("strikethrough", format!("{}x{}", "~~a ".repeat(2 * n), " a~~".repeat(2 * n))),
        ("delimiter run", format!("{}x{}", "*".repeat(2 * n), "*".repeat(2 * n))),
    ]
}

#[test]
fn deeply_nested_emphasis_compiles_on_a_wasm_sized_stack() {
    for n in [1_000, 10_000] {
        for (name, text) in deep_emphasis_inputs(n) {
            for format in ["markdown", "lp-mdx"] {
                for done in [true, false] {
                    let text = text.clone();
                    let spans = on_small_stack(move || {
                        let compiled = if format == "markdown" {
                            compile_partial_markdown(&text, done, &NoopCallbacks)
                        } else {
                            let options = LpMdxOptions { final_frame: done, ..LpMdxOptions::default() };
                            compile_partial(&text, "lp-mdx", &options, &NoopCallbacks)
                        };
                        compiled
                            .components
                            .values()
                            .filter_map(|c| c.get("content").and_then(|v| v.as_array()).map(Vec::len))
                            .sum::<usize>()
                    });
                    assert!(spans >= 1, "{name} x {n} ({format}, done={done})");
                }
            }
        }
    }
}
