// The Looptone server on Android: Node (nodejs-mobile) running apps/server's Node build. It runs
// in a process of its own (":node", AndroidManifest.xml), because Node ends its whole process when
// it exits: in the app's process, any error that stops the server would close the app. yt-dlp
// comes from youtubedl-android, which brings Python and QuickJS; the server starts it itself, the
// way that library does (LOOPTONE_YTDLP and LOOPTONE_YTDLP_PREFIX).
package app.looptone

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import android.os.Process
import android.system.Os
import com.yausername.youtubedl_android.YoutubeDL
import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.util.Date

class NodeService : Service() {
    companion object {
        const val PORT = "port"
        const val TOKEN = "token"

        /** Where Node writes what it prints. The app's process reads its end for the error page. */
        fun logFile(context: Context) = File(context.filesDir, "looptone/server.log")

        /** Node starts once per process. */
        private var started = false

        /** Kept, so that the file Node prints to is never closed by the garbage collector. */
        private var log: FileOutputStream? = null
    }

    override fun onBind(intent: Intent): IBinder {
        val port = intent.getIntExtra(PORT, 4517)
        val token = intent.getStringExtra(TOKEN).orEmpty()
        synchronized(NodeService) {
            if (!started) {
                started = true
                // Unpacking Python is slow on first launch: not on this process's main thread.
                Thread({ run(port, token) }, "node").start()
            }
        }
        return Binder()
    }

    /** Start Node with the server. When anything fails, end this process: the app sees it go. */
    private fun run(port: Int, token: String) {
        try {
            val logFile = logFile(this)
            logFile.parentFile?.mkdirs()
            // Keep earlier starts' output, so a start after a crash still shows the crash; but not
            // forever.
            if (logFile.length() > 1_000_000) logFile.delete()
            val out = FileOutputStream(logFile, true).also { log = it }
            out.write("\n--- Looptone server starting, ${Date()} ---\n".toByteArray())
            // What Node prints goes to the log.
            Os.dup2(out.fd, 1)
            Os.dup2(out.fd, 2)

            for ((name, value) in environment(port, token)) Os.setenv(name, value, true)
            System.loadLibrary("looptone_node")
            val server = File(unpack(), "server.mjs").absolutePath
            val code = startNode(arrayOf("node", server))
            System.err.println("Node exited with code $code.")
        } catch (e: Throwable) {
            System.err.println("The server couldn't start: $e")
            e.printStackTrace()
        }
        System.err.flush()
        Process.killProcess(Process.myPid())
    }

    /** Run Node with `arguments` (argv, starting with "node"). Returns when Node exits. */
    private external fun startNode(arguments: Array<String>): Int

    /** The server's settings, and the environment youtubedl-android gives yt-dlp. */
    private fun environment(port: Int, token: String): Map<String, String> {
        val root = File(filesDir, "looptone")
        // youtubedl-android unpacks Python and copies its yt-dlp on first use.
        YoutubeDL.getInstance().init(this)
        updateYtDlp()
        val libs = File(applicationInfo.nativeLibraryDir)
        val ytDlpHome = File(noBackupFilesDir, "youtubedl-android")
        val python = File(ytDlpHome, "packages/python/usr")
        // The same command youtubedl-android's own execute() runs, with a cache folder instead of
        // --no-cache-dir, so yt-dlp keeps what it learns about YouTube's player.
        val prefix = listOf(
            File(ytDlpHome, "yt-dlp/yt-dlp").absolutePath,
            "--cache-dir", File(cacheDir, "yt-dlp").absolutePath,
            "--js-runtimes", "quickjs:" + File(libs, "libqjs.so").absolutePath,
        )
        return mapOf(
            "LOOPTONE_PORT" to port.toString(),
            "LOOPTONE_DATA_DIR" to File(root, "data").apply { mkdirs() }.absolutePath,
            "LOOPTONE_UI_DIR" to File(root, "app/ui").absolutePath,
            "LOOPTONE_TOKEN" to token,
            "LOOPTONE_YTDLP" to File(libs, "libpython.so").absolutePath,
            "LOOPTONE_YTDLP_PREFIX" to JSONArray(prefix).toString(),
            "LD_LIBRARY_PATH" to File(python, "lib").absolutePath,
            "SSL_CERT_FILE" to File(python, "etc/tls/cert.pem").absolutePath,
            "PYTHONHOME" to python.absolutePath,
            "HOME" to python.absolutePath,
            "TMPDIR" to cacheDir.absolutePath,
            // This Node has no Intl to ask for the time zone (apps/server/src/noIntl.ts).
            "TZ" to java.util.TimeZone.getDefault().id,
            "PATH" to (System.getenv("PATH") ?: "") + ":" + libs.absolutePath,
        )
    }

    /**
     * YouTube changes how it streams often, and an old yt-dlp gets links that YouTube cuts off
     * after the first part of a song. So the app's yt-dlp is updated before the server starts: at
     * most once a day, and again after the app itself is updated, which can bring back the older
     * yt-dlp it ships with. When the update fails, as offline, the yt-dlp there is stays.
     */
    private fun updateYtDlp() {
        val prefs = getSharedPreferences("looptone", MODE_PRIVATE)
        val installed = packageManager.getPackageInfo(packageName, 0).lastUpdateTime
        val checked = prefs.getLong("ytDlpChecked", 0)
        val fresh = System.currentTimeMillis() - checked < 24 * 60 * 60 * 1000
        if (fresh && prefs.getLong("ytDlpCheckedInstall", 0) == installed) return
        try {
            val status = YoutubeDL.getInstance().updateYoutubeDL(this)
            System.err.println("yt-dlp update: $status")
            prefs.edit()
                .putLong("ytDlpChecked", System.currentTimeMillis())
                .putLong("ytDlpCheckedInstall", installed)
                .apply()
        } catch (e: Exception) {
            System.err.println("yt-dlp update failed, keeping the one there is: $e")
        }
    }

    /**
     * Copy the server and the UI build from the APK's assets (`looptone/`) to files Node can read.
     * Only when the app was installed or updated since the last copy.
     */
    private fun unpack(): File {
        val into = File(filesDir, "looptone/app")
        val installed = packageManager.getPackageInfo(packageName, 0).lastUpdateTime.toString()
        val stamp = File(into, ".installed")
        if (stamp.isFile && stamp.readText() == installed) return into
        into.deleteRecursively()
        copyAssets("looptone", into)
        stamp.writeText(installed)
        return into
    }

    private fun copyAssets(path: String, into: File) {
        val children = assets.list(path).orEmpty()
        if (children.isEmpty()) {
            into.parentFile?.mkdirs()
            assets.open(path).use { input -> into.outputStream().use { input.copyTo(it) } }
            return
        }
        into.mkdirs()
        for (child in children) copyAssets("$path/$child", File(into, child))
    }
}
