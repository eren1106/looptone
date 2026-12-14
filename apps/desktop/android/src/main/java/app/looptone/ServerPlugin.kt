// The Tauri plugin the Rust side (src-tauri/src/mobile.rs) calls to start the server, which runs
// in a process of its own (NodeService), and to learn whether it stopped.
package app.looptone

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.SecureRandom

@InvokeArg
class StartArgs {
    var port: Int = 4517
}

@TauriPlugin
class ServerPlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        /** The key the running server was started with; null before the first start. */
        private var token: String? = null

        /** The server's process ended after it started. */
        @Volatile
        private var stopped = false
    }

    /** The webview exists, before its first page: let the pages reach the media controls. */
    override fun load(webView: WebView) {
        super.load(webView)
        MediaBridge.attach(webView)
    }

    /**
     * Start the server; answers with its secret key and the path of its log. Binding keeps the
     * server's process as important to Android as the app's own, so it isn't stopped while the app
     * plays in the background.
     */
    @Command
    fun startServer(invoke: Invoke) {
        val args = invoke.parseArgs(StartArgs::class.java)
        val context = activity.applicationContext
        val key = token ?: newToken().also { fresh ->
            token = fresh
            val intent = Intent(context, NodeService::class.java)
                .putExtra(NodeService.PORT, args.port)
                .putExtra(NodeService.TOKEN, fresh)
            val bound = context.bindService(
                intent,
                connection(context),
                Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT,
            )
            if (!bound) {
                invoke.reject("Android didn't start the server's process.")
                return
            }
        }
        val answer = JSObject()
        answer.put("token", key)
        answer.put("log", NodeService.logFile(context).absolutePath)
        invoke.resolve(answer)
    }

    /** Whether the server's process has ended. */
    @Command
    fun serverStopped(invoke: Invoke) {
        val answer = JSObject()
        answer.put("stopped", stopped)
        invoke.resolve(answer)
    }

    /**
     * Notices the server's process ending. Then it lets go of the service, or Android would start
     * it again and again while it keeps failing.
     */
    private fun connection(context: Context) = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, service: IBinder) {}

        override fun onServiceDisconnected(name: ComponentName) = ended()

        override fun onBindingDied(name: ComponentName) = ended()

        private fun ended() {
            if (stopped) return
            stopped = true
            context.unbindService(this)
        }
    }

    /** 32 random bytes as hex. */
    private fun newToken(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
