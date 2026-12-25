// Keeps the splash screen (res/values*/splash.xml) until the app's page shows, then fades from one
// to the other. Without this Android ends it at the window's first frame, which comes before the page.
package app.looptone

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import android.window.SplashScreenView
import androidx.annotation.RequiresApi
import java.time.Duration
import java.time.Instant

/** The app, which exists before its window does: in time to ask Android for the splash screen. */
class LooptoneApp : Application() {
    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(Splash)
    }
}

/** Everything here runs on the main thread. */
object Splash : Application.ActivityLifecycleCallbacks {
    private const val FADE_MS = 180L

    private var webView: WebView? = null
    /** Android's splash screen, once Android has handed it over. Android 12 and newer only. */
    private var screen: View? = null
    private var pageShown = false

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
        screen = null
        pageShown = false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        activity.splashScreen.setOnExitAnimationListener { view ->
            screen = view
            if (pageShown) fadeOut(view)
        }
    }

    /** The webview exists, without a page yet: nothing of it may show. */
    fun cover(view: WebView) {
        webView = view
        view.setBackgroundColor(view.context.getColor(R.color.splash))
        // Before Android 12 the splash screen is the window's background, behind the webview.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) view.alpha = 0f
    }

    /** The page has its first screen: once that is drawn, fade to it. */
    fun end() {
        webView?.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) = uncover()
        })
    }

    private fun uncover() {
        if (pageShown) return
        pageShown = true
        val screen = screen
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) fadeIn(webView ?: return)
        else if (screen is SplashScreenView) fadeOut(screen)
    }

    private fun fadeIn(view: WebView) {
        view.animate().alpha(1f).setDuration(FADE_MS).withEndAction {
            // The logo must not show behind the page when the window changes its size.
            (view.context as? Activity)?.window?.setBackgroundDrawableResource(R.color.splash)
        }
    }

    /** Let the logo finish its drawing first. */
    @RequiresApi(Build.VERSION_CODES.S)
    private fun fadeOut(view: SplashScreenView) {
        val drawn = view.iconAnimationStart?.plus(view.iconAnimationDuration ?: Duration.ZERO)
        val left = drawn?.let { Duration.between(Instant.now(), it).toMillis() } ?: 0
        // Not view.animate(): it skips SplashScreenView.setAlpha, which fades the logo's own surface.
        ObjectAnimator.ofFloat(view, View.ALPHA, 0f).apply {
            startDelay = left.coerceAtLeast(0)
            duration = FADE_MS
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) = view.remove()
            })
        }.start()
        screen = null
    }

    override fun onActivityStarted(activity: Activity) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivityStopped(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
}
