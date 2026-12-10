pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
plugins {
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "LittlePressAndroid"

include(":sdk-export")
include(":sdk-aegis-android")
include(":sdk-runtime")
include(":sdk-renderer-compose")
include(":demo-app")

// Optional URL loader; the base renderer and JVM previews never depend on it.
include(":sdk-images-coil")

// The on-device answer compiler and Aegis checker of generation/answer-core, for the demo.
// generation/answer-core/scripts/build-android.sh builds their native library and checker assets.
include(":answer-local")
project(":answer-local").projectDir = file("../../generation/answer-core/android/local-answers")
include(":answer-aegis-check")
project(":answer-aegis-check").projectDir = file("../../generation/answer-core/android/aegis-check")
