plugins {
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.kotlinCompose)
    alias(libs.plugins.kotlinSerialization)
}

android {
    namespace = "ai.littlepress.demo"
    compileSdk = 36

    testOptions {
        // The call logs a failed step with android.util.Log, which a JVM test would otherwise refuse.
        unitTests.isReturnDefaultValues = true
    }

    defaultConfig {
        applicationId = "ai.littlepress.demo"
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "1.2.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    buildFeatures {
        compose = true
    }
    // The examples both phone demos show: their order, titles and thumbnails.
    sourceSets.getByName("main").assets.srcDir(rootProject.file("../demo-assets"))
    // Package the owner's sample photos without maintaining another copied image set.
    sourceSets.getByName("main").assets.srcDir(rootProject.file("../../website/public/samples"))
    sourceSets.getByName("main").assets.srcDir(
        rootProject.file("../aegis/spec/runtime/aegis-quickjs-2d/1.0.0")
    )
    // The second program runtime keeps one folder per version: assets/2.0.0/, 2.1.0/, 2.2.0/ and 2.3.0/ (manifest, fixed files, examples).
    sourceSets.getByName("main").assets.srcDir(
        rootProject.file("../aegis/spec/runtime/aegis-quickjs-ui")
    )
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_1_8)
    }
}

dependencies {
    implementation(libs.activityCompose)
    implementation(libs.kotlinxSerializationJson)
    implementation(libs.okhttp)
    implementation(libs.streamWebrtc)
    implementation(libs.cmpFoundation)
    implementation(libs.cmpMaterial3)
    implementation(libs.cmpUi)
    implementation(libs.lucideCompose)
    implementation(project(":sdk-renderer-compose"))
    implementation(project(":sdk-images-coil"))
    implementation(project(":sdk-aegis-android"))
    // On-device Aegis: the Aegis checker in a WebView, and with it the Rust answer core (generation module).
    implementation(project(":answer-aegis-check"))

    testImplementation(libs.junit4)

    androidTestImplementation(libs.androidxRecyclerView)
    androidTestImplementation(libs.androidxTestRunner)
    androidTestImplementation(libs.androidxTestExtJunit)
    androidTestImplementation(platform(libs.composeBom))
    androidTestImplementation(libs.composeUiTestJunit4)
    debugImplementation(libs.composeUiTestManifest)
}
