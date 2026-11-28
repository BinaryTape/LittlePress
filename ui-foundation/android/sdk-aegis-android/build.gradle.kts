plugins {
    `maven-publish`
    alias(libs.plugins.androidLibrary)
    alias(libs.plugins.kotlinCompose)
}

android {
    namespace = "ai.littlepress.sdk.aegis"
    compileSdk = 36
    defaultConfig { minSdk = 29 }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing { singleVariant("release") }
}

dependencies {
    api(project(":sdk-export"))
    api(project(":sdk-runtime"))
    implementation(libs.cmpUi)
    implementation("androidx.webkit:webkit:1.15.0")
    testImplementation(libs.junit4)
}

group = "ai.littlepress.foundation"
version = "1.0.0"

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") { from(components["release"]) }
        }
        repositories.maven {
            name = "Preview"
            url = rootProject.layout.buildDirectory.dir("preview-maven").get().asFile.toURI()
        }
    }
}
