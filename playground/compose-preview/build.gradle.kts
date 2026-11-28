plugins {
    kotlin("jvm") version "2.4.0"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.0"
    id("org.jetbrains.compose") version "1.11.1"
    application
}

group = "ai.littlepress.playground"
version = "1.0.0"
kotlin { jvmToolchain(21) }
dependencies {
    implementation("ai.littlepress.foundation:sdk-renderer-compose-jvm:1.0.0")
    implementation("org.jetbrains.compose.desktop:desktop-jvm:1.11.1")
    // Not compose.desktop.currentOs: that resolves to whichever OS runs the Gradle build, so the
    // same configuration would lock a different module on a Mac vs. on Linux CI. Declaring every
    // platform that builds this explicitly keeps the dependency graph (and the lockfile) identical
    // on every host; Skiko only loads the native library that matches the running OS and CPU, so
    // the other platforms' jars just sit unused on the classpath. linux-arm64 covers arm64 Linux
    // CI runners.
    implementation("org.jetbrains.compose.desktop:desktop-jvm-macos-arm64:1.11.1")
    implementation("org.jetbrains.compose.desktop:desktop-jvm-linux-x64:1.11.1")
    implementation("org.jetbrains.compose.desktop:desktop-jvm-linux-arm64:1.11.1")
    // The SDK renders with Material 3 text styles; the preview overrides the CJK font through them.
    implementation(compose.material3)
    testImplementation(kotlin("test-junit"))
    testImplementation("junit:junit:4.13.2")
}

application {
    mainClass.set("ai.littlepress.preview.MainKt")
    applicationDefaultJvmArgs = listOf("-Xmx768m", "-Djava.awt.headless=true", "-Dskiko.renderApi=SOFTWARE")
}
tasks.test {
    maxParallelForks = 1
    systemProperty("java.awt.headless", "true")
    systemProperty("skiko.renderApi", "SOFTWARE")
    systemProperty("preview.evidence", layout.buildDirectory.dir("smoke").get().asFile.absolutePath)
    systemProperty("preview.testClasspath", sourceSets.test.get().runtimeClasspath.asPath)
    providers.gradleProperty("previewInputDir").orNull?.let { systemProperty("preview.inputDir", it) }
}
dependencyLocking { lockAllConfigurations() }
