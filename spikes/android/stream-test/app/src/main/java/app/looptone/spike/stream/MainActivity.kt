// Android test 1 (docs/android-spikes.md): can a phone get a stream URL that serves a whole song?
// The same checks as spikes/stream-url.ts on desktop: a 1 KiB range, the whole file (what an
// <audio> element asks for) and 1 MiB at the 2 MiB mark. A small range alone proves nothing: the
// youtubei.js iOS URL passes it and then stops after ~1.1 MB.
package app.looptone.spike.stream

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.net.HttpURLConnection
import java.net.URL

/** The test videos of docs/phase0-spikes.md: a short talking video and a music video. */
private val VIDEOS = listOf("jNQXAC9IVRw", "dQw4w9WgXcQ")

class MainActivity : Activity() {
    private lateinit var log: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        log = TextView(this).apply {
            setTextIsSelectable(true)
            textSize = 13f
            setPadding(32, 32, 32, 32)
        }
        val start = Button(this).apply { text = "Run the test" }
        start.setOnClickListener {
            start.isEnabled = false
            log.text = ""
            Thread { runTest(); runOnUiThread { start.isEnabled = true } }.start()
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(start)
            addView(log)
        }
        setContentView(ScrollView(this).apply { addView(column) })
    }

    private fun say(line: String) = runOnUiThread { log.append(line + "\n") }

    private fun runTest() {
        try {
            var t = System.currentTimeMillis()
            YoutubeDL.getInstance().init(applicationContext)
            say("init: ${since(t)}")

            // The yt-dlp inside the library is from when it was released; YouTube breaks old
            // copies, and the real app will update the same way.
            t = System.currentTimeMillis()
            val update = YoutubeDL.getInstance().updateYoutubeDL(applicationContext)
            say("update yt-dlp: $update, ${since(t)}")
            say("yt-dlp version: ${ytDlp("--version", id = VIDEOS[0]).trim()}")

            for (id in VIDEOS) {
                say("\n== $id ==")
                // Twice: the first run pays for starting QuickJS and solving the player's script.
                for (round in 1..2) {
                    t = System.currentTimeMillis()
                    val url = ytDlp("-f", "bestaudio", "-g", id = id).trim().lines().first()
                    say("yt-dlp -g, round $round: ${since(t)}")
                    say(serves(url))
                }
            }
            say("\nDone.")
        } catch (e: Throwable) {
            say("\nFAILED: ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /** Run yt-dlp with `options` on video `id` and return what it printed. Throws on failure. */
    private fun ytDlp(vararg options: String, id: String): String {
        val request = YoutubeDLRequest("https://www.youtube.com/watch?v=$id")
        request.addOption("--no-playlist")
        var i = 0
        while (i < options.size) {
            val flag = options[i]
            val value = options.getOrNull(i + 1)
            if (value != null && !value.startsWith("-")) {
                request.addOption(flag, value)
                i += 2
            } else {
                request.addOption(flag)
                i += 1
            }
        }
        return YoutubeDL.getInstance().execute(request).out
    }

    /** Status of a 1 KiB range, of the whole file (and how much of it really arrives), and of 1 MiB at 2 MiB. */
    private fun serves(url: String): String {
        val small = status(url, "bytes=0-1023")
        val whole = status(url, "bytes=0-", readUpTo = 3L * 1024 * 1024)
        val middle = status(url, "bytes=2097152-3145727")
        val pass = small.startsWith("206") && whole.startsWith("206") && middle.startsWith("206")
        return "  1KiB=$small\n  whole=$whole\n  at2MiB=$middle\n  ${if (pass) "PASS" else "FAIL"}"
    }

    /** The status code of `range`; with `readUpTo`, also how many bytes of the body arrived. */
    private fun status(url: String, range: String, readUpTo: Long = 0): String {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.setRequestProperty("Range", range)
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        return try {
            val code = connection.responseCode
            if (readUpTo <= 0 || code >= 400) return "$code"
            var got = 0L
            val buffer = ByteArray(64 * 1024)
            connection.inputStream.use { input ->
                while (got < readUpTo) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    got += n
                }
            }
            "$code (read ${got / 1024} KiB)"
        } catch (e: Exception) {
            "error: ${e.message}"
        } finally {
            connection.disconnect()
        }
    }

    private fun since(start: Long) = "${System.currentTimeMillis() - start} ms"
}
