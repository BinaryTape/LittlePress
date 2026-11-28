import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.konan.target.HostManager

plugins {
    `maven-publish`
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidKotlinMultiplatformLibrary)
    alias(libs.plugins.kotlinSerialization)
}

kotlin {
    jvm { compilerOptions { jvmTarget.set(JvmTarget.JVM_21) } }
    jvmToolchain(21)
    android {
        namespace = "ai.littlepress.sdk.export"
        compileSdk = 36
        minSdk = 26

        withHostTestBuilder {}

        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_1_8)
        }
    }
    // The CI `android` job runs on Linux and only needs the jvm/android publications; it never
    // links an iOS binary. Only declare the Apple targets on a host that can actually build them,
    // so a Linux publish of this KMP module stays deterministic (jvm + android only) instead of
    // depending on Kotlin/Native's still-trial Apple-klib cross-compilation from Linux. The CI
    // `apple` job (macOS) still declares and compiles both targets for the ADR 0004 gate.
    if (HostManager.hostIsMac) {
        iosArm64()
        iosSimulatorArm64()
    }

    sourceSets {
        commonMain.dependencies {
            api(libs.kotlinxSerializationJson)
        }
        getByName("androidHostTest") {
            dependencies {
                implementation(libs.junit4)
            }
        }
    }
}

group = "ai.littlepress.foundation"
version = "1.0.0"
publishing.repositories.maven {
    name = "Preview"
    url = rootProject.layout.buildDirectory.dir("preview-maven").get().asFile.toURI()
}
