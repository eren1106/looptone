// Between the page's player and Android's media controls. The page tells Android what plays
// (window.LooptoneAndroid.update); the notification and lock screen buttons, and unplugged
// headphones, reach the page's player through window.looptoneMedia (apps/ui/src/player/androidMedia.ts).
// The page also says when it shows, which ends the splash screen (Splash.kt).
package app.looptone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject

object MediaBridge {
    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var context: Context? = null

    /** Called once the app's webview exists: from then on its pages can reach Android. */
    fun attach(view: WebView) {
        webView = view
        context = view.context.applicationContext
        view.addJavascriptInterface(PageSide(), "LooptoneAndroid")
    }

    /** Hand a button press to the page's player: play, pause, next or previous. */
    fun send(action: String) {
        val quoted = JSONObject.quote(action)
        main.post { webView?.evaluateJavascript("window.looptoneMedia?.($quoted)", null) }
    }

    /** What the page calls. Its methods run on a background thread of the webview's. */
    private class PageSide {
        /** The page's first screen is there: the splash screen may go. */
        @JavascriptInterface
        fun shown() {
            main.post { Splash.end() }
        }

        @JavascriptInterface
        fun update(json: String) {
            val state = JSONObject(json)
            val context = context ?: return
            main.post {
                if (!state.optBoolean("hasTrack")) {
                    PlaybackService.stop(context)
                    return@post
                }
                PlaybackService.show(
                    context,
                    NowPlaying(
                        title = state.optString("title"),
                        artist = state.optString("artist"),
                        artworkUrl = state.optString("artworkUrl"),
                        playing = state.optBoolean("playing"),
                    ),
                )
            }
        }
    }
}
