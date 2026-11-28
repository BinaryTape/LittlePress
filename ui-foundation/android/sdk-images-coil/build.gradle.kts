plugins {
    `maven-publish`
    alias(libs.plugins.androidLibrary)
}
android {
    namespace = "ai.littlepress.sdk.images.coil"
    compileSdk = 36
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing { singleVariant("release") { withSourcesJar() } }
}
dependencies {
    api(project(":sdk-renderer-compose"))
    implementation(libs.okhttp)
    implementation(libs.okio)
    implementation(libs.coilCore)
    implementation(libs.coilNetworkOkhttp)
    implementation(libs.cmpUi)
}
afterEvaluate {
    publishing {
        publications { create<MavenPublication>("release") { from(components["release"]) } }
    }
}
