// yt-dlp on Android comes from youtubedl-android, which brings Python and QuickJS. The server starts
// it itself, the way that library does.
package app.looptone

import android.content.Context
import app.tauri.plugin.JSObject
import com.yausername.youtubedl_android.YoutubeDL
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object YtDlp {
    /** Unpack yt-dlp and update it. Answers with how to start it (plugin/src/lib.rs, YtDlp). */
    fun prepare(context: Context): JSObject {
        // youtubedl-android unpacks Python and copies its yt-dlp on first use.
        YoutubeDL.getInstance().init(context)
        update(context)
        val libs = File(context.applicationInfo.nativeLibraryDir)
        val home = File(context.noBackupFilesDir, "youtubedl-android")
        val python = File(home, "packages/python/usr")
        val answer = JSObject()
        answer.put("path", File(libs, "libpython.so").absolutePath)
        // The same command youtubedl-android's own execute() runs, with a cache folder instead of
        // --no-cache-dir, so yt-dlp keeps what it learns about YouTube's player.
        answer.put(
            "firstArgs",
            JSONArray()
                .put(File(home, "yt-dlp/yt-dlp").absolutePath)
                .put("--cache-dir").put(File(context.cacheDir, "yt-dlp").absolutePath)
                .put("--js-runtimes").put("quickjs:" + File(libs, "libqjs.so").absolutePath),
        )
        answer.put(
            "env",
            JSONObject()
                .put("LD_LIBRARY_PATH", File(python, "lib").absolutePath)
                .put("SSL_CERT_FILE", File(python, "etc/tls/cert.pem").absolutePath)
                .put("PYTHONHOME", python.absolutePath)
                .put("HOME", python.absolutePath)
                .put("TMPDIR", context.cacheDir.absolutePath)
                .put("PATH", (System.getenv("PATH") ?: "") + ":" + libs.absolutePath),
        )
        return answer
    }

    /**
     * YouTube changes how it streams often, and an old yt-dlp gets links that YouTube cuts off
     * after the first part of a song. So the app's yt-dlp is updated before the server may use it:
     * at most once a day, and again after the app itself is updated, which can bring back the older
     * yt-dlp it ships with. When the update fails, as offline, the yt-dlp there is stays.
     */
    private fun update(context: Context) {
        val prefs = context.getSharedPreferences("looptone", Context.MODE_PRIVATE)
        val installed = installed(context)
        val checked = prefs.getLong("ytDlpChecked", 0)
        val fresh = System.currentTimeMillis() - checked < 24 * 60 * 60 * 1000
        if (fresh && prefs.getLong("ytDlpCheckedInstall", 0) == installed) return
        try {
            val status = YoutubeDL.getInstance().updateYoutubeDL(context)
            System.err.println("yt-dlp update: $status")
            prefs.edit()
                .putLong("ytDlpChecked", System.currentTimeMillis())
                .putLong("ytDlpCheckedInstall", installed)
                .apply()
        } catch (e: Exception) {
            System.err.println("yt-dlp update failed, keeping the one there is: $e")
        }
    }
}
