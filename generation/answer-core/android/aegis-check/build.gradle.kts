// The Aegis UI checker of the LittlePress server, run on the device in a hidden WebView: the
// browser build of generation/aegis-check, which scripts/build-android.sh writes into
// build/assets/aegis-check. Optional: a Host that only renders server-checked answers leaves it out.
plugins {
    id("com.android.library")
}

android {
    namespace = "ai.littlepress.answers.aegis"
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
        variant.sources.assets?.addStaticSourceDirectory(layout.buildDirectory.dir("assets").get().asFile.path)
    }
}

dependencies {
    api(project(":answer-local"))
    implementation("androidx.webkit:webkit:1.15.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
