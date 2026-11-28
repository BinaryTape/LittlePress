package ai.littlepress.preview

/** Test-only child process with an interrupt-ignoring native-work stand-in. */
object WatchdogProbe {
    @JvmStatic fun main(args: Array<String>) {
        // Leave room for request delivery and first-use decoding before the render stall.
        val server = PreviewServer(0, deadlineMillis = 2_000, renderForTest = {
            println("rendering")
            System.out.flush()
            while (true) {
                Thread.interrupted()
                java.util.concurrent.locks.LockSupport.parkNanos(10_000_000)
            }
            @Suppress("UNREACHABLE_CODE") error("never")
        })
        server.start()
        println(server.port)
        System.out.flush()
    }
}
