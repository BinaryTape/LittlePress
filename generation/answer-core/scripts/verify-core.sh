#!/usr/bin/env bash
set -euo pipefail

CORE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GEN_ROOT="$(cd "$CORE_ROOT/.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Put the active rustup toolchain bin directory ahead of ~/.cargo/bin so
# cargo, rustc, and maturin always invoke the real toolchain binaries.
if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(cd "$CORE_ROOT" && rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

# Xcode 26's `strip` can leave a Mach-O's LINKEDIT string pool misaligned, which dyld rejects;
# macOS linkers leave DWARF out anyway, so skip the strip step there.
if [[ "$(uname -s)" == "Darwin" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=none
fi

cd "$CORE_ROOT"

echo "[1/6] Running pure Rust unit & cross-platform conformance tests..."
cargo test -p littlepress-answer-core

echo "[2/6] Building PyO3 wheel via uvx maturin..."
PY_INTERPRETER="$(uv python find 3.13)"
uvx maturin build \
  --manifest-path "$CORE_ROOT/crates/py/Cargo.toml" \
  --interpreter "$PY_INTERPRETER" \
  --out "$TMP_DIR/wheels"

WHEEL_PATH="$(find "$TMP_DIR/wheels" -maxdepth 1 -name '*.whl' | head -n 1)"
if [[ -z "$WHEEL_PATH" ]]; then
  echo "Expected a built wheel in $TMP_DIR/wheels" >&2
  exit 1
fi

echo "[3/6] Running Python PyO3 round-trip & live reference parity check..."
uv run --directory "$GEN_ROOT" --with "$WHEEL_PATH" python - "$TMP_DIR/py_out.json" "$TMP_DIR/py_guide.txt" "$TMP_DIR/py_lpmdx.json" <<'PY'
import json
import sys
import _littlepress_answer_core as core
from littlepress_generation.answer.guide import authoring_guide as py_guide, authoring_guide_sha256 as py_guide_sha
from littlepress_generation.answer.svg import svg_program as py_svg_program, svg_fallback as py_svg_fallback
from littlepress_generation.answer.download import (
    safe_filename as py_safe_filename,
    table_shape as py_table_shape,
    unicode_clash as py_unicode_clash,
    leading_bom as py_leading_bom,
    exported as py_exported,
)
from littlepress_generation.answer.host_values import (
    https_url as py_https_url,
    ascii_https_url as py_ascii_https_url,
    image_reference as py_image_reference,
    link_reference as py_link_reference,
    display_text as py_display_text,
    stable_id as py_stable_id,
    nfc_key as py_nfc_key,
    has_duplicate_nfc_ids as py_has_dup,
)
from littlepress_generation.json_pointer import MISSING, resolve_pointer as py_resolve_pointer
from littlepress_generation.answer.highlight import code_tokens as py_code_tokens
from littlepress_generation.answer.streaming import AnswerStream as PyAnswerStream
from pathlib import Path

out_path, guide_path, lpmdx_path = sys.argv[1], sys.argv[2], sys.argv[3]

# 0. Full markdown-goldens.json byte-exact parity WITH real Pygments highlight callback!
goldens_path = Path.cwd() / "tests/fixtures/answer/markdown-goldens.json"
goldens = json.loads(goldens_path.read_text(encoding="utf-8"))

def highlight_cb(code: str, lang: str) -> str | None:
    toks = py_code_tokens(code, lang)
    return json.dumps(toks) if toks else None

for case in goldens["cases"]:
    text = goldens["answers"][case["answer"]][:case["cut"]]
    expected_artifact = case["artifact"]
    got_bundle = json.loads(core.compile_markdown_answer(
        text,
        expected_artifact["surface_id"],
        expected_artifact["catalog"]["id"],
        case["done"],
        None,
        highlight_cb,
    ))
    assert got_bundle["messages"] == expected_artifact["messages"], (
        f"markdown-goldens exact parity failed on {case['answer']} cut={case['cut']} done={case['done']}"
    )

# 0b. AnswerStream parity against Python AnswerStream on mortgage answer
t = 0.0
py_stream = PyAnswerStream("ans_m", "cat_1", clock=lambda: t, min_interval=0.0)
rs_stream = core.AnswerStream("ans_m", "cat_1", min_interval=0.0)
mortgage_text = goldens["answers"]["mortgage"]
for start in range(0, len(mortgage_text), 41):
    t += 0.1
    chunk = mortgage_text[start:start + 41]
    py_msgs = py_stream.feed(chunk)
    rs_msgs = json.loads(rs_stream.feed(chunk, t, highlight_cb))
    assert rs_msgs == py_msgs, f"AnswerStream.feed mismatch at offset {start}"
assert json.loads(rs_stream.finish(highlight_cb)) == py_stream.finish(), "AnswerStream.finish mismatch"

# 1. Exact authoring_guide & SHA-256 parity
rust_guide = core.authoring_guide()
ref_guide = py_guide()
if rust_guide != ref_guide:
    import difflib
    diff = "".join(difflib.unified_diff(
        ref_guide.splitlines(keepends=True),
        rust_guide.splitlines(keepends=True),
        fromfile="python:guide.py",
        tofile="rust:guide.rs",
    ))
    raise AssertionError(f"authoring_guide mismatch:\n{diff}")
assert core.authoring_guide_sha256() == py_guide_sha(), (
    core.authoring_guide_sha256(),
    py_guide_sha(),
)

# 2. SVG program & fallback byte-exact parity across tricky inputs
svg_cases = [
    '<svg viewBox="0 0 100 50"><title>中文标题 🚀</title><rect x="0" y="0" width="10" height="10"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" onclick="x()" style="fill:red; STROKE: blue"><defs><symbol id="s" viewBox="0 0 5 5"><circle cx="2" cy="2" r="1"/></symbol><g id="g1"><rect width="2" height="2"/></g></defs><use xlink:href="#s" x="1" y="2"/><use href="#g1" x="3" y="4" transform="scale(2)"/><text>a<!-- c --> <b>b</b></text></svg>',
    '<svg aria-hidden="true"><rect width="5" height="5"/></svg>',
]
for markup in svg_cases:
    assert core.svg_program(markup) == py_svg_program(markup), f"svg_program mismatch on {markup}"
    assert core.svg_fallback(markup) == py_svg_fallback(markup), f"svg_fallback mismatch on {markup}"

broken_svgs = [
    "<svg aria-label='Hello &amp; World'><broken",
    "<svg><title><![CDATA[A & B]]> &amp; <b>C</b></title><broken",
    "<!DOCTYPE svg><svg/>",
]
for markup in broken_svgs:
    assert core.svg_fallback(markup) == py_svg_fallback(markup), f"broken svg_fallback mismatch on {markup}"

# 3. json_pointer, host_values, download spot checks against Python reference
doc = {"a/b": {"c~d": [10, 20]}}
for ptr in ["", "/a~1b/c~0d/1", "//a~1b/c~0d/01", "/missing", "no-slash"]:
    expected = py_resolve_pointer(doc, ptr)
    got = json.loads(core.resolve_pointer(json.dumps(doc), ptr))
    if expected is MISSING:
        assert got == {"found": False}, (ptr, got)
    else:
        assert got == {"found": True, "value": expected}, (ptr, got, expected)

for url in ["https://MÜNCHEN.DE:8443/Plan?X=1", "https://[::1]:8443/ok", "http://example.com", "https://bad host/"]:
    assert core.https_url(url) == py_https_url(url), url
    assert core.ascii_https_url(url) == py_ascii_https_url(url), url
    assert core.image_reference(url) == py_image_reference(url), url
    assert core.link_reference(url) == py_link_reference(url), url

assert core.display_text("  \u200b ", 10) == py_display_text("  \u200b ", max_len=10)
assert core.stable_id("id-1") == py_stable_id("id-1")
assert core.nfc_key("cafe\u0301") == py_nfc_key("cafe\u0301")
assert core.has_duplicate_nfc_ids(["caf\u00e9", "cafe\u0301"]) == py_has_dup(["caf\u00e9", "cafe\u0301"])

for name, fmt in [("report.CSV", "csv"), ("..secret..json", "json"), ("季度报表/2026", "csv")]:
    assert core.safe_filename(name, fmt) == py_safe_filename(name, fmt)
assert core.table_shape(json.dumps([{"a": 1}])) == py_table_shape([{"a": 1}])
assert core.unicode_clash(json.dumps([{"caf\u00e9": 1}]), ["cafe\u0301"]) == py_unicode_clash([{"caf\u00e9": 1}], ["cafe\u0301"])
assert core.leading_bom(json.dumps([{"a": "\ufeff1"}]), ["a"]) == py_leading_bom([{"a": "\ufeff1"}], ["a"])
assert core.exported("/data/sales/q1", ["/data/sales"]) == py_exported("/data/sales/q1", ["/data/sales"])

# 4. Smoke compile with Python callback
req = {
    "surface_id": "s-smoke-1",
    "catalog_id": "littlepress.catalog",
    "answer": "Hello from Rust core\n\n$$E = mc^2$$",
    "format": "lp-mdx",
    "done": True,
    "revision": 7,
    "data": {"city": "Kyoto"},
}

def typeset_cb(tex: str, display: bool) -> str:
    return json.dumps({
        "status": "ok",
        "width": 4.25,
        "height": 1.1,
        "depth": 0.2,
        "paths": f"cb:{'display' if display else 'inline'}:{tex}",
    })

compiled_json = core.compile_smoke(json.dumps(req), typeset_cb)

# 5. Phase 3 full LP-MDX compile_answer + streaming check
lpmdx_req = {
    "text": (
        "# Report\n\n"
        'Revenue rose 14% <cite source="s1"/> for <entity id="e1">Acme</entity>. $x$\n\n'
        '<card padding="lg" background="muted"><title size="lg">Plan A</title>'
        '<row gap="sm"><icon name="check" color="success"/><spacer minSize="md"/><badge color="info">OK</badge></row></card>\n\n'
        '<form action="confirm" submitLabel="Send"><input bind="/data/note" label="Note" name="note"/>'
        '<checkbox bind="/data/ok" label="Agree" name="ok"/></form>\n\n'
        '<chart type="bar" data="/data/sales" title="Sales"/>\n'
        '<download data="/data/sales" format="csv" filename="q1.csv" columns="label,amount"/>\n'
        '<map data="/data/places" title="Stops"/>\n'
        '<file-list data="/data/files"/>\n'
        '<writing-block subject="Hi" variant="email">\n  Line 1\n  Line 2\n</writing-block>\n'
        '<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5" cy="5" r="4"/></svg>\n'
        '<follow-up query="More">More</follow-up>\n'
    ),
    "surface_id": "s-lpmdx-1",
    "catalog_id": "littlepress.catalog",
    "format": "lp-mdx",
    "done": True,
    "actions": [{
        "name": "confirm",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["note", "ok"],
            "properties": {"note": {"type": "string"}, "ok": {"type": "boolean"}},
        },
    }],
    "data": {
        "sales": [{"label": "Q1", "amount": 120}, {"label": "Q2", "amount": 180}],
        "places": [{"id": "p1", "name": "Tokyo", "lat": 35.68, "lng": 139.76, "order": 1}],
        "files": [{"id": "f1", "name": "plan.pdf", "kind": "pdf", "subtitle": "1 MB"}],
        "unused": "hidden",
    },
    "sources": [{"id": "s1", "kind": "web", "title": "Filing", "url": "https://example.com/filing"}],
    "entities": [{"id": "e1", "name": "Acme", "category": "Company", "subtitle": "NYSE: ACME"}],
    "exports": ["/data/sales"],
}

def lpmdx_typeset_cb(tex: str, display: bool) -> str:
    return json.dumps({
        "status": "ok",
        "code": "",
        "width": 1.2,
        "height": 0.8,
        "depth": 0.2,
        "paths": "g Math-Italic.78 0 0.8",
        "glyphs": [["Math-Italic.78", "f M 0 0 L 1 1 Z"]],
    })

def lpmdx_script_cb(_program: str) -> str:
    import base64
    return json.dumps({
        "status": "ok",
        "compiled_base64": base64.b64encode(b"function App(){return null;}").decode("ascii"),
        "runtime": {"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "a" * 64},
        "code": "",
    })

lpmdx_json = core.compile_answer(json.dumps(lpmdx_req), None, lpmdx_typeset_cb, lpmdx_script_cb)

with open(out_path, "w", encoding="utf-8") as handle:
    handle.write(compiled_json)
with open(guide_path, "w", encoding="utf-8") as handle:
    handle.write(rust_guide)
with open(lpmdx_path, "w", encoding="utf-8") as handle:
    handle.write(lpmdx_json)

print(f"Python PyO3 + live reference parity OK! guide sha256={core.authoring_guide_sha256()}")
PY

echo "[4/6] Building WASM package via cargo + wasm-bindgen..."
cargo build --target wasm32-unknown-unknown --profile wasm -p littlepress-answer-wasm
wasm-bindgen \
  --target nodejs \
  --out-dir "$TMP_DIR/pkg" \
  "${CARGO_TARGET_DIR:-$CORE_ROOT/target}/wasm32-unknown-unknown/wasm/littlepress_answer_wasm.wasm"

echo "[5/6] Running Node.js WASM round-trip check..."
node - "$TMP_DIR/pkg/littlepress_answer_wasm.js" "$TMP_DIR/node_out.json" "$TMP_DIR/node_guide.txt" "$TMP_DIR/node_lpmdx.json" <<'JS'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const core = require(process.argv[2]);
const outPath = process.argv[3];
const guidePath = process.argv[4];
const lpmdxPath = process.argv[5];

const guide = core.authoringGuide();
const guideSha = core.authoringGuideSha256();
assert.equal(guideSha.length, 64);

const svgRes = JSON.parse(
  core.svgProgram('<svg viewBox="0 0 100 50"><title>中文标题 🚀</title><rect x="0" y="0" width="10" height="10"/></svg>')
);
assert.equal(svgRes.fallback, "中文标题 🚀");
assert.ok(svgRes.program.includes("\\u4e2d\\u6587"));
assert.equal(core.svgFallback("<svg><title><![CDATA[A & B]]> &amp; <b>C</b></title><broken"), "A & B & C");

assert.equal(core.httpsUrl("https://MÜNCHEN.DE:8443/Plan?X=1"), "https://xn--mnchen-3ya.de:8443/Plan?X=1");
assert.equal(core.safeFilename("report.CSV", "csv"), "report.csv");
assert.equal(core.exported("/data/sales/q1", ["/data/sales"]), true);

// Phase 2 Node WASM checks: Markdown + CJK emphasis + AnswerStream
const mdBundle = JSON.parse(
  core.compileMarkdownAnswer("**为什么这样分：**北京\n\n```py\nx = 1\n```", "s-md", "cat-1", true, undefined, (code, lang) =>
    JSON.stringify([{ text: code, kind: lang === "py" ? "plain" : "comment" }])
  )
);
const mdComps = mdBundle.messages[0].createSurface.components;
assert.equal(mdComps[1].content[0].marks[0], "bold");
assert.equal(mdComps[1].content[0].text, "为什么这样分：");
assert.equal(mdComps[2].tokens[0].text, "x = 1\n");

const wasmStream = new core.AnswerStream("s-ws", "cat-1", 0.0);
const wsM1 = JSON.parse(wasmStream.feed("Hello **wor", 0.1));
assert.equal(wsM1.length, 2);
assert.equal(wsM1[1].updateComponents.components[0].content[0].text, "Hello wor");
const wsM2 = JSON.parse(wasmStream.finish());
assert.equal(wsM2.at(-1).updateDataModel.value, "done");

const req = {
  surface_id: "s-smoke-1",
  catalog_id: "littlepress.catalog",
  answer: "Hello from Rust core\n\n$$E = mc^2$$",
  format: "lp-mdx",
  done: true,
  revision: 7,
  data: { city: "Kyoto" },
};
const typesetCb = (tex, display) =>
  JSON.stringify({
    status: "ok",
    width: 4.25,
    height: 1.1,
    depth: 0.2,
    paths: `cb:${display ? "display" : "inline"}:${tex}`,
  });

const compiledJson = core.compileSmoke(JSON.stringify(req), typesetCb);

const lpmdxReq = {
  text:
    "# Report\n\n" +
    'Revenue rose 14% <cite source="s1"/> for <entity id="e1">Acme</entity>. $x$\n\n' +
    '<card padding="lg" background="muted"><title size="lg">Plan A</title>' +
    '<row gap="sm"><icon name="check" color="success"/><spacer minSize="md"/><badge color="info">OK</badge></row></card>\n\n' +
    '<form action="confirm" submitLabel="Send"><input bind="/data/note" label="Note" name="note"/>' +
    '<checkbox bind="/data/ok" label="Agree" name="ok"/></form>\n\n' +
    '<chart type="bar" data="/data/sales" title="Sales"/>\n' +
    '<download data="/data/sales" format="csv" filename="q1.csv" columns="label,amount"/>\n' +
    '<map data="/data/places" title="Stops"/>\n' +
    '<file-list data="/data/files"/>\n' +
    '<writing-block subject="Hi" variant="email">\n  Line 1\n  Line 2\n</writing-block>\n' +
    '<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5" cy="5" r="4"/></svg>\n' +
    '<follow-up query="More">More</follow-up>\n',
  surface_id: "s-lpmdx-1",
  catalog_id: "littlepress.catalog",
  format: "lp-mdx",
  done: true,
  actions: [{
    name: "confirm",
    risk: "low",
    loading_behavior: "component",
    invokes_model: false,
    payload_schema: {
      type: "object",
      additionalProperties: false,
      required: ["note", "ok"],
      properties: { note: { type: "string" }, ok: { type: "boolean" } },
    },
  }],
  data: {
    sales: [{ label: "Q1", amount: 120 }, { label: "Q2", amount: 180 }],
    places: [{ id: "p1", name: "Tokyo", lat: 35.68, lng: 139.76, order: 1 }],
    files: [{ id: "f1", name: "plan.pdf", kind: "pdf", subtitle: "1 MB" }],
    unused: "hidden",
  },
  sources: [{ id: "s1", kind: "web", title: "Filing", url: "https://example.com/filing" }],
  entities: [{ id: "e1", name: "Acme", category: "Company", subtitle: "NYSE: ACME" }],
  exports: ["/data/sales"],
};
const lpmdxTypesetCb = (_tex, _display) =>
  JSON.stringify({
    status: "ok",
    code: "",
    width: 1.2,
    height: 0.8,
    depth: 0.2,
    paths: "g Math-Italic.78 0 0.8",
    glyphs: [["Math-Italic.78", "f M 0 0 L 1 1 Z"]],
  });
const lpmdxScriptCb = (_program) =>
  JSON.stringify({
    status: "ok",
    compiled_base64: Buffer.from("function App(){return null;}").toString("base64"),
    runtime: { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: "a".repeat(64) },
    code: "",
  });

const lpmdxJson = core.compileAnswer(JSON.stringify(lpmdxReq), undefined, lpmdxTypesetCb, lpmdxScriptCb);
fs.writeFileSync(outPath, compiledJson, "utf8");
fs.writeFileSync(guidePath, guide, "utf8");
fs.writeFileSync(lpmdxPath, lpmdxJson, "utf8");
console.log(`Node WASM round-trip OK! guide sha256=${guideSha}`);
JS

echo "[5b/6] Running Node.js WASM deep-emphasis regression test..."
ANSWER_WASM_PKG="$TMP_DIR/pkg/littlepress_answer_wasm.js" \
  node --test "$CORE_ROOT/../answer/test/wasm-deep-emphasis.test.mjs"

echo "[6/6] Checking byte-identical parity between Python (PyO3) and Node (WASM)..."
diff -u "$TMP_DIR/py_out.json" "$TMP_DIR/node_out.json"
diff -u "$TMP_DIR/py_guide.txt" "$TMP_DIR/node_guide.txt"
diff -u "$TMP_DIR/py_lpmdx.json" "$TMP_DIR/node_lpmdx.json"
echo "ALL PHASE 1 + PHASE 2 + PHASE 3 PARITY CHECKS PASSED (Rust == Python reference == PyO3 == Node WASM)."
