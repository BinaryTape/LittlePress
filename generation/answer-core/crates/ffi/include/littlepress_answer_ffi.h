// C ABI of littlepress-answer-ffi (generation/answer-core/crates/ffi/src/lib.rs).
// Every returned string is owned by the caller and released with lp_answer_string_free.
#ifndef LITTLEPRESS_ANSWER_FFI_H
#define LITTLEPRESS_ANSWER_FFI_H

#ifdef __cplusplus
extern "C" {
#endif

/// The LP-MDX authoring guide, rendered from the compiler's tag registry.
char *lp_answer_authoring_guide(void);
/// SHA-256 of the authoring guide, hex encoded.
char *lp_answer_authoring_guide_sha256(void);
/// Compiles an AnswerCompileRequest JSON (plus `revision`, `request_id` and `script_verdicts`,
/// program source -> ScriptCheckOutput) into {"ok": SurfaceArtifact} or
/// {"error": {"code", "path", "message"}}.
char *lp_answer_compile_artifact(const char *request_json);
/// The complete <script-block> / <svg> programs in `text` as a JSON array of strings; while
/// `final_frame` is false, a block that is not closed yet is left out.
char *lp_answer_extract_script_programs(const char *text, _Bool final_frame);
/// Releases a string returned by this library. Null is ignored.
void lp_answer_string_free(char *value);

#ifdef __cplusplus
}
#endif

#endif
