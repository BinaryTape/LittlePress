package ai.littlepress.sdk.compose.a2ui

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * `foundationStaticComponents` is what the renderer tells Hosts and extensions it draws: a name
 * in it never reaches the unsupported-component placeholder. The dispatch in `StaticComponent`
 * has no `else`, so a listed name without a branch would silently draw nothing. This keeps the
 * two equal, like `renderer-web/test/registry.test.mjs` does for the Web registry.
 */
class StaticRegistryCoverageTest {
    @Test
    fun everyListedComponentHasADispatchBranch() {
        val source = File("src/commonMain/kotlin/ai/littlepress/sdk/compose/a2ui/StaticA2uiSurface.kt").readText()
        val function = source.indexOf("internal fun StaticComponent(")
        val start = source.indexOf("\n    when (name) {\n", function)
        val end = source.indexOf("\n    }\n", start)
        val branches = Regex("""^ {8}("lp\.[a-z-]+"(?:, "lp\.[a-z-]+")*) ->""", RegexOption.MULTILINE)
            .findAll(source.substring(start, end))
            .flatMap { match -> Regex(""""(lp\.[a-z-]+)"""").findAll(match.groupValues[1]).map { it.groupValues[1] } }
            .toList()
        assertEquals(branches.size, branches.toSet().size, "A component has two dispatch branches")
        assertEquals(foundationStaticComponents, branches.toSet())
    }
}
