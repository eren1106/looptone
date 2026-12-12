// The Looptone server on Android: Node (nodejs-mobile) running apps/server's Node build inside the
// app's own process. yt-dlp comes from youtubedl-android, which brings Python and QuickJS; the
// server starts it itself, the way that library does (LOOPTONE_YTDLP and LOOPTONE_YTDLP_PREFIX).
package app.looptone

import android.content.Context
import android.system.Os
import com.yausername.youtubedl_android.YoutubeDL
import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.security.SecureRandom

object NodeServer {
    init {
        // Loads libnode.so too, which it links against.
        System.loadLibrary("looptone_node")
    }

    /** Run Node with `arguments` (argv, starting with "node"). Returns when Node exits. */
    private external fun startNode(arguments: Array<String>): Int

    class Started(val token: String, val log: File)

    private var started: Started? = null

    /** Kept, so that the file Node prints to is never closed by the garbage collector. */
    private var logFile: FileOutputStream? = null

    /**
     * Unpack the server and yt-dlp, then start Node with the server on `port`, on a thread of its
     * own. Node can only start once per process, so later calls answer with the first start.
     * Slow on first launch (unpacking Python): call it off the main thread.
     */
    @Synchronized
    fun start(context: Context, port: Int): Started {
        started?.let { return it }
        val root = File(context.filesDir, "looptone")
        val app = unpack(context, File(root, "app"))
        val data = File(root, "data").apply { mkdirs() }
        val log = File(root, "server.log")

        // youtubedl-android unpacks Python and copies its yt-dlp on first use.
        YoutubeDL.getInstance().init(context)
        val libs = File(context.applicationInfo.nativeLibraryDir)
        val ytDlpHome = File(context.noBackupFilesDir, "youtubedl-android")
        val python = File(ytDlpHome, "packages/python/usr")
        // The same command and environment youtubedl-android's own execute() uses, with a cache
        // folder instead of --no-cache-dir, so yt-dlp keeps what it learns about YouTube's player.
        val prefix = listOf(
            File(ytDlpHome, "yt-dlp/yt-dlp").absolutePath,
            "--cache-dir", File(context.cacheDir, "yt-dlp").absolutePath,
            "--js-runtimes", "quickjs:" + File(libs, "libqjs.so").absolutePath,
        )
        val env = mapOf(
            "LOOPTONE_PORT" to port.toString(),
            "LOOPTONE_DATA_DIR" to data.absolutePath,
            "LOOPTONE_UI_DIR" to File(app, "ui").absolutePath,
            "LOOPTONE_TOKEN" to newToken(),
            "LOOPTONE_YTDLP" to File(libs, "libpython.so").absolutePath,
            "LOOPTONE_YTDLP_PREFIX" to JSONArray(prefix).toString(),
            "LD_LIBRARY_PATH" to File(python, "lib").absolutePath,
            "SSL_CERT_FILE" to File(python, "etc/tls/cert.pem").absolutePath,
            "PYTHONHOME" to python.absolutePath,
            "HOME" to python.absolutePath,
            "TMPDIR" to context.cacheDir.absolutePath,
            "PATH" to (System.getenv("PATH") ?: "") + ":" + libs.absolutePath,
        )
        // Node reads its environment from the process's own, and inherits it to yt-dlp.
        for ((name, value) in env) Os.setenv(name, value, true)

        // What Node prints goes to server.log: the error page shows its end.
        val out = FileOutputStream(log, false).also { logFile = it }
        Os.dup2(out.fd, 1)
        Os.dup2(out.fd, 2)

        val server = File(app, "server.mjs").absolutePath
        Thread({ startNode(arrayOf("node", server)) }, "node").start()
        return Started(env.getValue("LOOPTONE_TOKEN"), log).also { started = it }
    }

    /** 32 random bytes as hex. */
    private fun newToken(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    /**
     * Copy the server and the UI build from the APK's assets (`looptone/`) into `into`, where Node
     * can read them as files. Only when the app was installed or updated since the last copy.
     */
    private fun unpack(context: Context, into: File): File {
        val installed = context.packageManager
            .getPackageInfo(context.packageName, 0).lastUpdateTime.toString()
        val stamp = File(into, ".installed")
        if (stamp.isFile && stamp.readText() == installed) return into
        into.deleteRecursively()
        copyAssets(context, "looptone", into)
        stamp.writeText(installed)
        return into
    }

    private fun copyAssets(context: Context, path: String, into: File) {
        val children = context.assets.list(path).orEmpty()
        if (children.isEmpty()) {
            into.parentFile?.mkdirs()
            context.assets.open(path).use { input ->
                into.outputStream().use { input.copyTo(it) }
            }
            return
        }
        into.mkdirs()
        for (child in children) copyAssets(context, "$path/$child", File(into, child))
    }
}
