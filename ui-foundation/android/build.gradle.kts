import com.android.build.api.variant.KotlinMultiplatformAndroidComponentsExtension
import com.android.build.api.variant.LibraryAndroidComponentsExtension
import com.vanniktech.maven.publish.KotlinMultiplatform
import com.vanniktech.maven.publish.MavenPublishBaseExtension
import javax.inject.Inject
import org.jetbrains.kotlin.gradle.tasks.KotlinNativeCompile
import org.jetbrains.kotlin.konan.target.HostManager

plugins {
    alias(libs.plugins.androidApplication) apply false
    alias(libs.plugins.androidLibrary) apply false
    alias(libs.plugins.androidKotlinMultiplatformLibrary) apply false
    alias(libs.plugins.kotlinMultiplatform) apply false
    alias(libs.plugins.kotlinSerialization) apply false
    alias(libs.plugins.kotlinCompose) apply false
    alias(libs.plugins.composeMultiplatform) apply false
    alias(libs.plugins.mavenPublish) apply false
}

abstract class SdkLegalResources : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val legalFiles: ConfigurableFileCollection

    @get:Input
    abstract val resourcePath: Property<String>

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @get:Inject
    abstract val fileSystem: FileSystemOperations

    @TaskAction
    fun prepare() {
        fileSystem.sync {
            into(outputDirectory)
            into(resourcePath.get()) { from(legalFiles) }
        }
    }
}

data class SdkPublication(val artifactId: String, val description: String)

val sdkPublications = mapOf(
    "sdk-export" to SdkPublication("contracts", "Typed LittlePress surface and artifact contracts"),
    "sdk-runtime" to SdkPublication("runtime", "LittlePress surface state, validation, and streaming runtime"),
    "sdk-renderer-compose" to SdkPublication("compose", "LittlePress renderer for Jetpack Compose and Compose Multiplatform"),
    "sdk-aegis-android" to SdkPublication("aegis", "LittlePress Aegis runtime host for Android WebView"),
    "sdk-images-coil" to SdkPublication("coil", "Coil image loader adapter for the LittlePress Compose renderer"),
)
val sdkVersion = providers.fileContents(layout.projectDirectory.file("../../VERSION")).asText.map(String::trim)
val centralEnabled = providers.gradleProperty("littlepressMavenCentral").map(String::toBoolean).getOrElse(false)
val signSdk = centralEnabled || providers.gradleProperty("littlepressSignSdk").map(String::toBoolean).getOrElse(false)
val repositoryUrl = "https://github.com/BinaryTape/LittlePress"
val apacheLicense = layout.projectDirectory.file("../../LICENSE")
val repositoryNotice = layout.projectDirectory.file("../../NOTICE")

if (signSdk) {
    require(HostManager.hostIsMac) { "Signing SDK publications requires macOS to build the iOS variants." }
    for (property in listOf("signingInMemoryKey", "signingInMemoryKeyPassword")) {
        require(!providers.gradleProperty(property).orNull.isNullOrBlank()) {
            "Signing SDK publications requires the Gradle property $property."
        }
    }
}

if (centralEnabled) {
    for (property in listOf("mavenCentralUsername", "mavenCentralPassword")) {
        require(!providers.gradleProperty(property).orNull.isNullOrBlank()) {
            "Maven Central publication requires the Gradle property $property."
        }
    }
}

configure(subprojects.filter { it.name in sdkPublications }) {
    val sdkName = name
    val publication = sdkPublications.getValue(sdkName)
    group = "ai.littlepress"
    version = sdkVersion.get()
    apply(plugin = "com.vanniktech.maven.publish.base")

    val legalResources = tasks.register<SdkLegalResources>("prepareSdkLegalResources") {
        outputDirectory.convention(layout.buildDirectory.dir("sdk-legal"))
        resourcePath.set("META-INF/littlepress/$sdkName")
        legalFiles.from(apacheLicense)
        when (sdkName) {
            "sdk-renderer-compose" -> legalFiles.from("NOTICE", "LUCIDE-LICENSE.txt")
            "sdk-images-coil" -> legalFiles.from("NOTICE", "Coil-LICENSE")
            else -> legalFiles.from(repositoryNotice)
        }
    }
    tasks.withType<Jar>().configureEach {
        from(legalResources)
    }

    extensions.configure<PublishingExtension> {
        repositories.maven {
            name = "Preview"
            url = rootProject.layout.buildDirectory.dir("preview-maven").get().asFile.toURI()
        }
    }
    extensions.configure<MavenPublishBaseExtension> {
        coordinates(artifactId = publication.artifactId)
        if (centralEnabled) {
            publishToMavenCentral(automaticRelease = false)
        }
        if (signSdk) {
            signAllPublications()
        }
        pom {
            name.set("LittlePress ${publication.artifactId}")
            description.set(publication.description)
            url.set(repositoryUrl)
            licenses {
                license {
                    name.set("The Apache License, Version 2.0")
                    url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
                    distribution.set("repo")
                }
            }
            developers {
                developer {
                    id.set("binarytape")
                    name.set("BinaryTape")
                    url.set("https://github.com/BinaryTape")
                }
            }
            scm {
                url.set(repositoryUrl)
                connection.set("scm:git:$repositoryUrl.git")
                developerConnection.set("scm:git:$repositoryUrl.git")
            }
        }
    }
    pluginManager.withPlugin("org.jetbrains.kotlin.multiplatform") {
        extensions.configure<MavenPublishBaseExtension> { configure(KotlinMultiplatform()) }
        val sourceBase = layout.projectDirectory.asFile.canonicalPath
        tasks.withType<KotlinNativeCompile>().configureEach {
            compilerOptions.freeCompilerArgs.add("-Xklib-relative-path-base=$sourceBase")
        }
    }
    pluginManager.withPlugin("com.android.kotlin.multiplatform.library") {
        extensions.configure<KotlinMultiplatformAndroidComponentsExtension> {
            onVariants { variant ->
                checkNotNull(variant.sources.resources)
                    .addGeneratedSourceDirectory(legalResources, SdkLegalResources::outputDirectory)
            }
        }
    }
    pluginManager.withPlugin("com.android.library") {
        extensions.configure<LibraryAndroidComponentsExtension> {
            onVariants(selector().withBuildType("release")) { variant ->
                checkNotNull(variant.sources.resources)
                    .addGeneratedSourceDirectory(legalResources, SdkLegalResources::outputDirectory)
            }
        }
        val javadocJar = tasks.register<Jar>("sdkJavadocJar") {
            archiveClassifier.set("javadoc")
        }
        extensions.configure<PublishingExtension> {
            publications.withType<MavenPublication>().configureEach {
                artifact(javadocJar)
            }
        }
    }
}
