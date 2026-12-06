// The on-device LP-MDX answer compiler for Android: the Rust core of generation/answer-core
// through JNI. scripts/build-android.sh builds the native library into build/jniLibs. The
// Android demo includes this module from ui-foundation/android/settings.gradle.kts, whose build
// supplies the Android plugin version.
plugins {
    id("com.android.library")
}

android {
    namespace = "ai.littlepress.answers"
    compileSdk = 36
    defaultConfig {
        minSdk = 29
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// Written by generation/answer-core/scripts/build-android.sh.
androidComponents {
    onVariants { variant ->
        variant.sources.jniLibs?.addStaticSourceDirectory(layout.buildDirectory.dir("jniLibs").get().asFile.path)
    }
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
