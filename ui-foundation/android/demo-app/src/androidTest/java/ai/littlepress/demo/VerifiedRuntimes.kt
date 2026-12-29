package ai.littlepress.demo

/**
 * The Aegis SDK keeps the runtimes and modules it has verified for the life of the process, and
 * reads them no second time. A test about those reads starts without what earlier tests left.
 */
internal fun forgetVerifiedRuntimes() {
    val kept = Class.forName("ai.littlepress.sdk.aegis.AegisRuntimeAssets").getDeclaredField("verifiedByManifest")
    kept.isAccessible = true
    (kept.get(null) as MutableMap<*, *>).clear()
}
