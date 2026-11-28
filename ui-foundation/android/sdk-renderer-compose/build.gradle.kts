import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.konan.target.HostManager

plugins {
    `maven-publish`
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidKotlinMultiplatformLibrary)
    alias(libs.plugins.composeMultiplatform)
    alias(libs.plugins.kotlinCompose)
}

kotlin {
    jvm { compilerOptions { jvmTarget.set(JvmTarget.JVM_21) } }
    jvmToolchain(21)
    android {
        namespace = "ai.littlepress.sdk.compose"
        compileSdk = 36
        minSdk = 26

        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_1_8)
        }
    }
    // See sdk-export/build.gradle.kts: only declare Apple targets on macOS, so the Linux `android`
    // CI job publishes a deterministic jvm/android-only KMP artifact.
    if (HostManager.hostIsMac) {
        iosArm64()
        iosSimulatorArm64()
    }

    sourceSets {
        commonMain.dependencies {
            api(project(":sdk-export"))
            api(project(":sdk-runtime"))
            // Compose Multiplatform coordinates, pinned in the version catalog: the
            // `compose.foundation` / `compose.material3` / `compose.ui` DSL accessors are
            // deprecated in CMP 1.11.1 ("Specify dependency directly") and this build's
            // Kotlin DSL compiles deprecations as errors.
            implementation(libs.cmpFoundation)
            implementation(libs.cmpMaterial3)
            implementation(libs.cmpUi)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
        androidMain.dependencies {
            // Android Studio previews only. `ui-tooling-preview` is annotations-only; the
            // KMP Android library plugin has no build types, so the heavier `ui-tooling`
            // renderer dependency cannot be scoped to debug and is intentionally omitted.
            implementation(project.dependencies.platform(libs.composeBom))
            implementation(libs.composeUiToolingPreview)
            // `rememberAndroidFileSaver()` opens the system "Create document" picker.
            implementation(libs.activityCompose)
        }
    }
}

group = "ai.littlepress.foundation"
version = "1.0.0"
publishing.repositories.maven {
    name = "Preview"
    url = rootProject.layout.buildDirectory.dir("preview-maven").get().asFile.toURI()
}

// AtlasContractTest compares the built-in registry with the catalog's `platforms`. Declaring the
// files as inputs keeps Gradle from skipping the test when only the catalog changed.
tasks.withType<Test>().configureEach {
    val definitions = layout.projectDirectory.file("../../surface/contracts/catalog/generated/component-definitions.json").asFile
    val foundationCatalog = layout.projectDirectory.file("../../surface/contracts/catalog/base-catalog.json").asFile
    inputs.file(definitions)
    inputs.file(foundationCatalog)
    systemProperty("component.definitions", definitions.absolutePath)
    systemProperty("foundation.catalog", foundationCatalog.absolutePath)
}
