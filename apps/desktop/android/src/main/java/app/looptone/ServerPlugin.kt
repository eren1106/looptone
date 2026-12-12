// The Tauri plugin the Rust side (src-tauri/src/mobile.rs) calls to start the server.
package app.looptone

import android.app.Activity
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class StartArgs {
    var port: Int = 4517
}

@TauriPlugin
class ServerPlugin(private val activity: Activity) : Plugin(activity) {
    /** The webview exists, before its first page: let the pages reach the media controls. */
    override fun load(webView: WebView) {
        super.load(webView)
        MediaBridge.attach(webView)
    }

    /** Start the server; answers with its secret key and the path of its log. */
    @Command
    fun startServer(invoke: Invoke) {
        val args = invoke.parseArgs(StartArgs::class.java)
        // Commands run on the main thread, and the first start unpacks Python: not there.
        Thread {
            try {
                val started = NodeServer.start(activity.applicationContext, args.port)
                val answer = JSObject()
                answer.put("token", started.token)
                answer.put("log", started.log.absolutePath)
                invoke.resolve(answer)
            } catch (e: Throwable) {
                invoke.reject("${e.javaClass.simpleName}: ${e.message}")
            }
        }.start()
    }
}
