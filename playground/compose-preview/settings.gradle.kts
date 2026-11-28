pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
rootProject.name = "compose-preview"

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        val foundation = providers.gradleProperty("foundationRepository").orNull
            ?: error("Pass -PfoundationRepository=/absolute/path/to/preview-maven")
        require(file(foundation).isAbsolute && file(foundation).isDirectory) { "foundationRepository must be an existing absolute directory" }
        exclusiveContent {
            forRepository { maven { name = "Foundation"; url = uri(foundation) } }
            filter { includeGroup("ai.littlepress.foundation") }
        }
        google()
        mavenCentral()
    }
}
