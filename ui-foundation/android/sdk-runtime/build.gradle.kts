import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.konan.target.HostManager

plugins {
    `maven-publish`
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidKotlinMultiplatformLibrary)
}

kotlin {
    jvm { compilerOptions { jvmTarget.set(JvmTarget.JVM_21) } }
    jvmToolchain(21)
    android {
        namespace = "ai.littlepress.sdk.runtime"
        compileSdk = 36
        minSdk = 26
        withHostTestBuilder {}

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
        }
        commonTest.dependencies { implementation(kotlin("test")) }
        getByName("androidHostTest").dependencies { implementation(libs.junit4) }
    }
}

group = "ai.littlepress.foundation"
version = "1.0.0"
publishing.repositories.maven {
    name = "Preview"
    url = rootProject.layout.buildDirectory.dir("preview-maven").get().asFile.toURI()
}
