//! JNI entry points of `ai.littlepress.answers.NativeAnswers`, the Kotlin side of the
//! `local-answers` Android library. Each one calls the C ABI of `littlepress-answer-ffi` and
//! hands its JSON reply back as a Java string, so Android and iOS share one code path.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use jni::objects::{JClass, JString};
use jni::sys::{jboolean, jstring, JNI_FALSE};
use jni::JNIEnv;
use littlepress_answer_ffi as ffi;

/// The string behind `pointer`, freed; empty for null.
fn take(pointer: *mut c_char) -> String {
    if pointer.is_null() {
        return String::new();
    }
    // SAFETY: the C ABI returns a NUL-terminated string it allocated, freed exactly once here.
    let text = unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned();
    unsafe { ffi::lp_answer_string_free(pointer) };
    text
}

fn reply(env: &mut JNIEnv, text: &str) -> jstring {
    env.new_string(text).map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// `value` as a C string; None when it cannot be read or holds a NUL.
fn read(env: &mut JNIEnv, value: &JString) -> Option<CString> {
    let text: String = env.get_string(value).ok()?.into();
    CString::new(text).ok()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_ai_littlepress_answers_NativeAnswers_authoringGuide(mut env: JNIEnv, _class: JClass) -> jstring {
    let text = take(ffi::lp_answer_authoring_guide());
    reply(&mut env, &text)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_ai_littlepress_answers_NativeAnswers_authoringGuideSha256(mut env: JNIEnv, _class: JClass) -> jstring {
    let text = take(ffi::lp_answer_authoring_guide_sha256());
    reply(&mut env, &text)
}

/// `{"ok": artifact}` or `{"error": {code, path, message}}`, as `lp_answer_compile_artifact`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_ai_littlepress_answers_NativeAnswers_compileArtifact(
    mut env: JNIEnv,
    _class: JClass,
    request: JString,
) -> jstring {
    let Some(request) = read(&mut env, &request) else {
        return reply(&mut env, r#"{"error":{"code":"internal","path":"","message":"unreadable request"}}"#);
    };
    // SAFETY: `request` is a valid NUL-terminated string for the duration of the call.
    let text = take(unsafe { ffi::lp_answer_compile_artifact(request.as_ptr()) });
    reply(&mut env, &text)
}

/// A JSON array of the complete script programs in `text`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_ai_littlepress_answers_NativeAnswers_extractScriptPrograms(
    mut env: JNIEnv,
    _class: JClass,
    text: JString,
    final_frame: jboolean,
) -> jstring {
    let Some(text) = read(&mut env, &text) else {
        return reply(&mut env, "[]");
    };
    // SAFETY: as above.
    let programs = take(unsafe { ffi::lp_answer_extract_script_programs(text.as_ptr(), final_frame != JNI_FALSE) });
    reply(&mut env, &programs)
}
