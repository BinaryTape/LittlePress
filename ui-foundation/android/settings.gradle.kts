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
